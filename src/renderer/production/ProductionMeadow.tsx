import {useEffect,useRef,useState} from 'react';

/** A quiet scene in the document flow. Decorative art has no pointer or keyboard surface. */
export function ProductionMeadow(){
  const ref=useRef<HTMLDivElement>(null),[playing,setPlaying]=useState(false);
  useEffect(()=>{
    const element=ref.current;if(!element)return;
    let visible=false;const sync=()=>setPlaying(visible&&!document.hidden);
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
    observer.observe(element);document.addEventListener('visibilitychange',sync);
    return ()=>{observer.disconnect();document.removeEventListener('visibilitychange',sync);};
  },[]);
  return <div className="production-meadow" aria-hidden="true" ref={ref} data-playing={playing}>
    <svg viewBox="0 0 420 78" fill="none" stroke="var(--desk-line)" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" focusable="false">
      <path d="M2 67q15-5 35-3h58l15-2h37l10 2h89l14-2h39l15 2h39l9-2h38l18 4v6H2z" fill="#d0dbac" stroke="none"/>
      <path d="M4 65h30m8-2h27m19 1h43m21 0h42m35 0h32m17-1h39m53 1h38" stroke="#827e63"/>
      {[18,79,135,242,292,364,394].map((x,i)=><g key={x} transform={`translate(${x} ${66-i%3})`}><path d="m-5 0-2-4 5 3 1-7 3 7 4-3-2 4" fill="#a8c78c" strokeWidth="1.1"/></g>)}
      <g transform="translate(49 62)"><g className="meadow-robot-walk"><g className="meadow-robot-facing">
        <g className="meadow-robot-bend">
          <path d="m-6-8-2 7h-5m16-7 3 7h5" strokeWidth="3.5"/>
          <rect x="-9" y="-19" width="19" height="13" rx="3" fill="var(--desk-teal)"/>
          <path d="M-5-13h6" strokeWidth="2"/>
          <path d="M-1-33v-6l4-2"/><circle cx="4" cy="-41" r="2.5" fill="var(--desk-sun)"/>
          <rect x="-13" y="-33" width="27" height="17" rx="4" fill="var(--paper)"/>
          <rect x="-7" y="-29" width="18" height="8" rx="2" fill="var(--desk-line)"/>
          <path d="M-2-27v3m8-3v3" stroke="var(--desk-teal)" strokeWidth="2.4"/>
          <path d="m-10-16-5 4 2 5" strokeWidth="3"/>
          <g className="meadow-claw"><path d="m9-16 5 4 5-4" strokeWidth="3"/><path d="m17-16 4-2 2 3" /></g>
        </g>
      </g></g></g>
      <g transform="translate(123 58)"><g className="meadow-gear-route"><g className="meadow-gear-turn"><path d="m-2-7 4 0 .8 2 1.7.9 2-.2 1.6 3-1.6 1.5v2l1.2 1.6-2 2.7-2-.7-1.7 1-.6 2H-2l-.7-2-1.8-.8-1.8.4-1.8-3 1.5-1.5v-2L-8-.8l1.8-3 2 .5 1.6-1z" fill="var(--desk-sun)"/><circle r="2.5" fill="var(--paper)"/></g></g></g>
      <g transform="translate(207 62)"><path d="m-11-24 2 24H9l3-24z" fill="var(--desk-lilac)"/><path d="M-3-18v12m6-12v12" strokeWidth="1.5"/>
        <g className="meadow-bin-lid"><path d="M-14-28h28v4h-28z" fill="var(--desk-pink)"/><path d="M-5-28v-3H5v3"/></g>
      </g>
      <g transform="translate(303 61)"><g className="meadow-sheep-walk"><g className="meadow-sheep-facing">
        <path d="m-10-7-2 8m9-8-1 8m9-9 2 9m4-9 2 8" strokeWidth="2.7"/>
        <path d="M-16-12q-5-1-5-5l6 1" fill="var(--paper)"/>
        <path d="M-16-9q-4-5 1-9-1-6 5-7 3-5 8-2 4-4 9 0 6-1 8 4 6 1 5 7 4 4-1 8-2 6-8 4-3 4-8 1-6 3-9-2-6 1-7-4z" fill="var(--paper)"/>
        <g className="meadow-sheep-head"><path d="M11-20q3-4 8-1l7 7q2 4-3 7-6 3-11-4z" fill="#e7c49e"/><path d="M13-20q-6-5-9-2 2 5 9 5z" fill="var(--desk-pink)"/>
        <path d="M11-22q0-5 5-4 4-2 6 2l-1 4-4-1-3 2z" fill="var(--paper)"/><circle cx="20" cy="-15" r="1.3" fill="var(--desk-line)" stroke="none"/><path d="m24-11 2-1"/></g>
      </g></g></g>
    </svg>
  </div>;
}
