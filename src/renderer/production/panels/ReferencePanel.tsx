import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import {useProductionActions, useProductionData} from '../shared';
import {useImageDrop} from '../../app/useImageDrop';
import type {SkillMetrics} from '../../../shared/model-metrics';
import type {SkillImpact} from '../../../main/production/skill-impact';
import { useState, useEffect } from "react";
import { FolderOpen, Sparkles } from "lucide-react";
import {RemovalButton} from '../../app/RemovalButton';
import type { Bootstrap } from "../../../shared/types";
import type { AnalysisCard, FilmReference, ReferenceFrame } from "../../../shared/production-types";
import { Button, Field, Media, useDirty } from "../shared";
import { dirtyScope } from "../selection-guard";
import {ProjectSkillsEditor} from './ProjectSkillsEditor';

export function ReferencePanel({
  data,
  onTrySkill,
}: {
  data: Bootstrap;
  onTrySkill?: (skillId: string, projectId: string) => void;
}) {
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const [metrics,setMetrics]=useState<SkillMetrics>();
  useEffect(()=>{setImpact(undefined);setMetrics(undefined);},[project.id,project.skillHash]);
  const [impact,setImpact]=useState<SkillImpact>();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<FilmReference["kind"]>("url");
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState("");
  const [skill, setSkill] = useState("");
  useEffect(() => setSkill(""), [project.id, project.skillSnapshotPath, project.skillVersion]);
  const selectedSkill = data.skills.find(item => `${item.id}@${item.version}` === skill);
  const latestBoundSkill = data.skills.find(item => item.id === project.skillId);
  const newerVersion = latestBoundSkill && latestBoundSkill.version !== project.skillVersion;
  useDirty(dirtyScope.referenceNew, !!name || !!value);
  const job = data.jobs.find((item) => item.id === project.trainingJobId);
  const confirmedReferences = project.references.filter((reference) => reference.confirmed).length;
  const allFrames = project.referenceFrames || [];
  const currentHash = project.skillHash || project.samplingBatches?.filter((batch) => batch.snapshotHash).at(-1)?.snapshotHash;
  const currentFrames = currentHash ? allFrames.filter((frame) => frame.snapshotHash === currentHash) : allFrames;
  const currentCards = (project.analysisCards || []).filter((card) => currentFrames.some((frame) => frame.id === card.frameId));
  const frameCount = currentFrames.length;
  const reviewedCards = currentCards.filter((card) => card.reviewed).length;
  const samplingBatches = project.samplingBatches || [];
  const failedBatches = samplingBatches.filter((batch) => batch.status === "failed" || batch.status === "limited");
  const otherBatches = samplingBatches.filter((batch) => batch.status !== "failed" && batch.status !== "limited");
  const [showHistory, setShowHistory] = useState(false);
  const visibleFrames = showHistory ? allFrames : currentFrames;
  const [selectedFrameId, setSelectedFrameId] = useState("");
  const [dropError,setDropError]=useState('');
  const drop=useImageDrop({disabled:!!busy,onError:setDropError,onFiles:files=>{if(files.length!==1)throw Error('每条参考可添加一张图片');setKind('file');setValue(files[0].path);if(!name.trim())setName(files[0].file.name.replace(/\.[^.]+$/,''));setDropError('');}});
  const selectedFrame = visibleFrames.find((frame) => frame.id === selectedFrameId) || visibleFrames[0];
  return (
    <div className="production-split">
      <div className="production-card">
        <div className="production-card-heading">
          <div>
            <h2>影片参考</h2>
          </div>
        </div>
        <details className="production-reference-add" open={!project.references.length}>
          <summary>添加影片参考</summary>
        <form {...drop}
          onSubmit={async (event) => {
            event.preventDefault();
            const result = await act("references.add", {
              projectId: project.id,
              name,
              kind,
              value,
              startSeconds: Number(start) || 0,
              endSeconds: end ? Number(end) : undefined,
            });
            if (result) {
              setName("");
              setValue("");
            }
          }}
        >
          {dropError&&<p role="alert">{dropError}</p>}
          <Field label="片名或参考名称">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：某部影片的雨夜场景"
              required
            />
          </Field>
          <Field label="资料类型">
            <select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as FilmReference["kind"]);
                setValue("");
              }}
            >
              <option value="url">影片链接</option>
              <option value="file">本地视频或资料</option>
              <option value="text">参考说明</option>
            </select>
          </Field>
          <Field
            label={
              kind === "file"
                ? "本地文件"
                : kind === "text"
                  ? "参考内容"
                  : "实际播放链接"
            }
          >
            <textarea
              required
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={kind === "url" ? "可读取的视频链接 https://…" : "填写参考说明或选择文件"}
            />
          </Field>
          {kind === "file" && (
            <Button
              onClick={async () => {
                const files = await window.studio.call("dialog.files", {
                  kind: "sources",
                });
                if (files[0]) setValue(files[0]);
              }}
            >
              <FolderOpen size={15} />
              选择本地资料
            </Button>
          )}
          {kind !== "text" && <details className="production-reference-range"><summary>截取片段（可选）</summary><div className="production-two">
            <Field label="起始时间（秒）">
              <input
                type="number"
                min="0"
                step="0.25"
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            </Field>
            <Field label="结束时间（秒，可选）">
              <input
                type="number"
                min="0"
                step="0.25"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </Field>
          </div></details>}
          <button className="button primary" disabled={!!busy || !value.trim()}>
            添加参考
          </button>
        </form>
        </details>
        <div className="production-reference-list">
          {project.references.map((reference) => (
            <ReferenceRow key={reference.id} reference={reference} />
          ))}
        </div>
      </div>
      <aside className="production-card production-side production-reference-side">
        <h2>项目风格</h2>
        <p className="production-note" aria-label="证据覆盖状态">已确认 {confirmedReferences}/{project.references.length} 个片段 · {frameCount} 帧 · 已复核 {reviewedCards} 张分析卡</p>
        {!frameCount && project.references.length > 0 && (
          <p className="production-note production-note-warning">
            {project.skillId ? "已绑定风格尚无帧级证据，四维覆盖存在缺口。" : "尚无帧级证据，风格结论待核验。"}
          </p>
        )}
        <Button
          primary
          disabled={
            !!busy ||
            !project.references.some((reference) => reference.confirmed)
          }
          onClick={() => void act("training.start", { projectId: project.id })}
        >
          <Sparkles size={15} />
          生成项目风格
        </Button>
        {job && (
          <div className="production-note">
            <strong>{job.title}</strong>
            <p>{job.stage}</p>
            <p>{job.error}</p>
          </div>
        )}
        {project.trainingJobId && <Button disabled={!!busy} onClick={() => void act("evidence.sync", { projectId: project.id })}>同步采样结果</Button>}
        {failedBatches.map((batch) => (
          <div className="production-note production-note-warning" key={batch.id}>
            <strong>{project.references.find((reference) => reference.id === batch.referenceId)?.name || batch.sourceId}</strong>
            <p>{({ pending: "等待读取", ready: "已读取", limited: "部分读取", failed: "读取失败" })[batch.status]} · {batch.frameIds.length} 帧</p>
            <p>{batch.detail}</p>
          </div>
        ))}
        {!!otherBatches.length && <details className="production-reference-record"><summary>采样记录 · {otherBatches.length}</summary>{otherBatches.map((batch) => <div className="production-note" key={batch.id}><strong>{project.references.find((reference) => reference.id === batch.referenceId)?.name || batch.sourceId}</strong><p>{batch.status === "ready" ? "已读取" : "等待读取"} · {batch.frameIds.length} 帧</p><p>{batch.detail}</p></div>)}</details>}
        <div className="production-note" role="status"><strong>当前生成使用：{project.skillId ? `${project.skillName || "项目风格"} · v${project.skillVersion || "未知"}` : "未绑定风格"}</strong>{newerVersion && <p>库中 v{latestBoundSkill.version} 尚未应用到项目{latestBoundSkill.quality.human !== "approved" ? "，需要先复核该版本" : "，可在下方选择并应用"}。</p>}</div>
        {!!project.skillBindings?.length && <ul aria-label="当前生成引用的 Skill">{project.skillBindings.map(item=><li key={item.id}>{item.name} · v{item.version} · {{'project-style':'项目主风格','visual-reference':'补充视觉证据','asset-method':'资产方法'}[item.role]}{item.quality.human!=='approved'?' · 待复核草稿':''}</li>)}</ul>}
        <ProjectSkillsEditor key={`${project.id}:${project.skillSnapshotPath}`} project={project} skills={data.skills} busy={busy} act={act}/>
        <Field label="选择要应用的单一风格版本">
          <select
            value={skill}
            onChange={(event) => setSkill(event.target.value)}
          >
            <option value="">{project.skillId ? `保持当前生成版本 v${project.skillVersion || "未知"}` : "请选择风格版本"}</option>
            {data.skills.map((item) => (
              <option
                value={`${item.id}@${item.version}`}
                key={`${item.id}@${item.version}`}
              >
                {item.title} · {item.version}
                {item.quality.human === "approved" ? "" : " · 待复核"}
              </option>
            ))}
          </select>
        </Field>
        <Button
          disabled={!!busy || !selectedSkill || selectedSkill.quality.human !== "approved"}
          onClick={() => selectedSkill &&
            void act("skills.bind", { projectId: project.id, skillId: selectedSkill.id, expectedVersion: selectedSkill.version })
          }
        >
          {selectedSkill ? `应用单一版本 v${selectedSkill.version}` : "应用所选单一版本"}
        </Button>
        {selectedSkill && <p className="production-note">{selectedSkill.quality.human === "approved" ? "应用单一版本会替换当前组合；后续生成使用所选版本，已有素材保留。" : "所选版本尚待人工复核，当前生成版本保持不变。"}</p>}
        {selectedSkill && onTrySkill && <Button onClick={() => onTrySkill(selectedSkill.id, project.id)}>查看所选版本与验证结果</Button>}
        {project.skillId ? (
            <details className="production-reference-record">
              <summary>已绑定 {project.skillVersion} · 来源已冻结</summary>
              <p>来源资产已冻结，后续生成使用这个固定版本。</p>
              {onTrySkill && data.skills.some(item => item.id === project.skillId) && <Button onClick={() => onTrySkill(project.skillId!, project.id)}>用此项目验证 Skill</Button>}
              <Button disabled={!!busy} onClick={async()=>{const result=await act('skills.impact',{projectId:project.id});if(result)setImpact(result as SkillImpact);}}>检查已有产物与当前 Skill</Button>
              {impact?.binding && impact.skillVersion===project.skillVersion && <div><p>检查仅反映当前版本；“规则已应用”不等于效果通过。</p>{impact.stages.map(row=><p key={row.name}><strong>{row.name}</strong>：{row.detail}</p>)}{impact.assets.map(row=><div key={row.id}><p><strong>{row.name}</strong> · {{current:'当前依据',review:'待复核',unknown:'来源未知',missing:'文件缺失'}[row.status]}：{row.detail}</p>{row.status!=='missing'&&<Button disabled={!!busy} onClick={async()=>{const result=await act('skills.checkAssetCompatibility',{projectId:project.id,assetId:row.id});if(result)setImpact(result as SkillImpact);}}>核对图片兼容性</Button>}</div>)}</div>}
              <Button disabled={!!busy} onClick={async()=>{const result=await act('skills.metrics',{projectId:project.id});if(result)setMetrics(result as SkillMetrics);}}>查看调用与采用记录</Button>
              {metrics&&<div><p>文字调用 {metrics.calls} 次 · 累计 {(metrics.durationMs/1000).toFixed(0)} 秒；提示词复用 {metrics.reused} 次，重新编译 {metrics.compiled} 次。</p><p>输入 token {metrics.inputTokens} · 输出 {metrics.outputTokens} · 服务报告缓存 {metrics.cachedInputTokens}；{metrics.unknownUsageCalls} 次未返回 token 明细。</p><p>外部提交 {metrics.submitted} 次 · 完成 {metrics.completed} · 当前采用 {metrics.adopted} · 重试 {metrics.retries}。这些计数不代表质量通过。</p>{metrics.stages.map(row=><p key={row.stage}>{row.stage}：{row.calls} 次，{(row.durationMs/1000).toFixed(0)} 秒，失败 {row.failed} 次。</p>)}</div>}
              {project.skillHash && <p className="production-reference-hash">内容校验 {project.skillHash}</p>}
            </details>
          ) : (
            <p className="production-note">人工复核通过后可绑定项目。</p>
          )}
      </aside>
      {!!allFrames.length && <section className="production-card" style={{ gridColumn: "1 / -1" }} aria-label="帧级证据与分析复核">
        <h2>参考帧复核</h2>
        <div className="production-evidence-summary" aria-label="四维覆盖矩阵">
          {([ ["lighting", "光影"], ["composition", "构图"], ["atmosphere", "氛围"], ["performance", "表演"] ] as const).map(([dimension, label]) => <div key={dimension}><strong>{currentCards.filter((card) => !!card[dimension]?.trim()).length}/{frameCount}</strong><span>{label}分析</span></div>)}
        </div>
        <details className="production-reference-record"><summary>复核说明与版本</summary><p className="production-note">帧级复核与风格包审批分别保存。覆盖矩阵仅统计当前版本；历史来源与提示词引用保留。</p>{currentHash && <p className="production-reference-hash">当前版本 {currentHash}</p>}</details>
        {allFrames.length > currentFrames.length && <label className="production-task-ack"><input type="checkbox" checked={showHistory} onChange={(event) => setShowHistory(event.target.checked)} />显示历史版本与原始采样画面</label>}
        <Field label="选择参考画面">
          <select value={selectedFrame?.id || ""} onChange={(event) => setSelectedFrameId(event.target.value)}>
            {visibleFrames.map((frame) => <option key={frame.id} value={frame.id}>{project.references.find((reference) => reference.id === frame.referenceId)?.name || "参考画面"} · {frame.timecode.toFixed(2)} 秒{frame.snapshotHash && frame.snapshotHash !== currentHash ? " · 历史版本" : ""} · {frame.status === "ready" ? frame.certainty === "verified" ? "已核验" : frame.certainty === "inferred" ? "条件推断" : "待核验" : "读取失败"}</option>)}
          </select>
        </Field>
        {selectedFrame && <EvidenceReview key={`${selectedFrame.id}:${project.analysisCards?.find((card) => card.frameId === selectedFrame.id)?.id || "draft"}`} frame={selectedFrame} card={project.analysisCards?.find((card) => card.frameId === selectedFrame.id)} />}
      </section>}
    </div>
  );
}

