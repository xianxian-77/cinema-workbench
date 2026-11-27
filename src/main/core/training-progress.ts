import {promises as fs} from 'node:fs';
import path from 'node:path';
import {atomicJson, confined, ensure, sha256} from './files';
import type {Runner} from './model';

export interface TrainingProgress {
  phase: 'samples' | 'rules' | 'validation';
  total: number;
  saved: number;
  excluded: number;
  remaining: string[];
}

const evidenceFields = ['annotated_image', 'card', 'composition_card', 'atmosphere_card', 'performance_card'];
/** Reconcile real draft files, including drafts left by versions without per-sample checkpoints.
 * Saved means structurally present, never visually verified or human-approved. */
export async function scanTrainingSamples(root: string, sources: string[]): Promise<TrainingProgress> {
  const hashes = new Set<string>();
  let frames: Record<string, unknown>[] = [];
  try {
    const library = JSON.parse(await fs.readFile(await confined(root, 'references/library.json'), 'utf8'));
    if (Array.isArray(library.frames)) frames = library.frames;
  } catch { /* A partial manifest is repaired by the next bounded generation step. */ }
  const ids = frames.map(frame => frame?.id);
  for (const frame of frames) {
    try {
      ensure(typeof frame.id === 'string' && ids.filter(id => id === frame.id).length === 1, '样本 ID 不唯一');
      ensure(typeof frame.image === 'string', '缺少原图');
      const image = await fs.readFile(await confined(root, frame.image));
      ensure(image.length > 0, '空原图');
      for (const field of evidenceFields) {
        ensure(typeof frame[field] === 'string', '分析文件缺失');
        const body = await fs.readFile(await confined(root, frame[field] as string), 'utf8');
        ensure(body.trim().length >= 20 && !/\[(TODO|PLACEHOLDER)\]/i.test(body), '分析文件未完成');
      }
      hashes.add(sha256(image));
    } catch { /* Incomplete evidence stays pending instead of being silently accepted. */ }
  }
  const exclusions = new Set<string>();
  try {
    const record = JSON.parse(await fs.readFile(await confined(root, 'references/排除与纠错.json'), 'utf8'));
    for (const row of Array.isArray(record.excluded) ? record.excluded : []) {
      // IDs can be reused by another source batch; only a recorded byte hash identifies this input.
      if (typeof row?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256) && typeof row.reason === 'string' && row.reason.trim()) exclusions.add(row.sha256);
    }
  } catch { /* Missing or legacy exclusions remain pending until reconciled with the actual source. */ }
  const remaining: string[] = [];
  let saved = 0, excluded = 0;
  for (const source of sources) {
    const hash=sha256(await fs.readFile(source));
    if(hashes.has(hash)) saved++;
    else if(exclusions.has(hash)) excluded++;
    else remaining.push(source);
  }
  return {phase: remaining.length ? 'samples' : 'rules', total: sources.length, saved, excluded, remaining};
}

export async function generateFilmInBatches(input: {
  root: string; directory: string; prompt: string; images: string[]; run: Runner;
  signal: AbortSignal; log: (text: string) => void; usage?: (tokens:number)=>void; progress: (value: TrainingProgress) => void;
}): Promise<number> {
  let tokens = 0;
  const record = async () => {
    const state = await scanTrainingSamples(input.root, input.images);
    await atomicJson(path.join(input.directory, 'training-progress.json'), {...state, remaining: state.remaining.map(file => path.relative(input.directory, file))});
    input.progress(state);
    return state;
  };
  let state = await record();
  while (state.remaining.length) {
    input.signal.throwIfAborted();
    const batch = state.remaining.slice(0, 6);
    const before = state.saved + state.excluded;
    const prompt = `${input.prompt}\n\n本次是分批证据分析，不是整轮交付。已核对 ${state.saved}/${state.total} 张输入的原图与四维卡已保存，已记录排除 ${state.excluded} 张；保存不等于效果验证。只处理下列最多六张原图，先检查 library.json，复用相同原图已有 ID，补齐缺失原图、独立标注和四维卡后原子更新 library.json。实际查看后认为片头、黑帧或无关画面应排除时，在 references/排除与纠错.json 的 excluded 数组记录 id、原图字节的 sha256 和具体 reason，保留旧记录；只有原始 ID 的旧记录须先核对图片再补 hash，不得为完成数量编造分析。不得重复追加已保存样本，不重写其他样本或共享规则，不构建图库、不打包、不试跑。全部批次后宿主会另行安排规则归纳。原图按字节复制，保留真实来源。已有文件位置见 training-progress.json。\n本批原图：${JSON.stringify(batch.map(file => path.relative(input.directory, file)))}`;
    try {
      const result = await input.run({directory: input.directory, prompt, images: batch, signal: input.signal, log: input.log});
      tokens += result.usageTokens;input.usage?.(result.usageTokens);
    } finally {state = await record();}
    ensure(state.saved + state.excluded > before, `本批未保存可核对的完整样本或排除依据；已保留 ${state.saved}/${state.total} 张，已排除 ${state.excluded} 张，下次继续只补缺失文件。`);
  }
  input.signal.throwIfAborted();
  input.log(`已核对 ${state.saved}/${state.total} 张样本文件，另有 ${state.excluded} 张已记录排除依据；继续规则归纳与图库检查，不重复追加样本。`);
  const result = await input.run({directory: input.directory, signal: input.signal, log: input.log,
    prompt: `${input.prompt}\n\n证据分析批次已完成，见 training-progress.json。现在只归纳或修订共享规则、修复标注与路径、更新测试和覆盖说明，并使用现有模板工具构建和检查图库。不得重复追加样本或重新分析整批原图；确有缺失时只修复对应文件。效果验证由宿主接着执行，不自行提交图片或视频。保存的分析仍需核验，不能将文件齐全宣称为行为效果通过。`});
  tokens += result.usageTokens;input.usage?.(result.usageTokens);
  state = await record();
  ensure(!state.remaining.length, '归纳期间证据文件缺失，已保存进度，请继续修复');
  input.progress({...state, phase: 'validation'});
  return tokens;
}
