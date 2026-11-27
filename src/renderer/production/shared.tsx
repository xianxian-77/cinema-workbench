export {call} from '../app/production-client';
import type {ProductionActionInvoker} from '../app/production-client';
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Clapperboard,
  LoaderCircle,
  Maximize2,
  Scissors,
  Users,
  Video,
} from "lucide-react";
import { MediaUrlResource } from "./media-url-resource";
import {useNearViewport} from '../app/use-near-viewport';
import { ImageViewer } from "./ImageViewer";
import type {
  ProductionProject,
  ProductionSettings,
  ProductionTask,
  ProductionBatch,
  ProductionProjectSummary,
} from "../../shared/production-types";
import type { AssistantChatReference } from "../../shared/assistant-conversations";

type Payload = Record<string, unknown>;
export type ProductionFocus = { kind: "asset" | "shot" | "task" | "frame-prompt" | "script" | "breakdown"; id: string; taskId?: string; revisionId?: string; programId?: string; projectId?: string };
export type Action = ProductionActionInvoker;
type ProductionContextValue = {
  act: Action;
  /** Check a narrowly scoped operation so one asset can submit while another is planning. */
  isActing?: (action: string, payload?: Payload) => boolean;
  activeAction?: (payload?: Payload) => string;
  actionError?: (action: string, payload?: Payload) => string;
  busy: string;
  dirty: (key: string, value: boolean) => void;
  /**
   * 未保存登记的版本号。
   * 面板把它作为 useDirty 的依赖，宿主在"确认离开"并清空集合后递增，
   * 让仍然挂载的面板重新登记自己的未保存状态。
   * 否则留在页面里的面板（例如概览下的剧本编辑器）
   * 会因为登记被清空而丢掉"有未保存修改"的提示。
   */
  dirtyEpoch?: number;
  project: ProductionProject;
  projectEpisodes?: ProductionProjectSummary[];
  tasks: ProductionTask[];
  batches: ProductionBatch[];
  settings: ProductionSettings;
  hasUnsaved: () => boolean;
  goToStage: (index: number) => void;
  goToTarget?: (index: number, target: ProductionFocus, returnTo?: ProductionFocus) => void;
  openAssistant?: (reference?: AssistantChatReference) => void;
  openReference?: () => void;
  /**
   * 判断某个范围内的未保存状态。
   * scope 是登记键的前缀（例如 "素材-"、"镜头-"）。
   * 用于让各面板只对自己的未保存修改负责，
   * 避免"在资产页有改动"却弹"当前镜头有未保存修改"这类误导性确认。
   */
  hasUnsavedScope?: (scope: string) => boolean;
  assistantOpen?: boolean;
  focus?: ProductionFocus | null;
  selectedShotId?: string;
  selectShot?: (id: string) => void;
  scriptVersion: { text: string; at: number } | null;
  loadScriptVersion: (text: string) => void;
};
/**
 * 旧版单 Context 入口，仅供尚未迁移的测试夹具使用。
 *
 * 生产代码只渲染 ProductionProviders 的四个细粒度 Provider，
 * 所以这条回退在生产环境永远拿不到值。以前用 `null!` 掩盖了这一点，
 * 让"漏包 Provider"在运行期变成解构 null 抛错、整棵 React 树被卸载（白屏）。
 * 现在默认值是 null，hook 会退到下面那份可用的兜底对象，
 * 漏包 Provider 只降级为"功能缺失"，不会再让整个工作区崩溃。
 */
