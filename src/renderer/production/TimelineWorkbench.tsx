import {useProductionData, useProductionActions, useProductionNavigation} from './shared';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, ExternalLink, GripVertical, LoaderCircle, RefreshCw } from "lucide-react";
import {RemovalButton} from '../app/RemovalButton';
import type { OpenFilmEditOperation, OpenFilmInspectResult, OpenFilmProjectInfo, OpenFilmMusicMode } from "../../shared/openfilm-types";
import type {TimelineClip} from "../../shared/production-types";
import { Button, call, Field, Media, useDirty } from "./shared";
import { dirtyScope } from "./selection-guard";
import { hasReadyFrameVideo, stageReady } from "./project-status";

type Validation = { valid: boolean; issues: Array<{ clipId?: string; message: string }> };
const lengthOf = (clip: TimelineClip) => Math.max(0, clip.outSeconds - clip.inSeconds) || 0;

export function EditingPanel() {
  const {project} = useProductionData();
  return <ProjectEditingPanel key={project.id}/>;
}

function ProjectEditingPanel() {
  const {act, busy} = useProductionActions(), {project, tasks} = useProductionData(), {goToStage} = useProductionNavigation();
  const [editorMode, setEditorMode] = useState<"openfilm" | "legacy">("openfilm");
  const [openFilm, setOpenFilm] = useState<OpenFilmProjectInfo | null>(null);
  const [inspection, setInspection] = useState<OpenFilmInspectResult | null>(null);
  const [openFilmError, setOpenFilmError] = useState("");
  const [openFilmBusy, setOpenFilmBusy] = useState("");
  const [autoEditInstruction, setAutoEditInstruction] = useState("");
  const [musicMode, setMusicMode] = useState<OpenFilmMusicMode>("keep");
  const [autoEditPlan, setAutoEditPlan] = useState<{summary:string;operations:unknown[];inspection?:{available:boolean;detail:string}} | null>(null);
  const [briefStatus, setBriefStatus] = useState("");
  const autoBriefRequest = useRef("");
  const loadedBriefText = useRef("");
  const briefEditVersion = useRef(0);
  const savedClips = project.automationPolicy?.mode === "draft-auto" ? project.draftTimeline || project.timeline : project.timeline;
  const [clips, setClips] = useState(savedClips);
  const [selectedId, setSelectedId] = useState(savedClips[0]?.id || "");
  const [music, setMusic] = useState(project.musicPath || "");
  const [volume, setVolume] = useState(project.musicVolume);
  const [preset, setPreset] = useState<"landscape" | "portrait" | "square">(project.exportPreset || "landscape");
  const [validation, setValidation] = useState<Validation | null>(null);
  const [timelineAnnouncement, setTimelineAnnouncement] = useState("");
  /**
   * 时间线签名用于判断"本地是否改动"和"外部是否改动"。
   * 每次渲染都对整个片段数组做 JSON.stringify 在长片上开销明显，
   * 这里按依赖 memo 化，只在数据真正变化时重新计算。
   */
  const savedTimeline = useMemo(
    () => JSON.stringify([savedClips, project.musicPath || "", project.musicVolume, project.exportPreset || "landscape"]),
    [savedClips, project.musicPath, project.musicVolume, project.exportPreset],
  );
  const localTimeline = useMemo(
    () => JSON.stringify([clips, music, volume, preset]),
    [clips, music, volume, preset],
  );
  const previousTimeline = useRef(savedTimeline);
  const [externalChange, setExternalChange] = useState(false);
  const dirty = localTimeline !== savedTimeline;
  const loadSavedTimeline = useCallback(() => {
    setClips(savedClips); setMusic(project.musicPath || ""); setVolume(project.musicVolume); setPreset(project.exportPreset || "landscape");
    setValidation(null); setExternalChange(false);
  }, [savedClips, project.musicPath, project.musicVolume, project.exportPreset]);
  useEffect(() => {
    if (previousTimeline.current === savedTimeline) return;
    if (localTimeline === previousTimeline.current || localTimeline === savedTimeline) loadSavedTimeline();
    else setExternalChange(true);
    previousTimeline.current = savedTimeline;
  }, [savedTimeline, localTimeline, loadSavedTimeline]);

  const selected = clips.find((clip) => clip.id === selectedId) || clips[0];
  const selectedIndex = selected ? clips.indexOf(selected) : -1;
  const totalDuration = clips.reduce((sum, clip) => sum + lengthOf(clip), 0);
  const videoGatePassed = project.frame ? openFilm?.videoGatePassed === true : stageReady(project, "video") || openFilm?.videoGatePassed === true;
  const hasReadyVideo = project.frame
    ? hasReadyFrameVideo(project, tasks)
    : project.shots.some((shot) => !shot.stale && (Boolean(shot.videoPath && shot.adoptedTaskId) || (videoGatePassed && tasks.some((task) => task.id === shot.draftTaskId && task.projectId === project.id && task.targetId === shot.id && task.kind === "video" && task.status === "completed" && task.filePath))));
  const exportTask = tasks.filter((task) => task.projectId === project.id && task.kind === "export").sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0];
  const exportPath = exportTask?.filePath;
  const exportRunning = Boolean(exportTask && ["queued", "running", "pending"].includes(exportTask.status));
  const acceptOpenFilm = (result: OpenFilmProjectInfo) => setOpenFilm((current) => ({ ...result, url: result.url || current?.url }));
  const hasOpenFilmErrors = Boolean(openFilm?.issues.some((issue) => issue.severity === "error"));
  const shownAutoEditPlan = autoEditPlan || (openFilm?.editPlan ? {summary:openFilm.editPlan.summary,operations:openFilm.editPlan.operations,inspection:undefined} : null);
  const briefTooLong = [...autoEditInstruction].length > 8000;
  const briefDirty = autoEditInstruction.trim() !== (openFilm?.editBrief?.text || "").trim();
  useDirty(dirtyScope.edit, dirty || briefDirty);
  const briefNeedsRefresh = Boolean(openFilm?.editBrief?.stale && !briefDirty);
  const loadOpenFilm = async () => {
    setOpenFilmError("");
    setOpenFilmBusy("读取");
    try {
      const result = await act("edits.read", { projectId: project.id });
      if (result) { acceptOpenFilm(result); setInspection(null); }
      else if (!openFilm) setOpenFilmError("尚未建立 OpenFilm 项目，请先同步镜头序列。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  const generateEditBrief = useCallback(async (regenerate = false) => {
    const editVersion = briefEditVersion.current;
    setOpenFilmBusy("生成要求");
    setOpenFilmError("");
    setBriefStatus("");
    try {
      const result = await act("edits.brief", {projectId:project.id,...(regenerate?{regenerate:true}:{})});
      if (!result?.editBrief?.text) throw new Error("没有生成可编辑的剪辑要求，请重试");
      acceptOpenFilm(result);
      if (briefEditVersion.current === editVersion) setAutoEditInstruction(result.editBrief.text);
      loadedBriefText.current = result.editBrief.text;
      setBriefStatus(result.editBrief.editedAt ? "已读取保存的剪辑要求。" : "已根据当前剧本、框架、镜头和视频来源自动生成。可直接修改。");
      setInspection(null);
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  }, [act, project.id]);
  const saveEditBrief = async () => {
    const editVersion = briefEditVersion.current;
    const value = autoEditInstruction.trim();
    if (briefTooLong) { setOpenFilmError("剪辑要求最多 8000 字，完整输入已保留。"); return; }
    if (!value) { setOpenFilmError("剪辑要求不能为空"); return; }
    setOpenFilmBusy("保存要求");
    setOpenFilmError("");
    setBriefStatus("");
    try {
      const result = await act("edits.brief.save", {projectId:project.id,text:value});
      if (!result?.editBrief) throw new Error("剪辑要求没有保存");
      acceptOpenFilm(result);
      if (briefEditVersion.current === editVersion) setAutoEditInstruction(result.editBrief.text);
      loadedBriefText.current = result.editBrief.text;
      setBriefStatus("人工修改已保存，并绑定当前剧本和视频来源版本。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  useEffect(() => {
    let current = true;
    void call("edits.read", { projectId: project.id }).then((result) => {
      if (!current) return;
      setOpenFilm((previous) => ({ ...result, url: result.url || previous?.url }));
      setOpenFilmError("");
      setInspection(null);
    }).catch((error) => {
      if (current) setOpenFilmError(error instanceof Error ? error.message : String(error));
    });
    return () => { current = false; };
  }, [project.id, project.updatedAt]);
  useEffect(() => {
    const saved = openFilm?.editBrief?.text;
    if (!saved) return;
    const previousSaved = loadedBriefText.current;
    setAutoEditInstruction(current => current === previousSaved ? saved : current);
    loadedBriefText.current = saved;
  }, [openFilm?.editBrief?.text]);
  useEffect(() => {
    if (!openFilm?.exists || !openFilm.videoGatePassed || !openFilm.clips.length || !openFilm.briefSourceSignature) return;
    const replaceOutdatedAutomaticBrief = Boolean(openFilm.editBrief?.stale && !openFilm.editBrief.editedAt);
    if (briefDirty || hasOpenFilmErrors || (openFilm.editBrief?.text && !replaceOutdatedAutomaticBrief) || openFilmBusy) return;
    if (autoBriefRequest.current === openFilm.briefSourceSignature) return;
    autoBriefRequest.current = openFilm.briefSourceSignature;
    void generateEditBrief();
  }, [openFilm?.exists, openFilm?.videoGatePassed, openFilm?.clips.length, openFilm?.briefSourceSignature, openFilm?.editBrief?.text, openFilm?.editBrief?.stale, openFilm?.editBrief?.editedAt, briefDirty, hasOpenFilmErrors, openFilmBusy, generateEditBrief]);
  const prepareOpenFilm = async () => {
    setOpenFilmError("");
    setOpenFilmBusy("准备");
    try {
      const result = await act("edits.prepare", { projectId: project.id, importTimeline: true });
      if (result) { acceptOpenFilm(result); setInspection(null); }
      else setOpenFilmError("镜头序列准备失败，请确认至少有一个已采用的视频镜头。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  const openOpenFilm = async () => {
    setOpenFilmError("");
    setOpenFilmBusy("打开");
    try {
      const result = await act("edits.open", { projectId: project.id });
      if (result) setOpenFilm(result);
      else setOpenFilmError("OpenFilm 编辑器没有返回地址，请重试。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  const inspectOpenFilm = async () => {
    setOpenFilmError("");
    setOpenFilmBusy("检查");
    try {
      const result = await act("edits.inspect", { projectId: project.id, expectedHash: openFilm!.hash! });
      if (result) {
        setInspection(result);
        acceptOpenFilm(result);
      } else setOpenFilmError("检查没有返回结果，请重新读取后再试。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  const exportOpenFilm = async () => {
    setOpenFilmError("");
    setOpenFilmBusy("导出");
    try {
      const task = await act("edits.export", { projectId: project.id, expectedHash: openFilm?.hash, fps: 24 });
      if (task) setInspection(null);
      else setOpenFilmError("导出任务没有创建，请先检查工程和素材。");
    } catch (error) {
      setOpenFilmError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpenFilmBusy("");
    }
  };
  const syncOpenFilm = async (operation: OpenFilmEditOperation = { type: "sync-sources" }) => {
    setOpenFilmBusy("同步");
    setOpenFilmError("");
    try {
      if (!openFilm?.hash) throw new Error("请先读取当前剪辑工程");
      const result = await act("edits.save", { projectId: project.id, expectedHash: openFilm.hash, operations: [operation] });
      if (!result) { setOpenFilmError("素材未同步，请检查采用版本后重试。"); return; }
      const updated = await act("edits.read", { projectId: project.id });
      if (updated) acceptOpenFilm(updated);
      setInspection(null);
    } catch (error) { setOpenFilmError(error instanceof Error ? error.message : String(error)); }
    finally { setOpenFilmBusy(""); }
  };
  const autoEdit = async () => {
    if (!autoEditInstruction.trim()) {
      setOpenFilmError("请先生成或填写剪辑要求");
      return;
    }
    setOpenFilmBusy("初剪");
    setOpenFilmError("");
    try {
      const result = await act("edits.autoEdit", {projectId: project.id,musicMode,...(autoEditInstruction.trim()?{instruction:autoEditInstruction.trim()}:{})});
      if (result) {
        acceptOpenFilm(result);
        if (result.plan) setAutoEditPlan({...result.plan,inspection:result.inspection});
      }
      const updated = await call("edits.read", {projectId: project.id});
      setOpenFilm((previous) => ({...updated, url: updated.url || previous?.url}));
      setInspection(null);
      goToStage(5);
    } catch (error) { setOpenFilmError(error instanceof Error ? error.message : String(error)); }
    finally { setOpenFilmBusy(""); }
  };
  const update = (patch: Partial<TimelineClip>) => {
    setValidation(null);
    setClips((current) => current.map((clip) => clip.id === selected?.id ? { ...clip, ...patch } : clip));
  };
  const reorder = (from: number, to: number) => {
    if (from < 0 || to < 0 || from >= clips.length || to >= clips.length || from === to) return;
    setValidation(null);
    setTimelineAnnouncement(`已将片段 ${from + 1} 移动到第 ${to + 1} 位。`);
    setClips((current) => {
      const next = current.slice();
      const [clip] = next.splice(from, 1);
      next.splice(to, 0, clip);
      return next;
    });
  };
  const save = async () => {
    const result = await act("timelines.save", { projectId: project.id, clips, musicPath: music || undefined, musicVolume: volume, exportPreset: preset });
    if (result) { setClips(result.automationPolicy?.mode === "draft-auto" ? result.draftTimeline || result.timeline : result.timeline); setValidation(null); setExternalChange(false); }
  };
  const validate = async () => {
    const result = await act("timelines.validate", { projectId: project.id });
    if (result) setValidation(result);
  };
  const assemble = async () => {
    if (clips.length && !window.confirm("按镜头顺序重新装配时间线，替换当前剪辑？")) return;
    const result = await act("timelines.assemble", { projectId: project.id });
    if (result) { const assembled = result.automationPolicy?.mode === "draft-auto" ? result.draftTimeline || result.timeline : result.timeline; setClips(assembled); setSelectedId(assembled[0]?.id || ""); setValidation(null); setExternalChange(false); }
  };
  const clipTitle = (clip: TimelineClip) => project.shots.find((shot) => shot.id === clip.shotId)?.title || "视频片段";
  let position = 0;
  if (editorMode === "openfilm") return <section className="production-card production-editing-panel production-openfilm-panel">
    <div className="production-card-heading production-edit-toolbar">
      <div><h2>成片编辑</h2></div>
      <div className="button-row">
        <button type="button" className="button secondary" onClick={() => setEditorMode("legacy")}>旧版时间线</button>
        <Button disabled={!!openFilmBusy || !!busy} onClick={() => void loadOpenFilm()}><RefreshCw size={15}/>重新读取</Button>
      </div>
    </div>
    {!videoGatePassed && <div className="production-openfilm-notice"><AlertTriangle size={17}/><span>{project.frame ? "剪辑时间线需要可用的已采用视频。" : "视频尚未通过检查，可查看和编辑已有剪辑。导出前请完成视频确认或自动草稿检查。"}</span><Button onClick={() => goToStage(3)}>查看视频</Button></div>}
    {openFilmError && <div className="production-validation invalid" role="alert"><p>{openFilmError}</p></div>}
    {!openFilm && !openFilmError && <div className="production-openfilm-empty"><LoaderCircle className="spin" size={22}/><span>正在读取镜头序列…</span></div>}
    {openFilm && <>
      <div className="production-openfilm-summary">
        <div><strong>{openFilm.clips.length}</strong><span>个镜头</span></div>
        <div><strong>{openFilm.duration.toFixed(1)}s</strong><span>预计时长</span></div>
        <div><strong>{openFilm.aspectRatio}</strong><span>画幅</span></div>
        <div className="production-openfilm-summary-state"><span className={`production-shot-state state-${hasOpenFilmErrors ? "blocked" : openFilm.issues.length ? "unknown" : "ready"}`}>{hasOpenFilmErrors ? `${openFilm.issues.filter((issue) => issue.severity === "error").length} 项错误` : openFilm.issues.length ? `${openFilm.issues.length} 项提醒` : "序列可编辑"}</span></div>
      </div>
      {openFilm.clips.length ? <div className="production-openfilm-sequence" role="list" aria-label="OpenFilm 镜头序列">
        {openFilm.clips.map((clip, index) => <div className={`production-openfilm-clip ${clip.status !== "ready" ? "is-warning" : ""}`} key={clip.id} role="listitem"><small>{String(index + 1).padStart(2, "0")} · {clip.at.toFixed(1)}s</small><strong>{clip.title}</strong><span>{clip.durationSeconds.toFixed(1)}s{Math.abs(clip.speed-1)>.0001?` · ${clip.speed}×`:""}</span></div>)}
      </div> : <div className="production-openfilm-empty"><span>{hasReadyVideo ? "已找到可采用视频，先建立 OpenFilm 序列。" : "暂无可编辑镜头。"}</span>{hasReadyVideo ? <Button primary disabled={!!openFilmBusy || !!busy} onClick={() => void prepareOpenFilm()}>建立 OpenFilm 序列</Button> : <Button onClick={() => goToStage(3)}>去生成视频</Button>}</div>}
      {!!openFilm.clips.length && <div className="frame-field">
        <div className="production-edit-toolbar">
          <span>剪辑要求</span>
          <div className="button-row">
            <Button disabled={!!openFilmBusy || !!busy || hasOpenFilmErrors} onClick={() => {if (!briefDirty || window.confirm("重新生成将替换当前剪辑要求，继续吗？")) void generateEditBrief(Boolean(openFilm.editBrief?.text));}}>{openFilmBusy === "生成要求" ? "正在生成…" : openFilm.editBrief?.text ? "重新生成" : "自动生成要求"}</Button>
            <Button disabled={!!openFilmBusy || !!busy || briefTooLong || !briefDirty || !autoEditInstruction.trim()} onClick={() => void saveEditBrief()}>{openFilmBusy === "保存要求" ? "保存中…" : "保存修改"}</Button>
          </div>
        </div>
        <textarea aria-label="剪辑要求" rows={12} aria-invalid={briefTooLong} value={autoEditInstruction} onChange={event=>{briefEditVersion.current+=1;setAutoEditInstruction(event.target.value);setBriefStatus("");}} placeholder={openFilmBusy === "生成要求" ? "正在根据当前剧本、项目框架、镜头和视频来源生成剪辑要求…" : "系统会先生成剪辑要求，你可以直接修改目标时长、保留内容、节奏、声音、转场和配乐方向。"}/>
        <Field label="本次初剪配乐"><select aria-label="本次初剪配乐" value={musicMode} disabled={!!openFilmBusy || !!busy} onChange={event=>setMusicMode(event.target.value as OpenFilmMusicMode)}><option value="keep">保留当前配乐</option><option value="none">不使用配乐，保留对白和音效</option><option value="generate">生成新的临时配乐</option></select></Field>
        <small role={briefTooLong?"alert":undefined}>{[...autoEditInstruction].length} / 8000{briefTooLong?" · 超出字数，输入已保留":""}</small>
        <p className="muted">{briefNeedsRefresh ? "剧本、镜头或视频来源已变化。请重新生成，或修改后保存，以确认继续使用当前要求。" : briefStatus || (openFilm.editBrief?.editedAt ? "当前使用人工修改后的剪辑要求。" : openFilm.editBrief?.text ? "当前使用系统生成的剪辑要求，可直接修改。" : "正在准备剪辑要求。")}</p>
      </div>}
      <div className="production-openfilm-actions">
        <Button primary disabled={!!openFilmBusy || !!busy || !hasReadyVideo || exportRunning} onClick={() => void (openFilm.exists ? syncOpenFilm() : prepareOpenFilm())}>{openFilmBusy === "准备" || openFilmBusy === "同步" ? "处理中…" : openFilm.exists ? "同步采用素材" : "建立 OpenFilm 序列"}</Button>
        <Button disabled={!!openFilmBusy || !!busy || !openFilm.clips.length || hasOpenFilmErrors || exportRunning || !autoEditInstruction.trim() || briefNeedsRefresh} onClick={() => void autoEdit()}>{openFilmBusy === "初剪" ? "Codex 初剪中…" : "Codex 初剪"}</Button>
        <Button disabled={!!openFilmBusy || !!busy || !openFilm.clips.length} onClick={() => void openOpenFilm()}><ExternalLink size={15}/>{openFilm.url ? "重新打开编辑器" : "打开 OpenFilm"}</Button>
        <Button disabled={!!openFilmBusy || !!busy || !openFilm.clips.length} onClick={() => void inspectOpenFilm()}>{openFilmBusy === "检查" ? "检查中…" : "检查成片"}</Button>
        <Button disabled={!!openFilmBusy || !!busy || !openFilm.clips.length || hasOpenFilmErrors || !videoGatePassed || exportRunning} onClick={() => void exportOpenFilm()}><Check size={15}/>{exportRunning ? "正在导出…" : openFilmBusy === "导出" ? "提交中…" : "导出 MP4"}</Button>
      </div>
      {shownAutoEditPlan && <div className="production-validation valid" role="status"><strong>Codex 初剪 · {shownAutoEditPlan.operations.length} 项修改</strong><p>{shownAutoEditPlan.summary}</p>{shownAutoEditPlan.inspection && <p>{shownAutoEditPlan.inspection.available ? `已依据真实画面采样判断。${shownAutoEditPlan.inspection.detail}` : `本次未取得真实画面采样：${shownAutoEditPlan.inspection.detail}`}</p>}</div>}
      {!!openFilm.recoveryPoints?.length && <details><summary>恢复剪辑</summary><Button disabled={!!openFilmBusy || !!busy || exportRunning} onClick={() => void syncOpenFilm({ type: "restore", recoveryId: openFilm.recoveryPoints![0] })}>恢复上次修改</Button></details>}
      {exportTask && <div role="status">{exportTask.status === "completed" ? <><p>导出已完成，可直接打开存放位置或复制文件路径。</p>{exportPath&&<div className="button-row"><Button onClick={()=>void window.studio.call('system.open',{path:exportPath})}>打开导出的 MP4 位置</Button><Button onClick={()=>void navigator.clipboard.writeText(exportPath)}>复制 MP4 路径</Button></div>}<small>{exportPath}</small></> : <p>{exportTask.status === "failed" ? `导出失败：${exportTask.error || "请查看任务详情后重试"}` : exportTask.status === "cancelled" ? "导出已取消，可重新导出" : exportRunning ? "正在导出，可在任务中查看进度或取消" : "请在任务中查看导出状态"}</p>}</div>}
      {openFilm.issues.length > 0 && <div className="production-validation invalid" role="status"><strong>导出前需要处理</strong>{openFilm.issues.map((issue, index) => <p key={`${issue.clipId || "project"}-${index}`}>{issue.message}</p>)}</div>}
      {inspection && <div className={`production-validation ${inspection.valid ? "valid" : "invalid"}`} role="status"><strong>{inspection.valid ? "OpenFilm 检查通过" : "检查发现问题"}</strong><p>{inspection.detail}</p></div>}
      {openFilm.url && <div className="production-openfilm-frame"><webview key={openFilm.url} src={openFilm.url} webpreferences="contextIsolation=yes, nodeIntegration=no, sandbox=yes" aria-label="OpenFilm 编辑器" /></div>}
    </>}
  </section>;
  return <section className="production-card production-editing-panel">
    {externalChange && dirty && <div className="production-validation invalid" role="status"><p>微信或制作助手已更新剪辑，本地未保存的修改已保留。请先核对最新版本，再继续保存。</p><Button onClick={loadSavedTimeline}>读取最新剪辑</Button></div>}
    <div className="production-card-heading production-edit-toolbar">
      <div><h2>时间线</h2><p className="muted">{clips.length} 个片段 · {totalDuration.toFixed(1)} 秒{dirty && <span className="production-edit-unsaved" role="status">未保存</span>}</p></div>
      <div className="button-row">
        <Button disabled={!!busy || !project.shots.some((shot) => shot.videoPath && !shot.stale)} onClick={() => void assemble()}>按镜头顺序装配</Button>
        <button type="button" className="button secondary" onClick={() => setEditorMode("openfilm")}>返回 OpenFilm</button>
        <Button disabled={!!busy || dirty || !clips.length} onClick={() => void validate()}>检查时间线</Button>
        <Button primary={dirty} disabled={!!busy || !dirty || externalChange} onClick={() => void save()}>保存时间线</Button>
        <Button primary={!dirty} disabled={!!busy || dirty || !clips.length || !validation?.valid || !videoGatePassed} onClick={() => void act("timelines.export", { projectId: project.id, exportPreset: preset })}><Check size={15}/>导出 MP4</Button>
      </div>
    </div>
    <div className="production-editor-surface">
    <div className="production-timeline-lane">
    {!clips.length ? <div className="production-note">暂无片段。采用镜头视频后，点击「按镜头顺序装配」。</div> : <p id="production-timeline-help" className="production-timeline-shortcuts">拖动排序 · 左右键选择 · Alt + 左右键移动</p>}
    <p className="production-sr-only" aria-live="polite">{timelineAnnouncement}</p>
    <div className="production-visual-timeline" role="list" aria-label="可拖动时间线" aria-describedby={clips.length ? "production-timeline-help" : undefined}>
      {clips.map((clip, index) => {
        const start = position;
        position += lengthOf(clip);
        return <div key={clip.id} role="listitem" className="production-timeline-cell" style={{ width: Math.max(48, lengthOf(clip) * 32) }}>
          <span className="production-timeline-time">{start.toFixed(1)}s</span>
          <button type="button" className={`production-timeline-track ${selected?.id === clip.id ? "selected" : ""}`} aria-pressed={selected?.id === clip.id} aria-label={`片段 ${index + 1}：${clipTitle(clip)}，${lengthOf(clip).toFixed(1)} 秒`} draggable
            onClick={() => setSelectedId(clip.id)}
            onDragStart={(event) => event.dataTransfer.setData("application/x-studio-clip", String(index))}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); const value = event.dataTransfer.getData("application/x-studio-clip"); if (value && Number.isInteger(Number(value))) reorder(Number(value), index); }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
              event.preventDefault();
              const next = index + (event.key === "ArrowRight" ? 1 : -1);
              if (event.altKey) reorder(index, next);
              else if (clips[next]) { setSelectedId(clips[next].id); event.currentTarget.closest("[role='list']")?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus(); }
            }}>
            <GripVertical size={15}/><strong>{String(index + 1).padStart(2, "0")} · {clipTitle(clip)}</strong><span>{lengthOf(clip).toFixed(1)}s</span>
          </button>
        </div>;
      })}
    </div>
    </div>
    {selected && <div className="production-clip-inspector">
      <div className="production-clip-preview"><Media key={selected.videoPath} path={selected.videoPath} projectId={project.id} video/><small>源视频 · 裁切在导出时生效</small></div>
      <div>
        <div className="production-card-heading"><h3>片段 {selectedIndex + 1} · {clipTitle(selected)}</h3><div className="button-row"><button type="button" className="icon-button" aria-label="前移选中片段" disabled={selectedIndex === 0} onClick={() => reorder(selectedIndex, selectedIndex - 1)}><ArrowLeft size={17}/></button><button type="button" className="icon-button" aria-label="后移选中片段" disabled={selectedIndex === clips.length - 1} onClick={() => reorder(selectedIndex, selectedIndex + 1)}><ArrowRight size={17}/></button><RemovalButton label="移除选中片段" onClick={() => { setClips(clips.filter((clip) => clip.id !== selected.id)); setValidation(null); }}/></div></div>
        <div className="production-three">
          <Field label="入点（秒）"><input type="number" min="0" step="0.1" value={selected.inSeconds} onChange={(event) => update({ inSeconds: Number(event.target.value) })}/></Field>
          <Field label="出点（秒）"><input type="number" min="0" step="0.1" value={selected.outSeconds} onChange={(event) => update({ outSeconds: Number(event.target.value) })}/></Field>
          <Field label="原声音量"><input type="number" min="0" max="2" step="0.1" value={selected.volume} onChange={(event) => update({ volume: Number(event.target.value) })}/></Field>
        </div>
      </div>
    </div>}
    <div className="production-edit-output">
      <Field label="导出画幅 · 24fps"><select value={preset} onChange={(event) => { setPreset(event.target.value as typeof preset); setValidation(null); }}><option value="landscape">横屏 16:9 · 1920×1080</option><option value="portrait">竖屏 9:16 · 1080×1920</option>{project.exportPreset === "square" && <option value="square" hidden>旧版方形（兼容）</option>}</select></Field>
      <details className="production-edit-music"><summary>背景音乐{music && " · 已添加"}</summary><div className="production-two">
        <Field label="音乐文件"><input value={music} onChange={(event) => { setMusic(event.target.value); setValidation(null); }} placeholder="本机音乐文件路径"/></Field>
        <Field label="音量"><input type="number" min="0" max="2" step="0.1" value={volume} onChange={(event) => { setVolume(Number(event.target.value)); setValidation(null); }}/></Field>
      </div></details>
    </div>
    </div>
    {validation && <div className={`production-validation ${validation.valid ? "valid" : "invalid"}`} role="status"><strong>{validation.valid ? "时间线检查通过" : `发现 ${validation.issues.length} 个问题`}</strong>{validation.issues.map((issue, index) => <p key={`${issue.clipId || "project"}-${index}`}>{issue.clipId ? `片段 ${clips.findIndex((clip) => clip.id === issue.clipId) + 1}：` : ""}{issue.message}</p>)}</div>}
    {dirty ? <p className="production-note">保存后可检查并导出。</p> : clips.length > 0 && !validation && <p className="production-note">请先检查时间线，再导出。</p>}
    {!videoGatePassed && <div className="production-video-gate"><span>导出前需完成镜头视频检查。</span><Button onClick={() => goToStage(3)}>核对镜头视频</Button></div>}
  </section>;
}
