import {useEffect, useRef} from 'react';
import {generationArtwork, generationKind} from '../../shared/generation-artwork';
import type {mountGenerationMotion, MotionPhase} from './generation-motion.js';

export function GenerationMotion({title, className = '', startedAt, phase = 'running'}: {
  title: string; className?: string; startedAt?: number; phase?: MotionPhase;
}) {
  const host = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof mountGenerationMotion> | undefined>(undefined);
  const latestPhase = useRef(phase);
  latestPhase.current = phase;
  const kind = generationKind(title);
  const motionTitle = kind === 'image' ? '图片' : kind === 'video' ? '视频' : '文字';
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let disposed = false;
    void import('./generation-motion.js').then(module => {
      if (!disposed) motion.current = module.mountGenerationMotion(node, motionTitle, {startedAt, phase: latestPhase.current});
    }).catch(() => {});
    return () => {disposed = true;motion.current?.dispose();motion.current = undefined;};
  }, [motionTitle, startedAt]);
  useEffect(() => {motion.current?.setPhase(phase);}, [phase]);
  return <div className={'generation-motion ' + className} data-motion={kind} aria-hidden="true">
    <div ref={host} className="generation-motion-layer" />
    <div className="generation-motion-static" dangerouslySetInnerHTML={{__html:generationArtwork(motionTitle)}} />
  </div>;
}