function EvidenceReview({ frame, card }: { frame: ReferenceFrame; card?: AnalysisCard }) {
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const [certainty, setCertainty] = useState(frame.certainty);
  const [draft, setDraft] = useState({ lighting: card?.lighting || "", composition: card?.composition || "", atmosphere: card?.atmosphere || "", performance: card?.performance || "" });
  const modified = Object.entries(draft).some(([dimension, value]) => value !== (card?.[dimension as keyof typeof draft] || ""));
  useDirty(`${dirtyScope.referenceFrame}${frame.id}`, modified || certainty !== frame.certainty);
  return <div className="production-split">
    <div>
      {frame.imagePath ? <Media path={frame.imagePath} projectId={project.id} expandable /> : <p className="production-error">{frame.detail || "没有可读取的图片"}</p>}
      <details className="production-reference-record"><summary>来源记录</summary><p>参考帧 {frame.sourceFrameId || frame.id} · {frame.timecode.toFixed(2)} 秒</p>{frame.status === "ready" && <p className="production-note">{frame.detail}</p>}{frame.snapshotHash && <p className="production-reference-hash">风格版本 {frame.snapshotHash}</p>}</details>
      <Field label="画面证据状态"><select value={certainty} onChange={(event) => setCertainty(event.target.value as typeof certainty)}><option value="unverified">待核验</option><option value="verified">已核验可见事实</option><option value="inferred">包含条件推断</option></select></Field>
      <Button disabled={!!busy || frame.status !== "ready" || certainty === frame.certainty} onClick={() => void act("evidence.review", { projectId: project.id, frameId: frame.id, certainty })}>保存核验状态</Button>
    </div>
    <div>
      {([ ["lighting", "光影"], ["composition", "构图"], ["atmosphere", "色彩氛围"], ["performance", "表演"] ] as const).map(([dimension, label]) => <details key={dimension}><summary>{label} · {draft[dimension] ? "已有分析" : "待补充"}</summary><Field label={`${label}观察、解释与限制`}><textarea rows={8} value={draft[dimension]} onChange={(event) => setDraft((current) => ({ ...current, [dimension]: event.target.value }))} placeholder="基于实际画面记录；不适用时注明原因。" /></Field></details>)}
      <div className="button-row">
        <Button disabled={!!busy || !modified} onClick={() => void act("analysis.save", { projectId: project.id, frameId: frame.id, patch: draft })}>保存分析</Button>
        <Button primary disabled={!!busy || modified || certainty !== frame.certainty || !card || frame.certainty === "unverified" || Object.values(draft).some((value) => !value.trim())} onClick={() => void act("analysis.review", { projectId: project.id, cardId: card!.id, reviewed: !card?.reviewed })}>{card?.reviewed ? "撤销人工复核" : "确认复核"}</Button>
      </div>
      <p role="status" className="production-note">{card?.reviewed ? "四维分析已完成人工复核。" : "待人工复核：请先核验画面并补齐四维分析。"}</p>
    </div>
  </div>;
}

