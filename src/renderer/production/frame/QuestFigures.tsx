import type {FrameStage} from '../../../shared/frame-types';

/* All characters share the small robot's ink outline and flat printed colour. */
export function QuestRobot({action}:{action:'fight'|'walk'|'dig'}){
  return <svg className={'quest-robot robot-'+action} viewBox="0 0 48 48" fill="none" stroke="var(--desk-line)" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g className="quest-robot-body">
      <path d="m16 17-2-6 5-3"/><circle cx="20" cy="7" r="2.1" fill="var(--desk-sun)"/>
      <path d="M9 20H5v8h4" fill="var(--desk-sun)"/><rect x="9" y="17" width="20" height="14" rx="3" fill="var(--desk-teal)"/>
      <path d="M14 21h11v5H14z" fill="#384348"/><path d="M18 23h1m4 0h1" stroke="#a3ead3"/>
      <path d="m14 31-2 6H9" className="quest-boot-back"/><path d="m23 31 3 6h4" className="quest-boot-front"/>
      {action==='dig' ? <g className="quest-spade">
        <path className="quest-dig-hand" d="m27 25 4 2 3-2" strokeWidth="2.4"/>
        <path d="m29 22 11 12" stroke="#916a49" strokeWidth="2.8"/>
        <path d="m36 33 5-4 5 5-1 5-5-1z" fill="#9eafb4"/>
        <path d="m39 33 3 3"/><g className="quest-earth"><path d="m41 38 2-1m3-2 1-1" stroke="#927254"/></g>
      </g> : <g className="quest-sword"><path d="m27 26 5-1 3-4" strokeWidth="2.4"/><path d="m33 22 2.7 1.5 6.8-13.8-.3-5.5-3.8 3.9z" fill="#fff4cd"/><path d="m31 20 7 3" strokeWidth="2.5"/></g>}
      {action==='dig'&&<g className="quest-joy"><path d="m11 27-7-5-2-5m25 10 6-5 2-4" strokeWidth="2.4"/><path d="m15 23 2-2 2 2m2 0 2-2 2 2" stroke="#a3ead3"/><path d="M17 28q3 3 6 0"/></g>}
    </g>
  </svg>;
}
export function QuestMonster({stage,dead}:{stage:FrameStage;dead:boolean}){
  return <svg className={'quest-monster monster-'+stage} viewBox="0 0 64 54" stroke="var(--desk-line)" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" fill="none" aria-hidden="true">
    {stage==='script'&&<>
      <path d="m23 36-4 8h9m11-9 5 8h-8"/><path d="M13 33c-2-7 2-14 9-16l2-9 6 6 7-4 3 6c8 1 13 7 12 15-1 9-9 13-20 13-11 0-19-3-19-11Z" fill="#f2a9aa"/>
      <path d="M20 29h4m18 1h4" stroke="#c77273"/>
    </>}
    {stage==='shots'&&<>
      <path d="m19 32-8 4-4 6m13-4-5 7m29-12 9 3 5 7m-13-4 5 7"/><path d="M14 31c0-11 6-19 17-20 10 0 19 8 19 19l-2 9c-10 6-23 6-31-1Z" fill="#e3bd60"/>
      <path d="m22 15-3-6 3-4m19 11 5-7-1-4"/><path d="M32 12v9m-8-6-4 5m21-5 3 5"/>
    </>}
    {stage==='assets'&&<>
      <path d="m13 37-6-4 5-11 8 2m28 0 8-5 5 15-8 5" fill="#94bcab"/>
      <path d="m13 32 3-14 10-9 14-2 11 13-2 22-12 2-3-5-5 5-12-2z" fill="#9dd6bf"/><path d="m26 9 1 11 7-6 6-7m-24 16 8 3m16 9 8-5"/>
    </>}
    {stage==='prompts'&&<>
      <path d="m16 30-12-13 11 1-1-9 12 9m20 7L60 9l-1 14 4 2-11 12" fill="#b49aca"/>
      <path d="m15 21 6-13 7 9 10-2 8-10 4 14 4 10-5 13-11 3-7-4-8 3-10-9z" fill="#cfb3dd"/><path d="m21 33 8 2m9-1 7-3"/>
    </>}
    {stage==='video'&&<>
      <path d="m10 35-4-6 2-7 9 3m36-2 7-3 2 11-7 5" fill="#8fa9c2"/>
      <path d="m12 29 2-12L8 9l13 2 7-6 6 7 13-7 4 9 9 4-4 20-12 6-4-4-12 4-14-4z" fill="#a5cbe0"/>
      <path d="m20 15 4 4m16-5 5 4M24 36h15m-11 0v4m7-4v3"/>
    </>}
    {stage==='edit'&&<>
      <path d="m13 22-8-7 11 1-2-12 11 9 8-9 5 9 14-9-1 11 10-2-6 11 6 12-11 1-6 9-10-3-10 4-6-9-11 2 5-10z" fill="#e08c77"/>
      <path d="m15 24 8-5 9 1 10-2 9 5-1 10-9 6-10-2-8 2-8-7z" fill="#f3bc8d"/><path d="M22 15h3m11 0h3m8 2h2" stroke="var(--paper)" strokeWidth="2.8"/>
    </>}
    {dead?<g><path d="m22 24 5 4m0-4-5 4m13-4 5 4m0-4-5 4"/></g>:<><path d="M23 25v3m14-3v3" strokeWidth="3"/><path d="m28 32 3 1 3-2"/></>}
  </svg>;
}
export function BattleCloud(){
  return <svg className="quest-cloud" viewBox="0 0 104 65" fill="none" stroke="var(--desk-line)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <g className="cloud-escape-left"><path d="m25 35-12-6-4 3-5-1 3-6 5-2 12 5z" fill="var(--desk-teal)"/>
      <path d="m20 23-5-11 4-4"/><circle cx="20" cy="7" r="2.5" fill="var(--desk-sun)"/></g>
    <g className="cloud-escape-right"><path d="m75 34 10-7 4-6 2 3 4-1-2 7-13 10z" fill="var(--foe-color,#e5aa91)"/>
      <path d="m70 25 14-17 5-3-1 6-15 16z" fill="#ffedb8"/><path d="m69 23 7 5" strokeWidth="2.4"/></g>
    <g className="cloud-puff"><path d="M21 46c-10 1-16-7-12-14-3-6 1-13 8-14 1-7 9-11 16-8 5-8 15-10 22-5 6-3 15-1 18 5 8-1 15 5 14 12 9 4 11 14 4 20 1 9-8 15-16 12-5 7-17 8-23 3-8 5-17 4-22-1-6 1-11-4-9-10z" fill="#fffdf6"/>
      <g className="cloud-swirl" stroke="#a49a91"><path d="M16 32q3-9 12-6m3-8q5-7 12-1m15 0q10-3 13 5m4 10q10 3 5 10M41 46q8 7 15 0M24 39q5 6 11 2"/></g>
    </g>
    <path className="quest-clash" d="m9 17-5-4m69-9 4-3m17 15 6-2" strokeWidth="2"/>
    <g className="cloud-satellites" fill="#fffdf6"><circle cx="5" cy="44" r="2.3"/><circle cx="99" cy="39" r="2"/><path d="M84 57q4-3 6 0-3 4-6 0z"/></g>
  </svg>;
}
export function QuestChest(){
  return <svg className="quest-chest" viewBox="0 -10 32 38" fill="none" stroke="var(--desk-line)" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 15h24v10H4z" fill="var(--desk-sun)"/><path d="M5 19h22"/>
    <path className="quest-chest-inside" d="m5 14 5-4 13 1 4 3z" fill="#fff5bc"/>
    <g className="quest-chest-lid"><path d="m4 15 1-8 3-4h17l3 4-1 8z" fill="#f2be59"/><path d="M9 4v10m13-10v10"/><rect x="14" y="13" width="5" height="6" rx="1" fill="var(--desk-teal)"/></g>
    <path className="loot-glint" d="m24 3 1-3 1 3 3 1-3 1-1 3-1-3-3-1z" fill="#fff5bc" strokeWidth="1"/>
  </svg>;
}
export function QuestLoot(){
  return <span className="quest-loot-scene" aria-hidden="true">
    <span className="quest-loot-chest"><QuestChest/></span>
    <svg className="quest-loot-soil" viewBox="0 0 34 8" fill="#ab9e83" stroke="var(--desk-line)" strokeWidth=".7"><path d="m1 6 5-3 5 1 5-3 5 3 6-1 6 3"/></svg>
    <span className="quest-loot-robot"><QuestRobot action="dig"/></span>
    <svg className="quest-hearts" viewBox="0 0 36 28" fill="var(--desk-pink)" stroke="var(--desk-line)" strokeWidth="1">
      <path className="loot-heart-one" d="M6 14C-3 8 1 1 6 5c5-5 11 2 0 9Z"/>
      <path className="loot-heart-two" d="M24 25c-13-9-7-18 0-12 7-6 15 4 0 12Z"/>
    </svg>
  </span>;
}
