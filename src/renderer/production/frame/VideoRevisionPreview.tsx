import {useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {Media} from '../shared';

export function VideoRevisionPreview({projectId, path, onClose}: {projectId: string; path: string; onClose: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({preventScroll: true});
    };
  }, []);

  return createPortal(
    <dialog ref={ref} className="video-revision-preview" aria-label="视频预览"
      onCancel={event => {event.preventDefault(); onClose();}}
      onKeyDown={event => {if (event.key === 'Escape') event.stopPropagation();}}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}>
      <header><strong>新视频</strong>
        <button type="button" className="frame-icon-button" aria-label="关闭预览" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="video-revision-screen"><Media projectId={projectId} path={path} video autoPlay eager/></div>
    </dialog>, document.body);
}
