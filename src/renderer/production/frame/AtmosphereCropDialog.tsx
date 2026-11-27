import {useState, type PointerEvent} from 'react';
import {ArrowLeft, ArrowRight, Check, Grid3X3, Scissors} from 'lucide-react';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {ProductionAction} from '../../../shared/production-commands';
import {Button, Media} from '../shared';
import {ScriptDialog} from './ScriptDialog';

type Panel=NonNullable<ProductionAsset['atmospherePanel']>;
type Dimensions={width:number;height:number};
type Guides=[number,number];
const defaults:Guides=[1/3,2/3];

function panelOrder(projectId:string):string[]{
  try{const value:unknown=JSON.parse(localStorage.getItem(`frame-atmosphere-order:${projectId}`)||'[]');return Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[];}
  catch{return [];}
}

function rectangles({width,height}:Dimensions,columns:Guides,rows:Guides):Panel['rect'][] {
  const edges=(size:number,guides:Guides)=>{
    const first=Math.min(size-2,Math.max(1,Math.round(guides[0]*size)));
    return [0,first,Math.min(size-1,Math.max(first+1,Math.round(guides[1]*size))),size];
  };
  const x=edges(width,columns),y=edges(height,rows);
  return y.slice(0,3).flatMap((top,row)=>x.slice(0,3).map((left,column)=>({left,top,width:x[column+1]-left,height:y[row+1]-top})));
}

export function AtmosphereCropDialog({project,selectedIds,run,apply,onClose,applyDisabled}:{project:ProductionProject;selectedIds:string[];run:(action:ProductionAction,payload?:Record<string,unknown>)=>Promise<unknown>;apply:(panels:Panel[])=>Promise<boolean>;onClose:()=>void;applyDisabled:boolean}) {
  const boards=project.assets.filter(asset=>asset.purpose==='atmosphere'&&!asset.atmospherePanel&&asset.sourceEpisodeId===project.id&&asset.revisions.some(revision=>revision.imagePath));
  const [boardId,setBoardId]=useState(boards[0]?.id||'');
  const [extra,setExtra]=useState<ProductionAsset[]>([]);
  const [order,setOrder]=useState(()=>panelOrder(project.id));
  const [selected,setSelected]=useState(()=>new Set(selectedIds));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const board=boards.find(asset=>asset.id===boardId)||boards[0];
  const gallery=[...new Map([...project.assets,...extra].filter(asset=>asset.atmospherePanel&&asset.sourceEpisodeId===project.id&&asset.revisions.some(revision=>revision.imagePath)).map(asset=>[asset.id,asset])).values()];
  const ranks=new Map(order.map((id,index)=>[id,index]));
  gallery.sort((a,b)=>(ranks.get(a.id)??Infinity)-(ranks.get(b.id)??Infinity));
  const chosen=gallery.filter(asset=>selected.has(asset.id));
  const move=(index:number,offset:number)=>{
    const ids=gallery.map(asset=>asset.id),next=index+offset;
    if(next<0||next>=ids.length)return;
    [ids[index],ids[next]]=[ids[next],ids[index]];
    setOrder(ids);try{localStorage.setItem(`frame-atmosphere-order:${project.id}`,JSON.stringify(ids));}catch{}
  };
  const perform=async(work:()=>Promise<void>)=>{
    if(busy)return;
    setError('');setBusy(true);
    try{await work();}catch(reason){setError(reason instanceof Error?reason.message:'未保存，请重试。');}finally{setBusy(false);}
  };
  const crop=(panels:Panel[])=>perform(async()=>{
    const result=await run('frame.atmosphere.crop',{panels});
    if(!Array.isArray(result))throw new Error('裁图未保存，请重试。');
    setExtra(previous=>[...new Map([...previous,...result as ProductionAsset[]].map(asset=>[asset.id,asset])).values()]);
  });
  return <ScriptDialog title="氛围裁图" className="atmosphere-crop-dialog" busy={busy} onClose={onClose} footer={<>
    <span role={error?'alert':'status'}>{error||`已选 ${chosen.length} 张`}</span>
    <button className="script-primary" disabled={busy||applyDisabled} onClick={()=>void perform(async()=>{
      if(!await apply(chosen.map(asset=>asset.atmospherePanel!)))throw new Error('未应用到本段，请重试。');
      onClose();
    })}><Check size={16}/>应用到本段</button>
  </>}>
    <div className="atmosphere-crop-layout">
      <section aria-label="氛围原图">
        {board&&<><label className="frame-field">氛围原图<select value={board.id} disabled={busy} onChange={event=>setBoardId(event.target.value)}>{boards.map(asset=><option value={asset.id} key={asset.id}>{asset.name}</option>)}</select></label><CropBoard key={board.id} board={board} projectId={project.id} busy={busy} onCrop={crop}/></>}
      </section>
      <section aria-label="已裁氛围图" className="atmosphere-crop-gallery">
        <h3>已裁氛围图</h3>
        {!gallery.length&&<p className="frame-muted">还没有裁图</p>}
        <div className="atmosphere-crop-thumbs">{gallery.map((asset,index)=>{
          const revision=asset.revisions.find(item=>item.id===asset.adoptedRevisionId)||asset.revisions[0];
          return <div key={asset.id} className="atmosphere-crop-thumb">
            <button type="button" aria-label={`裁图 ${index+1}`} aria-pressed={selected.has(asset.id)} disabled={busy} onClick={()=>setSelected(previous=>{
              const next=new Set(previous);if(next.has(asset.id))next.delete(asset.id);else next.add(asset.id);return next;
            })}><Media projectId={project.id} path={revision.imagePath}/><span>{index+1}{selected.has(asset.id)&&<Check size={13}/>}</span></button>
            <div><button type="button" aria-label={`前移裁图 ${index+1}`} title="前移" disabled={busy||index===0} onClick={()=>move(index,-1)}><ArrowLeft size={14}/></button><button type="button" aria-label={`后移裁图 ${index+1}`} title="后移" disabled={busy||index===gallery.length-1} onClick={()=>move(index,1)}><ArrowRight size={14}/></button></div>
          </div>;
        })}</div>
      </section>
    </div>
  </ScriptDialog>;
}