function ReferenceRow({ reference }: { reference: FilmReference }) {
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(reference.name);
  const [value, setValue] = useState(reference.value);
  const [start, setStart] = useState(String(reference.startSeconds));
  const [end, setEnd] = useState(
    reference.endSeconds === undefined ? "" : String(reference.endSeconds),
  );
  const modified =
    name !== reference.name ||
    value !== reference.value ||
    Number(start) !== reference.startSeconds ||
    end !==
      (reference.endSeconds === undefined ? "" : String(reference.endSeconds));
  useDirty(`${dirtyScope.reference}${reference.id}`, editing && modified);
  return (
    <div className="production-reference">
      <div>
        <strong>{reference.name}</strong>
        <p>{reference.value}</p>
        <small>
          {reference.startSeconds}s —{" "}
          {reference.endSeconds === undefined
            ? "未指定结束"
            : `${reference.endSeconds}s`}
        </small>
        {editing && (
          <div>
            <Field label="片名或参考名称">
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="资料内容或路径">
              <textarea
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
            <div className="production-two">
              <Field label="起始时间（秒）">
                <input
                  type="number"
                  min="0"
                  step="0.25"
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                />
              </Field>
              <Field label="结束时间（秒，可选）">
                <input
                  type="number"
                  min="0"
                  step="0.25"
                  value={end}
                  onChange={(event) => setEnd(event.target.value)}
                />
              </Field>
            </div>
            <Button
              disabled={!!busy || !name.trim() || !value.trim()}
              primary
              onClick={async () => {
                const result = await act("references.update", {
                  projectId: project.id,
                  referenceId: reference.id,
                  name,
                  value,
                  startSeconds: Number(start),
                  endSeconds: end ? Number(end) : null,
                });
                if (result) setEditing(false);
              }}
            >
              保存片段并重新确认
            </Button>
          </div>
        )}
      </div>
      <div className="button-row">
        <Button
          disabled={!!busy || editing}
          primary={!reference.confirmed}
          onClick={() =>
            void act("references.confirm", {
              projectId: project.id,
              referenceId: reference.id,
              confirmed: !reference.confirmed,
            })
          }
        >
          {reference.confirmed ? "已确认 · 撤销" : "确认用于训练"}
        </Button>
        <Button
          disabled={!!busy}
          onClick={() => {
            if (editing && modified && !window.confirm("丢弃当前片段修改？"))
              return;
            setName(reference.name);
            setValue(reference.value);
            setStart(String(reference.startSeconds));
            setEnd(
              reference.endSeconds === undefined
                ? ""
                : String(reference.endSeconds),
            );
            setEditing(!editing);
          }}
        >
          {editing ? "取消编辑" : "编辑片段"}
        </Button>
        <RemovalButton
          label={`移除${reference.name}`}
          disabled={!!busy}
          onClick={async () => {
            if (
              editing &&
              modified &&
              !await confirmWorkspaceAction("移除片段并丢弃未保存修改？")
            )
              return;
            void act("references.remove", {
              projectId: project.id,
              referenceId: reference.id,
            });
          }}
        />
      </div>
    </div>
  );
}
