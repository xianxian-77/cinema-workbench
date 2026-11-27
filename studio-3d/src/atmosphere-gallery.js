export const isVideoFrame=asset=>asset?.sourceKey?.startsWith('video-frame:')===true;

export function gallerySourceFilter(draft,list){
  const select=document.createElement('select');
  select.setAttribute('aria-label','筛选氛围参考来源');
  select.append(new Option('全部来源','all'),new Option('氛围裁图','crop'),new Option('视频帧','video-frame'));
  function update(){
    const rows=Array.from(list.children);
    const types=new Set(rows.map(row=>row.dataset.source));
    select.hidden=types.size<2;
    select.value=!select.hidden&&types.has(draft.gallerySource)?draft.gallerySource:'all';
    for(const row of rows)row.hidden=select.value!=='all'&&row.dataset.source!==select.value;
  }
  select.onchange=()=>{draft.gallerySource=select.value;update();};
  return {select,update};
}
