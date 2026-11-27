import {useProductionData} from './shared';
import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ProductionShot } from "../../shared/production-types";
import { shotStatus, shotStatusLabels } from "./project-status";

export function ShotSequence({ shots, selectedId, onSelect, detailsId, summary }: {
  shots: ProductionShot[];
  selectedId?: string;
  onSelect: (id: string) => boolean | void;
  detailsId: string;
  summary: string;
}) {
  const {project, tasks} = useProductionData();
  const rail = useRef<HTMLDivElement>(null);
  const ordered = [...shots].sort((first, second) => first.order - second.order);
  const selected = ordered.find((shot) => shot.id === selectedId) || ordered[0];
  useEffect(() => {
    const button = rail.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!button || !rail.current) return;
    const frame = rail.current.getBoundingClientRect();
    const item = button.getBoundingClientRect();
    if (item.left < frame.left) rail.current.scrollLeft -= frame.left - item.left + 8;
    else if (item.right > frame.right) rail.current.scrollLeft += item.right - frame.right + 8;
  }, [selected?.id]);
  const browse = (direction: number) => {
    rail.current?.scrollBy({ left: direction * rail.current.clientWidth * 0.75, behavior: "smooth" });
  };
  return <section className="production-shot-sequence" aria-label="镜头制作序列">
    <header>
      <div><h2>镜头序列</h2><span>{summary}</span></div>
      <div className="production-sequence-browse">
        <button type="button" className="icon-button" aria-label="向前浏览镜头" onClick={() => browse(-1)}><ChevronLeft size={17}/></button>
        <button type="button" className="icon-button" aria-label="向后浏览镜头" onClick={() => browse(1)}><ChevronRight size={17}/></button>
      </div>
    </header>
    <div ref={rail} className="production-sequence-rail" role="group" aria-label="按叙事顺序选择镜头">
      {ordered.map((shot, index) => {
        const status = shotStatus(project, shot, tasks);
        const label = shotStatusLabels[status];
        return <button type="button" key={shot.id}
          className={`production-sequence-shot state-${status}`}
          aria-pressed={selected?.id === shot.id}
          aria-controls={detailsId}
          aria-label={`镜头 ${shot.order}：${shot.title}，${shot.duration} 秒，${label}`}
          tabIndex={selected?.id === shot.id ? 0 : -1}
          onClick={() => onSelect(shot.id)}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? ordered.length - 1 : index + (event.key === "ArrowRight" ? 1 : -1);
            const next = ordered[nextIndex];
            event.preventDefault();
            if (next && onSelect(next.id) !== false) rail.current?.querySelectorAll<HTMLButtonElement>("button")[nextIndex]?.focus();
          }}>
          <span className="production-sequence-shot-heading"><span>{String(shot.order).padStart(2, "0")}</span><span>{shot.duration} 秒</span></span>
          <strong title={shot.title}>{shot.title}</strong>
          <span className="production-sequence-shot-scene" title={shot.scene || shot.scriptSegment}>{shot.scene || shot.scriptSegment}</span>
          <span className="production-sequence-shot-status"><i aria-hidden="true"/>{label}{shot.reviewState === "reviewed" && <span>已复核</span>}</span>
        </button>;
      })}
    </div>
  </section>;
}
