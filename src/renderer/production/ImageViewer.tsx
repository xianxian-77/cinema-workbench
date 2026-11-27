import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Minus, Plus, RotateCcw, X } from "lucide-react";

type View = { scale: number; x: number; y: number };
const initialView: View = { scale: 1, x: 0, y: 0 };
const MAX_SCALE = 6;

/** A top-layer viewer so an editor's clipping, transforms and Escape handler cannot own it. */
export function ImageViewer({ src, onClose, onDownload, appearance }: { src: string; onClose: () => void; onDownload?: () => string | null | Promise<string | null>; appearance?: 'pixel' }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const fitRef = useRef({ width: 0, height: 0 });
  const viewRef = useRef(initialView);
  const dragRef = useRef<{ id: number; x: number; y: number; view: View } | null>(null);
  const [view, setView] = useState(initialView);
  const [fit, setFit] = useState(fitRef.current);
  const [dragging, setDragging] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState('');

  function update(next: View) {
    const stage = stageRef.current;
    if (!stage) return;
    const maxX = Math.max(0, (fitRef.current.width * next.scale - stage.clientWidth + 32) / 2);
    const maxY = Math.max(0, (fitRef.current.height * next.scale - stage.clientHeight + 32) / 2);
    const clamped = { ...next, x: Math.max(-maxX, Math.min(maxX, next.x)), y: Math.max(-maxY, Math.min(maxY, next.y)) };
    viewRef.current = clamped;
    setView(clamped);
  }

  function zoom(nextScale: number, clientX?: number, clientY?: number) {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const current = viewRef.current;
    const scale = Math.max(1, Math.min(MAX_SCALE, nextScale));
    const x = clientX === undefined ? 0 : clientX - rect.left - rect.width / 2;
    const y = clientY === undefined ? 0 : clientY - rect.top - rect.height / 2;
    const ratio = scale / current.scale;
    update({ scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio });
  }

  function measure() {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image?.naturalWidth) return;
    const ratio = Math.min(1, (stage.clientWidth - 32) / image.naturalWidth, (stage.clientHeight - 32) / image.naturalHeight);
    fitRef.current = { width: image.naturalWidth * ratio, height: image.naturalHeight * ratio };
    setFit(fitRef.current);
    update(viewRef.current);
  }

  async function download() {
    if (!onDownload || downloading) return;
    setDownloading(true);
    setDownloadStatus('');
    try {
      const saved = await onDownload();
      if (saved) setDownloadStatus('已保存');
    } catch (error) {
      setDownloadStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloading(false);
    }
  }

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const stage = stageRef.current!;
    const previous = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('[aria-label="关闭预览"]')?.focus({ preventScroll: true });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
      zoom(viewRef.current.scale * Math.exp(-delta * 0.0018), event.clientX, event.clientY);
    };
    // Wheel listeners must be non-passive; React's delegated wheel listener is passive.
    stage.addEventListener("wheel", wheel, { passive: false });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
      } else if (["+", "=", "-", "0", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const current = viewRef.current;
        if (event.key === "0") update(initialView);
        else if (event.key === "-") zoom(current.scale / 1.25);
        else if (event.key === "+" || event.key === "=") zoom(current.scale * 1.25);
        else update({ ...current, x: current.x + (event.key === "ArrowLeft" ? 40 : event.key === "ArrowRight" ? -40 : 0), y: current.y + (event.key === "ArrowUp" ? 40 : event.key === "ArrowDown" ? -40 : 0) });
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => {
      observer.disconnect();
      stage.removeEventListener("wheel", wheel);
      document.removeEventListener("keydown", keydown, true);
      dialog.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <dialog ref={dialogRef} className={appearance==='pixel'?'image-viewer image-viewer-pixel':'image-viewer'} aria-label="素材大图预览" onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => event.stopPropagation()}>
      <div
        ref={stageRef}
        className={`image-viewer-stage${view.scale > 1 ? " is-zoomed" : ""}${dragging ? " is-dragging" : ""}`}
        onDoubleClick={() => update(initialView)}
        onPointerDown={(event) => {
          if (event.button !== 0 || viewRef.current.scale <= 1) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view: viewRef.current };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (drag?.id !== event.pointerId) return;
          update({ ...drag.view, x: drag.view.x + event.clientX - drag.x, y: drag.view.y + event.clientY - drag.y });
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          dragRef.current = null;
          setDragging(false);
        }}
        onLostPointerCapture={() => { dragRef.current = null; setDragging(false); }}
      >
        <img ref={imageRef} src={src} alt="素材大图预览" draggable={false} onLoad={measure} style={{ width: fit.width || undefined, height: fit.height || undefined, transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />
      </div>
      <div className="image-viewer-tools" role="toolbar" aria-label="图片缩放">
        <button type="button" aria-label="缩小图片" title="缩小（−）" disabled={view.scale <= 1} onClick={() => zoom(view.scale / 1.25)}><Minus size={18} /></button>
        <output aria-label="缩放比例">{Math.round(view.scale * 100)}%</output>
        <button type="button" aria-label="放大图片" title="放大（+）" disabled={view.scale >= MAX_SCALE} onClick={() => zoom(view.scale * 1.25)}><Plus size={18} /></button>
        <span className="image-viewer-divider" />
        <button type="button" aria-label="复位缩放" title="复位（0 / 双击）" onClick={() => update(initialView)}><RotateCcw size={17} /></button>
        {onDownload && <><button type="button" aria-label="下载图片" title="下载原图" disabled={downloading} onClick={() => void download()}><Download size={17} /></button>{(downloadStatus || downloading) && <span className="image-viewer-download-status" role="status">{downloading?'正在保存…':downloadStatus}</span>}</>}
        <button type="button" className="image-viewer-close" aria-label="关闭预览" title="关闭（Esc）" onClick={onClose}><X size={18} /></button>
      </div>
    </dialog>, document.body,
  );
}
