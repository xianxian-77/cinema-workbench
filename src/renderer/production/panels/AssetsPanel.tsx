import {EditButton} from '../../app/EditButton';
import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import {useImageDrop} from '../../app/useImageDrop';
import {imageServiceConfigured} from '../../../shared/image-settings';
import { useEffect, useRef, useState } from "react";
import {
  Check,
  CircleAlert,
  Image as ImageIcon,
  MessageSquare,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import type {
  AssetRevision,
  ProductionAsset,
  ProductionBatch,
} from "../../../shared/production-types";
import {
  Button,
  Field,
  Media,
  kinds,
  stamp,
  useDirty,
  call,
  text,
  type ProductionFocus,
} from "../shared";
import { AutoTextArea } from "./ScriptPanel";
import { BatchSummary } from "./TaskPanel";
import { batchProgress, blocksGeneration, needsTaskResolution } from "../task-state";
import {FRAME_IMAGE_TASK_CONCURRENCY} from '../../../shared/frame-production';
import { imageSpecification } from "../../../shared/image-settings";
import { projectAspectRatio } from "../../../shared/project-format";
import { assetReady } from "../project-status";
import { assetSwitchMessage, dirtyScope, shouldPreserveEditingEntry } from "../selection-guard";
import { paginateItems } from "../../../shared/task-center-state";
import { ASSET_REVISIONS_PER_PAGE, assetRevisionPage, sortedAssetRevisions } from "../asset-revisions";
import { type AssetShotUsage } from "../project-episodes";

const purposes: Partial<Record<NonNullable<ProductionAsset['purpose']>, string>> = {identity: "身份母图", look: "妆造", environment: "空间", prop: "实体道具", color: "色板", effect: "效果", atmosphere: "氛围图"};

function revealSelectedAsset(list: HTMLDivElement | null) {
  const item = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
  if (!list || !item) return;
  const listBox = list.getBoundingClientRect();
  const itemBox = item.getBoundingClientRect();
  if (itemBox.top < listBox.top) list.scrollTop -= listBox.top - itemBox.top;
  else if (itemBox.bottom > listBox.bottom) list.scrollTop += itemBox.bottom - listBox.bottom;
}

export function AssetsPanel() {
  const {act, busy} = useProductionActions(), {project, settings, tasks, batches} = useProductionData(), {hasUnsaved, hasUnsavedScope} = useProductionEditing(), {goToStage, focus} = useProductionNavigation();
  const [filter, setFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(project.assets[0]?.id || "");
  const [assetFocus, setAssetFocus] = useState<ProductionFocus | null>(null);
  const [navigationRequest, setNavigationRequest] = useState(0);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const [concurrency, setConcurrency] = useState(2);
  const [lastBatch, setLastBatch] = useState<ProductionBatch>();
  const scriptReady = !!project.script.trim();
  const recentBatch = batches.filter((batch) => batch.kind === "image").sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0] || (lastBatch?.projectId === project.id ? lastBatch : undefined);
  const recentProgress = recentBatch && batchProgress(recentBatch, tasks);
  const batchNeedsAttention = !!recentBatch?.rejected?.length || !!recentProgress?.failed || !!recentProgress?.unknown;
  const batchActive = recentBatch && !["completed", "cancelled"].includes(recentBatch.status);
  const filters = [
    ["all", "全部"],
    ["character", "角色"],
    ["scene", "场景"],
    ["prop", "道具"],
  ] as const;
  const countFor = (kind: (typeof filters)[number][0]) =>
    kind === "all"
      ? project.assets.length
      : project.assets.filter((asset) => asset.kind === kind).length;
  const matchesQuery = (asset: ProductionAsset, value: string) => asset.name.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase());
  const visible = project.assets.filter((asset) => (filter === "all" || asset.kind === filter) && matchesQuery(asset, query));
  const imageTasks = tasks.filter((task) => task.kind === "image");
  const blockedAssetIds = new Set(imageTasks.filter(blocksGeneration).map((task) => task.targetId));
  const unresolvedAssetIds = new Set(imageTasks.filter(needsTaskResolution).map((task) => task.targetId));
  const latestTasks = new Map(imageTasks.slice().sort((first, second) => first.updatedAt.localeCompare(second.updatedAt)).map((task) => [task.targetId, task]));
  const assetStatuses = new Map(project.assets.map((asset) => {
    const status = unresolvedAssetIds.has(asset.id) ? "attention"
      : blockedAssetIds.has(asset.id) ? "active"
      : latestTasks.get(asset.id)?.status === "failed" ? "attention"
      : assetReady(project, asset) ? "ready"
      : asset.revisions.length ? "review" : "pending";
    return [asset.id, status];
  }));
  const pendingAsset = (id: string) => blockedAssetIds.has(id);
  const statusFor = (asset: ProductionAsset) => assetStatuses.get(asset.id);
  const statusFilters = [
    ["all", "全部"],
    ["pending", "待生成"],
    ["active", "生成中"],
    ["attention", "需处理"],
    ["review", "待采用"],
    ["ready", "已可用"],
  ] as const;
  const statusCount = (value: (typeof statusFilters)[number][0]) =>
    value === "all" ? visible.length : visible.filter((asset) => statusFor(asset) === value).length;
  const filteredVisible = visible.filter((asset) => statusFilter === "all" || statusFor(asset) === statusFilter);
  const editingAsset = project.assets.find((asset) => asset.id === selectedId);
  /**
   * 只在资产自身有未保存修改时保留被筛掉的编辑项。
   * 剧本页的未保存修改与资产无关，不该让资产一直占据列表首位。
   */
  const preserveEditingAsset = shouldPreserveEditingEntry({
    hasEntry: !!editingAsset,
    stillVisible: filteredVisible.some((asset) => asset.id === editingAsset?.id),
    entryDirty: hasUnsavedScope?.(dirtyScope.asset) ?? hasUnsaved(),
  });
  const navigationAssets = preserveEditingAsset && editingAsset ? [editingAsset, ...filteredVisible] : filteredVisible;
  const selected =
    navigationAssets.find((asset) => asset.id === selectedId) || navigationAssets[0];
  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
      setAssetFocus(null);
    }
  }, [selected?.id, selectedId]);
  const missing = filteredVisible.filter(
    (asset) => !asset.revisions.length && !pendingAsset(asset.id),
  );
  const batchAssets = missing.length ? missing : filteredVisible.filter((asset) => !pendingAsset(asset.id));
  const regenerating = !missing.length && batchAssets.length > 0;
  /**
   * 只有资产自身的编辑才算"当前资产有未保存修改"。
   * 用全局 hasUnsaved() 会在剧本有改动时也拦住切换资产，
   * 提示文案与实际状态不符。
   */
  const assetDirty = () => hasUnsavedScope?.(dirtyScope.asset) ?? hasUnsaved();
  const canSwitchAsset = () => !assetDirty() || window.confirm(assetSwitchMessage);
  const selectAsset = (id: string, nextFocus: ProductionFocus | null = null) => {
    setSelectedId(id);
    setAssetFocus(nextFocus);
    setNavigationRequest((request) => request + 1);
  };
  /**
   * 应用筛选。
   *
   * 筛选变化时如果当前资产被筛掉，但资产本身仍有未保存修改，
   * 保留当前选择并在列表顶部继续显示"编辑中"，
   * 而不是每输入一个字符就弹一次"放弃修改"确认。
   */
  const applyFilter = (nextFilter: string, nextStatus: string, nextQuery: string) => {
    const nextVisible = project.assets.filter((asset) => (nextFilter === "all" || asset.kind === nextFilter) && (nextStatus === "all" || statusFor(asset) === nextStatus) && matchesQuery(asset, nextQuery));
    const nextSelected = nextVisible.find((asset) => asset.id === selected?.id) || nextVisible[0];
    const selectionChanges = nextSelected?.id !== selected?.id;
    if (selectionChanges && !canSwitchAsset()) return;
    setFilter(nextFilter);
    setStatusFilter(nextStatus);
    setQuery(nextQuery);
    setSelectedId(nextSelected?.id || "");
    if (selectionChanges) setAssetFocus(null);
  };
  const focusAsset = focus?.kind === "asset" ? project.assets.find((asset) => asset.id === focus.id) : undefined;
  useEffect(() => {
    const workbench = workbenchRef.current;
    if (!workbench) return;
    let frame = 0;
    let previousHeight = -1;
    let revealAfterResize = false;
    const measure = () => {
      frame = 0;
      const height = Math.max(0, Math.floor(Math.min(window.innerHeight - 16, workbench.getBoundingClientRect().bottom) - 16));
      if (height !== previousHeight) {
        previousHeight = height;
        workbench.style.setProperty("--asset-navigation-height", `${height}px`);
      }
      if (revealAfterResize) {
        revealAfterResize = false;
        revealSelectedAsset(listRef.current);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.target === listRef.current)) revealAfterResize = true;
      schedule();
    });
    observer.observe(workbench);
    if (listRef.current) observer.observe(listRef.current);
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule, { passive: true });
    schedule();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [project.id, !!project.assets.length]);
  useEffect(() => {
    if (focus?.kind !== "asset" || !focusAsset) return;
    if (selected?.id !== focus.id && !canSwitchAsset()) return;
    setFilter("all");
    setStatusFilter("all");
    setQuery("");
    selectAsset(focus.id, focus);
  }, [focus, focusAsset?.id]);
  useEffect(() => {
    revealSelectedAsset(listRef.current);
    if (!navigationRequest || !detailRef.current) return;
    const detail = detailRef.current;
    let scrollParent = detail.parentElement;
    while (scrollParent && scrollParent !== document.documentElement && !/(auto|scroll)/.test(getComputedStyle(scrollParent).overflowY)) scrollParent = scrollParent.parentElement;
    const scrollTop = scrollParent && scrollParent !== document.documentElement ? scrollParent.getBoundingClientRect().top : 0;
    const detailTop = detail.getBoundingClientRect().top;
    if (detailTop < scrollTop || detailTop > window.innerHeight * .75) {
      const movement = detailTop - scrollTop - 16;
      if (scrollParent && scrollParent !== document.documentElement) scrollParent.scrollTop += movement;
      else window.scrollBy({ top: movement, behavior: "instant" });
    }
  }, [selected?.id, navigationRequest]);
  return (
    <>
      {!project.assets.length ? (
        <div className="production-empty">
          <ImageIcon size={32} />
          <h2>暂无资产</h2>
          <Button onClick={() => goToStage(0)}>拆解剧本</Button>
        </div>
      ) : (
        <div className="production-assets-workbench" ref={workbenchRef}>
          <header className="production-asset-toolbar" aria-label="资产生成工具">
            <button
              type="button"
              className="production-asset-batch"
              disabled={
                !!busy ||
                !scriptReady ||
                !imageServiceConfigured(settings.image) ||
                hasUnsaved() ||
                !batchAssets.length
              }
              onClick={async () => {
                if (
                  !window.confirm(
                    `${regenerating ? `为 ${batchAssets.length} 个已有素材重新生成新版本` : `为 ${batchAssets.length} 个素材创建生成批次`}，${imageSpecification(settings.image, projectAspectRatio(project))}，并发 ${concurrency}。旧版本会保留；服务未提供费用与耗时估算，将按实际调用计费。是否开始？`,
                  )
                )
                  return;
                const result = await act("tasks.batch", { projectId: project.id, kind: "image", targetIds: batchAssets.map((asset) => asset.id), concurrency });
                if (result) setLastBatch(result);
              }}
            >
              <Sparkles size={14} />
              {busy === "tasks.batch" ? "正在提交…" : regenerating ? `重新生成（${batchAssets.length}）` : `批量生成（${batchAssets.length}）`}
            </button>
            <div className="production-asset-settings">
              <details className="production-generation-options">
                <summary>生成设置</summary>
                <p className="production-asset-setting-value">{imageSpecification(settings.image, projectAspectRatio(project))}</p>
                <Field label="同时生成">
                  <select value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value))}>
                    {Array.from({length:FRAME_IMAGE_TASK_CONCURRENCY},(_,index)=>index+1).map((value) => <option key={value} value={value}>{value} 项</option>)}
                  </select>
                </Field>
                <p className="production-asset-setting-value">模型与画幅沿用项目及服务设置。</p>
                <details className="production-asset-setting-help"><summary>版本与费用说明</summary><p>重新生成会保留旧版本；完成后逐项比较，再采用新版。服务未提供估算，按实际调用计费。</p></details>
              </details>
              <details className="production-generation-options">
                <summary>方法与风格{!project.skillId && project.styleGoal && <span className="production-asset-setting-hint">仅风格目标</span>}</summary>
                <p className="production-asset-setting-value">资产方法：{project.assetMethodSnapshot ? project.assetMethodSnapshot.name : "影视资产一致性 · 自动应用"}</p>
                <p className="production-asset-setting-value">项目风格：{project.skillId ? `已加载并冻结 · ${project.skillVersion || "当前版本"}` : project.styleGoal ? `仅风格目标，尚未加载 Skill · ${project.styleGoal}` : "沿用剧本与项目设定"}</p>
                {!project.skillId && project.styleGoal && <p className="production-asset-setting-value">参考作品只影响画风，不会提供角色身份。</p>}
                {project.assetMethodSnapshot && <details className="production-asset-setting-help"><summary>方法版本</summary><p>{project.assetMethodSnapshot.version} · {project.assetMethodSnapshot.hash}</p></details>}
              </details>
              {recentBatch && <details className="production-generation-options" open={!!batchActive || batchNeedsAttention}><summary>最近批次{batchNeedsAttention ? " · 需处理" : batchActive ? " · 生成中" : " · 已结束"}</summary><BatchSummary batch={recentBatch} compact /></details>}
            </div>
            {!scriptReady && <div className="production-note-warning">请先填写或导入剧本正文。<Button onClick={() => goToStage(0)}>前往剧本</Button></div>}
          </header>
          <aside className="production-asset-index" aria-label="资产导航">
            <h3 className="production-asset-library-title">资产库</h3>
            <label className="search-field"><Search size={15} /><input aria-label="搜索资产名称" placeholder="搜索资产名称" value={query} onChange={(event) => applyFilter(filter, statusFilter, event.target.value)} /></label>
            <div className="production-asset-filter">
              {filters.map(([value, label]) => (
                <button
                  className={filter === value ? "active" : ""}
                  aria-pressed={filter === value}
                  key={value}
                  onClick={() => {
                    if (filter !== value) applyFilter(value, "all", query);
                  }}
                >
                  <span>{label}</span>
                  <small>{countFor(value)}</small>
                </button>
              ))}
            </div>
            <select className="production-asset-status-select" aria-label="按资产状态筛选" value={statusFilter} onChange={(event) => {
              applyFilter(filter, event.target.value, query);
            }}>
              {statusFilters.map(([value, label]) => <option key={value} value={value}>{label} · {statusCount(value)}</option>)}
            </select>
            {preserveEditingAsset && <p className="production-note" role="status">编辑中</p>}
            <div className="production-asset-list" aria-label="资产列表" ref={listRef}>
              {navigationAssets.map((asset) => {
                const draft = project.automationPolicy?.mode === "draft-auto" ? asset.revisions.find((item) => item.id === asset.draftRevisionId) : undefined;
                const revision = draft || asset.revisions.find(
                  (item) => item.id === asset.adoptedRevisionId,
                ) || asset.revisions.at(-1);
                return (
                  <button
                    type="button"
                    key={asset.id}
                    id={`production-asset-${asset.id}`}
                    className={selected?.id === asset.id ? "active" : ""}
                    aria-pressed={selected?.id === asset.id}
                    onClick={() => {
                      if (selected?.id !== asset.id && !canSwitchAsset()) return;
                      selectAsset(asset.id);
                    }}
                  >
                    <div className="production-asset-list-thumb">
                      {revision ? (
                        <Media
                          projectId={project.id}
                          path={revision.imagePath}
                        />
                      ) : (
                        <ImageIcon size={15} />
                      )}
                    </div>
                    <span className="production-asset-list-copy">
                      <strong title={asset.name}>{asset.name}</strong>
                      <small data-status={statusFor(asset)}>{statusFor(asset) === "attention" ? "需处理 · 查看任务队列"
                        : statusFor(asset) === "active" ? "正在生成"
                        : draft ? "草稿待验收"
                        : asset.adoptedRevisionId ? `已采用 v${revision?.number || 1}`
                        : asset.revisions.length ? `${asset.revisions.length} 个待选版本` : "等待生成"}</small>
                    </span>
                  </button>
                );
              })}
              {!navigationAssets.length && <div className="production-asset-filter-empty">{query.trim() ? "没有找到匹配的资产" : "当前筛选下没有资产"}</div>}
            </div>

          </aside>
          <section className="production-asset-detail" ref={detailRef}>
            {selected ? (
              <AssetCard key={selected.id} asset={selected} focus={assetFocus} />
            ) : (
              <div className="production-empty"><h2>{query.trim() ? "没有找到匹配的资产" : "当前筛选下没有资产"}</h2><Button onClick={() => applyFilter("all", "all", "")}>清除筛选</Button></div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
function AssetCard({ asset, focus }: { asset: ProductionAsset; focus: ProductionFocus | null }) {
  const {act, busy} = useProductionActions(), {project, projectEpisodes, settings, tasks} = useProductionData(), {goToTarget, openAssistant} = useProductionNavigation();
  const focusedRevisionId = focus?.kind === "asset" && focus.id === asset.id && asset.revisions.some((revision) => revision.id === focus.revisionId) ? focus.revisionId : undefined;
  const orderedRevisions = sortedAssetRevisions(asset.revisions);
  const [revisionPage, setRevisionPage] = useState(() => assetRevisionPage(asset.revisions, focusedRevisionId));
  const revisionPagination = paginateItems(orderedRevisions, revisionPage, ASSET_REVISIONS_PER_PAGE);
  const versionSectionRef = useRef<HTMLElement>(null);
  const [previewRevisionId, setPreviewRevisionId] = useState(focusedRevisionId || "");
  const [prompt, setPrompt] = useState(asset.prompt);
  const [description, setDescription] = useState(asset.description);
  const [originalPrompt, setOriginalPrompt] = useState(asset.prompt);
  const [originalDescription, setOriginalDescription] = useState(asset.description);
  const [change, setChange] = useState("");
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [promptEditing, setPromptEditing] = useState(false);
  const [base, setBase] = useState(
    focusedRevisionId || asset.adoptedRevisionId || asset.revisions.at(-1)?.id || "",
  );
  useEffect(() => {
    if (!focusedRevisionId) return;
    setPreviewRevisionId(focusedRevisionId);
    setRevisionPage(assetRevisionPage(asset.revisions, focusedRevisionId));
  }, [focus, focusedRevisionId]);
  useEffect(() => {
    setRevisionPage((current) => paginateItems(orderedRevisions, current, ASSET_REVISIONS_PER_PAGE).page);
  }, [asset.revisions.length]);
  useEffect(() => {
    if (asset.prompt !== originalPrompt && (prompt === originalPrompt || prompt === asset.prompt)) {
      setPrompt(asset.prompt);
      setOriginalPrompt(asset.prompt);
    }
    if (asset.description !== originalDescription && (description === originalDescription || description === asset.description)) {
      setDescription(asset.description);
      setOriginalDescription(asset.description);
    }
  }, [asset.prompt, asset.description, prompt, description, originalPrompt, originalDescription]);
  const promptConflict = asset.prompt !== originalPrompt && prompt !== asset.prompt;
  const descriptionConflict = asset.description !== originalDescription && description !== asset.description;
  const editorDirty = prompt !== originalPrompt || description !== originalDescription;
  const dirty = editorDirty || !!change;
  useDirty(`${dirtyScope.asset}${asset.id}`, dirty);
  const adopted = asset.revisions.find(
    (revision) => revision.id === asset.adoptedRevisionId,
  );
  const source = base ? asset.revisions.find((revision) => revision.id === base) : adopted;
  const missingBase = !!base && !source;
  const latest = orderedRevisions[0];
  const preview = asset.revisions.find((revision) => revision.id === previewRevisionId) || adopted || latest;
  const changeRevisionPage = (page: number) => {
    setRevisionPage(page);
    versionSectionRef.current?.scrollIntoView({ block: "start" });
  };
  const active = tasks.some(
    (task) => task.kind === "image" && task.targetId === asset.id && blocksGeneration(task),
  );
  const unresolved = tasks.some((task) => task.kind === "image" && task.targetId === asset.id && needsTaskResolution(task));
  const latestTask = tasks.filter((task) => task.kind === "image" && task.targetId === asset.id).sort((first, second) => second.updatedAt.localeCompare(first.updatedAt))[0];
  const parent = project.assets.find((item) => item.id === asset.parentAssetId);
  const parentReady = !asset.parentAssetId || !!(parent?.revisions.find((item) => item.id === parent.adoptedRevisionId) || parent?.revisions.at(-1));
  const canGenerate = !!project.script.trim() && parentReady;
  const relatedEpisodes = projectEpisodes || [project];
  const localUsage = project.shots.filter((shot) => shot.assetIds.includes(asset.id)).sort((first, second) => first.order - second.order).map((shot) => ({projectId: project.id, episodeNumber: project.episodeNumber || 1, episodeTitle: project.episodeTitle, shotId: shot.id, order: shot.order, title: shot.title}));
  const [remoteUsage, setRemoteUsage] = useState<AssetShotUsage[] | null>(null);
  const [usageError, setUsageError] = useState("");
  const usageVersion = relatedEpisodes.map((episode) => `${episode.id}:${episode.updatedAt}`).join(";");
  useEffect(() => {
    let current = true;
    setRemoteUsage(null);
    setUsageError("");
    if (relatedEpisodes.length > 1) void call("episodes.assetUsage", {projectId: project.id, assetId: asset.id}).then((usages) => {if (current) setRemoteUsage(usages);}).catch((error) => {if (current) setUsageError(text(error));});
      return () => {current = false;};
  }, [project.id, asset.id, usageVersion]);
  const [dropError,setDropError]=useState('');
  const drop=useImageDrop({disabled:!!busy,onError:setDropError,onFiles:async files=>{if(files.length!==1)throw Error('每次导入一张图片');const result=await act('assets.upload',{projectId:project.id,assetId:asset.id,path:files[0].path});if(!result)throw Error('图片未能加入，请重试');setDropError('');}});
  const usedShots = remoteUsage || localUsage;
  const evidenceCount = asset.sourceFrameIds?.filter((id) => project.referenceFrames?.some((frame) => frame.id === id && frame.status === "ready")).length || 0;
  const promptSegments = prompt
    .match(/[^；。]+[；。]?/g)
    ?.map((line) => line.trim())
    .filter(Boolean) || [prompt];
  const visiblePrompt = promptExpanded
    ? promptSegments
    : promptSegments.slice(0, 1);
  return (
    <article {...drop} className="production-card production-asset">{dropError&&<p role="alert">{dropError}</p>}
      <div className="production-card-heading">
        <div>
          <span className="production-asset-kind">{kinds[asset.kind]}{asset.purpose && ` / ${purposes[asset.purpose]}`}</span>
          <h2>{asset.name}</h2>
          {parent && <small>母图：{parent.name} · {parentReady ? parent.adoptedRevisionId ? "采用版本" : "候选版本" : "待生成"}</small>}
        </div>
        {openAssistant && <button type="button" className="button secondary" onClick={() => openAssistant({kind: "asset", id: asset.id, revisionId: preview?.id, label: `${asset.name}${preview ? ` · v${preview.number}` : ""}`})}><MessageSquare size={14} />带此资产提问</button>}
      </div>
      <div className="production-asset-continuity" aria-label="资产连续性信息">
        <span><b>{asset.revisions.length}</b> 个版本</span>
        <details className="production-asset-shot-usage"><summary><b>{usedShots.length}</b> 个镜头引用</summary><div>{usedShots.length ? usedShots.map((usage) => <button key={`${usage.projectId}:${usage.shotId}`} type="button" onClick={() => goToTarget?.(2, {kind: "shot", id: usage.shotId, ...(usage.projectId !== project.id ? {projectId: usage.projectId} : {})}, {kind: "asset", id: asset.id})} disabled={!goToTarget}>{relatedEpisodes.length > 1 ? `${usage.projectId===project.id?project.title:"关联项目"} · ` : ""}镜头 {usage.order} · {usage.title}</button>) : <p>尚未被镜头引用</p>}{usageError && <p role="alert">引用同步失败，暂显示当前工作区记录：{usageError}</p>}</div></details>
        {evidenceCount > 0 && <span><b>{evidenceCount}</b> 帧已核验</span>}
      </div>
      <div className="production-asset-body">
        <div className="production-asset-visual">
          <div className="production-asset-preview">
            {preview ? (
              <Media
                projectId={project.id}
                path={preview.imagePath}
                expandable
              />
            ) : (
              <div className="production-media-empty">
                <ImageIcon size={28} />
                <span>等待生成素材图片</span>
              </div>
            )}
          </div>
          <div className="production-asset-visual-foot">
            <span>{preview ? preview.id === asset.adoptedRevisionId ? `已采用 v${preview.number}` : `v${preview.number} 待采用` : "尚未生成"}</span>
          </div>
        </div>
        <div className="production-asset-editor">
      <div className="production-material-field">
        <span>素材描述</span>
        <AutoTextArea
          value={description}
          onChange={setDescription}
          minHeight={78}
          ariaLabel={`${asset.name}的素材描述`}
        />
      </div>
      <section className="production-prompt-card">
        <header>
          <span>生成提示词</span>
          {promptEditing
            ? <button type="button" onClick={() => setPromptEditing(false)}>完成编辑</button>
            : <EditButton label="编辑提示词" onClick={() => setPromptEditing(true)}/>}
        </header>
        {promptEditing ? (
          <AutoTextArea
            value={prompt}
            onChange={setPrompt}
            className="production-prompt-editor"
            minHeight={190}
            ariaLabel={`${asset.name}的生成提示词`}
          />
        ) : (
          <div className={`production-prompt-reader ${promptExpanded ? "expanded" : ""}`}>
            {visiblePrompt.map((line, index) => (
              <p key={`${line}-${index}`}>
                <span>{line}</span>
              </p>
            ))}
          </div>
        )}
        {!promptEditing && (promptSegments.length > 1 || prompt.length > 160) && (
          <button
            type="button"
            className="production-prompt-more"
            onClick={() => setPromptExpanded((value) => !value)}
          >
            {promptExpanded
              ? "收起"
              : "查看完整提示词"}
          </button>
        )}
      </section>
      <div className="production-asset-actions">
        {descriptionConflict && <p className="production-note-warning" role="alert">资产说明已在其他位置更新，本地修改已保留。<Button onClick={() => {setDescription(asset.description); setOriginalDescription(asset.description);}}>使用最新说明</Button></p>}
        {promptConflict && <p className="production-note-warning" role="alert">资产提示词已在其他位置更新，本地修改已保留。<Button onClick={() => {setPrompt(asset.prompt); setOriginalPrompt(asset.prompt);}}>使用最新提示词</Button></p>}
        <div className="production-save-control">
          {dirty && <span className="unsaved">{editorDirty ? "修改未保存" : "修改要求待提交"}</span>}
          {editorDirty && <button
            type="button"
            disabled={!!busy || !editorDirty || promptConflict || descriptionConflict}
            className="production-save-button"
            onClick={() =>
              void act("assets.update", {
                projectId: project.id,
                assetId: asset.id,
                patch: {...(description !== originalDescription ? {description} : {}), ...(prompt !== originalPrompt ? {prompt} : {})},
                expected: {...(description !== originalDescription ? {description: originalDescription} : {}), ...(prompt !== originalPrompt ? {prompt: originalPrompt} : {})},
              })
            }
          >
            <Check size={13} />
            保存修改
          </button>}
          <button
            type="button"
            disabled={!!busy}
            className="production-save-button"
            onClick={async () => {
              const files = await window.studio.call("dialog.files", {
                kind: "images",
              });
              if (files[0])
                void act("assets.upload", {
                  projectId: project.id,
                  assetId: asset.id,
                  path: files[0],
                });
            }}
          >
            <Upload size={13} />
            {asset.kind === "character" ? "上传角色图" : "上传参考图"}
          </button>
        </div>
        <button
          type="button"
          className="production-generate-button"
          disabled={
            !!busy ||
            active ||
            !canGenerate ||
            !imageServiceConfigured(settings.image) ||
            prompt !== asset.prompt ||
            description !== asset.description
          }
          onClick={() =>
            void act("assets.generate", {
              projectId: project.id,
              assetId: asset.id,
            })
          }
        >
          <Sparkles size={15} />
          {unresolved ? "先在队列核对原任务" : active ? "正在生成…" : "生成素材图"}
        </button>
      </div>
      {!imageServiceConfigured(settings.image) && (
        <div className="production-api-notice">
          <CircleAlert size={14} />
          <span>
            图片服务未配置
            <small>请前往“设置 → 影视创作服务”配置图片 API 或即梦 CLI。</small>
          </span>
        </div>
      )}
      {(unresolved || (!active && latestTask?.status === "failed")) && <p className="production-note-warning" role="alert">{unresolved ? "原任务结果待核对，已暂停重复生成。" : latestTask?.error || "上次生成失败。"} <a href="#production-task-queue">查看任务队列</a></p>}
      {!parentReady && <p className="production-note-warning">先生成「{parent?.name || "关联母图"}」，本资产将引用其图片派生。</p>}
      {asset.revisions.length > 0 && (
        <>
          <details className="production-asset-variation">
            <summary>基于原图修改</summary>
          <Field label="修改依据版本">
            <select
              value={base}
              onChange={(event) => setBase(event.target.value)}
            >
              <option value="">已采用版本</option>
              {missingBase && <option value={base} disabled>原依据版本已移除，请重新选择</option>}
              {orderedRevisions.map((revision) => (
                <option value={revision.id} key={revision.id}>
                  版本 {revision.number}
                  {revision.id === asset.adoptedRevisionId ? " · 已采用" : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="修改要求">
            <textarea
              value={change}
              onChange={(event) => setChange(event.target.value)}
              placeholder="例如：外套改为灰色，保持脸型、发型和构图。"
            />
          </Field>
          <Button
            disabled={
              !!busy ||
              active ||
              !canGenerate ||
              prompt !== asset.prompt ||
              description !== asset.description ||
              !imageServiceConfigured(settings.image) ||
              !change.trim() ||
              !source
            }
            onClick={async () => {
              const result = await act("assets.generate", {
                projectId: project.id,
                assetId: asset.id,
                changeRequest: change,
                revisionId: source?.id,
              });
              if (result) setChange("");
            }}
          >
            生成新版
          </Button>
          </details>
        </>
      )}
        </div>
      </div>
      {asset.revisions.length > 0 && <section className="production-asset-version-section" aria-label="资产版本对比" ref={versionSectionRef}>
        <header><h3>版本</h3><span>{asset.revisions.length} 个版本 · 最新在前</span><div className="production-asset-version-locations">
          {preview && <button type="button" onClick={() => changeRevisionPage(assetRevisionPage(asset.revisions, preview.id))}>定位预览 v{preview.number}</button>}
          {adopted && adopted.id !== preview?.id && <button type="button" onClick={() => changeRevisionPage(assetRevisionPage(asset.revisions, adopted.id))}>定位已采用 v{adopted.number}</button>}
        </div></header>
        <RevisionPagination page={revisionPagination.page} pageCount={revisionPagination.pageCount} onChange={changeRevisionPage} />
        <div className="production-revisions">
          {revisionPagination.items.map((revision) => <Revision key={revision.id} revision={revision} asset={asset} previewing={preview?.id === revision.id} focused={focusedRevisionId === revision.id} onPreview={() => setPreviewRevisionId(revision.id)} />)}
        </div>
        <RevisionPagination page={revisionPagination.page} pageCount={revisionPagination.pageCount} onChange={changeRevisionPage} bottom />
      </section>}
    </article>
  );
}
function RevisionPagination({ page, pageCount, onChange, bottom = false }: { page: number; pageCount: number; onChange: (page: number) => void; bottom?: boolean }) {
  if (pageCount <= 1) return null;
  return <nav className="production-asset-version-pagination" aria-label={`资产版本分页${bottom ? "底部" : ""}`}>
    <Button disabled={page === 1} onClick={() => onChange(page - 1)}>上一页</Button>
    <span aria-live="polite">第 {page} / {pageCount} 页</span>
    <Button disabled={page === pageCount} onClick={() => onChange(page + 1)}>下一页</Button>
  </nav>;
}
function Revision({
  revision,
  asset,
  previewing,
  focused,
  onPreview,
}: {
  revision: AssetRevision;
  asset: ProductionAsset;
  previewing: boolean;
  focused: boolean;
  onPreview: () => void;
}) {
  const {act, busy} = useProductionActions(), {project} = useProductionData(), {openAssistant} = useProductionNavigation();
  return (
    <article className={`production-revision ${revision.id === asset.adoptedRevisionId ? "adopted" : ""} ${previewing ? "is-previewing" : ""} ${focused ? "is-focused" : ""}`}>
      <header><strong>版本 {revision.number}</strong><span>{revision.id === asset.adoptedRevisionId ? "已采用" : stamp(revision.createdAt)}</span>{openAssistant && <button type="button" className="icon-button" aria-label={`带${asset.name}版本 ${revision.number}提问`} title="带此版本提问" onClick={() => openAssistant({kind: "asset", id: asset.id, revisionId: revision.id, label: `${asset.name} · v${revision.number}`})}><MessageSquare size={14} /></button>}</header>
      <div className="production-revision-preview"><Media projectId={project.id} path={revision.imagePath} expandable /></div>
      <div className="production-revision-controls">
      <details><summary>版本说明</summary><p>{revision.changeRequest || "首次生成"}</p></details>
      <div className="production-revision-actions">
      <button type="button" className="button secondary" aria-pressed={previewing} onClick={onPreview}>{previewing ? "正在预览" : "预览此版本"}</button>
      <Button
        primary
        disabled={!!busy || revision.id === asset.adoptedRevisionId}
        onClick={() =>
          void act("assets.adopt", {
            projectId: project.id,
            assetId: asset.id,
            revisionId: revision.id,
            useSelectedVersion: true,
          })
        }
      >
        {revision.id === asset.adoptedRevisionId ? "当前采用" : "采用此版本"}
      </Button>
      </div>
      </div>
    </article>
  );
}
