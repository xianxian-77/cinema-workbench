import {ArrowRight,Check} from 'lucide-react';
import type {MouseEventHandler} from 'react';

export const toolNames = {
  style: '风格与 Skill',
  parameters: '创作参数',
  references: '上传参考图',
  revise: '定向修改',
} as const;
export type ToolKind = keyof typeof toolNames;
export type SlateTool = Exclude<ToolKind,'revise'>;

type ToolProps = {
  kind: ToolKind;
  summary?: string;
  saved?: boolean;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
};

export function WorkspaceTool({kind,summary,saved=false,disabled=false,onClick}:ToolProps) {
  const label = toolNames[kind];
  return <button className={`script-tool-entry tool-${kind}`} type="button" aria-haspopup="dialog"
    aria-label={saved ? label+'，已设置' : label} disabled={disabled} onClick={onClick}>
    <ScriptToolArtwork kind={kind}/>
    <span><strong>{label}</strong>{summary && <small>{summary}</small>}</span>
    {saved ? <Check className="script-saved-check" aria-hidden="true"/> : <ArrowRight size={16} className="script-tool-arrow" aria-hidden="true"/>}
  </button>;
}

export function ScriptToolArtwork({kind}:{kind:ToolKind}) {
  return <svg viewBox="0 0 96 76" className={`script-tool-art art-${kind}`} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    {kind==='style'?<>
      <path d="M22 15h50v42H22z" fill="var(--desk-teal)"/>
      <g className="art-style-front">
        <rect x="12" y="25" width="52" height="38" rx="3" fill="var(--paper)"/>
        <path d="M12 34h52"/><path d="M18 30h3m3 0h3"/>
        <rect x="18" y="41" width="10" height="14" fill="var(--desk-sun)"/>
        <rect x="32" y="41" width="10" height="14" fill="var(--desk-pink)"/>
        <rect x="46" y="41" width="10" height="14" fill="var(--desk-lilac)"/>
      </g>
    </>:kind==='parameters'?<><path d="M12 54h72v8H12z" fill="var(--desk-teal)"/><path d="M18 50a30 30 0 0 1 60 0" fill="var(--desk-sun)"/><path d="M24 47h5m38 0h5M32 28l4 5m12-12v7m16 0-4 5"/><g className="art-needle"><path d="m48 50 15-16" strokeWidth="3"/><circle cx="48" cy="50" r="4" fill="var(--paper)"/></g></>:kind==='references'?<><path className="ref-sheet-back" d="M19 13h62v49H19z" fill="var(--desk-teal)"/><g className="ref-sheet-front"><rect x="12" y="20" width="62" height="46" rx="3" fill="var(--paper)"/><circle cx="57" cy="33" r="5" fill="var(--desk-sun)"/><path d="m13 57 18-19 14 14 8-8 20 19H13z" fill="var(--desk-lilac)"/></g></>:<><path d="M17 17h55v49H17z" fill="var(--desk-sun)"/><path d="M12 10h55v49H12z" fill="var(--paper)"/><path d="M20 23h34M20 31h34M20 39h20"/><g className="art-pencil"><path d="m47 50 25-31 8 7-25 31-12 4z" fill="var(--desk-pink)"/><path d="m69 23 8 7M47 50l8 7"/></g><path className="art-star" d="m80 6 2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="var(--desk-teal)"/></>}
  </svg>;
}

export function PhotoStack(){
  return <svg viewBox="0 0 144 91" fill="none" stroke="var(--desk-line)" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <g className="ref-sheet-back"><path d="m53 11 70 7-6 55-70-7z" fill="var(--desk-teal)"/></g>
    <g className="ref-sheet-front"><path d="m23 24 66-9 8 55-66 9z" fill="var(--paper)"/><path d="m29 28 56-8 5 38-56 8z" fill="var(--desk-lilac)"/><circle cx="73" cy="33" r="6" fill="var(--desk-sun)"/><path d="m34 59 13-21 17 15 9-12 17 16-56 9z" fill="#9eb78d"/><path d="m38 72 21-3" /></g>
    <g transform="translate(105 62)"><rect x="-13" y="-13" width="26" height="26" rx="5" fill="var(--desk-sun)"/><path d="M-6 0H6M0-6V6" strokeWidth="2"/></g>
  </svg>;
}
