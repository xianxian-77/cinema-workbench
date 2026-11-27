// Measure one page at a time using the live card's type and inline reference sizes.
export function pagedReader(card,heading,value,changeSize,backLabel,marks,{expand=true}={}){
  const head=document.createElement('header'),title=document.createElement('h4'),tools=document.createElement('div');
  const page=document.createElement('div'),text=document.createElement('p'),probe=document.createElement('span');
  const foot=document.createElement('div'),count=document.createElement('small');
  page.className='asset-reading-page';probe.className='asset-reading-probe';probe.setAttribute('aria-hidden','true');probe.inert=true;
  page.append(text,probe);head.append(title,tools);foot.className='asset-reading-nav';
  foot.setAttribute('role','group');foot.setAttribute('aria-label','阅读翻页');
  const makeButton=(label,glyph,fn)=>{
    const b=document.createElement('button');b.type='button';b.textContent=glyph;b.title=label;b.setAttribute('aria-label',label);b.onclick=fn;return b;
  };
  let ends=[],number=0,pendingAnchor=null,expanded=false,layoutFrame,indexFrame,disposed=false,layoutKey='';
  title.textContent=heading;
  const resize=makeButton('放大阅读','↗',()=>{
    expanded=!expanded;changeSize(expanded);resize.textContent=expanded?'↙':'↗';
    resize.title=expanded?backLabel:'放大阅读';resize.setAttribute('aria-label',resize.title);resize.setAttribute('aria-expanded',String(expanded));
    resize.focus({preventScroll:true});
  });
  resize.setAttribute('aria-expanded','false');if(expand)tools.append(resize);
  const prev=makeButton('上一页','',()=>turn(-1)),next=makeButton('下一页','',()=>turn(1));
  prev.dataset.direction='previous';next.dataset.direction='next';
  count.setAttribute('aria-live','polite');count.setAttribute('aria-atomic','true');
  foot.append(prev,count,next);card.append(head,page,foot);
  const ranges=marks?.textRanges(value);
  const write=(node,start,end,measure=false)=>{
    if(ranges)ranges.paint(node,start,end,measure);else node.textContent=value.slice(start,end);
  };
  function measureEnd(start){
    let low=start,step=180,high=Math.min(value.length,start+step);
    const fits=end=>{write(probe,start,ranges?ranges.cut(start,end):end,true);return probe.offsetHeight<=page.clientHeight};
    while(fits(high)){low=high;if(high>=value.length)break;step*=2;high=Math.min(value.length,start+step)}
    while(low<high){const middle=Math.ceil((low+high)/2);if(fits(middle))low=middle;else high=middle-1}
    let end=Math.max(Math.min(start+1,value.length),low);
    if(end<value.length&&/[\uD800-\uDBFF]/.test(value[end-1]))end=end-1===start?end+1:end-1;
    if(end<value.length&&end-start>50){
      const tail=value.slice(start+Math.floor((end-start)*.78),end),breakAt=tail.search(/[。！？；\n\s][^。！？；\n\s]*$/u);
      if(breakAt!==-1)end=end-tail.length+breakAt+1;
    }
    probe.replaceChildren();
    return ranges?ranges.cut(start,end):end;
  }
  function finished(){return ends.length>0&&ends.at(-1)>=value.length}
  function controls(){
    const complete=finished(),resolving=pendingAnchor!==null;
    const focused=document.activeElement;
    prev.disabled=resolving||number===0;next.disabled=resolving||ends[number]>=value.length;
    if(focused===next&&next.disabled&&!prev.disabled)prev.focus({preventScroll:true});
    if(focused===prev&&prev.disabled&&!next.disabled)next.focus({preventScroll:true});
    const status=(resolving?'…':String(number+1))+' / '+(complete?String(ends.length):'…');
    if(count.textContent!==status)count.textContent=status;
    foot.style.visibility=complete&&ends.length===1?'hidden':'visible';
  }
  function paint(){
    write(text,ends[number-1]||0,ends[number]);
    page.style.overflowY=text.offsetHeight>page.clientHeight?'auto':'';
    page.scrollTop=0;controls();
  }
  function turn(by){
    if(pendingAnchor!==null||disposed)return;
    const target=number+by;
    if(target<0||target===ends.length&&finished())return;
    if(target===ends.length)ends.push(measureEnd(ends.at(-1)||0));
    number=target;paint();
  }
  function indexMore(){
    indexFrame=undefined;
    if(disposed||!page.clientHeight||!page.clientWidth)return;
    // Count in small batches; paging the visible text never waits for the entire manuscript.
    const until=performance.now()+5;
    while(!finished()){
      const end=measureEnd(ends.at(-1)||0);ends.push(end);
      if(pendingAnchor!==null&&(end>pendingAnchor||end===value.length)){
        number=ends.length-1;pendingAnchor=null;paint();
      }
      if(performance.now()>=until)break;
    }
    controls();
    if(!finished())indexFrame=requestAnimationFrame(indexMore);
  }
  function reflow(force=false){
    if(disposed||!page.clientHeight||!page.clientWidth||!text.getClientRects().length)return;
    const style=getComputedStyle(text),properties=['fontFamily','fontSize','fontStyle','fontWeight','fontStretch','lineHeight','letterSpacing','wordSpacing','whiteSpace','wordBreak','overflowWrap','textIndent','tabSize'];
    const key=[page.clientWidth,page.clientHeight,...properties.map(property=>style[property])].join('|');
    if(!force&&key===layoutKey)return;
    layoutKey=key;cancelAnimationFrame(indexFrame);
    for(const property of properties)probe.style[property]=style[property];
    const anchor=pendingAnchor??(ends[number-1]||0);
    ends=[measureEnd(0)];number=0;pendingAnchor=anchor>=ends[0]&&!finished()?anchor:null;
    if(pendingAnchor===null)paint();else controls();
    if(!finished())indexFrame=requestAnimationFrame(indexMore);
  }
  const schedule=()=>{cancelAnimationFrame(layoutFrame);layoutFrame=requestAnimationFrame(()=>reflow())};
  const fontsChanged=()=>reflow(true);
  const observer=new ResizeObserver(schedule);
  observer.observe(page);observer.observe(text);
  document.fonts.addEventListener('loadingdone',fontsChanged);
  const keydown=e=>{
    if(e.defaultPrevented||e.target.closest('textarea,input,select,[contenteditable=true]'))return;
    if(e.key==='ArrowRight'&&!next.disabled){e.preventDefault();turn(1)}
    if(e.key==='ArrowLeft'&&!prev.disabled){e.preventDefault();turn(-1)}
  };
  card.addEventListener('keydown',keydown);
  reflow();
  return {collapse(){if(!expanded)return false;resize.click();return true},dispose(){
    disposed=true;cancelAnimationFrame(layoutFrame);cancelAnimationFrame(indexFrame);observer.disconnect();
    card.removeEventListener('keydown',keydown);document.fonts.removeEventListener('loadingdone',fontsChanged);
  }};
}
