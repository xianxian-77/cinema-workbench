import {useRef} from 'react';
import {Check} from 'lucide-react';
import type {FramePromptTask} from '../../../shared/frame-types';
import {useProgramProcessingMotion} from './useProgramProcessingMotion';

/** This scene observes saved output only. It never starts or advances a task. */
export function ProgramProcessingScene({task}:{task:FramePromptTask}){
  const scene=useRef<HTMLDivElement>(null);
  const moving=useProgramProcessingMotion(scene,task);
  const total=task.totalSegments;
  const count=total?`${Math.min(total,(task.segmentIndex>=0?task.segmentIndex:task.completedSegments)+1)} / ${total}`:'···';
  return <div ref={scene} className="program-processing-scene" data-motion={moving?'running':'paused'} data-status={task.status} aria-hidden="true">
    <div hidden>
      {['script','shots','assets'].map(stage=><span key={stage} className="program-coin-template" data-source={stage}>
        <svg viewBox="0 0 40 40" fill="none" stroke="#44343c" strokeWidth="1.5" strokeLinejoin="round">
          <ellipse cx="21.5" cy="21.5" rx="16" ry="17" fill="#bfa667"/>
          <circle cx="19" cy="18.5" r="16" fill="#ffdb68"/>
          <circle cx="19" cy="18.5" r="11.5" stroke="#b88d3d"/>
          <path d="m19 10 2.2 6.2 6.3 2.3-6.3 2.3L19 27l-2.2-6.2-6.3-2.3 6.3-2.3Z" fill="#fff3b0"/>
          <path d="m8 7 2 2m-5 5 3 1" stroke="#fff7eb" strokeWidth="2"/>
        </svg>
      </span>)}
    </div>
    <div className="program-processing-studio">
      <svg viewBox="0 0 360 165" fill="none" stroke="#44343c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <g className="program-robot-body">
          <rect x="109" y="107" width="41" height="32" rx="7" fill="#51c5b5"/>
          <path d="M119 117H136M119 124H128"/>
          <g className="program-robot-hand back"><path d="M144 112L163 128L184 124" strokeWidth="5"/><circle cx="184" cy="124" r="4" fill="#fff7eb"/></g>
          <g className="program-robot-head">
            <path d="M129 69V59L137 53"/><circle cx="138" cy="51" r="4" fill="#ffdb68"/>
            <path d="M105 81H100V94H105M150 81H155V94H150" fill="#ffdb68"/>
            <rect x="104" y="70" width="47" height="37" rx="9" fill="#fff7eb"/>
            <rect x="110" y="77" width="35" height="20" rx="5" fill="#44343c"/>
            <g className="program-robot-eyes" stroke="#51c5b5" strokeWidth="4"><path d="M120 84V89M135 84V89"/></g>
            <path d="M123 102H133"/>
            <g className="program-robot-startle" strokeWidth="2"><path d="M94 63L88 55M99 58L98 48M106 56L112 48"/></g>
          </g>
          <g className="program-robot-hand front"><path d="M115 112L136 130L169 125" strokeWidth="5"/><circle cx="169" cy="125" r="4" fill="#fff7eb"/></g>
        </g>
        <path d="M98 137H301V145H98Z" fill="#ffdb68"/>
        <path d="M226 108V126H248V108M216 129H261" fill="#e1d4f3"/>
        <rect x="189" y="47" width="105" height="66" rx="7" fill="#a99ba9" stroke="none"/>
        <rect x="185" y="43" width="105" height="66" rx="7" fill="#e1d4f3"/>
        <rect x="192" y="50" width="91" height="49" rx="2" fill="#44343c"/>
        <g className="program-computer-lines" stroke="#51c5b5"><path d="M201 62H219M201 70H228M201 78H212"/><path d="M201 86H223" stroke="#ffdb68"/></g>
        <circle cx="238" cy="104" r="1" fill="#44343c"/>
        <path d="M165 128H202L210 133H161Z" fill="#fff7eb"/>
        <path d="M170 130H198" strokeWidth="1"/>
        <rect x="248" y="137" width="29" height="5" rx="2" fill="#44343c"/>
        <g className="program-computer-sheet"><path d="M251 139H274V157L270 161H251Z" fill="#fff7eb"/><path d="M256 146H269M256 151H265" strokeWidth="1.5"/></g>
      </svg>
      <span className="program-processing-monitor">{task.status==='completed'?<Check size={16}/>:count}</span>
      <span className="program-processing-inlet"/>
      <span className="program-processing-outlet"/>
    </div>
  </div>;
}
