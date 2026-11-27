import {stations3, chair, divider, floors, stairs, sector, furnishings} from './layout.js';

const clearance = .30;
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
function furnitureBounds(item, extension, moving=false) {
  const halfX=(item.a ? item.d : item.w)/2+clearance+(moving&&!item.a?.082:0);
  const halfZ=(item.a ? item.w : item.d)/2+clearance+(moving&&item.a?.082:0);
  return [item.x-halfX,item.z-halfZ,item.x+halfX,item.z+halfZ+extension];
}
function outside(point,boxes) {
  return boxes.every(([l,b,r,f])=>point[0]<l || point[0]>r || point[1]<b || point[1]>f);
}
// Segment/rectangle intersection includes narrow corners which point sampling misses.
function visible(a,b,boxes) {
  for(const box of boxes) {
    let near=0,far=1;
    for(let axis=0;axis<2;axis++) {
      const delta=b[axis]-a[axis];
      if(Math.abs(delta)<1e-9) {
        if(a[axis]<box[axis] || a[axis]>box[axis+2]) { near=2;break; }
      } else {
        const first=(box[axis]-a[axis])/delta,second=(box[axis+2]-a[axis])/delta;
        near=Math.max(near,Math.min(first,second));
        far=Math.min(far,Math.max(first,second));
      }
    }
    if(near<=far)return false;
  }
  return true;
}
function buildMap(open) {
  const boxes=floors.map(()=>[]);
  for(const [id,item] of Object.entries(stations3))
    boxes[item.floor].push(furnitureBounds(item,open && id==='assets'?.42:0,true));
  for(const prop of [chair,divider,...Object.values(furnishings)]) boxes[prop.floor].push(furnitureBounds(prop,0));
  const points=[],links=[],portals=new Map();
  function add(p,level){points.push({p,level});links.push([]);return points.length-1}
  function connect(a,b){
    const cost=distance(points[a].p,points[b].p);
    links[a].push([b,cost]);links[b].push([a,cost]);
  }
  for(const stair of stairs){
    const low=add(stair.bottom,stair.from.id),high=add(stair.top,stair.to.id);
    connect(low,high);portals.set(stair,[low,high]);
  }
  for(const floor of floors)for(const [l,b,r,f] of boxes[floor.id]){
    for(const x of [l-.025,r+.025])for(const z of [b-.025,f+.025]){
      const p=[x,z];
      if(sector(p)?.floor===floor && outside(p,boxes[floor.id]))add(p,floor.id);
    }
  }
  for(let i=0;i<points.length;i++)for(let j=0;j<i;j++){
    const a=points[i],b=points[j];
    if(a.level===b.level && visible(a.p,b.p,boxes[a.level]))connect(i,j);
  }
  return {boxes,points,links,portals};
}
const maps=[buildMap(false),buildMap(true)];
export function clear(p,open=false) {
  const s=sector(p);
  return !!s && (!s.floor || outside(p,maps[Number(open)].boxes[s.floor.id]));
}
export function route(from,to,open=false) {
  const map=maps[Number(open)],a=sector(from),b=sector(to);
  if(!clear(from,open)||!clear(to,open))return null;
  if(a.floor && a.floor===b.floor && visible(from,to,map.boxes[a.floor.id]))return [to];
  if(a.stair && a.stair===b.stair)return [to];
  function accessible(zone,p,i){
    const node=map.points[i];
    return zone.floor ? zone.floor.id===node.level && visible(p,node.p,map.boxes[node.level])
      : map.portals.get(zone.stair).includes(i);
  }
  const costs=map.points.map((n,i)=>accessible(a,from,i)?distance(from,n.p):Infinity);
  const previous=costs.map(()=>-1),visited=new Set();let best=Infinity,last=-1;
  while(visited.size<costs.length){
    let next=-1,min=best;
    for(let i=0;i<costs.length;i++)if(!visited.has(i)&&costs[i]<min){next=i;min=costs[i]}
    if(next<0)break;
    visited.add(next);
    const total=min+distance(map.points[next].p,to);
    if(total<best && accessible(b,to,next)){best=total;last=next}
    for(const [i,cost] of map.links[next])if(min+cost<costs[i]){costs[i]=min+cost;previous[i]=next}
  }
  if(last<0)return null;
  const path=[to];
  for(let i=last;i>=0;i=previous[i])path.unshift(map.points[i].p);
  return path;
}
