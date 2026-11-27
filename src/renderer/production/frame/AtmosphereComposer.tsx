import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {Aperture, Images, Sparkles} from 'lucide-react';
import {PlanChoice} from '../../app/PlanChoice';

/** Optical filters on a light table. This is an illustration of the tool, never a generated result. */
function FilterStudy({double}:{double:boolean}) {
  return <svg viewBox="0 0 200 152" className="filter-study" data-double={double} fill="none" stroke="#382d31" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
    <path d="m27 117 106 9 45-22-105-9z" fill="#a4a599" stroke="none"/>
    <g className="study-glass-back" transform="rotate(-13 91 70)"><rect x="29" y="30" width="105" height="83" rx="4" fill="#f3b4c9"/><rect x="36" y="37" width="91" height="63" fill="#decfe6"/><circle cx="95" cy="53" r="11" fill="#ffda72"/><path d="m36 88 29-17 17 7 22-15 23 12v25H36z" fill="#887794"/><path d="M38 106h19" /></g>
    <g transform="rotate(6 109 79)"><rect x="55" y="40" width="110" height="80" rx="4" fill="#fff3d9"/><path d="M62 47h96v58H62z" fill="#a3cebf"/><circle cx="126" cy="64" r="10" fill="#ffe08a"/><path d="m62 91 28-18 21 13 21-15 26 14v20H62z" fill="#608e84"/><path d="m75 53-7 0v7m82 33v6h-7" stroke="#fff8e6"/><path d="M64 112h23"/><circle cx="154" cy="112" r="2.2" fill="#f0adbe"/></g>
    <path d="M165 22v10m-5-5h10m-143 75 2 4m143-19 5-2"/><circle cx="35" cy="29" r="2" fill="#ffdc79"/>
  </svg>;
}
interface Props {count:1|2;notes:string;references:string[];busy:boolean;disabled:boolean;progress:string;onCount:(n:1|2)=>void;onNotes:(s:string)=>void;onGenerate:()=>void;}
export function AtmosphereComposer({count,notes,references,busy,disabled,progress,onCount,onNotes,onGenerate}:Props) {
  const notesTooLong=[...notes].length>FRAME_PRODUCT_CAPACITY.instructionChars;
  return <section className="mood-desk" aria-label="氛围图设计">
    <header className="mood-bar"><Aperture size={17}/><h3>氛围取景</h3><i aria-hidden="true"/></header>
    <div className="mood-body"><div className="mood-glass"><FilterStudy double={count===2}/><div className="mood-swatches" aria-hidden="true"><i/><i/><i/><i/></div></div>
    <div className="mood-controls"><label><span>氛围要求 <small>选填</small></span><textarea aria-label="氛围补充要求" rows={2} disabled={busy} value={notes} onChange={e=>onNotes(e.target.value)} placeholder="雨后的清晨，侧逆光…"/>{notesTooLong&&<small role="alert">超过 {FRAME_PRODUCT_CAPACITY.instructionChars} 字，全文已保留，请分批整理。</small>}</label>
    {references.length>0&&<details className="mood-refs"><summary><Images size={14}/>相关资产 · {references.length}</summary><p>只上传当前镜头实际使用的资产图；其他素材仅按文字资料参与，不会把整个资产库作为图片参考。</p><div>{references.map(name=><span key={name}>{name}</span>)}</div></details>}
    <div className="mood-actions"><div role="group" aria-label="氛围图数量">{([1,2] as const).map(n=><PlanChoice key={n} active={n===count} disabled={busy} onClick={()=>onCount(n)}>{n} 张</PlanChoice>)}</div>
    <button type="button" className="mood-generate" disabled={disabled||busy||notesTooLong} onClick={onGenerate}><Sparkles size={15}/>{busy?progress:'生成氛围图'}</button></div></div></div>
  </section>;
}
