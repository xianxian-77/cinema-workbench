import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ShotDesk,type DeskShot} from '../../src/renderer/production/frame/ShotDesk';
import {FramePacing} from '../../src/renderer/production/frame/FramePacing';
const places=['厨房台面','冰箱冷藏层','微波炉腔内','纸盒边缘','厨房台面'];
const actions=['红虫从盘边探头，米虫沿纸沿挪动。','蛾子落在纸盒边缘，三只虫朝前方看去。','冷风将纸沿掀起，米虫缩回触角。','三只虫同时后撤，在窄缝前停住。','热流掠过纸盒，红虫抬头，双眼紧盯前沿。'];
const rows:DeskShot[]=Array.from({length:10},(_,i)=>({id:`shot-${i}`,stage:Math.floor(i/2)+1,groupId:`scene-${Math.floor(i/2)}`,scene:`第${Math.floor(i/2)+1}场 · ${places[Math.floor(i/2)]} DAY`,title:actions[Math.floor(i/2)],source:'纸沿微微颤动。红虫抬头，米虫攥住一粒米，蛾子收起翅膀。',action:actions[Math.floor(i/2)]+(i%2?' 米虫回头看向红虫，触角轻轻晃动。':''),duration:2,dialogue:[]}));
let update:(legacy:boolean)=>void;
declare global {interface Window{__fiveSceneTest:{legacy:(value:boolean)=>void;weights:()=>number[]}}}
let latestWeights=[4,13,31,38,14];
window.__fiveSceneTest={legacy:value=>update(value),weights:()=>latestWeights};
function Fixture(){const [legacy,setLegacy]=useState(false),[weights,setWeights]=useState(latestWeights);update=setLegacy;return <><section className="shot-workspace"><header className="shot-head"><h2>镜头拆解</h2></header><ShotDesk rows={legacy?rows.map(row=>({...row,stage:undefined})):rows}><button type="button" className="button">生成镜头 · 1 案</button><button type="button" className="button primary">确认并进入资产</button></ShotDesk></section><div className="parameters-test"><FramePacing total={90} weights={weights} onChange={w=>{latestWeights=w;setWeights(w);}}/></div></>;}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture/></React.StrictMode>);
