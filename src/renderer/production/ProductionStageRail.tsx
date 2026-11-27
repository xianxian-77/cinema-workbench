import {useProductionData, useProductionNavigation} from './shared';
import {
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import { stages } from "./shared";
import { assetReady, draftStageReady, shotVideoPath, stageContentReady } from "./project-status";

export function ProductionStageRail({
  step,
  referenceOpen,
  overviewOpen = false,
  onOpenReference,
}: {
  step: number;
  referenceOpen: boolean;
  overviewOpen?: boolean;
  onOpenReference: () => void;
}) {
  const {project, tasks} = useProductionData(), {goToStage} = useProductionNavigation();
  const stageStats = stages.map((stage) => {
    if (stage.id === "script") return project.script.trim() ? "已填写" : "待补充";
    if (stage.id === "assets") {
      const ready = project.assets.filter((asset) => assetReady(project, asset)).length;
      return `${ready}/${project.assets.length || 0} 可用`;
    }
    if (stage.id === "shots") {
      const reviewed = project.shots.filter((shot) => shot.reviewState === "reviewed").length;
      return `${reviewed}/${project.shots.length || 0} 已核对`;
    }
    if (stage.id === "video") {
      const ready = project.shots.filter((shot) => !!shotVideoPath(project, shot, tasks)).length;
      return `${ready}/${project.shots.length || 0} 可用`;
    }
    return project.timeline.length ? `${project.timeline.length} 个片段` : "待编排";
  });
  return (
    <header className="production-stage-rail">
      <nav aria-label="制作步骤" onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const target = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        event.preventDefault(); buttons[target]?.focus();
      }}>
        {stages.map((stage, index) => {
          const done = stageContentReady(project, stage.id);
          const draftReady = !done && draftStageReady(project, stage.id);
          return (
            <button
              key={stage.id}
              type="button"
              className={[
                step === index && !referenceOpen && !overviewOpen ? "active" : "",
                done ? "done" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-current={
                step === index && !referenceOpen && !overviewOpen ? "step" : undefined
              }
              title={draftReady ? "自动草稿已检查，待最终验收" : undefined}
              onClick={() => goToStage(index)}
            >
              <span className="production-stage-number">
                {done ? <CheckCircle2 size={14} /> : draftReady ? <Sparkles size={14} aria-label="草稿已检查"/> : `0${index + 1}`}
              </span>
              <span className="production-stage-copy">
                <strong>{stage.label}</strong>
                <small>{stageStats[index]}</small>
              </span>
            </button>
          );
        })}
      </nav>
      <button
        type="button"
        className={`production-style-link ${referenceOpen ? "active" : ""}`}
        onClick={onOpenReference}
      >
        <Sparkles size={15} />
        <span>
          <strong>项目风格</strong>
        </span>
      </button>
    </header>
  );
}
