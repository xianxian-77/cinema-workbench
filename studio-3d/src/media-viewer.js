import {videoPromptLineMatches} from '../../src/shared/video-prompt-timing.ts';
import {frameReferenceTypeLabel} from '../../src/shared/frame-references.ts';

// A single viewer owns the image transform, while the original file remains the download target.
export function viewMedia({src,name,video=false,download}){
  const d=document.createElement('dialog');d.className='ink-media-viewer';d.setAttribute('aria-label',name);
  const stage=document.createElement('div');stage.className='media-viewport';
  const media=document.createElement(video?'video':'img');media.src=src;media.draggable=false;
  if(video){media.controls=true;media.playsInline=true}else media.alt=name;
  stage.append(media);const bar=document.createElement('div');bar.className='media-tools';
  const caption=document.createElement('strong');caption.textContent=name;bar.append(caption);
  const action=(title,glyph,fn)=>{const b=document.createElement('button');b.type='button';b.title=title;b.setAttribute('aria-label',title);b.textContent=glyph;b.onclick=fn;bar.append(b);return b};
  let scale=1,x=0,y=0;const contacts=new Map();
  const paint=()=>{media.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';if(reset)reset.textContent=Math.round(scale*100)+'%'};
  function zoom(factor,px=0,py=0){const next=Math.min(16,Math.max(.15,scale*factor)),ratio=next/scale;x=px-(px-x)*ratio;y=py-(py-y)*ratio;scale=next;paint()}
  let reset;
  if(!video){
    action('缩小','−',()=>zoom(1/1.25));reset=action('适应窗口','100%',()=>{x=y=0;scale=1;paint()});action('放大','＋',()=>zoom(1.25));
    const relative=(a,b)=>{const r=stage.getBoundingClientRect();return [a-r.left-r.width/2,b-r.top-r.height/2]};
    stage.onwheel=e=>{e.preventDefault();zoom(Math.exp(-Math.max(-100,Math.min(100,e.deltaY))*.009),...relative(e.clientX,e.clientY))};
    stage.onpointerdown=e=>{if(e.button!==0)return;stage.setPointerCapture(e.pointerId);contacts.set(e.pointerId,[e.clientX,e.clientY])};
    stage.onpointermove=e=>{
      const prev=contacts.get(e.pointerId);if(!prev)return;
      const other=[...contacts.entries()].find(([id])=>id!==e.pointerId)?.[1];
      contacts.set(e.pointerId,[e.clientX,e.clientY]);
      if(other){const old=Math.hypot(prev[0]-other[0],prev[1]-other[1]),now=Math.hypot(e.clientX-other[0],e.clientY-other[1]);if(old>1)zoom(now/old,...relative((prev[0]+other[0])/2,(prev[1]+other[1])/2));}
      x+=(e.clientX-prev[0])/(other?2:1);y+=(e.clientY-prev[1])/(other?2:1);paint();
    };
    stage.onlostpointercapture=e=>contacts.delete(e.pointerId);
  }
  if(download){download.textContent='↓';download.title='下载原图';download.setAttribute('aria-label','下载原图');bar.append(download)}
  const close=action('关闭预览','×',()=>d.close());
  d.append(bar,stage);document.body.append(d);d.showModal();close.focus({preventScroll:true});
  d.onclose=()=>{if(video)media.pause();media.removeAttribute('src');if(video)media.load();d.remove()};
}

const aliases=/[@＠](图(?:片)?|视频)[ \t\u3000]*([0-9０-９]+)/gu;
export function mediaReferences(items){
  const rows=[...items],dict=new Map(rows.map(item=>[item.alias,item]));
  const sync=()=>{dict.clear();for(const item of rows)dict.set(item.alias,item)};
  const lookup=token=>dict.get(token.normalize('NFKC').replace(/\s+/g,'').replace(/^@图(?=\d)/,'@图片'));
  const urls=new Map();
  function source(item){
    if(!urls.has(item))urls.set(item,Promise.resolve().then(async()=>{
      const src=await item.url();
      if(!src)throw new Error('素材读取失败');
      return src;
    }).catch(e=>{urls.delete(item);throw e}));
    return urls.get(item);
  }
  function chip(item,text,mode,measure=false){
    const inline=mode==='inline',thumbnail=mode==='thumbnail';
    const label=inline?'预览'+item.name:thumbnail?'预览 '+text:text;
    const b=document.createElement('button');b.type='button';b.className=inline?'media-inline':'media-chip';
    b.dataset.reference=text;b.contentEditable='false';b.setAttribute('aria-label',label);
    const thumb=document.createElement(item.video?'video':'img');thumb.className='media-reference-thumb';
    if(item.video){thumb.muted=true;thumb.preload='metadata'}else thumb.alt='';
    b.append(thumb);if(mode==='shelf')b.append(document.createTextNode(text));
    if(measure)return b;
    function unavailable(reason){
      b.title=reason;
      if(thumbnail){b.dataset.unavailable='';b.setAttribute('aria-label',text+' · '+reason)}
    }
    if(!item.url){b.disabled=true;unavailable('暂无素材');b.title=item.name+' · 暂无素材';return b}
    function loadSource(){
      return source(item).then(src=>{
        if(thumb.getAttribute('src')!==src)thumb.src=src;
        return src;
      });
    }
    if(thumbnail){
      thumb.addEventListener('error',()=>unavailable('素材读取失败，点击重试'));
      thumb.addEventListener(item.video?'loadedmetadata':'load',()=>{
        delete b.dataset.unavailable;
        b.removeAttribute('title');
        b.setAttribute('aria-label',label);
      });
    }
    loadSource().catch(()=>unavailable('素材读取失败，点击重试'));
    let preview,timer;
    const hide=()=>{clearTimeout(timer);preview?.remove();preview=null};
    const leave=()=>{clearTimeout(timer);timer=setTimeout(hide,150)};
    async function open(){
      clearTimeout(timer);if(preview?.isConnected)return;
      const box=document.createElement('div');box.className='bound-media-peek';box.setAttribute('popover','manual');
      if(!thumbnail){const label=document.createElement('strong');label.textContent=item.name;box.append(label)}
      const img=document.createElement(item.video?'video':'img');if(item.video){img.muted=true;img.preload='metadata'}else img.alt=item.name;
      const parent=b.closest('dialog')||document.body;b.append(box);preview=box;
      box.append(img);box.showPopover?.();const rect=b.getBoundingClientRect(),w=box.offsetWidth,h=box.offsetHeight;
      box.style.left=Math.max(6,Math.min(innerWidth-w-6,rect.left+rect.width/2-w/2))+'px';box.style.top=(rect.top>h+12?rect.top-h-6:Math.max(6,Math.min(innerHeight-h-6,rect.bottom+6)))+'px';
      box.onpointerenter=()=>clearTimeout(timer);box.onpointerleave=leave;
      try{const src=await loadSource();if(box.isConnected&&parent.isConnected)img.src=src}catch{
        if(box.isConnected){
          if(thumbnail)hide();
          else box.querySelector('strong').textContent=item.name+' · 素材读取失败';
        }
      }
    }
    b.onpointerenter=e=>{if(e.pointerType!=='touch')open()};b.onpointerleave=leave;
    b.onfocus=()=>{if(b.matches(':focus-visible'))open()};b.onblur=leave;
    b.onkeydown=e=>{if(e.key==='Escape'&&preview){e.stopPropagation();e.preventDefault();hide()}};
    b.onclick=async()=>{hide();try{const src=await loadSource();if(b.isConnected)viewMedia({src,name:item.name,video:item.video})}catch{unavailable('素材读取失败，点击重试')}};
    return b;
  }
  function textRanges(value){
    const matches=videoPromptLineMatches(value,aliases,true);
    function at(offset){
      let low=0,high=matches.length;
      while(low<high){
        const middle=Math.floor((low+high)/2),match=matches[middle];
        if(match.index+match[0].length<=offset)low=middle+1;else high=middle;
      }
      return low;
    }
    return {
      cut(start,end){
        const match=matches[at(end)];
        if(match&&match.index<end)return match.index<=start?match.index+match[0].length:match.index;
        return end;
      },
      paint(node,start,end,measure=false){
        const content=document.createDocumentFragment();let pos=start;
        for(let index=at(start);index<matches.length;index++){
          const match=matches[index];
          if(match.index+match[0].length>end)break;
          content.append(value.slice(pos,match.index),chip(lookup(match[0])||{name:'素材不可用'},match[0],'inline',measure));
          pos=match.index+match[0].length;
        }
        content.append(value.slice(pos,end));node.replaceChildren(content);
      }
    };
  }
  return {
    add(item){if(item)rows.push(item);sync()},
    replace(next){rows.splice(0,rows.length,...next);sync()},
    shelf({thumbnails=false}={}){
      const shelf=document.createElement('div');shelf.className='bound-media-shelf';shelf.setAttribute('role','group');shelf.setAttribute('aria-label','本段素材');
      if(thumbnails)shelf.classList.add('bound-media-thumbnails');
      for(const item of rows)shelf.append(chip(item,item.alias+' · '+item.name+(item.revisionNumber?' · 版本 '+item.revisionNumber:''),thumbnails?'thumbnail':'shelf'));
      shelf.hidden=!rows.length;return shelf;
    },
    textRanges,
    paint(node,text,measure=false){
      textRanges(text).paint(node,0,text.length,measure);
    }
  };
}
export function boundImages(plan,ids,bindings,localUrl,{requireBinding=false}={}){
  const image=(id,i)=>{
    const asset=plan.assets.find(a=>a.id===id),binding=bindings?.find(b=>b.assetId===id);
    const revision=asset?.revisions?.find(v=>v.id===(binding?binding.revisionId:(asset.active||asset.adoptedRevisionId)));
    // Script references own a frozen file. Project assets must still resolve to their bound revision.
    const missingSnapshot=requireBinding&&!binding?.imagePath;
    const missingRevision=binding&&!binding.creativeReference&&(!revision||binding.imagePath&&revision.imagePath!==binding.imagePath);
    if(missingSnapshot||missingRevision)
      return {id,assetId:id,revisionId:binding?.revisionId,kind:asset?.kind,alias:'@图片'+(i+1),name:binding?.name||asset?.name||'素材不可用',url:null};
    const file=revision?.file||(!binding&&asset?.reference)||(!binding&&asset?.exampleFile);
    const url=binding?.imagePath?()=>localUrl(null,binding.imagePath):file?()=>localUrl(file):revision?.imagePath?()=>localUrl(null,revision.imagePath):null;
    return {id,assetId:id,revisionId:binding?.revisionId||revision?.id,revisionNumber:revision?.number,
      kind:binding?.creativeReference?frameReferenceTypeLabel(binding.creativeReference.type):asset?.kind,
      scriptReference:!!binding?.creativeReference,alias:'@图片'+(i+1),name:binding?.name||asset?.name||'素材不可用',url};
  };return ids.map(image);
}
