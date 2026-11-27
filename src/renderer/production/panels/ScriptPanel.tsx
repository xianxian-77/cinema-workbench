import {useProductionActions, useProductionData, useProductionNavigation} from '../shared';
import { useEffect, useRef, useState } from "react";
import {
  Clapperboard,
  FolderOpen,
  Sparkles,
} from "lucide-react";

import { Button, useDirty } from "../shared";
import { dirtyScope } from "../selection-guard";

export function ScriptPanel() {
  const {act, busy} = useProductionActions(), {project} = useProductionData(), {scriptVersion} = useProductionNavigation();
  const [mode, setMode] = useState<"create" | "analyze">(
    project.script ? "analyze" : "create",
  );
  const [createInput, setCreateInput] = useState(project.brief);
  const [scriptDraft, setScriptDraft] = useState(project.script);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const activeDraft = mode === "create" ? createInput : scriptDraft;
  useEffect(() => {
    if (!scriptVersion) return;
    setScriptDraft(scriptVersion.text);
    setMode("analyze");
  }, [scriptVersion?.at]);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.style.height = "auto";
    editor.style.height = `${Math.max(editor.scrollHeight, 440)}px`;
  }, [activeDraft, mode]);
  useDirty(
    dirtyScope.script,
    createInput !== project.brief ||
      scriptDraft !== project.script,
  );
  const createScript = async () => {
    const direction = await act("projects.update", {
      id: project.id,
      patch: { brief: createInput },
    });
    if (!direction) return;
    const result = await act("scripts.generate", {
      projectId: project.id,
      mode: "create",
    });
    if (result) {
      setCreateInput(result.brief);
      setScriptDraft(result.script);
      setMode("analyze");
    }
  };
  const analyzeScript = async () => {
    const result = await act("scripts.generate", {
      projectId: project.id,
      mode: "analyze",
      text: scriptDraft,
    });
    if (result) setScriptDraft(result.script);
  };
  return (
    <div className="production-script-studio">
      <section className="production-card production-script-composer">
        <div
          className="production-script-modes"
          role="tablist"
          aria-label="剧本处理方式"
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
            const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
            event.preventDefault();
            tabs[next]?.focus();
            tabs[next]?.click();
          }}
        >
          <button
            type="button"
            role="tab"
            id="script-mode-create"
            tabIndex={mode === "create" ? 0 : -1}
            aria-selected={mode === "create"}
            aria-controls="script-panel-create"
            className={mode === "create" ? "active" : ""}
            onClick={() => setMode("create")}
          >
            <Sparkles size={16} />
            <strong>创作剧本</strong>
          </button>
          <button
            type="button"
            role="tab"
            id="script-mode-analyze"
            tabIndex={mode === "analyze" ? 0 : -1}
            aria-selected={mode === "analyze"}
            aria-controls="script-panel-analyze"
            className={mode === "analyze" ? "active" : ""}
            onClick={() => setMode("analyze")}
          >
            <Clapperboard size={16} />
            <strong>拆解剧本</strong>
          </button>
        </div>
          <div id={`script-panel-${mode}`} role="tabpanel" aria-labelledby={`script-mode-${mode}`} tabIndex={0}>
            <textarea
              ref={editorRef}
              className="production-story-input"
              aria-label={mode === "create" ? "故事创意" : "剧本正文"}
              autoFocus
              value={activeDraft}
              onChange={(event) => mode === "create" ? setCreateInput(event.target.value) : setScriptDraft(event.target.value)}
              placeholder={
                mode === "create" ? "写下故事方向、人物和情绪…" : "粘贴或编写剧本正文…"
              }
            />
          </div>
        <div className="production-script-actionbar">
          <div className="button-row">
            <span className="production-story-count">
              {activeDraft.trim().length.toLocaleString("zh-CN")} 字
            </span>
            <Button
              disabled={!!busy}
              onClick={async () => {
                const files = await window.studio.call("dialog.files", {
                  kind: "sources",
                });
                if (files.length) {
                  const result = await act(
                    "scripts.import",
                    {
                      projectId: project.id,
                      path: files[0],
                    },
                  );
                  if (result) {
                    setScriptDraft(result.script);
                    setMode("analyze");
                  }
                }
              }}
            >
              <FolderOpen size={15} />
              导入剧本
            </Button>
          </div>
          <Button
            primary
            disabled={!!busy || !activeDraft.trim()}
            onClick={() =>
              void (mode === "create" ? createScript() : analyzeScript())
            }
          >
            <Sparkles size={15} />
            {mode === "create" ? "生成剧本" : "拆出分镜脚本与资产"}
          </Button>
        </div>
      </section>
    </div>
  );
}

export function AutoTextArea({
  value,
  onChange,
  className = "",
  minHeight = 80,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  minHeight?: number;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const editor = ref.current;
    if (!editor) return;
    editor.style.height = "auto";
    editor.style.height = `${Math.max(editor.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);
  return (
    <textarea
      ref={ref}
      className={className}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}
