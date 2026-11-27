import {RemovalButton} from '../app/RemovalButton';
import {confirmWorkspaceAction} from '../app/workspace-confirm';
import {usePageSave} from '../app/page-save';
import {call as productionCall} from '../app/production-client';
import {appendFlight} from '../app/append-flight';
import {StyleCatalog} from './skills/StyleCatalog';
import {BindStyleDialog} from './skills/BindStyleDialog';
import {defaultVideoSampling} from "./VideoSamplingFields";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { SkillDestination } from "../app/research-next-step";
import { useWorkbench } from "../production/use-workbench";
import {
  ArrowDownToLine,
  ArrowLeft,
  Ellipsis,
  Film,
  CircleAlert,
  FileCode2,
  FolderOpen,
  Play,
  Plus,
  Upload,
} from "lucide-react";
import type {
  SkillDetail,
  SourceInput,
} from "../../shared/types";
import { inputParts } from "../../shared/materials";
import { SupplementPanel } from "./skills/SupplementPanel";
import { SkillFilesTab } from "./skills/SkillFilesTab";
import { SkillPublishTab } from "./skills/SkillPublishTab";
import { SkillTryTab, type SkillTrialView } from "./skills/SkillTryTab";
import {
  Quality,
  filename,
  isImage,
  isText,
  useUnsavedChanges,
  type Notification,
  type SharedProps,
} from "../app/shared";

