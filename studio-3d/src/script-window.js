import {removalControl} from './removal-control.js';
import {saveOnClose} from './page-close.js';
import {trackJob} from './task-indicator.js';
import {databaseName,desktopCall,nativeMode,getProject,invoke} from './production-link.js';
import {manuscriptReferences,saveProductionScript,syncManuscript} from './production-script.js';
import {saveGenerated} from './board-data.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {pacingTrack} from './pacing-track.js';
import {authoredRuntimeSeconds} from '../../resources/frame/script-runtime.mjs';
import {readScript} from './read-script.js';
import {pendingScriptSkills,saveScriptSkill,scriptSkillPicker} from './script-skills.js';
import {dropFiles,fadeMedia,showRetry} from './interaction-feedback.js';
import {chooseAssetImage} from './library-image-picker.js';
import {stationLink} from './station-link.js';

import {stages,defaults,sample,openStore,stored,breakdown} from './studio-data.js';
const kinds=['角色','场景','道具','氛围','构图'];
function node(tag,value,cls){
  const el=document.createElement(tag);if(value!=null)el.textContent=value;if(cls)el.className=cls;return el;
}

export function scriptWindow(onExit,onSaved){
  let draft={body:sample,duration:90,density:'均衡',weights:[...defaults],refs:[],result:null};
  let production=null,edited=false,titleEdited=false,draftBase;
  let skillCatalog;
  const previewURLs=new Map(),jobs=new Map();
  let revision=0;
  let db,problem,selected=0,undoText=null,pendingFile=null,tab='正文',busy=false;
  const ready=openStore().then(async conn=>{db=conn;const saved=nativeMode?null:await stored(db,false);if(saved){draft=saved;onSaved(draft)}}).catch(()=>{problem='此浏览器未开放本地存储。'});
  const d=node('dialog',null,'script-window workstation-frame manuscript-window');document.body.append(d);
  d.setAttribute('aria-labelledby','script-title');
  d.innerHTML='<header class="script-head"><h2 id="script-title">剧本</h2><button type="button" aria-label="关闭剧本浮窗" title="关闭" class="exit">×</button></header><nav class="manuscript-nav" aria-label="剧本工作区"></nav><div class="script-content"></div><div class="script-status" role="status"></div><footer><button class="generate" type="button">生成分场</button></footer>';
  const q=s=>d.querySelector(s),area=q('.script-content'),status=q('.script-status');
  let pacing=null;
  const addedRefs=new Set();
  let previewRef;
  let writingPosition;
  const navigation=q('.manuscript-nav'),viewButtons=new Map();
  for(const name of ['正文','创作参数','参考图']){
    const button=action(name,()=>switchView(name));button.setAttribute('aria-label',name);
    viewButtons.set(name,button);navigation.append(button);
  }
  const count=node('span',null,'manuscript-count');q('footer').prepend(count);
  const saveScript=action('保存剧本',async()=>{
    if(await save(false)===true){message('剧本已保存。');window.dispatchEvent(new Event('studio:progress'));}
  });
  const assetsLink=stationLink('前往资产柜','assets'),breakdownLink=stationLink('查看分场','shots');
  count.after(saveScript,assetsLink,breakdownLink);
  const refSamples=node('span',null,'manuscript-ref-samples');refSamples.setAttribute('aria-hidden','true');
  viewButtons.get('参考图').append(refSamples);
  function switchView(next){
    if(busy||tab===next)return;
    if(tab==='正文'){
      const text=area.querySelector('textarea');
      if(text)writingPosition={start:text.selectionStart,end:text.selectionEnd,scroll:text.scrollTop};
    }
    tab=next;render();showJob();
    viewButtons.get(next).focus({preventScroll:true});
  }
  const urls=[];function cleanup(){pacing?.dispose();pacing=null;for(const url of urls.splice(0))URL.revokeObjectURL(url)}
  let draftTimer;
  function writeDraft(){
    clearTimeout(draftTimer);
    if(!db)return Promise.reject(Error('无法保存本机剧本草稿。'));
    return nativeMode?stored(db,true,{draft,base:draftBase,titleEdited,edited},'manuscript-draft'):stored(db,true,draft);
  }
  const scriptConflict=()=>nativeMode&&production&&edited&&draft.body.trim()!==production.script&&draftBase!==production.script;
  function scheduleDraft(){
    clearTimeout(draftTimer);
    draftTimer=setTimeout(()=>writeDraft().catch(error=>message(error.message)),350);
  }
  const close=saveOnClose(d,async()=>{
    if(busy)return false;
    if(!edited&&!titleEdited)return true;
    // Preserve incomplete text, parameters and file attachments without generating a new breakdown.
    let localSaved=true;
    try{await writeDraft()}catch(error){if(!nativeMode)throw error;localSaved=false;}
    if(jobs.get(databaseName())?.pending||scriptConflict())return localSaved;
    const hadSkillChoice=pendingScriptSkills(draft)!==null;
    if((!draft.body.trim()&&production?.script?.trim())||!Number.isInteger(draft.duration)||draft.duration<1||draft.duration>7200){
      if(nativeMode&&hadSkillChoice){
        busy=true;area.inert=true;refreshButtons();
        try{await saveCurrentSkills();await writeDraft()}
        catch(error){skillCatalog=null;serviceError(error);return false}
        finally{busy=false;area.inert=false;render()}
      }
      return localSaved;
    }
    const saved=await save(false);
    // Native drafts were committed above, including when the production service is offline.
    return saved===true||(localSaved&&nativeMode&&!hadSkillChoice);
  },status);
  q('.exit').onclick=close;
  d.oncancel=e=>{e.preventDefault();close()};
  d.onclose=()=>{if(d.open)return;cleanup();previewURLs.clear();onExit()};
  function message(text=''){status.textContent=text}
  function serviceError(err,retry){
    if(err?.currentProject&&err.currentProject.id===production?.id)applySavedSkills(err.currentProject);
    const text=String(err?.message||'制作服务未完成请求。').replace(/^(?:(?:Error invoking remote method '[^']+'|Error|CodedError):\s*)+/i,'');
    showRetry(status,text,retry);
  }
  function action(name,handler){const b=node('button',name);b.type='button';b.onclick=handler;return b}
  function icon(button,name,path){
    button.setAttribute('aria-label',name);button.title=name;button.classList.add('icon-button');
    button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';return button;
  }
  const folderIcon='M3 7V5h7l2 2h8v3M3 10h19l-3 10H3z';
  function field(title,input){const label=node('label',title);input.setAttribute('aria-label',title);label.append(input);return label}
  function refreshButtons(){
    const generating=jobs.get(databaseName())?.pending===true,primary=q('.generate');
    primary.classList.toggle('is-generating',generating);primary.setAttribute('aria-busy',String(generating));primary.textContent=generating?'生成中…':'生成分场';
    const blocked=busy||generating||!!pendingFile||[...draft.body].length>100000;
    const body=draft.body.trim();
    primary.disabled=blocked||!body;
    saveScript.hidden=!nativeMode;
    saveScript.disabled=blocked||!body||!production||(!edited&&!titleEdited);
    const savedBody=nativeMode&&!!body&&production?.script===body;
    assetsLink.hidden=!savedBody;
    breakdownLink.hidden=!savedBody||!draft.result;
    assetsLink.disabled=breakdownLink.disabled=blocked;
    q('.exit').disabled=busy;navigation.inert=busy;q('footer').hidden=tab!=='正文';
  }
  function invalidateResult(timingOnly=false){
    revision++;edited=true;
    if(timingOnly!==true||!draft.result?.stageSheet)draft.result=null;
    scheduleDraft();
    const key=databaseName();if(!jobs.get(key)?.pending)jobs.delete(key);
    message();
  }
  function render(){
    cleanup();area.ondrop=area.ondragover=area.ondragleave=null;area.replaceChildren();area.dataset.view=tab;area.scrollTop=0;
    for(const [name,button] of viewButtons)button.setAttribute('aria-pressed',String(name===tab));
    refSamples.replaceChildren();
    if(tab==='正文')for(const ref of draft.refs.slice(0,3)){
      const image=node('img');image.alt='';refSamples.append(image);setImage(image,ref);
    }
    if(tab==='正文')bodyTab();else if(tab==='创作参数')parameters();else references();
    refreshButtons();
  }
  function changeBody(body){
    draft.body=body;
    if(draft.durationSource==='manual')return;
    const declared=authoredRuntimeSeconds(body);
    if(declared!==null){draft.duration=declared;draft.durationSource='script'}
    else if(draft.durationSource==='script')draft.duration=90;
  }
  function acceptFile(file){
    undoText={before:draft.body,after:file.body};writingPosition=null;changeBody(file.body);pendingFile=null;
    invalidateResult();render();
  }
  async function importFile(file){
    if(!file||busy||pendingFile)return;
    busy=true;render();message('正在读取…');
    try{
      const body=await readScript(file);
      if([...body].length>100000)throw Error('正文超过 100,000 字。');
      if(draft.body.trim()){pendingFile={name:file.name,body};message()}else acceptFile({name:file.name,body});
    }catch(err){showRetry(status,err,()=>importFile(file))}finally{busy=false;render()}
  }
  function setImage(img,ref){
    if(ref.file){const url=URL.createObjectURL(ref.file);urls.push(url);img.src=url}
    else if(ref.imagePath&&production){
      if(!previewURLs.has(ref.imagePath)){
        previewURLs.set(ref.imagePath,desktopCall('production.asset',{projectId:production.id,path:ref.imagePath}).catch(()=>null));
      }
      previewURLs.get(ref.imagePath).then(url=>{if(url&&img.isConnected)img.src=url});
    }
  }
  async function loadProduction(project){
    const result=await syncManuscript(db,project);
    production=project;draft=result.source;draftBase=project.script;edited=titleEdited=false;selected=0;undoText=null;pendingFile=null;onSaved(draft);
  }
  function bodyTab(){
    const page=node('section',null,'manuscript-page');
    area.append(page);
    const toolbar=node('div',null,'manuscript-tools'),picker=node('input');
    picker.type='file';picker.accept='.txt,.md,.markdown,.docx,.pdf';picker.hidden=true;
    picker.onchange=()=>importFile(picker.files[0]);
    const upload=icon(action('',()=>picker.click()),'导入剧本文件',folderIcon);
    upload.classList.add('manuscript-import');upload.append(node('span','导入'));
    upload.title='导入 TXT、Markdown、DOCX 或文字版 PDF';upload.disabled=busy||!!pendingFile;
    const title=node('input');title.type='text';title.className='manuscript-title';title.maxLength=120;
    title.placeholder='剧本标题';title.setAttribute('aria-label','剧本标题');title.value=draft.title||'';
    title.oninput=()=>{draft.title=title.value;titleEdited=true;revision++;scheduleDraft();message();refreshButtons()};
    title.disabled=busy;toolbar.append(title,upload,picker);page.append(toolbar);
    const input=node('textarea');input.setAttribute('aria-label','剧本正文');input.placeholder='写下正文，或拖入剧本文件';input.value=draft.body;
    input.disabled=busy||!!pendingFile;
    const sync=()=>{
      const length=[...draft.body].length;
      count.textContent=length.toLocaleString('zh-CN')+(length>=100000?' / 100,000 字':' 字');
      input.setAttribute('aria-invalid',String(length>100000));refreshButtons();
    };
    input.oninput=()=>{changeBody(input.value);undoText=null;invalidateResult();sync()};
    page.append(input);
    if(writingPosition){
      input.setSelectionRange(writingPosition.start,writingPosition.end);
      input.scrollTop=writingPosition.scroll;
    }
    sync();dropFiles(area,'松开导入剧本',files=>importFile(files[0]),()=>!busy&&!pendingFile,page);
    if(scriptConflict()){
      const conflict=node('details',null,'import-confirm'),caption=node('summary','项目已保存新正文；本地草稿保留'),saved=node('pre',production.script);
      Object.assign(saved.style,{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'20svh',overflow:'auto'});
      conflict.append(caption,saved,action('用本地草稿替换项目正文',()=>{draftBase=production.script;scheduleDraft();render();}));
      page.append(conflict);
    }
    if(pendingFile){
      const bar=node('div',null,'import-confirm feedback-arrival');bar.append(node('span',pendingFile.name+' 将替换当前正文。'),action('替换内容',()=>acceptFile(pendingFile)),action('取消',()=>{pendingFile=null;render()}));page.append(bar);
    }else if(undoText&&draft.body===undoText.after)page.append(action('撤销导入',()=>{changeBody(undoText.before);undoText=null;invalidateResult();render()}));

  }
  function parameters(){
    const layout=node('div',null,'script-parameter-layout');area.append(layout);
    const duration=node('input');duration.type='number';duration.min='1';duration.max='7200';duration.step='1';duration.value=draft.duration;
    const durationGroup=node('section',null,'parameter-panel duration-setting'),durationTitle=node('label','目标时长','parameter-heading');
    duration.id='script-parameter-duration';durationTitle.htmlFor=duration.id;duration.setAttribute('aria-label','目标时长（秒）');
    const amount=node('div',null,'parameter-duration-input');amount.append(duration,node('span','秒'));
    durationGroup.append(durationTitle,amount);
    const rhythm=node('section',null,'parameter-panel rhythm-module');
    rhythm.setAttribute('role','radiogroup');rhythm.setAttribute('aria-label','节奏');
    const cards=node('div',null,'rhythm-options');
    rhythm.append(node('h3','节奏','parameter-heading'),cards);
    const patterns={'舒缓':[9,22,12],'均衡':[13,24,15,24,13],'紧凑':[10,19,12,27,16,24,19,12]};
    for(const [name,beats] of Object.entries(patterns)){
      const label=node('label',null,'rhythm-choice'),radio=node('input');
      radio.type='radio';radio.name='script-density';radio.value=name;radio.checked=draft.density===name;
      radio.onchange=()=>{draft.density=radio.value;invalidateResult(true)};
      const face=node('span',null,'rhythm-face'),wave=node('span',null,'rhythm-wave');
      wave.setAttribute('aria-hidden','true');
      label.dataset.rhythm=name;
      for(const [i,height] of beats.entries()){const line=node('i');line.style.height=height+'px';line.style.setProperty('--beat',i);wave.append(line)}
      face.append(wave,node('strong',name));label.append(radio,face);cards.append(label);
    }
    layout.append(durationGroup,rhythm);
    const authored=authoredRuntimeSeconds(draft.body);
    if(authored!==null){
      const use=action('采用剧本时长 · '+authored+' 秒',()=>{
        draft.duration=authored;draft.durationSource='script';duration.value=String(authored);
        invalidateResult(true);pacing.update();use.hidden=true;duration.focus({preventScroll:true});
      });
      use.hidden=draft.durationSource!=='manual';durationGroup.append(use);
      duration.addEventListener('input',()=>{use.hidden=false});
    }
    const card=node('section',null,'parameter-panel pacing-module');layout.append(card);const top=node('header',null,'parameter-heading');
    const reset=action('重置',()=>{draft.weights=draft.weights.length===defaults.length?[...defaults]:draft.weights.map((_,i,a)=>Math.floor(100/a.length)+(i<100%a.length?1:0));invalidateResult(true);pacing.update()});
    reset.setAttribute('aria-label','重置节奏分配');reset.title='重置节奏分配';
    const frame=production?.frame,candidates=frame?.breakdownCandidates||[];
    const candidate=candidates.find(item=>item.id===frame?.selectedBreakdownId)||candidates.at(-1);
    const productionPacing=nativeMode&&(!candidate&&!production?.shots.length||!!candidate?.stageSheet);
    top.append(node('h3',productionPacing?'制作节奏分配':'叙事阶段'),reset);card.append(top);
    const labels=draft.weights.map((_,i)=>productionPacing?`节奏段 ${i+1}`:stages[i]||`阶段 ${i+1}`);
    pacing=pacingTrack(card,labels,()=>draft.weights,()=>draft.duration,weights=>{
      draft.weights=weights;invalidateResult(true);
    },productionPacing?'制作节奏分配':undefined);
    duration.oninput=()=>{draft.duration=duration.valueAsNumber;draft.durationSource='manual';invalidateResult(true);pacing.update()};
    if(nativeMode&&production)layout.append(scriptSkillPicker(production,draft,()=>{
      if(!skillCatalog)skillCatalog=desktopCall('bootstrap').then(result=>result.skills).catch(error=>{skillCatalog=null;throw error});
      return skillCatalog;
    },invalidateResult));
  }
  function references(){
    const picker=node('input');picker.type='file';picker.accept='image/*';picker.multiple=true;picker.hidden=true;
    async function add(files){
      if(!files.length||busy)return;busy=true;refreshButtons();message();
      try{for(const file of files){
        if(!file.type.startsWith('image/'))throw Error('请选择图片文件。');
        const local=URL.createObjectURL(file);
        try{const img=new Image();img.src=local;await img.decode()}finally{URL.revokeObjectURL(local)}
        const ref={...(nativeMode?{path:window.studio.pathForFile(file)}:{}),name:file.name.replace(/\.[^.]+$/,'').slice(0,120)||'参考图',kind:kinds[0],note:'',file};
        draft.refs.push(ref);addedRefs.add(ref);selected=draft.refs.length-1;
        invalidateResult();
      }}catch{showRetry(status,'有图片无法读取。',()=>add(files.filter(file=>!draft.refs.some(ref=>ref.file===file))))}finally{busy=false;render()}
    }
    const library=node('section',null,'reference-module reference-library script-ref-library');
    library.setAttribute('aria-label','参考图库');
    const actions=node('div',null,'reference-source-actions');
    const uploader=action('',()=>picker.click());uploader.className='reference-upload';
    uploader.title='上传图片，也可拖入图片';
    uploader.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16v4h16v-4M12 16V4m-5 5 5-5 5 5"/></svg><span>上传参考图</span>';
    actions.append(uploader);
    if(nativeMode&&production){
      const choose=action('',async()=>{
        const id=production.id;
        const choice=await chooseAssetImage(id,'角色',{libraryOnly:true});
        if(!choice||busy||!d.open||production.id!==id)return;
        await addLibraryReference(id,choice);
      });
      choose.className='reference-from-library';choose.disabled=busy;
      choose.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h7l2 2h9v13H3z M3 11h18 M9 16h6m-3-3v6"/></svg><span>从资料库调取</span>';
      actions.append(choose);
    }
    picker.onchange=()=>add([...picker.files]);library.append(actions,picker);area.append(library);
    dropFiles(area,'松开导入参考图',add,()=>!busy,library);
    const ref=draft.refs[selected];if(!ref)return;
    const pageSize=6,start=Math.floor(selected/pageSize)*pageSize,strip=node('div',null,'ref-strip');
    const bar=node('div',null,'script-ref-index');bar.append(node('span',draft.refs.length+' 张'));
    function selectReference(i){
      if(i===selected)return;
      selected=i;previewRef=draft.refs[i];render();
      area.querySelector('.ref-tile [aria-pressed=true]')?.focus({preventScroll:true});
    }
    draft.refs.slice(start,start+pageSize).forEach((item,offset)=>{const i=start+offset,img=node('img');setImage(img,item);img.alt='';
      const tile=node('div',null,'ref-tile'),b=action('',()=>selectReference(i));
      if(addedRefs.delete(item))tile.classList.add('feedback-arrival');
      b.append(img,node('span',item.name,'script-ref-name'));b.title=item.name;b.setAttribute('aria-label','查看 '+item.name);b.setAttribute('aria-pressed',String(selected===i));
      const remove=action('',()=>{draft.refs.splice(i,1);if(i<selected)selected--;selected=Math.min(selected,Math.max(0,draft.refs.length-1));
        invalidateResult();render();(area.querySelector('.ref-tile [aria-pressed=true]')||area.querySelector('.reference-upload'))?.focus()});
      remove.className='ref-remove';remove.title='删除参考图';remove.setAttribute('aria-label','删除参考图 '+item.name);tile.append(b,removalControl(remove));strip.append(tile);
    });
    if(draft.refs.length>pageSize){
      const pager=node('div',null,'ref-pages'),prev=action('‹',()=>selectReference(start-pageSize)),next=action('›',()=>selectReference(start+pageSize));
      prev.disabled=!start;next.disabled=start+pageSize>=draft.refs.length;prev.setAttribute('aria-label','上一页参考图');next.setAttribute('aria-label','下一页参考图');pager.append(prev,node('span',(1+start/pageSize)+' / '+Math.ceil(draft.refs.length/pageSize)),next);bar.append(pager);
    }
    library.append(bar,strip);
    const inspector=node('section',null,'reference-module script-ref-inspector');
    inspector.setAttribute('aria-label','参考图信息');area.append(inspector);
    const preview=node('figure',null,'reference-preview'),image=node('img');
    image.alt=ref.name;setImage(image,ref);preview.append(image);inspector.append(preview);
    if(previewRef===ref){previewRef=null;fadeMedia(image)}
    const detail=node('div',null,'reference-details');inspector.append(detail);
    const name=node('input');name.value=ref.name;name.maxLength=120;
    const activeTile=strip.querySelector('[aria-pressed=true]');
    name.oninput=()=>{
      ref.name=name.value;image.alt=name.value;activeTile.title=name.value;
      activeTile.querySelector('.script-ref-name').textContent=name.value;
      activeTile.setAttribute('aria-label','查看 '+name.value);
      activeTile.parentElement.querySelector('.ref-remove').setAttribute('aria-label','删除参考图 '+name.value);
      invalidateResult();
    };
    detail.append(field('名称',name));
    const types=node('fieldset',null,'reference-types');types.append(node('legend','类型'));
    const marks=[
      'M5 1h6v6H5zM3 9h10v2h2v4H1v-4h2z',
      'M1 2h14v12H1zM3 4v7l3-4 3 3 2-2 2 3V4z',
      'M2 6h12v8H2zM4 3h8v3h-2V5H6v1H4zM4 8v4h8V8z',
      'M3 2h2v2H3zM1 5h2v2H1zM5 5h2v2H5zM8 4h4v2h2v2h2v4H5V8h2V6h1z',
      'M1 2h14v12H1zM3 4v3h3V4zm5 0v3h5V4zm-5 5v3h3V9zm5 0v3h5V9z'
    ];
    for(const [i,kind] of kinds.entries()){
      const label=node('label'),radio=node('input'),face=node('span');radio.type='radio';radio.name='reference-kind';
      radio.value=kind;radio.checked=ref.kind===kind;radio.onchange=()=>{ref.kind=kind;invalidateResult()};
      face.innerHTML='<svg viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" d="'+marks[i]+'"/></svg>';
      face.append(node('span',kind));label.append(radio,face);types.append(label);
    }
    detail.append(types);const note=node('textarea');note.value=ref.note;note.maxLength=1000;note.rows=2;
    note.oninput=()=>{ref.note=note.value;invalidateResult()};detail.append(field('图片用途',note));
  }
  async function addLibraryReference(id,choice){
    if(busy||!d.open||production?.id!==id)return;
    busy=true;refreshButtons();message('正在调取参考图…');
    let feedback='',added=false;
    try{
      const path=await invoke('storage.assetSource',choice.entry);
      const before=await getProject();
      if(before.id!==id||before.script!==production.script)throw Error('项目原稿已更新，请重新打开剧本核对。');
      const known=new Set(manuscriptReferences(before).map(ref=>ref.id));
      const types={'角色':'character','场景':'scene','道具':'prop','氛围图':'atmosphere'};
      const name=choice.label.slice(0,120).trim();
      const uploaded=await invoke('frame.references.upload',{projectId:id,path,scope:'project',type:types[choice.entry.category],name});
      if(production.id!==id)return;
      const ref=manuscriptReferences(uploaded).find(ref=>!known.has(ref.id)&&ref.name===name);
      if(!ref){feedback='这张图片已在参考图库中。';return;}
      const saved=uploaded.frame.creativeReferences.find(candidate=>candidate.id===ref.id);
      production={...production,frame:{...production.frame,creativeReferences:[...(production.frame.creativeReferences||[]),saved]}};
      draft.refs.push(ref);addedRefs.add(ref);selected=draft.refs.length-1;previewRef=ref;
      added=true;
      invalidateResult();
    }catch(error){serviceError(error,()=>addLibraryReference(id,choice))}
    finally{
      busy=false;
      if(d.open){
        render();
        if(feedback)message(feedback);
        if(added)area.querySelector('.ref-tile [aria-pressed=true]')?.focus({preventScroll:true});
      }
    }
  }
  function showJob(){
    const job=jobs.get(databaseName());
    if(job?.error)serviceError(job.error);
    else if(job?.referenceIssue)message(job.referenceIssue);
    else if(job?.savedNotes)message(job.savedNotes);
    else if(job?.completed)message('当前分场已就绪。');
    else if(job)message();
    else message(problem);
  }
  async function generateBreakdown(){
    const key=databaseName(),project=production,conn=db,next=structuredClone(draft),submitted=revision;
    const submittedSkills=JSON.stringify(pendingScriptSkills(next)),previousSkillBinding=next.skillBinding;
    let skillSaved=false;
    clearTimeout(draftTimer);
    const originalRefs=[...draft.refs];
    const job={pending:true};jobs.set(key,job);refreshButtons();showJob();
    const active=()=>databaseName()===key&&(!nativeMode||production?.id===project.id);
    try{
      if(edited||titleEdited)await writeDraft().catch(error=>{if(!nativeMode)throw error;message(error.message);});
      await trackJob({station:'script',title:'生成分场',projectId:project?.id,key:'breakdown:'+key},async()=>{
        let result,projectResult;
        if(nativeMode){
          if(titleEdited){if(!conn)throw Error('无法保存本机剧本标题。');await stored(conn,true,next.title??'','script-title')}
          const updated=await saveProductionScript(project,next,true,(saved,checkpoint)=>{if(active()){
            if(checkpoint==='skills')applySavedSkills(saved);else{production=saved;draftBase=saved.script;}
            if(!skillSaved&&submittedSkills!=='null'&&!pendingScriptSkills(next)){
              skillSaved=true;
              if(JSON.stringify(pendingScriptSkills(draft))===submittedSkills){delete draft.skillChoice;draft.skillChoices=null}
              if(draft.skillBinding===previousSkillBinding)draft.skillBinding=next.skillBinding;
              if(tab==='创作参数'&&d.open)render();
              void writeDraft().catch(error=>message(error.message));
            }
          }},error=>{job.referenceIssue=`分场使用已保存的参考图。待处理：${error.message}`;});
          result=await syncManuscript(conn,updated);projectResult=updated;
          job.completed=!!result.current;
          if(active()){
            production=updated;draftBase=updated.script;
            const savedNotes=updated.frame.breakdownCandidates?.find(candidate=>candidate.id===updated.frame.selectedBreakdownId)?.output?.notes;
            if(!job.referenceIssue&&savedNotes?.length)job.savedNotes=savedNotes.join(' ');
          }
        }else{
          next.result=breakdown(next);result=await saveGenerated(conn,next);
        }
        if(active()){
          if(revision===submitted){
            draft=job.referenceIssue?{...result.source,refs:next.refs}:result.source;
            edited=!!job.referenceIssue;titleEdited=false;undoText=null;pendingFile=null;
            if(nativeMode&&conn){if(edited)await writeDraft();else await stored(conn,true,null,'manuscript-draft');}
          }
          onSaved(result.source);
        }
        window.dispatchEvent(new CustomEvent('studio:breakdown-ready',{detail:{key,result,project:projectResult}}));
      });
    }catch(err){
      skillCatalog=null;job.error=err;
      if(nativeMode&&!err.referenceSave){try{const latest=await getProject();if(active()&&latest.id===project.id)production=latest}catch{}}
    }
    finally{
      for(const [i,ref] of originalRefs.entries()){
        if(!ref.id&&next.refs[i]?.id){ref.id=next.refs[i].id;ref.imagePath=next.refs[i].imagePath}
      }
      job.pending=false;
      if(active()&&d.open){refreshButtons();showJob()}
    }
  }
  function applySavedSkills({skillId,skillName,skillVersion,skillHash,skillSnapshotPath,skillBindings}){
    production={...production,skillId,skillName,skillVersion,skillHash,skillSnapshotPath,skillBindings};
  }
  async function saveCurrentSkills(){
    const fresh=await getProject();
    if(!production||fresh.id!==production.id)throw Error('项目已切换，请重新打开剧本。');
    applySavedSkills(await saveScriptSkill(fresh,draft));
  }
  async function save(generate){
    if(busy||jobs.get(databaseName())?.pending)return;
    if(scriptConflict()){tab='正文';render();message('项目正文已更新，本地草稿仍保留。');return false;}
    if(!Number.isInteger(draft.duration)||draft.duration<1||draft.duration>7200){tab='创作参数';render();message('目标时长须为 1 至 7200 之间的整数。');return}
    if(nativeMode&&!production){message(problem||'无法连接制作项目。');return}
    if(!db&&!nativeMode){message(problem||'无法保存到此浏览器。');return}
    if(generate){await generateBreakdown();return}
    busy=true;area.inert=true;refreshButtons();
    try{
      if(nativeMode){
        if(titleEdited){if(!db)throw Error('无法保存本机剧本标题。');await stored(db,true,draft.title??'','script-title')}
        if(titleEdited&&!edited){
          if(pendingScriptSkills(draft)!==null)await saveCurrentSkills();
          titleEdited=false;onSaved(draft);
        }
        else{
          const updated=await saveProductionScript(production,draft,false,(saved,checkpoint)=>{
            if(checkpoint==='skills')applySavedSkills(saved);else{production=saved;draftBase=saved.script;}
          });
          await loadProduction(updated);
        }
      }else{await stored(db,true,draft);titleEdited=false;onSaved(draft)}
      if(nativeMode)await stored(db,true,null,'manuscript-draft');edited=titleEdited=false;
      jobs.delete(databaseName());message();return true;
    }catch(err){
      skillCatalog=null;serviceError(err);
      if(nativeMode)await writeDraft().catch(error=>message(error.message));
      return err.referenceSave?'reference-error':false;
    }
    finally{busy=false;area.inert=false;render()}
  }
  q('.generate').onclick=()=>save(true);
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    await ready;const nextDb=await openStore().catch(()=>null);
    if(!nativeMode&&db!==nextDb&&nextDb){const saved=await stored(nextDb,false);draft=saved||{body:sample,duration:90,density:'均衡',weights:[...defaults],refs:[],result:null};edited=false;undoText=null;pendingFile=null;selected=0;onSaved(draft)}
    db=nextDb;if(!stillHere())return;
    if(nativeMode){
      skillCatalog=null;
      try{const project=await getProject();
        if(project.id!==production?.id||(!jobs.get(databaseName())?.pending&&((!edited&&!titleEdited)||project.script!==production?.script)))await loadProduction(project);
        problem='';
      }catch(err){production=null;draft={body:'',duration:90,density:'均衡',weights:[...defaults],refs:[],result:null};problem=err.message}
      const recovery=db&&await stored(db,false,null,'manuscript-draft');
      if(recovery){draft=recovery.draft;draftBase=recovery.base;edited=recovery.edited;titleEdited=recovery.titleEdited}
    }
    if(!stillHere())return;writingPosition=null;tab='正文';render();showJob();revealEditor(d);
    q('.exit').focus({preventScroll:true});
  }};
}
