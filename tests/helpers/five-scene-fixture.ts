/** Adapt model fixtures to the current five-scene contract; legacy validation tests keep unmarked settings. */
export function fiveSceneFixture(output:any){
  const result=structuredClone(output);
  if(result.variants){result.variants=result.variants.map(fiveSceneFixture);return result;}
  const previous=new Map<string,any>(result.scenes.map((scene:any)=>[scene.id,scene]));
  result.shots=result.shots.map((shot:any)=>({...shot,location_id:shot.location_id??previous.get(shot.scene_id).location_id,character_ids:shot.character_ids??previous.get(shot.scene_id).character_ids,prop_ids:shot.prop_ids??previous.get(shot.scene_id).prop_ids,scene_id:`SC00${shot.stage}`}));
  result.scenes=[1,2,3,4,5].map(stage=>{
    const shots=result.shots.filter((shot:any)=>shot.stage===stage),locations=[...new Set(shots.map((shot:any)=>shot.location_id))];
    return {id:`SC00${stage}`,heading:['建立','推进','变化','高潮','余韵'][stage-1],source_ids:[...new Set(shots.flatMap((shot:any)=>shot.source_ids))],location_id:locations.length===1?locations[0]:null,character_ids:[...new Set(shots.flatMap((shot:any)=>shot.character_ids))],prop_ids:[...new Set(shots.flatMap((shot:any)=>shot.prop_ids))],action:shots.map((shot:any)=>shot.visual).join(''),dialogue:shots.flatMap((shot:any)=>shot.dialogue),sound:shots.flatMap((shot:any)=>shot.sound)};
  });
  return result;
}
