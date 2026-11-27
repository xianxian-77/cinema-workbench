/** Home-only margin vignette. The bin, arms and feet move on one rig. */
export function RailCatcher({onTrash,expanded}:{onTrash:()=>void;expanded:boolean}){
  const gear=<g><path d="m-2-6 3-.5 1 1.8 1.8.8 1.7-.5L7-2l-1.5 1.5v1.8l1.2 1.5L5 5.4l-1.9-.5L1.6 6l-.7 1.3-3-.1-.7-1.7-1.7-.7-1.6.3-1.5-2.6 1.3-1.6v-1.6l-1.2-1.4L-6-4.7l1.8.4 1.5-.7z" fill="var(--desk-sun)"/><circle r="2.2" fill="var(--paper)"/></g>;
  return <div className="desk-rail-catcher"><svg aria-hidden="true" viewBox="0 0 78 148" fill="none" stroke="var(--desk-line)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" focusable="false">
    <path d="M5 139h49m5-1h11" stroke="#a6a08a"/>
    <g transform="translate(34 8)"><g className="rail-gear-left">{gear}</g></g>
    <g transform="translate(59 8)"><g className="rail-gear-right">{gear}</g></g>
    <g className="rail-catch-walk"><g className="rail-catch-weight">
      <path d="m17 128-1 9h-5m16-9 2 9h5" strokeWidth="3.4"/>
      <rect x="12" y="112" width="19" height="17" rx="3" fill="var(--desk-teal)"/><path d="M16 119h7"/>
      <path d="m22 99 1-7 4-3"/><rect x="25" y="86" width="5" height="5" rx="1" fill="var(--desk-sun)"/>
      <rect x="8" y="98" width="27" height="17" rx="4" fill="var(--paper)"/><path d="M14 102h18v8H14z" fill="var(--desk-line)"/><path d="m21 105 2-1m5 1 2-1" stroke="var(--desk-teal)" strokeWidth="2"/>
      <path d="m30 116 5-6 5 1" strokeWidth="3"/>
      <g className="rail-catch-bin"><path d="m35 111 2 18h17l2-18" fill="var(--desk-lilac)"/><path d="M33 107h25v5H33z" fill="var(--desk-pink)"/><path d="m42 117 1 7m5-7v7"/></g>
      <path d="m13 116 6 9 16-6" strokeWidth="3"/><path d="m33 117 4-1 1 4-4 1z" fill="var(--paper)"/>
    </g></g>
  </svg><button className="rail-trash-hit" type="button" title="回收站" aria-label="打开回收站" aria-haspopup="dialog" aria-expanded={expanded} onClick={onTrash}/></div>;
}