function svgBackgroundReference(content: string, selectedPath: string) {
  const document = new DOMParser().parseFromString(content, "image/svg+xml");
  const svg = document.documentElement;
  if (svg.localName !== "svg" || svg.querySelector("parsererror")) return null;
  const image = svg.querySelector("image");
  const href = image?.getAttribute("href") || image?.getAttribute("xlink:href");
  const viewBox = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const width = viewBox?.length === 4 ? viewBox[2] : Number(svg.getAttribute("width"));
  const height = viewBox?.length === 4 ? viewBox[3] : Number(svg.getAttribute("height"));
  if (!href || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (Number(image?.getAttribute("x") || 0) !== 0 || Number(image?.getAttribute("y") || 0) !== 0 ||
      Number(image?.getAttribute("width")) !== width || Number(image?.getAttribute("height")) !== height) return null;
  try {
    const base = new URL(`https://skill.local/${selectedPath.split("/").map(encodeURIComponent).join("/")}`);
    const resolved = new URL(href, base);
    if (resolved.origin !== base.origin || resolved.search || resolved.hash || !/\.(png|jpe?g|webp|gif)$/i.test(resolved.pathname)) return null;
    return {path: decodeURIComponent(resolved.pathname.slice(1)), width, height};
  } catch { return null; }
}

export function SkillsView({
  data,
  run,
  busy,
  navigate,
  notify,
  openSkill,
  active = true,
  saveOnLeave = false,
  onOpenProject,
}: SharedProps & { notify: (notification: Notification) => void; openSkill?: SkillDestination | null; active?: boolean; saveOnLeave?:boolean; onOpenProject?: (projectId: string) => void }) {
  const appendMotion=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>appendMotion.current?.abort(),[]);
  useEffect(()=>{if(!active)appendMotion.current?.abort();},[active]);
  const [bindingId,setBindingId]=useState('');
  const bindingAsset=data.skills.find(item=>item.id===bindingId);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [selectedPath, setSelectedPath] = useState("SKILL.md");
  const [content, setContent] = useState("");
  const [original, setOriginal] = useState("");
  const [asset, setAsset] = useState("");
  const [svgBackground, setSvgBackground] = useState("");
  const [svgSize, setSvgSize] = useState<{width: number; height: number} | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [htmlMode, setHtmlMode] = useState<"preview" | "source">("preview");
  const previewView = useRef<Electron.WebviewTag>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"files" | "try" | "publish">("files");
  const production = useWorkbench(active && (tab === 'try' || tab === 'publish'));
  useEffect(() => {
    if (!openSkill || !data.skills.some(item => item.id === openSkill.skillId)) return;
    let active=true;
    void (async()=>{
      if(selectedId&&selectedId!==openSkill.skillId&&content!==original&&!await leaveFile())return;
      if(!active)return;
      setSelectedId(openSkill.skillId);setTab(openSkill.tab);
      setTrialProjectChoice(openSkill.projectId || "");setSearch("");
    })();
    return ()=>{active=false};
  }, [openSkill]);
  const [trialHistory, setTrialHistory] = useState<SkillTrialView[]>([]);
  const rememberTrial = useCallback((result: SkillTrialView) => {setTrialHistory(history => [result, ...history.filter(item => item.requestKey !== result.requestKey)]);}, []);
  const [trialBrief, setTrialBrief] = useState("");
  const [trialProjectContext, setTrialProjectContext] = useState("");
  const [trialProjectChoice, setTrialProjectChoice] = useState("");
  const [trialPrompt, setTrialPrompt] = useState("");
  const [trialReferences, setTrialReferences] = useState<string[]>([]);
  const [trialReferenceAssetIds, setTrialReferenceAssetIds] = useState<string[]>([]);
  const [publishVersion, setPublishVersion] = useState("");
  const [publishNotes, setPublishNotes] = useState("");
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [supplementBrief, setSupplementBrief] = useState("");
  const [supplementSampling, setSupplementSampling] = useState(defaultVideoSampling);
  const [supplementFiles, setSupplementFiles] = useState<string[]>([]);
  const [supplementDragging, setSupplementDragging] = useState(false);
  const [localError, setLocalError] = useState("");
  const filtered = data.skills.filter((skill) =>
    `${skill.title} ${skill.slug} ${skill.description}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const skill = data.skills.find((item) => item.id === selectedId);
  const linkedJobIds = new Set(data.jobs.filter(job => job.skillId === skill?.id).map(job => job.id));
  if (skill?.sourceJobId) linkedJobIds.add(skill.sourceJobId);
  const linkedProjects = skill ? (production.value?.projects || []).filter(project => project.trainingJobId && linkedJobIds.has(project.trainingJobId)) : [];
  const boundProjects = skill ? (production.value?.projects || []).filter(project => project.skillId === skill.id) : [];
  const preferredTrialProjectId = (openSkill?.skillId === selectedId ? openSkill.projectId : undefined) || (boundProjects.length === 1 ? boundProjects[0].id : linkedProjects.length === 1 ? linkedProjects[0].id : undefined);
  const desiredTrialProjectId = skill?.template !== 'film' || trialProjectChoice === 'none' ? '' : trialProjectChoice || preferredTrialProjectId || (production.value?.projects.length === 1 ? production.value.projects[0].id : '');
  useEffect(() => {
    if (active && tab === 'try' && desiredTrialProjectId !== production.requestedId) void production.select(desiredTrialProjectId).catch(() => undefined);
  }, [active, tab, desiredTrialProjectId, production.select]);
  useEffect(() => {setTrialReferenceAssetIds([]);}, [desiredTrialProjectId]);
  const isHtmlFile = /\.html?$/i.test(selectedPath);
  const changed = content !== original;
  useUnsavedChanges("技能文件", changed);
  const loadDetail = useCallback(async (id: string) => {
    const next = await window.studio.call("skills.get", { id });
    setDetail(next);
    return next;
  }, []);
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let live = true;
    setLoading(true);
    setLocalError("");
    setTrialBrief("");
    setTrialProjectContext("");
    setTrialProjectChoice(openSkill?.skillId === selectedId ? openSkill.projectId || "" : "");
    setTrialPrompt("");
    setTrialReferences([]);
    setTrialReferenceAssetIds([]);
    window.studio
      .call("skills.get", { id: selectedId })
      .then((next) => {
        if (live) {
          setDetail(next);
          setPublishVersion(next.skill.version);
          setSelectedPath("SKILL.md");
        }
      })
      .catch((error) => {
        if (live) setLocalError(String(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [selectedId, loadDetail]);
  useEffect(() => {
    if (!detail) return;
    let live = true;
    setLoading(true);
    setContent("");
    setOriginal("");
    setAsset("");
    setSvgBackground("");
    setSvgSize(null);
    setLocalError("");
    const request = /\.svg$/i.test(selectedPath)
      ? Promise.all([
          window.studio.call("skills.read", {id: detail.skill.id, path: selectedPath}),
          window.studio.call("skills.asset", {id: detail.skill.id, path: selectedPath}),
        ]).then(async ([value, url]) => {
          if (live) {setContent(value); setOriginal(value); setAsset(url);}
          const background = svgBackgroundReference(value, selectedPath);
          if (!background) return;
          try {
            const backgroundUrl = await window.studio.call("skills.asset", {id: detail.skill.id, path: background.path});
            if (live) {setSvgBackground(backgroundUrl); setSvgSize(background);}
          } catch { /* The annotation remains available when its referenced image is missing. */ }
        })
      : isText(selectedPath)
      ? window.studio
          .call("skills.read", { id: detail.skill.id, path: selectedPath })
          .then((value) => {
            if (live) {
              setContent(value);
              setOriginal(value);
            }
          })
      : isImage(selectedPath)
        ? window.studio
            .call("skills.asset", { id: detail.skill.id, path: selectedPath })
            .then((value) => {
              if (live) setAsset(value);
            })
        : Promise.resolve();
    request
      .catch((error) => {
        if (live) setLocalError(String(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [selectedId, selectedPath, detail?.skill.root]);
  useEffect(() => {
    setHtmlMode("preview");
  }, [selectedId, selectedPath]);
  useEffect(() => {
    if (!detail || !isHtmlFile) {
      setPreviewUrl("");
      setPreviewLoading(false);
      return;
    }
    let live = true;
    setPreviewUrl("");
    setPreviewLoading(true);
    setLocalError("");
    window.studio
      .call("skills.preview", {
        id: detail.skill.id,
        path: selectedPath,
      })
      .then((url) => {
        if (live) setPreviewUrl(url);
      })
      .catch((error) => {
        if (live) setLocalError(String(error));
      })
      .finally(() => {
        if (live) setPreviewLoading(false);
      });
    return () => {
      live = false;
    };
  }, [detail?.skill.root, isHtmlFile, selectedPath]);
  const importSkill = async (kind: "directory" | "zip") => {
    const result = await run("导入风格资产", async () => {
      const path =
        kind === "directory"
          ? await window.studio.call("dialog.directory")
          : (await window.studio.call("dialog.files", { kind: "zip" }))[0];
      if (!path) return;
      return window.studio.call("skills.import", { path });
    });
    if (result) {
      setSelectedId(result.id);
      notify({
        kind: "success",
        message: "风格资产已导入本地，检查和复核状态以详情为准。",
      });
    }
  };
  const selectFile = async (path:string)=>{
    if(path===selectedPath||changed&&!await leaveFile())return;
    setSelectedPath(path);
  };
  const save = async () => {
    if (!detail) return;
    const updated = await run("保存新版本", async () => {
      const result = await window.studio.call("skills.write", {
        id: detail.skill.id,
        path: selectedPath,
        content,
      });
      await loadDetail(result.id);
      return result;
    });
    if (updated) {
      setOriginal(content);
      setPublishVersion(updated.version);
      notify({
        kind: "success",
        message: `修改已保存为 ${updated.version}，请在复核页验证当前版本。`,
      });
    }
    return !!updated;
  };
  function leaveFile(){return saveOnLeave?save():confirmWorkspaceAction("当前风格文件有未保存修改，继续将丢弃这些修改。");}
  usePageSave(changed,async()=>Boolean(await save()));
  const openPath = (path: string) =>
    run("打开文件位置", () => window.studio.call("system.open", { path }));
  const exportSkill = async () => {
    if (!skill) return;
    const result = await run("导出风格资产", () =>
      window.studio.call("skills.export", { id: skill.id }),
    );
    if (result) {
      notify({
        kind: "success",
        message: `安装包已导出：${filename(result.path)}`,
      });
      await openPath(result.path);
    }
  };
  const approve = async () => {
    if (!skill) return;
    await run("人工复核", async () => {
      const next = await window.studio.call("skills.review", {
        id: skill.id,
        approved: skill.quality.human !== "approved",
        expectedVersion: skill.version,
        acceptBehaviorFailures: skill.quality.behavior === 'failed',
      });
      await loadDetail(next.id);
      return next;
    });
  };
  const validate = async () => {
    if (!skill) return;
    const job = await run('验证当前版本', () => window.studio.call('skills.validate', {id: skill.id}));
    if (job) {
      notify({kind: 'success', message: '已开始验证当前版本，可在任务中心查看结果。'});
      navigate('jobs');
    }
  };
  const applyToProject = async (projectId: string) => {
    if (!skill) return;
    const result = await run('应用项目风格', async () => {
      const applied = await productionCall('skills.bind', {projectId, skillId: skill.id, expectedVersion: skill.version});
      await production.refresh();
      return applied;
    });
    if (result) {
      notify({kind: 'success', message: '风格已应用并冻结到项目，可继续制作。'});
    }
  };
  const deleteSkill = async () => {
    if (!skill) return;
    const current = skill;
    if (
      !await confirmWorkspaceAction(
        `确定删除本地风格资产“${current.title}”吗？资产目录会移到废纸篓，制作任务记录会保留；已发布到团队库的版本不会受影响。`,
      )
    )
      return;
    const deleted = await run("删除风格资产", async () => {
      await window.studio.call("skills.delete", {id: current.id});
      return true;
    });
    if (deleted) {
      setSelectedId("");
      setDetail(null);
      notify({kind: "success", message: "本地风格资产已移到废纸篓。"});
    }
  };
  const addSupplementFiles = async () => {
    const chosen = await run("选择补充素材", () =>
      window.studio.call("dialog.files", {kind: "sources"}),
    );
    if (chosen)
      setSupplementFiles((existing) => [
        ...new Set([...existing, ...chosen]),
      ]);
  };
  const supplement = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!skill) return;
    const { notes, urls } = inputParts(supplementBrief);
    const sources: SourceInput[] = [
      ...(notes
        ? [{kind: "text" as const, value: notes, name: "补充说明"}]
        : []),
      ...urls.map((value) => ({kind: "url" as const, value})),
      ...supplementFiles.map((value) => ({kind: "file" as const, value})),
    ];
    if (!sources.length) {
      notify({kind: "error", message: "请至少加入一份补充素材。"});
      return;
    }
    appendMotion.current?.abort();
    const controller=new AbortController();appendMotion.current=controller;
    const finish=appendFlight((event.currentTarget as HTMLFormElement).querySelector("button[type=submit]"),document.querySelector(".skill-detail-title"),sources.length,controller.signal);
    const job = await run("追加样本", () =>
      window.studio.call("skills.supplement", {
        id: skill.id,
        sources,
        videoOptions: supplementSampling,
      }),
    );
    await finish([],!!job);
    controller.abort();
    if (job) {
      notify({
        kind: "success",
        message: "已开始追加样本，旧版本会保留；完成后生成新版本。",
      });
      setSupplementBrief("");
      setSupplementFiles([]);
      setSupplementOpen(false);
      navigate("jobs");
    }
  };
  const publish = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!skill) return;
    const result = await run("发布到团队库", () =>
      window.studio.call("library.publish", {
        id: skill.id,
        version: publishVersion,
        notes: publishNotes,
      }),
    );
    if (result)
      notify({
        kind: "success",
        message: `${result.title} ${result.version} 已发布到团队库。`,
      });
  };
  return (
    <>
      {active&&bindingAsset&&<BindStyleDialog asset={bindingAsset} skills={data.skills} onClose={()=>setBindingId('')}
        onBound={message=>{notify({kind:'success',message});void production.refresh().catch(()=>undefined);}}/>}
      {!selectedId ? <StyleCatalog items={filtered} total={data.skills.length} search={search} setSearch={setSearch} busy={!!busy} onImport={importSkill} onCreate={()=>navigate("create")} onBind={setBindingId} onOpen={setSelectedId}/> : (
        <section className="style-detail-desk">
          <div className="detail-toolbar">
            <button
              className="text-button"
              onClick={async()=>{if(!changed||await leaveFile())setSelectedId("")}}
            >
              <ArrowLeft size={16}/> 风格资产
            </button>
            <div className="button-row">
              <button className="button small primary" disabled={!!busy||!skill} onClick={()=>setSupplementOpen(value=>!value)} aria-expanded={supplementOpen}><Plus size={16}/>追加样本</button>
              <details className="style-more" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))event.currentTarget.open=false;}} onKeyDown={event=>{if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
                <summary aria-label="更多风格资产操作"><Ellipsis size={20}/></summary>
                <div><button disabled={!!busy||!skill} onClick={event=>{event.currentTarget.closest('details')!.open=false;void exportSkill();}}><ArrowDownToLine size={16}/>导出安装包</button>
                  <button disabled={!!busy||!skill} onClick={event=>{event.currentTarget.closest('details')!.open=false;if(skill)openPath(skill.root);}}><FolderOpen size={16}/>在访达中打开</button>
                  <RemovalButton label="删除本地风格资产" disabled={!!busy||!skill} onClick={event=>{event.currentTarget.closest('details')!.open=false;void deleteSkill();}}>删除本地风格资产</RemovalButton></div>
              </details>
            </div>
          </div>
          {skill && (
            <div className="skill-detail-title">
              <span className="style-detail-emblem" aria-hidden="true"><Film size={32}/></span>
              <div>
                <h2>
                  {skill.title}
                  <span>v{skill.version.replace(/^v/, "")}</span>
                </h2>
                <p>{skill.description || skill.slug}</p>
              </div>
              <details className="style-review-status"><summary>{skill.quality.structure==="failed"||skill.quality.behavior==="failed"?"检查未通过":skill.quality.human==="approved"?"已复核":"待复核"}</summary><Quality skill={skill}/></details>
            </div>
          )}
          <div className="tabs" role="tablist" aria-label="风格资产详情视图">
            {(
              [
                { id: "files", label: "资产文件", icon: FileCode2 },
                { id: "try", label: "验证生图", icon: Play },
                { id: "publish", label: "复核与发布", icon: Upload },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`tab ${tab === item.id ? "selected" : ""}`}
                onClick={() => setTab(item.id)}
              >
                <item.icon size={15} />
                {item.label}
              </button>
            ))}
          </div>
          {supplementOpen && skill && (
            <SupplementPanel
              videoOptions={supplementSampling}
              setVideoOptions={setSupplementSampling}
              busy={busy}
              brief={supplementBrief}
              setBrief={setSupplementBrief}
              files={supplementFiles}
              setFiles={setSupplementFiles}
              dragging={supplementDragging}
              setDragging={setSupplementDragging}
              addFiles={addSupplementFiles}
              onSubmit={supplement}
            />
          )}
          {localError && (
            <div className="error-block">
              <CircleAlert size={16} />
              {localError}
            </div>
          )}
          {tab === "files" && (
            <SkillFilesTab
              detail={detail}
              skill={skill}
              busy={busy}
              loading={loading}
              selectedPath={selectedPath}
              selectFile={selectFile}
              content={content}
              setContent={setContent}
              changed={changed}
              save={save}
              isHtmlFile={isHtmlFile}
              htmlMode={htmlMode}
              setHtmlMode={setHtmlMode}
              previewUrl={previewUrl}
              previewLoading={previewLoading}
              previewView={previewView}
              localError={localError}
              asset={asset}
              svgBackground={svgBackground}
              svgSize={svgSize}
              openPath={openPath}
            />
          )}
          {tab === "try" && (
            <SkillTryTab
              key={skill?.id || "empty"}
              data={data}
              skill={skill}
              busy={busy}
              active={active}
              run={run}
              prompt={trialPrompt}
              setPrompt={setTrialPrompt}
              brief={trialBrief}
              setBrief={setTrialBrief}
              projectContext={trialProjectContext}
              setProjectContext={setTrialProjectContext}
              projects={production.value?.projects || []}
              selectedProject={production.value?.selectedProject || undefined}
              projectLoading={production.loading}
              projectError={production.error || production.value?.selectionError}
              retryProject={() => {void production.select(desiredTrialProjectId).catch(() => undefined);}}
              preferredProjectId={preferredTrialProjectId}
              projectChoice={trialProjectChoice}
              setProjectChoice={setTrialProjectChoice}
              referenceAssetIds={trialReferenceAssetIds}
              setReferenceAssetIds={setTrialReferenceAssetIds}
              references={trialReferences}
              setReferences={setTrialReferences}
              trials={trialHistory}
              onTrial={rememberTrial}
              openPath={openPath}
            />
          )}
          {tab === "publish" && skill && (
            <SkillPublishTab
              data={data}
              skill={skill}
              busy={busy}
              approve={approve}
              validate={validate}
              publishVersion={publishVersion}
              setPublishVersion={setPublishVersion}
              publishNotes={publishNotes}
              setPublishNotes={setPublishNotes}
              publish={publish}
              onViewEvidence={() => setTab("files")}
              projects={linkedProjects}
              onApplyToProject={applyToProject}
              onOpenProject={onOpenProject}
            />
          )}
        </section>
      )}
    </>
  );
}
