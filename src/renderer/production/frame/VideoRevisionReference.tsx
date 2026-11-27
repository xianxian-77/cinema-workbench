import {useState} from 'react';
import type {ProductionProject, ProductionTask} from '../../../shared/production-types';
import {videoRevisionReferences, type FrameVideoReferenceReplacement} from '../../../shared/frame-video-revision-reference';
import {Media} from '../shared';

interface Props {
  project: ProductionProject;
  task: ProductionTask;
  value?: FrameVideoReferenceReplacement;
  onChange: (choice: FrameVideoReferenceReplacement | undefined) => void;
  disabled?: boolean;
}

export function VideoRevisionReference({project, task, value, onChange, disabled}: Props) {
  const [open, setOpen] = useState(false);
  const slots = videoRevisionReferences(project, task);
  if (!slots.length) return null;
  const selectedSlot = slots.find(slot => slot.index === value?.index);
  const selected = selectedSlot?.alternatives.find(revision => revision.id === value?.revisionId);
  const key = (index: number, revisionId: string) => JSON.stringify([index, revisionId]);
  const selectedKey = selected && selectedSlot ? key(selectedSlot.index, selected.id) : '';
  return <details className="video-revision-reference" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{selectedSlot && selected ? `本次换图 · ${selectedSlot.asset.name} v${selected.number}` : '换一张参考图'}</summary>
    {open && <div>
      <label>本次重出使用的图片
        <select disabled={disabled} value={selectedKey} onChange={event => {
          if (!event.target.value) return onChange(undefined);
          const [index, revisionId] = JSON.parse(event.target.value) as [number, string];
          onChange({index, revisionId});
        }}>
          <option value="">沿用原视频的参考图</option>
          {slots.map(slot => <optgroup key={slot.index} label={`图片 ${slot.index + 1} · ${slot.asset.name}`}>
            {slot.alternatives.map(revision => <option key={revision.id} value={key(slot.index, revision.id)}>
              {slot.asset.name} · v{revision.number}{revision.changeRequest ? ' · ' + revision.changeRequest.slice(0, 36) : ''}
            </option>)}
          </optgroup>)}
        </select>
      </label>
      {selected && selectedSlot && <div className="video-revision-reference-pair">
        {task.inputImagePaths?.[selectedSlot.index] && <figure><figcaption>原视频用图</figcaption><Media projectId={project.id} path={task.inputImagePaths[selectedSlot.index]} expandable/></figure>}
        <figure><figcaption>本次用图 · v{selected.number}</figcaption><Media projectId={project.id} path={selected.imagePath} expandable/></figure>
      </div>}
    </div>}
  </details>;
}
