import {sourceCharacterBoundary} from './source-coordinates.mjs';

function trimmedRange(text,start,end) {
  while(start<end&&/\s/u.test(text[start]))start++;
  while(end>start&&/\s/u.test(text[end-1]))end--;
  return {start,end,text:text.slice(start,end)};
}

/**
 * Sentence and comma-scale clauses make a middle omission visible without
 * imposing a subject-specific vocabulary or a fixed number of shots.
 */
export function sourceEvidenceClauses(source) {
  const clauses=[];
  const pattern=/[^。！？!?；;，,\r\n]+[。！？!?；;，,]?/gu;
  for(const match of source.matchAll(pattern)){
    const range=trimmedRange(source,match.index,match.index+match[0].length);
    if(range.text&&![...range.text].every(character=>/[，,。！？!?；;\s]/u.test(character)))clauses.push(range);
  }
  return clauses;
}

function quoteRanges(source,quote) {
  const ranges=[];let start=-1;
  while((start=source.indexOf(quote,start+1))>=0)ranges.push({start,end:start+quote.length});
  return ranges;
}

/**
 * Validates model-declared event evidence. The host checks exact quotations,
 * clause ownership, output paths and complete clause coverage; it does not
 * treat this text review as visual proof.
 */
export function validateSourceEvidence({source,items,output={},aspects=[],requireCoverage=true,requiredAspects=[]}) {
  const clauses=sourceEvidenceClauses(source), usedOccurrences=new Map(), checks=[], invalid=[];
  const providedItems=Array.isArray(items)?items:[];
  const fields=Object.fromEntries(Object.entries(output).filter(([,value])=>typeof value==='string'));
  const covered=new Set();
  for(const [index,item] of providedItems.entries()){
    if(!item||typeof item!=='object'){invalid.push({index,reason:'审计项格式无效',item});continue;}
    const quote=typeof item.source_quote==='string'?item.source_quote.trim():'';
    const aspect=typeof item.aspect==='string'?item.aspect:'';
    const status=item.status;
    if(!quote||!['addressed','uncertain','missing'].includes(status)||typeof item.detail!=='string'||!item.detail.trim()){invalid.push({index,reason:'审计项缺少原文、状态或说明',item});continue;}
    if(aspects.length&&!aspects.includes(aspect)){invalid.push({index,reason:'审计项类型不在当前核对范围',item});continue;}
    const matches=quoteRanges(source,quote);
    const occurrence=Number.isInteger(item.occurrence)?item.occurrence:(usedOccurrences.get(quote)||0);
    const range=matches[occurrence];
    if(!range||!sourceCharacterBoundary(source,range.start)||!sourceCharacterBoundary(source,range.end)){invalid.push({index,reason:'原文引句不存在、出现次数无效或切断了字符',item});continue;}
    const clauseIndex=clauses.findIndex(clause=>range.start>=clause.start&&range.end<=clause.end);
    if(clauseIndex<0){invalid.push({index,reason:'原文引句跨越多个事件或不属于可核对子句',item});continue;}
    usedOccurrences.set(quote,Math.max(usedOccurrences.get(quote)||0,occurrence+1));
    const evidence=[];let invalidEvidence=false;
    for(const entry of Array.isArray(item.evidence)?item.evidence:[]){
      const field=typeof entry?.field==='string'?entry.field:'';
      const outputQuote=typeof entry?.quote==='string'?entry.quote.trim():'';
      if(!Object.hasOwn(fields,field)||!outputQuote||!fields[field].includes(outputQuote)){invalid.push({index,reason:`输出证据不在字段「${field||'空'}」中`,item});invalidEvidence=true;continue;}
      evidence.push({field,quote:outputQuote});
    }
    if(status==='addressed'&&!evidence.length){if(!invalidEvidence)invalid.push({index,reason:'声明已落实但没有逐字输出证据',item});continue;}
    if(status==='addressed')covered.add(clauseIndex);
    checks.push({...item,aspect,source_quote:quote,occurrence,range,clause_index:clauseIndex,evidence,verification:'host_checked_evidence_pending_semantic_review'});
  }
  const uncovered=clauses.flatMap((clause,index)=>covered.has(index)?[]:[{clause_index:index,...clause}]);
  const missingAspects=[...new Set(requiredAspects.filter(aspect=>!checks.some(item=>item.aspect===aspect)))];
  const warnings=[
    ...(!providedItems.length?['未提供逐项来源证据；原始输出已保留，但不能把来源编号或场景数量当成事件覆盖证明。']:[]),
    ...invalid.map(item=>`来源审计无效：${item.reason}；原文引句「${String(item.item?.source_quote||'')}」`),
    ...(requireCoverage?uncovered.map(item=>`原稿子句尚未建立逐项覆盖证据：「${item.text}」`):[]),
    ...missingAspects.map(aspect=>`缺少「${aspect}」要求的逐项证据`),
    ...checks.filter(item=>item.status!=='addressed').map(item=>`原文核对待处理 [${item.aspect}]「${item.source_quote}」：${item.detail}`),
  ];
  return {
    scope:'source_grounded_text_only',
    status:invalid.length||requireCoverage&&uncovered.length||!providedItems.length||missingAspects.length||checks.some(item=>item.status!=='addressed')?'needs_attention':'evidence_complete',
    clauses,checks,invalid,uncovered,missing_aspects:missingAspects,warnings:[...new Set(warnings)],
    limitations:[
      '程序核对引句、出现次数、输出字段与事件子句覆盖；不证明改写语义、表演、结构、比例或实际声画已经正确。',
      '任何通过只代表文本证据齐全，仍需人工或后续独立内容验收。',
    ],
  };
}

export function sourceEvidenceSignature(review) {
  return JSON.stringify({status:review?.status,clauses:review?.clauses?.length,checks:review?.checks?.map(item=>[item.clause_index,item.aspect,item.status,item.source_quote,item.evidence]),invalid:review?.invalid,uncovered:review?.uncovered,missingAspects:review?.missing_aspects});
}