export const Context = createContext<ProductionContextValue | null>(null);
type ProductionActions = Pick<ProductionContextValue, 'act' | 'busy' | 'isActing' | 'activeAction' | 'actionError'>;
type ProductionData = Pick<ProductionContextValue, 'project' | 'projectEpisodes' | 'tasks' | 'batches' | 'settings'>;
type ProductionEditing = Pick<ProductionContextValue, 'dirty' | 'dirtyEpoch' | 'hasUnsaved' | 'hasUnsavedScope'>;
type ProductionNavigation = Omit<ProductionContextValue, keyof ProductionActions | keyof ProductionData | keyof ProductionEditing>;
const ActionsContext = createContext<ProductionActions | null>(null);
const DataContext = createContext<ProductionData | null>(null);
const EditingContext = createContext<ProductionEditing | null>(null);
const NavigationContext = createContext<ProductionNavigation | null>(null);
/**
 * 缺少 Provider 时的兜底值。
 *
 * 组件在 ProductionProviders 之外渲染（新增面板、Portal 出口、提前挂载的弹窗）时，
 * 这些 hook 必须返回可安全解构的对象，而不是 null。
 * 兜底对象是模块级常量，引用稳定，不会引起额外重渲染。
 */
const fallbackProject = {
  id: '',
  title: '',
  brief: '',
  styleGoal: '',
  script: '',
  scriptRevisions: [],
  references: [],
  assets: [],
  shots: [],
  timeline: [],
  musicVolume: 1,
  createdAt: '',
  updatedAt: '',
} as unknown as ProductionProject;
const fallbackSettings: ProductionSettings = {
  image: {baseUrl: '', model: '', hasKey: false, quality: 'auto', size: 'auto'},
  video: {cliPath: '', model: '', resolution: '480p', ratio: '16:9'},
  wechat: {enabled: false, baseUrl: '', connected: false},
  movieSearchUrl: '',
};
const fallbackActions: ProductionActions = {
  act: (async () => undefined) as unknown as Action,
  busy: '',
  isActing: () => false,
  activeAction: () => '',
  actionError: () => '',
};
const fallbackData: ProductionData = {
  project: fallbackProject,
  tasks: [],
  batches: [],
  settings: fallbackSettings,
};
const fallbackEditing: ProductionEditing = {
  dirty: () => {},
  dirtyEpoch: 0,
  hasUnsaved: () => false,
  hasUnsavedScope: () => false,
};
const fallbackNavigation: ProductionNavigation = {
  goToStage: () => {},
  scriptVersion: null,
  loadScriptVersion: () => {},
};
export function useProductionActions(): ProductionActions {const focused = useContext(ActionsContext), legacy = useContext(Context); return focused ?? legacyActions(legacy);}
export function useProductionData(): ProductionData {const focused = useContext(DataContext), legacy = useContext(Context); return focused ?? legacyData(legacy);}
export function useProductionEditing(): ProductionEditing {const focused = useContext(EditingContext), legacy = useContext(Context); return focused ?? legacyEditing(legacy);}
export function useProductionNavigation(): ProductionNavigation {const focused = useContext(NavigationContext), legacy = useContext(Context); return focused ?? legacyNavigation(legacy);}
/**
 * 旧版 Context 只带部分字段，按细粒度 Provider 的形状裁剪出可安全解构的子集。
 * 缺少的字段用兜底值补齐，调用方永远拿不到 undefined 或 null。
 */
