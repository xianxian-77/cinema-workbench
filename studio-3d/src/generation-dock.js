import {generationKind} from '../../src/shared/generation-artwork';
import {mountGenerationMotion} from '../../src/renderer/production/generation-motion.js';
import {progressLabels} from './scheme-progress.js';

const labels = {text:'文字生成',image:'图片生成',video:'视频生成',export:'成片导出'};
const phaseLabels = {starting:'提交中',queued:'排队中',running:'运行中'};
const waiting = new Set(['submitting','queued','running','pending']);
const kindOf = row => row.kind==='export'||row.station==='edit' ? 'export' : row.kind === 'image' || row.kind === 'video' ? row.kind : generationKind(row.title);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function generationDock(dock, openTaskCenter) {
  const tray = element('div','job-tiles');
  const scrim = element('div','job-scrim');
  scrim.setAttribute('aria-hidden','true');
  const inspector = element('section','job-inspector');
  inspector.id = 'job-inspector';
  inspector.setAttribute('aria-label','生成动画');
  const header = element('header'), caption = element('strong');
  const minimize = element('button','job-inspector-minimize','−');
  minimize.type = 'button';
  minimize.setAttribute('aria-label','收起生成动画');
  const screen = element('div','job-inspector-screen');
  screen.setAttribute('aria-hidden','true');
  const status = element('div','job-inspector-status');
  const summary = element('p','job-progress-summary');
  const stage = element('span'), count = element('span','job-progress-count');
  summary.setAttribute('role','status');
  summary.append(stage,count);
  const meter = element('div','job-progress-meter');
  meter.setAttribute('role','progressbar');
  meter.setAttribute('aria-label','生成进度');
  const fill = element('div','job-progress-fill');
  meter.append(fill);
  status.append(summary,meter);
  header.append(caption,minimize);
  inspector.append(header,screen,status);
  inspector.hidden = true;
  const notice = element('div','job-completions');
  notice.setAttribute('role','status');
  notice.setAttribute('aria-live','polite');
  const messages = new Map();
  dock.append(scrim,inspector,tray,notice);
  const groups = new Map();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let scope = '';
  let openGroup, detail, revealTimer, revealRow, closing, returnFocus;

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function position() {
    if (!dock.matches(':popover-open')) return;
    dock.style.removeProperty('--job-dock-offset');
    const modal = dock.parentElement?.closest('dialog');
    if (!modal) return;
    const box = (messages.size ? notice : tray).getBoundingClientRect();
    const controls = [...modal.querySelectorAll('footer button:not([hidden]),.asset-detail-actions button')]
      .map(button => button.getBoundingClientRect())
      .filter(rect => rect.width && rect.height && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top);
    if (controls.length) dock.style.setProperty('--job-dock-offset', Math.max(0,box.bottom - Math.min(...controls.map(rect=>rect.top)) + 8)+'px');
  }

  function paintDetail() {
    if (!openGroup) return;
    const {phase,kind,rows} = openGroup;
    setText(caption,labels[kind]);
    const progress = rows.find(row=>row.progress)?.progress;
    meter.hidden = !progress;
    inspector.toggleAttribute('data-progress',!!progress);
    if (progress) {
      const {completed,total} = progress, labels = progressLabels(progress);
      setText(stage,labels.stage);
      setText(count,labels.count);
      meter.toggleAttribute('data-indeterminate',!total);
      if (total) {
        meter.setAttribute('aria-valuemin','0');
        meter.setAttribute('aria-valuemax',String(total));
        meter.setAttribute('aria-valuenow',String(completed));
        fill.style.setProperty('--job-progress-width',completed/total*100+'%');
      } else {
        meter.removeAttribute('aria-valuenow');
        meter.removeAttribute('aria-valuemin');
        meter.removeAttribute('aria-valuemax');
      }
    } else {
      setText(stage,phaseLabels[phase]);
      setText(count,rows.length > 1 ? rows.length+' 项' : '');
    }
    detail.setPhase(phase,openGroup.phaseStartedAt);
  }

  function hideInspector() {
    closing?.cancel();
    closing = undefined;
    detail?.dispose();
    detail = undefined;
    inspector.hidden = true;
  }

  function collapse(animate = false) {
    clearTimeout(revealTimer);
    revealRow = undefined;
    if (!openGroup) {if (!animate && closing) hideInspector();return;}
    const previous = openGroup;
    openGroup = undefined;
    delete dock.dataset.inspectorOpen;
    previous.button.setAttribute('aria-expanded','false');
    if (inspector.contains(document.activeElement)) {
      const target = animate ? previous.button : returnFocus;
      if (target?.isConnected && !target.disabled) target.focus({preventScroll:true});
    }
    returnFocus = undefined;
    if (animate && !reduce.matches) {
      for (const animation of inspector.getAnimations()) animation.cancel();
      const start = inspector.getBoundingClientRect(), end = previous.button.getBoundingClientRect();
      const x = end.left + end.width / 2 - start.left - start.width / 2;
      const y = end.top + end.height / 2 - start.top - start.height / 2;
      const scale = Math.min(end.width/start.width,end.height/start.height);
      const animation = inspector.animate([{opacity:1,transform:'none'},{opacity:.18,transform:'translate('+x+'px,'+y+'px) scale('+scale+')'}],{duration:250,easing:'cubic-bezier(.2,.65,.3,1)',fill:'forwards'});
      closing = animation;
      void animation.finished.then(()=>{if(closing===animation)hideInspector()},()=>{});
    } else {
      hideInspector();
    }
  }

  function dismiss(animate = false) {
    for(const row of openGroup?.rows||[])if(row.presentation)row.presentation.minimized=true;
    if(revealRow?.presentation)revealRow.presentation.minimized=true;
    collapse(animate);
  }

  function show(group) {
    if (!group || openGroup === group) return;
    collapse();
    openGroup = group;
    returnFocus = document.activeElement;
    group.button.setAttribute('aria-expanded','true');
    inspector.hidden = false;
    dock.dataset.inspectorOpen = '';
    detail = mountGenerationMotion(screen,labels[group.kind],{phase:group.phase,startedAt:group.startedAt,phaseStartedAt:group.phaseStartedAt,transparent:true});
    paintDetail();
    minimize.focus({preventScroll:true});
    if (!reduce.matches) inspector.animate([{opacity:0,transform:'translateY(5px) scale(.98)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
  }

  minimize.onclick = scrim.onclick = () => dismiss(true);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !openGroup) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss(true);
  }, true);

  function remove(group) {
    if (openGroup === group) collapse();
    group.motion.dispose();
    group.button.remove();
    groups.delete(group.kind);
  }

  function showDock() {
    const visible = groups.size || messages.size;
    if (visible && !dock.matches(':popover-open')) dock.showPopover();
    if (!visible && dock.matches(':popover-open')) dock.hidePopover();
    position();
  }

  function completed(row) {
    announce(row,'完成');
  }

  function attention(row) {
    announce(row,row.status==='unknown'?'待核实':row.status==='interrupted'?'已中断':'失败',true);
  }

  function announce(row, state, actionable = false) {
    const kind = kindOf(row), key = kind+'|'+state;
    const previous = messages.get(key);
    if (previous) {clearTimeout(previous.timer);previous.node.remove();}
    const count = (previous?.count || 0) + 1;
    const node = element(actionable?'button':'div',actionable?'job-completed job-attention':'job-completed',labels[kind]+(actionable?' · ':'')+state+(count>1?' · '+count+' 项':''));
    node.title = row.title;
    if(actionable){
      node.type='button';node.append(element('span',null,'任务中心 ↗'));
      node.onclick=async()=>{if(message.opening)return;message.opening=true;try{if(await openTaskCenter(row))dismissNotice()}finally{message.opening=false}};
    }
    notice.append(node);
    const message={node,count,opening:false};
    function dismissNotice(){
      clearTimeout(message.timer);node.remove();
      if(messages.get(key)===message)messages.delete(key);
      showDock();
    }
    function expire(){
      if(actionable&&(message.opening||node.matches(':hover,:focus-visible')))message.timer=setTimeout(expire,1500);
      else dismissNotice();
    }
    message.timer=setTimeout(expire,actionable?5200:2200);
    messages.set(key,message);
    showDock();
  }

  function sync(entries, project) {
    if (scope !== project) {
      collapse();
      for (const group of groups.values()) remove(group);
      for (const message of messages.values()) {clearTimeout(message.timer);message.node.remove();}
      messages.clear();
      scope = project;
    }
    const active = entries.filter(row=>waiting.has(row.status));
    for (const kind of Object.keys(labels)) {
      const rows = active.filter(row=>kindOf(row)===kind);
      let group = groups.get(kind);
      if (!rows.length) {
        if(group) remove(group);
        continue;
      }
      const phase = rows.some(row=>row.status==='running'||row.status==='pending') ? 'running' : rows.some(row=>row.status==='queued') ? 'queued' : 'starting';
      if (!group) {
        const button = element('button','job-status');
        button.type = 'button';
        button.setAttribute('aria-expanded','false');
        button.setAttribute('aria-controls',inspector.id);
        const picture = element('span','job-model');
        picture.setAttribute('aria-hidden','true');
        button.append(picture,element('span','job-caption',labels[kind]));
        tray.append(button);
        const startedAt = rows.at(-1).time;
        const motion = mountGenerationMotion(picture,labels[kind],{phase,startedAt});
        group = {button,kind,motion,rows,phase,startedAt,phaseStartedAt:startedAt};
        groups.set(kind,group);
        button.onclick = () => openGroup===group ? dismiss(true) : show(group);
      }
      group.rows = rows;
      if (group.phase !== phase) group.phaseStartedAt = Date.now();
      group.phase = phase;
      group.motion.setPhase(phase,group.phaseStartedAt);
      group.button.dataset.phase = phase;
      group.button.setAttribute('aria-label',labels[kind]+'，'+phaseLabels[phase]+(rows.length>1?'，'+rows.length+' 项':''));
    }
    paintDetail();
    showDock();
  }

  window.addEventListener('resize',position);
  return {
    sync, dismiss, completed, attention,
    began(row) {
      if(row.presentation?.minimized)return;
      clearTimeout(revealTimer);
      revealRow=row;
      revealTimer = setTimeout(()=>{
        revealRow=undefined;
        const group = groups.get(kindOf(row));
        if (!row.presentation?.minimized&&group && row.projectId === scope && group.rows.some(item=>item.id===row.id||item.time===row.time)) show(group);
      },190);
    },
  };
}
