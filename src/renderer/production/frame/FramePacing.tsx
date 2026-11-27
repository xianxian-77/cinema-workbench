import {useEffect, useRef, useState} from 'react';
import {RotateCcw} from 'lucide-react';
import {defaultFrameWeights, frameWeights, moveFiveSceneBoundary, pacingBoundaries, pacingGripLayout, pacingSeconds, pacingStageLabels} from './pacing';

type PacingDrag = {pointerId: number; index: number; startX: number; width: number; start: number; weights: number[]; handle: HTMLButtonElement};

export function FramePacing({weights: input, total, disabled = false, onChange}: {weights: number[]; total?: number | null; disabled?: boolean; onChange: (weights: number[]) => void}) {
  const weights = frameWeights(input), boundaries = pacingBoundaries(weights);
  const seconds = total && Number.isInteger(total) && total > 0 ? pacingSeconds(total, weights) : undefined;
  const stageLabels = pacingStageLabels(weights.length);
  const track = useRef<HTMLDivElement>(null), drag = useRef<PacingDrag | undefined>(undefined);
  const [width, setWidth] = useState(560), [dragging, setDragging] = useState<number>();
  const {tops,height} = pacingGripLayout(weights, width);
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth || 560));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const finish = (pointerId?: number, restore = false) => {
    const active = drag.current;
    if (!active || pointerId !== undefined && pointerId !== active.pointerId) return;
    drag.current = undefined; setDragging(undefined);
    if (active.handle.hasPointerCapture(active.pointerId)) active.handle.releasePointerCapture(active.pointerId);
    if (restore) onChange(active.weights);
  };
  return <section className="frame-pacing" aria-label="叙事阶段节奏">
    <div className="frame-toolbar"><div><h4>叙事阶段节奏</h4><p>各叙事阶段对应一段节奏</p></div><button type="button" className="frame-pacing-reset" disabled={disabled || weights.every((weight, i) => weight === defaultFrameWeights[i])} onClick={() => {finish(); onChange([...defaultFrameWeights]);}}><RotateCcw size={13}/>重置</button></div>
    <div className="frame-pacing-track" ref={track} style={{height}} aria-label="叙事阶段节奏分配">
      {weights.map((weight, index) => <div key={index} className={`frame-pacing-stage frame-pacing-color-${index}`} style={{width: `${weight}%`}} aria-hidden="true" title={`${stageLabels[index]} · ${weight}%`}>{weight * width / 100 >= 49 && <span>{stageLabels[index]}</span>}</div>)}
      {boundaries.map((boundary, index) => <span key={`line-${index}`} className="frame-pacing-marker" style={{left: `${boundary}%`}} aria-hidden="true"/>)}
      {boundaries.map((boundary, index) => {
        const at = seconds ? `${seconds.slice(0, index + 1).reduce((sum, value) => sum + value, 0)} 秒` : `${boundary}%`;
        return <button key={index} type="button" role="slider" className={`frame-pacing-handle ${dragging === index ? 'is-dragging' : ''}`} disabled={disabled} aria-label={`${stageLabels[index]}与${stageLabels[index + 1]}分界`} aria-orientation="horizontal" aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End" aria-valuemin={0} aria-valuemax={100} aria-valuenow={boundary} aria-valuetext={`${stageLabels[index]}结束于 ${at}`} title={`${stageLabels[index]} / ${stageLabels[index + 1]} · ${at}`} style={{left: `clamp(13px, ${boundary}%, calc(100% - 13px))`, top: tops[index]}}
          onPointerDown={event => {
            if (disabled || event.button !== 0 || event.isPrimary === false || drag.current) return;
            const rect = track.current?.getBoundingClientRect(); if (!rect?.width) return;
            event.preventDefault(); event.stopPropagation();
            drag.current = {pointerId: event.pointerId, index, startX: event.clientX, width: rect.width, start: boundary, weights, handle: event.currentTarget};
            event.currentTarget.setPointerCapture(event.pointerId); setDragging(index);
          }}
          onPointerMove={event => {const active = drag.current; if (!active || active.pointerId !== event.pointerId) return; event.preventDefault(); onChange(moveFiveSceneBoundary(active.weights, active.index, active.start + (event.clientX - active.startX) / active.width * 100, total));}}
          onPointerUp={event => finish(event.pointerId)} onPointerCancel={event => finish(event.pointerId, true)} onLostPointerCapture={event => finish(event.pointerId)}
          onKeyDown={event => {
            if (event.key === 'Escape' && drag.current) {event.preventDefault(); event.stopPropagation(); finish(undefined, true); return;}
            if (drag.current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault(); event.stopPropagation();
            onChange(moveFiveSceneBoundary(weights, index, event.key === 'Home' ? 0 : event.key === 'End' ? 100 : boundary + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 5 : 1), total));
          }}><svg viewBox="0 0 20 23" width="19" height="22" fill="none" aria-hidden="true"><path d="M2 2h16v12l-8 7-8-7z" fill="var(--grip-face,var(--paper))" stroke="currentColor" strokeWidth="1.5"/><path d="M6 7h8M6 10h8" stroke="currentColor" strokeWidth="1.5"/></svg></button>;
      })}
    </div>
    <div className="frame-pacing-legend">{stageLabels.map((name, index) => <div key={name}><span className={`frame-pacing-dot frame-pacing-color-${index}`}/><strong>{name}</strong><span>{weights[index]}%{seconds ? ` · ${seconds[index]} 秒` : ''}</span></div>)}</div>
  </section>;
}