function legacyActions(legacy: ProductionContextValue | null): ProductionActions {
  if (!legacy) return fallbackActions;
  return {
    act: legacy.act ?? fallbackActions.act,
    busy: legacy.busy ?? fallbackActions.busy,
    isActing: legacy.isActing ?? fallbackActions.isActing,
    activeAction: legacy.activeAction ?? fallbackActions.activeAction,
    actionError: legacy.actionError ?? fallbackActions.actionError,
  };
}
function legacyData(legacy: ProductionContextValue | null): ProductionData {
  if (!legacy) return fallbackData;
  return {
    project: legacy.project ?? fallbackData.project,
    projectEpisodes: legacy.projectEpisodes,
    tasks: legacy.tasks ?? fallbackData.tasks,
    batches: legacy.batches ?? fallbackData.batches,
    settings: legacy.settings ?? fallbackData.settings,
  };
}
function legacyEditing(legacy: ProductionContextValue | null): ProductionEditing {
  if (!legacy) return fallbackEditing;
  return {
    dirty: legacy.dirty ?? fallbackEditing.dirty,
    dirtyEpoch: legacy.dirtyEpoch ?? fallbackEditing.dirtyEpoch,
    hasUnsaved: legacy.hasUnsaved ?? fallbackEditing.hasUnsaved,
    hasUnsavedScope: legacy.hasUnsavedScope ?? fallbackEditing.hasUnsavedScope,
  };
}
function legacyNavigation(legacy: ProductionContextValue | null): ProductionNavigation {
  if (!legacy) return fallbackNavigation;
  return {...fallbackNavigation, ...legacy};
}
export function ProductionProviders({actions, data, editing, navigation, children}: {actions: ProductionActions; data: ProductionData; editing: ProductionEditing; navigation: ProductionNavigation; children: React.ReactNode}) {
  return <ActionsContext.Provider value={actions}><DataContext.Provider value={data}><EditingContext.Provider value={editing}><NavigationContext.Provider value={navigation}>{children}</NavigationContext.Provider></EditingContext.Provider></DataContext.Provider></ActionsContext.Provider>;
}
export function ProductionNavigationOverride({focus, children}: {focus: ProductionFocus | null | undefined; children: React.ReactNode}) {
  const navigation = useProductionNavigation();
  return <NavigationContext.Provider value={{...navigation, focus}}>{children}</NavigationContext.Provider>;
}
export const stages = [
  {
    id: "script",
    label: "剧本",
    icon: BookOpen,
    description: "上传或手动编辑故事正文",
    confirm: "保存剧本",
  },
  {
    id: "assets",
    label: "资产",
    icon: Users,
    description: "准备角色、场景和道具素材",
    confirm: "确认资产",
  },
  {
    id: "shots",
    label: "分镜脚本",
    icon: Clapperboard,
    description: "拆解剧本，核对逐镜叙事、摄影、时长和素材",
    confirm: "确认分镜脚本",
  },
  {
    id: "video",
    label: "视频生成",
    icon: Video,
    description: "按镜头和资产生成视频",
    confirm: "确认全部视频",
  },
  {
    id: "edit",
    label: "剪辑",
    icon: Scissors,
    description: "排序、裁切、配乐并导出成片",
    confirm: "完成成片",
  },
] as const;
export const kinds = { character: "角色", scene: "场景", prop: "道具" };
export const statuses = {
  queued: "等待开始",
  running: "处理中",
  pending: "云端生成中",
  unknown: "提交结果待确认",
  failed: "需要处理",
  completed: "已完成",
  cancelled: "已停止跟踪",
};
export const pending = (task: ProductionTask) =>
  ["queued", "running", "pending"].includes(task.status);
export const text = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
export const stamp = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function useDirty(key: string, value: boolean) {
  const {dirty, dirtyEpoch} = useProductionEditing();
  useEffect(() => {
    dirty(key, value);
    return () => dirty(key, false);
    // dirtyEpoch 变化表示宿主清空过登记集合，需要重新登记当前状态。
  }, [dirty, dirtyEpoch, key, value]);
}

export function useDialogFocus<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open || !ref.current) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')).filter((item) => item.getClientRects().length > 0);
    (focusable()[0] || dialog).focus();
    const keydown = (event: KeyboardEvent) => {
      // Native modal dialogs occupy the top layer and own keyboard focus until closed.
      if(document.querySelector('dialog:modal'))return;
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).filter((item) => item.getClientRects().length > 0);
      if (dialogs[dialogs.length - 1] !== dialog) return;
      if (event.key === "Escape" && event.target instanceof Element && !!event.target.closest("select,option")) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRef.current(); }
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first) { event.preventDefault(); dialog.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.removeEventListener("keydown", keydown); if (previous?.isConnected) previous.focus(); };
  }, [open]);
  return ref;
}
export function Button({
  children,
  onClick,
  disabled = false,
  primary = false,
  className = "",
  "aria-describedby": describedBy,
  "aria-label": ariaLabel,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  className?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
}) {
  return (
    <button
      type="button"
      className={`button ${primary ? "primary" : "secondary"}${className ? ` ${className}` : ""}`}
      aria-describedby={describedBy}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="production-field">
      <span>{label}</span>
      {children}
    </label>
  );
}
const mediaUrls = new MediaUrlResource((projectId, path) => window.studio.call("production.asset", {projectId, path}));

