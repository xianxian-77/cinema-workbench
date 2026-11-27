import {EditButton} from '../../app/EditButton';
import {useProductionActions, useProductionData} from '../shared';
import { useId, useMemo, useRef, useState } from "react";
import { Check, Search, Sparkles } from "lucide-react";
import type { ProductionProject, ProductionShot } from "../../../shared/production-types";
import { Button, Field, Media, stamp, useDirty } from "../shared";
import { dirtyScope } from "../selection-guard";
import { shotAssets } from "./shot-assets";

function shotDraft(shot: ProductionShot) {
  return { prompt: shot.prompt, duration: shot.duration, assetIds: shot.assetIds, scene: shot.scene || "", timeOfDay: shot.timeOfDay || "", dialogue: shot.dialogue || "", action: shot.action || "", cameraMovement: shot.cameraMovement || "", continuity: shot.continuity || "", sourceFrameIds: shot.sourceFrameIds || [], reviewState: shot.reviewState || "pending" };
}

export function ShotEditor({ shot }: { shot: ProductionShot }) {
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const [draft, setDraft] = useState(() => shotDraft(shot));
  const [assetQuery, setAssetQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const editId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  /**
   * 每次渲染都对整个草稿做 JSON.stringify 在长镜头列表下开销明显，
   * 这里按依赖 memo 化，只在草稿或服务端镜头真的变化时重新比较。
   */
  const baseline = useMemo(() => JSON.stringify(shotDraft(shot)), [shot]);
  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);
  const dirty = draftSignature !== baseline;
  const update = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const invalidDuration = !Number.isFinite(draft.duration) || draft.duration < 4 || draft.duration > 30;
  const evidence = (project.referenceFrames || []).filter((frame) => frame.status === "ready");
  const revisions = (project.promptRevisions || []).filter((revision) => revision.targetId === shot.id).slice().reverse();
  useDirty(`${dirtyScope.shot}${shot.id}`, dirty);  const linkedAssets = shotAssets(project, shot);
  const needsCompletion = !shot.scene?.trim() || !shot.action?.trim() || !shot.cameraMovement?.trim() || !shot.continuity?.trim();
  const applyProject = (result: ProductionProject | undefined) => {
    const updated = result?.shots.find((item) => item.id === shot.id);
    if (!updated) return false;
    setDraft(shotDraft(updated));
    return true;
  };
  const refine = async () => {
    if (dirty) return;
    const result = await act("shots.refine", {
      projectId: project.id, shotId: shot.id,
    });
    if (applyProject(result)) {
      requestAnimationFrame(() => editButton.current?.focus());
    }
  };
  const finishEditing = () => {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };
  const assets = project.assets
    .filter((asset) =>
      `${asset.name} ${asset.description}`
        .toLowerCase()
        .includes(assetQuery.trim().toLowerCase()),
    )
    .sort((first, second) => {
      const selected =
        Number(draft.assetIds.includes(second.id)) -
        Number(draft.assetIds.includes(first.id));
      return selected || first.name.localeCompare(second.name, "zh-CN");
    });

  return (
    <section className="production-shot-editor">
      <header>
        <div><span>镜头 {String(shot.order).padStart(2, "0")}</span><h2>{shot.title}</h2></div>
        <div className="production-shot-reading-actions">
          <EditButton label="手动微调" ref={editButton} className="button secondary" aria-expanded={editing} aria-controls={editId} disabled={!!busy || editing} onClick={() => { setDraft(shotDraft(shot)); setEditing(true); }}/>
        </div>
      </header>
      {!editing && <div className="production-shot-reading">
        <div className="production-shot-reading-meta">{shot.scene && <span>{shot.scene}</span>}{shot.timeOfDay && <span>{shot.timeOfDay}</span>}<span>{shot.duration} 秒</span></div>
        <p className="production-shot-narrative">{shot.action || shot.prompt || shot.scriptSegment}</p>
        {shot.cameraMovement && <dl className="production-shot-direction"><dt>摄影</dt><dd>{shot.cameraMovement}</dd></dl>}
        {shot.continuity && <dl className="production-shot-direction"><dt>叙事衔接</dt><dd>{shot.continuity}</dd></dl>}
        {shot.dialogue && <dl className="production-shot-direction"><dt>对白 / 旁白</dt><dd>{shot.dialogue}</dd></dl>}
        <div className="production-shot-linked-assets"><span>引用资产</span>{linkedAssets.map((asset) => <span className="production-shot-asset-tag" key={asset.id}>{asset.name}{!asset.adoptedRevisionId && <small>待采用</small>}</span>)}{!linkedAssets.length && <span>尚未关联</span>}</div>
        {needsCompletion && <div className="production-shot-completion"><span>可从剧本补全场景、动作与摄影细节</span><Button disabled={!!busy} onClick={() => void refine()}><Sparkles size={14}/>{busy === "shots.refine" ? "正在补全…" : "补全镜头"}</Button></div>}
        <details className="production-shot-source"><summary>提示词与剧本原文</summary><p>{shot.prompt}</p><blockquote>{shot.scriptSegment}</blockquote></details>
        {revisions.length > 0 && <details className="production-shot-source"><summary>提示词版本 · v{shot.promptVersion || 1}</summary>{revisions.map((revision, index) => <article key={revision.id}><strong>v{revisions.length - index} · {stamp(revision.createdAt)}</strong><p>{revision.prompt}</p><small>{revision.sourceFrameIds.length} 帧来源依据{revision.adopted ? " · 当前采用" : ""}</small></article>)}</details>}
      </div>}
      <div id={editId} hidden={!editing}>
      {editing && <>
      <Field label="视频提示词"><textarea autoFocus value={draft.prompt} onChange={(event) => update({ prompt: event.target.value })}/></Field>
      <Field label="镜头时长（秒）"><input type="number" min="4" max="30" value={draft.duration} aria-invalid={invalidDuration} onChange={(event) => update({ duration: Number(event.target.value) })}/></Field>
      {invalidDuration && <p className="production-error" role="alert">镜头时长应在 4–30 秒之间。</p>}
      <details className="production-shot-manual-details"><summary>场景、动作与引用资产</summary>
      <div className="production-two"><Field label="场景"><input value={draft.scene} placeholder="如：旧校舍走廊" onChange={(event) => update({ scene: event.target.value })}/></Field><Field label="时段"><input value={draft.timeOfDay} placeholder="如：清晨 / 室内" onChange={(event) => update({ timeOfDay: event.target.value })}/></Field></div>
      <Field label="人物动作"><textarea className="production-short-textarea" value={draft.action} onChange={(event) => update({ action: event.target.value })} placeholder="人物在画面中做什么"/></Field>
      <Field label="对白 / 旁白"><textarea className="production-short-textarea" value={draft.dialogue} onChange={(event) => update({ dialogue: event.target.value })} placeholder="本镜头对应的对白或旁白"/></Field>
      <Field label="摄影与运镜"><input value={draft.cameraMovement} onChange={(event) => update({ cameraMovement: event.target.value })} placeholder="如：固定中景，缓慢推近"/></Field>
      <Field label="叙事衔接"><textarea className="production-short-textarea" value={draft.continuity} onChange={(event) => update({ continuity: event.target.value })} placeholder="承接状态 → 本镜主要动作与反应 → 结束状态"/></Field>
      <fieldset className="production-shot-fieldset"><legend>引用素材 · 已选 {draft.assetIds.length}</legend>
        <label className="search-field">
          <Search size={14} />
          <input
            value={assetQuery}
            onChange={(event) => setAssetQuery(event.target.value)}
            placeholder="搜索角色、场景或道具"
          />
        </label>
        <div className="production-asset-select">
          {assets.map((asset) => (
            <label key={asset.id}>
              <input
                type="checkbox"
                checked={draft.assetIds.includes(asset.id)}
                onChange={(event) =>
                  update({ assetIds: event.target.checked ? [...draft.assetIds, asset.id] : draft.assetIds.filter((id) => id !== asset.id) })
                }
              />
              <span>{asset.name}</span>
              {!asset.adoptedRevisionId && <small>待采用图片</small>}
            </label>
          ))}
        </div>
      </fieldset>
      <details className="production-shot-evidence"><summary>参考依据 · 已关联 {draft.sourceFrameIds.length} 帧</summary>{evidence.length ? evidence.map((frame) => <label key={frame.id}><input type="checkbox" checked={draft.sourceFrameIds.includes(frame.id)} onChange={(event) => update({ sourceFrameIds: event.target.checked ? [...draft.sourceFrameIds, frame.id] : draft.sourceFrameIds.filter((id) => id !== frame.id) })}/>{frame.imagePath && <span className="production-evidence-thumb"><Media projectId={project.id} path={frame.imagePath}/></span>}<span>{project.references.find((reference) => reference.id === frame.referenceId)?.name || "影片参考"}<small>{frame.timecode.toFixed(1)} 秒 · {frame.certainty === "verified" ? "来源已核验" : frame.certainty === "inferred" ? "推断待复核" : "待核验"}</small></span></label>) : <p className="muted">在“项目风格”中添加影片参考并提取参考帧。</p>}</details>
      </details>
      <label className="production-review-check"><input type="checkbox" checked={draft.reviewState === "reviewed"} onChange={(event) => update({ reviewState: event.target.checked ? "reviewed" : "pending" })}/>已复核镜头内容与引用素材</label>
      {dirty && shot.videoPath && <p className="production-note production-note-warning">保存后可能使已有视频过期，需重新确认视频与剪辑。</p>}
      </>}
      </div>
      <div className="production-shot-editor-footer">
        <span role="status">{busy === "shots.refine" ? "正在根据剧本补全当前镜头…" : dirty ? "有未保存修改" : shot.reviewState === "reviewed" ? "已复核" : "待核对"}</span>
        {editing ? <div className="button-row">
        <Button disabled={!!busy} onClick={() => { setDraft(shotDraft(shot)); finishEditing(); }}>取消</Button>
        <Button
          primary
          disabled={!!busy || !dirty || invalidDuration || !draft.prompt.trim()}
          onClick={async () => {
            const result = await act("shots.update", {
              projectId: project.id,
              shotId: shot.id,
              patch: draft,
            });
            if (applyProject(result)) finishEditing();
          }}
        >
          <Check size={14} />
          保存镜头
        </Button>
        </div> : <Button primary disabled={!!busy || shot.reviewState === "reviewed"} onClick={async () => { applyProject(await act("shots.update", { projectId: project.id, shotId: shot.id, patch: { reviewState: "reviewed" } })); }}><Check size={14}/>{shot.reviewState === "reviewed" ? "已复核" : "确认此镜头"}</Button>}
      </div>
    </section>
  );
}
