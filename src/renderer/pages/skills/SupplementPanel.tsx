import {RemovalButton} from '../../app/RemovalButton';
import {VideoSamplingFields} from "../VideoSamplingFields";
import type {VideoOptions} from "../../../shared/types";
import React from "react";
import { File, Plus, Sparkles, Upload } from "lucide-react";
import { SectionHeading, Spinner, filename } from "../../app/shared";

export function SupplementPanel({
  busy, videoOptions, setVideoOptions,
  brief,
  setBrief,
  files,
  setFiles,
  dragging,
  setDragging,
  addFiles,
  onSubmit,
}: {
  busy: string;
  videoOptions: VideoOptions;
  setVideoOptions: (value: VideoOptions) => void;
  brief: string;
  setBrief: (value: string) => void;
  files: string[];
  setFiles: React.Dispatch<React.SetStateAction<string[]>>;
  dragging: boolean;
  setDragging: (value: boolean) => void;
  addFiles: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
            <section className="card supplement-card">
              <SectionHeading
                title="追加样本"
                detail="粘贴新链接或把素材拖进来；想改规则可直接写在说明里。现有内容会保留，完成后生成新版本。"
              />
              <form onSubmit={onSubmit}>
                <div
                  className={`material-composer supplement-composer ${dragging ? "dragging" : ""}`}
                  onDragEnter={(event) => {
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragOver={(event) => event.preventDefault()}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node))
                      setDragging(false);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    const paths = [...event.dataTransfer.files]
                      .map((file) => {
                        try {
                          return window.studio.pathForFile(file);
                        } catch {
                          return "";
                        }
                      })
                      .filter(Boolean);
                    if (paths.length)
                      setFiles((existing) => [
                        ...new Set([...existing, ...paths]),
                      ]);
                  }}
                >
                  <textarea
                    rows={5}
                    autoFocus
                    placeholder="例如：补充巨构美学，要求角色占画面 3%–12%，巨型结构占 60% 以上；或粘贴新影片链接。也可以直接把图片、视频和资料拖到这里。"
                    value={brief}
                    onChange={(event) =>
                      setBrief(event.target.value)
                    }
                  />
                  {files.length > 0 && (
                    <div className="composer-files">
                      {files.map((file) => (
                        <div key={file}>
                          <File size={14} />
                          <span title={file}>{filename(file)}</span>
                          <RemovalButton
                            label={`移除${filename(file)}`}
                            onClick={() =>
                              setFiles((existing) =>
                                existing.filter((item) => item !== file),
                              )
                            }
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="composer-hint">
                    <Upload size={14} /> 支持直接拖入图片、视频或资料文件
                  </div>
                </div>
                <VideoSamplingFields value={videoOptions} onChange={setVideoOptions}/>
                <div className="material-actionbar">
                  <button
                    type="button"
                    className="button"
                    disabled={!!busy}
                    onClick={addFiles}
                  >
                    <Plus size={14} /> 添加素材
                  </button>
                  <span className="material-status">每份视频最多 {videoOptions.maxFrames} 帧 · 分批分析</span>
                  <button
                    type="submit"
                    className="button primary material-start"
                    disabled={
                      !!busy ||
                      (!brief.trim() && !files.length)
                    }
                  >
                    {busy === "追加样本" ? (
                      <Spinner label="正在追加" />
                    ) : (
                      <>
                        <Sparkles size={15} /> 追加并生成新版
                      </>
                    )}
                  </button>
                </div>
              </form>
            </section>
  );
}