export function Media({
  path,
  projectId,
  video = false,
  autoPlay = false,
  expandable = false,
  eager = false,
  downloadName,
}: {
   path: string;
  projectId: string;
  video?: boolean;
  autoPlay?: boolean;
  expandable?: boolean;
  eager?: boolean;
  downloadName?: string;
}) {
  const mediaKey = `${projectId}::${path}`;
  const [media, setMedia] = useState(() => ({ key: mediaKey, url: mediaUrls.peek(projectId, path) || "", error: "" }));
  // Cached thumbnails are ready on the first paint, including when reopening an editor.
  // A different media key never renders the previous asset while its effect is pending.
  const url = media.key === mediaKey ? media.url : mediaUrls.peek(projectId, path) || "";
  const error = media.key === mediaKey ? media.error : "";
  const [expanded, setExpanded] = useState(false);
  const [lazyRef,nearViewport]=useNearViewport<HTMLDivElement>(mediaKey);
  const shouldLoad = eager || nearViewport;
  const liveKey = useRef(mediaKey);
  liveKey.current = mediaKey;
  const retried = useRef('');
  const recover = async () => {
    if (liveKey.current !== mediaKey) return;
    if (retried.current === mediaKey) {
      setMedia({key: mediaKey, url: '', error: '素材预览无法读取，请重新打开后重试。'});
      return;
    }
    retried.current = mediaKey;
    setMedia({key: mediaKey, url: '', error: ''});
    try {
      const replacement = await mediaUrls.reacquire(projectId, path, url);
      if (liveKey.current === mediaKey) setMedia({key: mediaKey, url: replacement, error: ''});
    } catch (reason) {
      if (liveKey.current === mediaKey) setMedia({key: mediaKey, url: '', error: text(reason)});
    }
  };
  useEffect(() => {
    let live = true;
    setExpanded(false);
    retried.current = "";
    const key = `${projectId}::${path}`;
    /**
     * 桌面桥接尚未建立时给出明确提示，
     * 不要让未捕获的异常静默失败后一直停在"读取素材…"。
     */
    if (!window.studio) {
      setMedia({ key, url: "", error: "桌面连接尚未建立，无法读取素材。" });
      return;
    }
    const cached = mediaUrls.peek(projectId, path);
    if (cached) {
      setMedia({ key, url: cached, error: "" });
      return;
    }
    if (!shouldLoad) {
      setMedia({ key, url: "", error: "" });
      return;
    }
    mediaUrls.acquire(projectId, path)
      .then((value) => {
        if (!live) return;
        setMedia({ key, url: value, error: "" });
      })
      .catch((error) => {
        if (live) setMedia({ key, url: "", error: text(error) });
      });
    return () => {
      live = false;
    };
  }, [path, projectId, shouldLoad]);
  if (error) return <p className="production-error">{error}</p>;
  if (!url)
    return (
      <div className="production-media-empty">
        <div ref={lazyRef} className="production-media-lazy-anchor" aria-hidden="true"/>
        <LoaderCircle className="spin" size={18} />
        <span>读取素材…</span>
      </div>
    );
  return (
    <>
      {video ? (
        <video src={url} controls autoPlay={autoPlay} playsInline preload="metadata" onError={() => void recover()} />
      ) : (
        <img src={url} alt="生成素材预览" loading="lazy" onError={() => void recover()} />
      )}
      {expandable && !video && (
        <button
          type="button"
          className="production-media-expand"
          aria-label="放大预览"
          onClick={(event) => { event.stopPropagation(); setExpanded(true); }}
        >
          <Maximize2 size={14} />
        </button>
      )}
      {expanded && <ImageViewer
        key={url}
        src={url}
        onClose={() => setExpanded(false)}
        onDownload={video ? undefined : () => window.studio.call("production.download", {projectId,path,name:downloadName})}
      />}
    </>
  );
}