function CropBoard({board,projectId,busy,onCrop}:{board:ProductionAsset;projectId:string;busy:boolean;onCrop:(panels:Panel[])=>Promise<void>}) {
  const revisions=board.revisions.filter(revision=>revision.imagePath);
  const [revisionId,setRevisionId]=useState(revisions.find(revision=>revision.id===board.adoptedRevisionId)?.id||revisions[0].id);
  const revision=revisions.find(item=>item.id===revisionId)||revisions[0];
  return <><label className="frame-field">原图版本<select value={revision.id} disabled={busy} onChange={event=>setRevisionId(event.target.value)}>{revisions.map(item=><option key={item.id} value={item.id}>v{item.number}</option>)}</select></label>
    <CropGuides key={revision.id} projectId={projectId} imagePath={revision.imagePath} busy={busy} onCrop={rects=>onCrop(rects.map(rect=>({assetId:board.id,revisionId:revision.id,rect})))}/></>;
}

function CropGuides({projectId,imagePath,busy,onCrop}:{projectId:string;imagePath:string;busy:boolean;onCrop:(rects:Panel['rect'][])=>Promise<void>}) {
  const [size,setSize]=useState<Dimensions>();
  const [columns,setColumns]=useState<Guides>(defaults),[rows,setRows]=useState<Guides>(defaults);
  const [cell,setCell]=useState<number>();
  const cells=size&&size.width>=3&&size.height>=3?rectangles(size,columns,rows):[];
  const move=(vertical:boolean,index:number,value:number)=>{
    const update=(previous:Guides):Guides=>index===0?[Math.max(.01,Math.min(previous[1]-.01,value)),previous[1]]:[previous[0],Math.min(.99,Math.max(previous[0]+.01,value))];
    (vertical?setColumns:setRows)(update);
  };
  const drag=(event:PointerEvent<HTMLButtonElement>,vertical:boolean,index:number)=>{
    const bounds=event.currentTarget.parentElement!.getBoundingClientRect();
    move(vertical,index,vertical?(event.clientX-bounds.left)/bounds.width:(event.clientY-bounds.top)/bounds.height);
  };
  return <>
    <div className="atmosphere-crop-board" onLoadCapture={event=>{
      if(event.target instanceof HTMLImageElement)setSize({width:event.target.naturalWidth,height:event.target.naturalHeight});
    }}>
      <Media projectId={projectId} path={imagePath} eager/>
      {size&&cells.map((rect,index)=><button type="button" key={index} className="atmosphere-crop-cell" aria-label={`原图第 ${index+1} 格`} aria-pressed={index===cell} disabled={busy} onClick={()=>setCell(index)} style={{left:`${rect.left/size.width*100}%`,top:`${rect.top/size.height*100}%`,width:`${rect.width/size.width*100}%`,height:`${rect.height/size.height*100}%`}}/>)}
      {cells.length>0&&[true,false].flatMap(vertical=>(vertical?columns:rows).map((value,index)=><button type="button" key={`${vertical}:${index}`} role="slider" aria-label={`第 ${index+1} 条${vertical?'纵':'横'}线`} aria-valuemin={1} aria-valuemax={99} aria-valuenow={Math.round(value*100)} className={`atmosphere-crop-guide ${vertical?'vertical':'horizontal'}`} disabled={busy} style={vertical?{left:`${value*100}%`}:{top:`${value*100}%`}}
        onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);drag(event,vertical,index);}}
        onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))drag(event,vertical,index);}}
        onKeyDown={event=>{
          const backwards=vertical?'ArrowLeft':'ArrowUp',forwards=vertical?'ArrowRight':'ArrowDown';
          if(event.key===backwards||event.key===forwards){event.preventDefault();move(vertical,index,value+(event.key===backwards?-.01:.01));}
        }}/>))}
    </div>
    <div className="button-row atmosphere-crop-actions">{size&&<small>{size.width} × {size.height}</small>}
      <Button disabled={busy||!cells.length} onClick={()=>{setColumns(defaults);setRows(defaults);}}>重置分隔线</Button>
      <Button disabled={busy||cell===undefined||!cells[cell]} onClick={()=>{if(cell!==undefined&&cells[cell])void onCrop([cells[cell]]);}}><Scissors size={15}/>裁选中格</Button>
      <Button disabled={busy||!cells.length} onClick={()=>void onCrop(cells)}><Grid3X3 size={15}/>裁全部九格</Button>
    </div>
  </>;
}
