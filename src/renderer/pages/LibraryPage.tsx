import {EmptyTray} from './library/ArchiveArt';
import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Film,
  HardDrive,
  LoaderCircle,
  Search,
  WandSparkles,
  Archive,
  X,
} from "lucide-react";
import type { LibraryOverview, SkillRelease, TemplateKind } from "../../shared/types";
import {
  Badge,
  Quality,
  time,
  type SharedProps,
} from "../app/shared";
import { ProjectBackups } from "./library/ProjectBackups";

export function LibraryStorage({ overview, busy, onConnect, onInitialize }: {
  overview: LibraryOverview | null; busy: boolean; onConnect: () => void; onInitialize: () => void;
}) {
  const status = !overview ? "正在检查 NAS…" : overview.connected ? "NAS 已连接" : "NAS 未连接";
  const detail = overview?.detail && overview.detail !== status && overview.detail !== overview.root ? overview.detail : "";
  return <section className="library-storage" aria-label="NAS 团队目录">
    <header className="library-window-caption"><HardDrive size={15}/>NAS</header>
    <div className="library-connection-row">
      <div><strong>{status}</strong>{detail && !overview?.connected && <small>{detail}</small>}</div>
      <button type="button" className="button small" onClick={onConnect}>{overview?.connected ? "管理连接" : "连接 NAS"}<ArrowRight size={14}/></button>
      {overview?.connected && !overview.initialized && <button type="button" className="button primary" disabled={busy} onClick={onInitialize}>{busy && <LoaderCircle size={14} className="spin"/>}建立目录</button>}
    </div>
  </section>;
}

export function LibraryView({ data, run, busy, navigate }: SharedProps) {
  const [shelf,setShelf]=useState<"releases"|"backups">("releases");
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<"all" | TemplateKind>("all");
  const [expanded, setExpanded] = useState("");
  const [overview, setOverview] = useState<LibraryOverview | null>(null);
  const [overviewError, setOverviewError] = useState("");
  useEffect(() => {
    let live = true;
    setOverview(null);
    window.studio.call("library.overview").then((next) => {
      if (!live) return;
      setOverview(next); setOverviewError("");
      if (next.connected) void window.studio.call("library.refresh").catch(() => undefined);
    }).catch((error) => {
      if (!live) return;
      setOverviewError(String(error));
      setOverview({ connected: false, root: "", initialized: false, folders: [], detail: "暂时无法检查 NAS，请检查连接。" });
    });
    return () => { live = false; };
  }, [data.settings.nasId, data.settings.nasPath]);
  const initialize = async () => {
    const next = await run("建立团队目录", () => window.studio.call("library.initialize"));
    if (next) { setOverview(next); setOverviewError(""); }
  };
  const releases = data.releases.filter(
    (item) =>
      (filter === "all" || item.template === filter) &&
      `${item.title} ${item.slug} ${item.author} ${item.version} ${item.description}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const installed = (release: SkillRelease) =>
    data.skills.some(
      (item) =>
        item.slug === release.slug && item.version === release.version,
    );
  const download = async (release: SkillRelease) => {
    const result = await run("下载团队风格资产", () =>
      window.studio.call("library.download", { releaseId: release.releaseId }),
    );
    if (result) navigate("skills");
  };
  const searching = Boolean(query || filter !== "all");
  const emptyLabel = !overview ? "正在读取团队资料…" : data.releases.length
    ? "没有匹配的版本" : overview.connected ? "暂无发布版本" : "暂无缓存版本";
  return (
    <section className="archive-desk library-page team-archive">
      <h1 className="library-page-title">团队资料库</h1>
      {overviewError && <p role="alert" className="library-error">{overviewError}</p>}
      <div className="team-spread">
        <section className="team-shelf" aria-label="团队版本">
          <header className="library-window-caption"><BookOpen size={15}/>团队版本</header>
          <div className="team-shelf-toolbar">
            <nav className="team-tabs" aria-label="团队资料分类">
              <button type="button" aria-pressed={shelf === "releases"} onClick={() => setShelf("releases")}>
                <BookOpen size={16}/>发布版本
              </button>
              <button type="button" aria-pressed={shelf === "backups"} onClick={() => setShelf("backups")}>
                <Archive size={16}/>项目备份
              </button>
            </nav>
            {shelf === "releases" && overview && !overview.connected && data.releases.length > 0 &&
              <p className="release-offline">离线缓存</p>}
          </div>
          {shelf === "backups" ? (
            <ProjectBackups embedded connected={!!overview?.connected} libraryId={data.settings.nasId}
              busy={!!busy} run={run} onRestored={() => navigate("projects")}/>
          ) : (
            <div className="release-finder">
              <div className="finder-head">
                <div className="finder-search">
                  <span aria-hidden="true"><Search size={19}/></span>
                  <input ref={search} type="search" aria-label="搜索团队版本" value={query}
                    onChange={event => setQuery(event.target.value)} placeholder="搜索名称、作者或版本"/>
                  {query && <button type="button" aria-label="清除搜索" onClick={() => {setQuery(""); search.current?.focus()}}>
                    <X size={15}/>
                  </button>}
                </div>
                <div className="finder-tabs" role="group" aria-label="版本分类">
                  {([
                    { id: "all", label: "全部" },
                    { id: "general", label: "通用方法" },
                    { id: "film", label: "电影风格" },
                  ] as const).map(item => (
                    <button type="button" key={item.id} className="finder-tab"
                      aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {!releases.length ? (
                <div className="finder-empty">
                  <EmptyTray searching={Boolean(data.releases.length) && searching}/>
                  <div>
                    <p>{emptyLabel}</p>
                    {data.releases.length > 0 && filter!=="all" ? (
                      <button type="button" className="text-button" onClick={() => {setQuery(""); setFilter("all")}}>
                        清除筛选
                      </button>
                    ) : !searching && overview?.connected && (
                      <button type="button" className="text-button" onClick={() => navigate("skills")}>
                        查看风格资产 <ArrowRight size={14}/>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="release-list">
                  {releases.map(release => {
                    const isInstalled = installed(release);
                    const isExpanded = expanded === release.releaseId;
                    return (
                      <article className="release-card" key={release.releaseId}>
                        <div className={`release-icon ${release.template}`} aria-hidden="true">
                          {release.template === "film" ? <Film size={24}/> : <WandSparkles size={24}/>}
                        </div>
                        <div className="release-content">
                          <h3>{release.title}</h3>
                          <div className="release-meta">
                            <Badge>v{release.version}</Badge>
                            {release.author && <span className="release-author">{release.author}</span>}
                            <time dateTime={release.createdAt}>{time(release.createdAt)}</time>
                          </div>
                        </div>
                        <div className="release-actions">
                          <button type="button" className="button small release-download"
                            disabled={!!busy || !overview?.connected || isInstalled} onClick={() => download(release)}>
                            {isInstalled ? <Check size={14}/> : <ArrowDownToLine size={14}/>}
                            {isInstalled ? "已下载" : "下载此版本"}
                          </button>
                          <button type="button" className="text-button release-details"
                            aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? "" : release.releaseId)}>
                            {isExpanded ? "收起信息" : "版本信息"} <ChevronRight size={12}/>
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="release-expanded">
                            {release.description && <p>{release.description}</p>}
                            <small>{release.filesCount} 个文件</small>
                            <Quality skill={release}/>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
        <LibraryStorage overview={overview} busy={!!busy} onConnect={() => navigate("settings","storage")} onInitialize={initialize}/>
      </div>
    </section>
  );
}
