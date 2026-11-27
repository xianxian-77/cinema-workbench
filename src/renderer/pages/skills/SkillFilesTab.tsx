import React, {useState} from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  File,
  FileCode2,
  FileText,
  Image,
} from "lucide-react";
import type { SkillDetail, SkillRecord } from "../../../shared/types";
import { Empty, Spinner, isImage, isText } from "../../app/shared";

export function SkillFilesTab({
  detail,
  skill,
  busy,
  loading,
  selectedPath,
  selectFile,
  content,
  setContent,
  changed,
  save,
  isHtmlFile,
  htmlMode,
  setHtmlMode,
  previewUrl,
  previewLoading,
  previewView,
  localError,
  asset,
  svgBackground,
  svgSize,
  openPath,
}: {
  detail: SkillDetail | null;
  skill: SkillRecord | undefined;
  busy: string;
  loading: boolean;
  selectedPath: string;
  selectFile: (path: string) => void;
  content: string;
  setContent: (value: string) => void;
  changed: boolean;
  save: () => void;
  isHtmlFile: boolean;
  htmlMode: "preview" | "source";
  setHtmlMode: (value: "preview" | "source") => void;
  previewUrl: string;
  previewLoading: boolean;
  previewView: React.RefObject<Electron.WebviewTag | null>;
  localError: string;
  asset: string;
  svgBackground: string;
  svgSize: {width: number; height: number} | null;
  openPath: (path: string) => void;
}) {
  const [svgSourcePath, setSvgSourcePath] = useState("");
  const isSvg = /\.svg$/i.test(selectedPath);
  const svgSource = svgSourcePath === selectedPath;
  const entries = detail?.files || [];
  const instructionFile = entries.find(entry => entry.path === "SKILL.md");
  const ordered = instructionFile ? [instructionFile, ...entries.filter(entry => entry !== instructionFile)] : entries;
  return (
            <section className="file-workspace">
              <div className="file-tree">
                <div className="list-caption">
                  文件目录<span>{detail?.files.length || 0}</span>
                </div>
                {ordered.map((entry) => {
                  const separator = entry.path.lastIndexOf("/");
                  const directory = separator < 0 ? "" : entry.path.slice(0, separator);
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      aria-label={entry.path}
                      aria-current={selectedPath === entry.path ? "true" : undefined}
                      className={selectedPath === entry.path ? "selected" : ""}
                      onClick={() => selectFile(entry.path)}
                      title={entry.path}
                    >
                      {isImage(entry.path) ? <Image size={14} /> : <FileText size={14} />}
                      <span className="skill-file-label">
                        <span>{entry.path.slice(separator + 1)}</span>
                        {directory && <small>{directory}</small>}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="file-editor">
                <div className="editor-toolbar">
                  <span>
                    <FileCode2 size={15} />
                    {selectedPath}
                  </span>
                  <div className="editor-actions">
                    {isSvg && <div className="segmented gallery-mode"><button type="button" className={!svgSource ? "selected" : ""} onClick={() => setSvgSourcePath("")}>图形</button><button type="button" className={svgSource ? "selected" : ""} onClick={() => setSvgSourcePath(selectedPath)}>源码</button></div>}
                    {isHtmlFile && (
                      <div className="segmented gallery-mode">
                        <button
                          type="button"
                          className={htmlMode === "preview" ? "selected" : ""}
                          onClick={() => setHtmlMode("preview")}
                        >
                          可视化
                        </button>
                        <button
                          type="button"
                          className={htmlMode === "source" ? "selected" : ""}
                          onClick={() => setHtmlMode("source")}
                        >
                          源码
                        </button>
                      </div>
                    )}
                    {isText(selectedPath) && (!isSvg || svgSource) &&
                      (!isHtmlFile || htmlMode === "source") && (
                        <button
                          className="button small primary"
                          disabled={!!busy || !changed || loading}
                          onClick={save}
                        >
                          {busy === "保存新版本" ? (
                            <Spinner />
                          ) : (
                            <Check size={14} />
                          )}{" "}
                          保存新版本
                        </button>
                      )}
                    {isHtmlFile && htmlMode === "preview" && (
                      <button
                        type="button"
                        className="button small"
                        onClick={() =>
                          skill && openPath(`${skill.root}/${selectedPath}`)
                        }
                      >
                        <ArrowUpRight size={14} /> 独立窗口
                      </button>
                    )}
                  </div>
                </div>
                {loading ||
                (isHtmlFile && htmlMode === "preview" && previewLoading) ? (
                  <div className="editor-loading">
                    <Spinner
                      label={
                        isHtmlFile && htmlMode === "preview"
                          ? "正在渲染图库…"
                          : "读取文件…"
                      }
                    />
                  </div>
                ) : isHtmlFile && htmlMode === "preview" ? (
                  previewUrl ? (
                    <webview
                      key={previewUrl}
                      ref={previewView}
                      className="inline-gallery-webview"
                      src={previewUrl}
                      webpreferences="contextIsolation=yes, nodeIntegration=no, sandbox=yes"
                    />
                  ) : (
                    <Empty
                      icon={BookOpen}
                      title="图库暂时无法显示"
                      detail={localError || "请切换到源码检查文件路径和内容。"}
                    />
                  )
                ) : isSvg && !svgSource && asset ? (
                  <div className="asset-preview">
                    {svgBackground && svgSize ? (
                      <div className="svg-preview-layers" style={{width: Math.min(svgSize.width, 480 * svgSize.width / svgSize.height), aspectRatio: `${svgSize.width} / ${svgSize.height}`}}>
                        <img src={svgBackground} alt="原始帧" />
                        <img src={asset} alt={selectedPath} />
                      </div>
                    ) : <img src={asset} alt={selectedPath} />}
                  </div>
                ) : isText(selectedPath) ? (
                  <textarea
                    aria-label={`编辑 ${selectedPath}`}
                    spellCheck={false}
                    value={content}
                    onChange={(event) => setContent(event.target.value)}
                  />
                ) : asset ? (
                  <div className="asset-preview">
                    <img src={asset} alt={selectedPath} />
                  </div>
                ) : (
                  <Empty
                    icon={File}
                    title="此文件可在外部打开"
                    detail="文本和图片可直接预览，其他文件保留在技能目录中。"
                  >
                    <button
                      className="button small"
                      onClick={() =>
                        skill &&
                        openPath(`${skill.root}/${selectedPath}`)
                      }
                    >
                      打开文件 <ArrowUpRight size={14} />
                    </button>
                  </Empty>
                )}
                <div className="editor-footer">
                  <span>{changed ? "未保存" : "已保存"}</span>
                  <span>{isText(selectedPath) ? `${content.length.toLocaleString()} 字符` : ""}</span>
                </div>
              </div>
            </section>
  );
}
