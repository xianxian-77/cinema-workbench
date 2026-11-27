// OpenAI Chat Completions transport. A complete-looking JSON fragment is not a
// completed response; require both a successful finish_reason and [DONE].
export class AstraError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}
const invalid = () => new AstraError('INVALID_STREAM', '模型响应格式不正确，未保存为新版本。');
const incomplete = () => new AstraError('INCOMPLETE_STREAM', '模型响应中断或没有完整结束，未保存为新版本；可手动重试。');
const oversized = () => new AstraError('OUTPUT_TOO_LARGE', '模型输出超过大小限制，请缩短内容或减少候选。');
const upstream = () => new AstraError('UPSTREAM_ERROR', '模型服务返回错误，未保存为新版本；可稍后重试。');
const refused = () => new AstraError('MODEL_REFUSAL', '模型未能完成本次创作需求，请调整描述。', 422);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

export function astraRequest({ model = 'gpt-6-astra', messages, maxTokens = 24576, reasoningEffort, serviceTier, jsonOutput = false } = {}) {
  if (typeof model !== 'string' || !model.trim() || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || reasoningEffort !== undefined && !['low','medium','high','xhigh','max'].includes(reasoningEffort) || typeof jsonOutput !== 'boolean') throw invalid();
  if (serviceTier !== undefined && !['auto','default','fast','priority','flex'].includes(serviceTier)) throw invalid();
  if (!Array.isArray(messages) || !messages.length || !messages.some(message => message?.role === 'user')) throw invalid();
  const conversation = messages.map(message => {
    if (!isObject(message) || !['system','developer','user','assistant'].includes(message.role)) throw invalid();
    let content;
    if (typeof message.content === 'string') content = message.content;
    else if (Array.isArray(message.content) && message.content.length) content = message.content.map(block => {
      if (block?.type === 'text' && typeof block.text === 'string') return {type:'text',text:block.text};
      if (message.role !== 'user' || block?.type !== 'image_url' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(block.image_url?.url || '') || block.image_url.detail !== undefined && !['auto','low','high','original'].includes(block.image_url.detail))
        throw new AstraError('INVALID_IMAGES', '参考图无法转换为模型支持的图片输入；没有改为纯文字生成。', 400);
      return {type:'image_url',image_url:{url:block.image_url.url,...(block.image_url.detail === undefined ? {} : {detail:block.image_url.detail})}};
    });
    else throw invalid();
    return {role:message.role,content};
  });
  // Preserve the project's original Astra defaults. Optional reasoning and
  // processing controls are independent; never infer either from the model.
  return {model,messages:conversation,max_completion_tokens:maxTokens,stream:true,stream_options:{include_usage:true},...(reasoningEffort === undefined ? {} : {reasoning_effort:reasoningEffort}),...(serviceTier === undefined ? {} : {service_tier:serviceTier}),...(jsonOutput ? {response_format:{type:'json_object'}} : {})};
}

