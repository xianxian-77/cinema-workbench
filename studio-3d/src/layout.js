// All elevations and furniture dimensions are in metres. Platforms share two wall axes.
const dimensions = [[4.8,3.7], [7.2,4.1], [4.7,3.6], [5.9,4.4], [4.8,3.6]];
const run = 2.1, rise = 1.85;
export const floorSurface=.005, treadCount=9;
export const floors = [], stairs = [];
for (let i = 0; i < dimensions.length; i++) {
  const [w,d] = dimensions[i], prev = floors[i-1];
  const alongZ = i % 2 === 1;
  const x = prev ? prev.x - (alongZ ? 0 : (prev.w+w)/2 + run) : 0;
  const z = prev ? prev.z - (alongZ ? (prev.d+d)/2 + run : 0) : 0;
  const floor = {id:i, x, z, y:i*rise, w, d};
  floors.push(floor);
  if (!prev) continue;
  const offset = alongZ ? 1.43 : 1.33;
  const bottom = alongZ ? [x+offset,prev.z-prev.d/2] : [prev.x-prev.w/2,z+offset];
  const top = alongZ ? [x+offset,z+d/2] : [x+w/2,z+offset];
  stairs.push({bottom,top,alongZ,width:1.04,from:prev,to:floor});
}

function furniture(floorId, x, z, a, w, d, standing, tag) {
  const floor=floors[floorId];
  return {floor:floorId, x:x+floor.x, y:floor.y, z:z+floor.z, a, w,d,
    foot:[floor.x+standing[0],floor.z+standing[1]],tag};
}

export const stations3 = {
  script: furniture(0,-1.73,0,Math.PI/2,2.7,1.12,[-.83,.22],1.78),
  shots: furniture(1,-1.54,-1.27,0,2.7,1.35,[-1.33,.24],2.32),
  assets: furniture(1,1.91,-1.36,0,1.83,.96,[1.91,.09],2.21),
  prompts: furniture(2,-.59,-.64,0,2.05,1.24,[-.59,.63],2.2),
  video: furniture(3,.22,-.65,0,4.48,2.82,[.22,1.24],2.83),
  edit: furniture(4,.06,-.54,0,2.24,1.28,[-.62,.67],1.85)
};
const edit = stations3.edit;
export const chair = {floor:4,x:edit.x+.53,y:edit.y,z:edit.z+1.10,w:.69,d:.70};
const branch = floors[1];
export const divider = {floor:1,x:branch.x,z:branch.z-.85,w:.10,d:2.40};
// Local dimensions drive both the drawn pieces and their pedestrian clearances.
function furnishing(station, x, z, w, d, alongLeftWall = false) {
  const level = stations3[station].floor;
  const floor = floors[level];
  return {station, floor: level, x: floor.x+x, y: floor.y, z: floor.z+z,
          w, d, a: alongLeftWall ? Math.PI/2 : 0};
}

export const furnishings = {
  bookcase: furnishing('script', -.24, -1.54, 1.93, .54),
  writingChair: furnishing('script', -.72, 1.17, .70, .68, true),
  cardFile: furnishing('shots', -3.29, -.37, 1.35, .49, true),
  wardrobe: furnishing('assets', 3.11, -.39, 1.62, .83, true),
  flatFile: furnishing('prompts', -2.04, -.06, 2.58, .52, true),
  cameraCart: furnishing('video', -2.61, -.57, 1.69, .52, true),
  listeningBench: furnishing('edit', -1.94, -.13, 2.17, .79, true),
  soundRack: furnishing('edit', 1.73, -1.12, .87, .80)
};
export const entrance = [1.05,1.30];

export function sector([x,z]) {
  for (const f of floors) {
    if (Math.abs(x-f.x)<=f.w/2+1e-6 && Math.abs(z-f.z)<=f.d/2+1e-6) return {floor:f};
  }
  for (const stair of stairs) {
    const axis=stair.alongZ?1:0, other=1-axis, p=[x,z];
    const t=(p[axis]-stair.bottom[axis])/(stair.top[axis]-stair.bottom[axis]);
    if (t>=0 && t<=1 && Math.abs(p[other]-stair.bottom[other])<=stair.width/2) return {stair,t};
  }
  return null;
}

export function heightAt(point) {
  const zone=sector(point);
  if (!zone) throw new Error('Position is outside the studio');
  return zone.floor ? zone.floor.y : zone.stair.from.y + zone.t*(zone.stair.to.y-zone.stair.from.y);
}