function checkStop(reason) {
  if (reason === 'length') throw new AstraError('OUTPUT_TRUNCATED', '模型达到输出上限，方案不完整，未保存为新版本；可减少候选或缩短内容后重试。');
  if (reason === 'content_filter' || reason === 'refusal') throw refused();
  if (reason !== 'stop') throw incomplete();
}
function usageSummary(value) {
  if (!isObject(value)) return null;
  const result = {};
  for (const key of ['prompt_tokens','completion_tokens','total_tokens']) if (Number.isSafeInteger(value[key]) && value[key] >= 0) result[key] = value[key];
  if (isObject(value.completion_tokens_details) && Number.isSafeInteger(value.completion_tokens_details.reasoning_tokens) && value.completion_tokens_details.reasoning_tokens >= 0) result.completion_tokens_details = {reasoning_tokens:value.completion_tokens_details.reasoning_tokens};
  return Object.keys(result).length ? result : null;
}
async function* readChunks(body, signal, maximum) {
  if (!body) throw new AstraError('EMPTY_RESPONSE', '模型服务没有返回可读取的内容。');
  const reader = body.getReader(); let total = 0;
  const abort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort',abort,{once:true});
  try {
    while (true) {
      signal?.throwIfAborted(); const item = await reader.read(); signal?.throwIfAborted();
      if (item.done) break;
      total += item.value.byteLength; if (total > maximum) throw oversized();
      yield item.value;
    }
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error;
    if (error instanceof AstraError) throw error;
    throw incomplete();
  } finally { signal?.removeEventListener('abort',abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
async function* records(body, signal, maximum) {
  const decoder = new TextDecoder('utf-8',{fatal:true}); let buffer='';
  const unpack = block => {
    const lines=block.split(/\r?\n/), data=lines.filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
    if (!data) return null;
    if (data === '[DONE]') return data;
    let packet; try { packet=JSON.parse(data); } catch { throw invalid(); }
    if (!isObject(packet)) throw invalid();
    if (lines.some(line=>/^event:\s*error\s*$/.test(line))) throw upstream();
    return packet;
  };
  try {
    for await (const bytes of readChunks(body,signal,maximum)) {
      buffer += decoder.decode(bytes,{stream:true}); let boundary;
      while ((boundary=/\r?\n\r?\n/.exec(buffer))) {
        const block=buffer.slice(0,boundary.index); buffer=buffer.slice(boundary.index+boundary[0].length);
        const packet=unpack(block); if(packet!==null) yield packet;
      }
    }
    buffer += decoder.decode(); if (buffer.trim()) { const packet=unpack(buffer); if(packet!==null) yield packet; }
  } catch (error) { if (error instanceof TypeError && !signal?.aborted) throw invalid(); throw error; }
}

export async function readAstraResponse(response,{signal,maxOutputBytes=4*1024*1024,onText=()=>{},onActivity=()=>{}}={}) {
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) throw invalid();
  let text='',bytes=0,usage=null,serviceTier=null,generatedTokens=0,reasoningTokens=0;
  const append=value=>{ if(typeof value!=='string') throw invalid(); bytes+=Buffer.byteLength(value); if(bytes>maxOutputBytes) throw oversized(); text+=value; if(value) { onActivity({kind:'text'}); onText(value); } };
  const metadata=packet=>{
    if(packet.usage!=null) {
      const next=usageSummary(packet.usage); if(!next) throw invalid();
      // Only advancing generated-token counts demonstrate progress. Repeated
      // usage snapshots (or input-token counts) cannot keep a stalled job alive.
      const nextGenerated=next.completion_tokens || 0, nextReasoning=next.completion_tokens_details?.reasoning_tokens || 0;
      if(nextGenerated > generatedTokens || nextReasoning > reasoningTokens) onActivity({kind:'usage'});
      generatedTokens=Math.max(generatedTokens,nextGenerated); reasoningTokens=Math.max(reasoningTokens,nextReasoning);
      usage=next;
    }
    if(packet.service_tier!=null) {
      if(typeof packet.service_tier!=='string' || !packet.service_tier) throw invalid();
      // TeamoRouter sends provisional "auto" on initial chunks, then the
      // actual tier on completion. Never treat auto as confirmation of Fast.
      const tier=packet.service_tier === 'auto' ? null : packet.service_tier;
      if(tier!==null) { if(serviceTier!==null && serviceTier!==tier) throw invalid(); serviceTier=tier; }
    }
  };
  const content=value=>{
    if(!isObject(value)) throw invalid();
    if(value.role!==undefined && value.role!=='assistant') throw invalid();
    if(value.refusal!=null) { if(typeof value.refusal!=='string') throw invalid(); if(value.refusal.trim()) throw refused(); }
    if(value.tool_calls?.length || value.function_call || value.audio) throw incomplete();
    if(value.content!=null) append(value.content);
    // Gateway reasoning_content is private reasoning, never user-visible text.
    if(typeof value.reasoning_content==='string' && value.reasoning_content.length || typeof value.reasoning==='string' && value.reasoning.length) onActivity({kind:'reasoning'});
  };
  const finish=reason=>{ checkStop(reason); if(!text.trim()) throw new AstraError('EMPTY_RESPONSE','模型返回了空内容，请手动重试。'); return {text,usage,serviceTier}; };
  if (!response.ok) { await response.body?.cancel().catch(()=>{}); throw upstream(); }
  const type=response.headers.get('content-type')||'';
  if(/^application\/json(?:;|$)/i.test(type)) {
    const chunks=[]; for await(const bytes of readChunks(response.body,signal,maxOutputBytes*4)) chunks.push(bytes);
    let packet; try { packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); } catch { throw invalid(); }
    if(packet?.error || packet?.type==='error') throw upstream();
    if(packet?.object!=='chat.completion' || !Array.isArray(packet.choices) || packet.choices.length!==1 || packet.choices[0]?.index!==0 || packet.choices[0]?.message?.role!=='assistant') throw invalid();
    metadata(packet); content(packet.choices[0].message); const result=finish(packet.choices[0].finish_reason); onActivity({kind:'completion'}); return result;
  }
  if(!/^text\/event-stream(?:;|$)/i.test(type)) { await response.body?.cancel().catch(()=>{}); throw invalid(); }
  let stopped=false,sawChoice=false,stopReason=null,id=null;
  for await(const packet of records(response.body,signal,maxOutputBytes*4)) {
    if(packet==='[DONE]') { stopped=true; break; }
    if(packet.error || packet.type==='error') throw upstream();
    if(packet.object!=='chat.completion.chunk' || !Array.isArray(packet.choices) || packet.choices.length>1) throw invalid();
    if(packet.id!==undefined) { if(typeof packet.id!=='string' || !packet.id || id!==null && id!==packet.id) throw invalid(); id=packet.id; }
    metadata(packet);
    if(!packet.choices.length) { if(stopReason===null || !packet.usage) throw invalid(); continue; }
    const choice=packet.choices[0]; if(choice?.index!==0 || stopReason!==null || !isObject(choice.delta)) throw invalid();
    sawChoice=true; content(choice.delta);
    if(choice.finish_reason!==undefined && choice.finish_reason!==null) { if(typeof choice.finish_reason!=='string') throw invalid(); stopReason=choice.finish_reason; checkStop(stopReason); onActivity({kind:'completion'}); }
  }
  if(!stopped || !sawChoice) throw incomplete();
  return finish(stopReason);
}
