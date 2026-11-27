import {invoke} from './production-link.js';

const maximumSkills=8;
const primaryRole='project-style';
const key=row=>JSON.stringify([row.id,row.version]);
const bindingRows=project=>project.skillBindings?.length?project.skillBindings.map(row=>({id:row.id,name:row.name,version:row.version,role:row.role})):project.skillId?[{id:project.skillId,name:project.skillName||'项目 Skill',version:project.skillVersion||'',role:primaryRole}]:[];
const selectionRows=rows=>rows.map(({id,version,role})=>({id,version,role}));

export const scriptSkillIdentity=project=>JSON.stringify([project.skillId,project.skillVersion,project.skillHash,project.skillSnapshotPath,project.skillBindings]);
export const pendingScriptSkills=draft=>draft.skillChoices??(draft.skillChoice?[{...draft.skillChoice,role:primaryRole}]:null);

export async function saveScriptSkill(project,draft){
  const pending=pendingScriptSkills(draft);
  if(pending===null)return project;
  const skills=selectionRows(pending);
  const current=selectionRows(bindingRows(project));
  let updated=project;
  if(JSON.stringify(skills)!==JSON.stringify(current)){
    if(scriptSkillIdentity(project)!==draft.skillBinding)throw Object.assign(Error('项目 Skill 已更新，请核对当前加载状态后重新选择。'),{currentProject:project});
    updated=await invoke('skills.bindMany',{projectId:project.id,skills,allowUnreviewed:true,editSelection:true});
  }
  delete draft.skillChoice;
  draft.skillChoices=null;
  draft.skillBinding=scriptSkillIdentity(updated);
  return updated;
}

function element(tag,className,text){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text)node.textContent=text;
  return node;
}

export function scriptSkillPicker(project,draft,loadSkills,onChange){
  const section=element('details','script-skill-module'),toggle=element('summary','script-skill-toggle');
  const names=element('span','script-skill-names'),arrow=element('span','script-skill-arrow');
  arrow.setAttribute('aria-hidden','true');
  toggle.append(element('strong','','创作 Skill'),names,arrow);
  const choices=element('div','script-skill-choices');
  choices.setAttribute('role','group');choices.setAttribute('aria-label','可选 Skill');
  section.append(toggle,choices);
  const bound=bindingRows(project);
  let selected=pendingScriptSkills(draft)||bound,loaded=false;
  const options=new Map();

  function update(){
    const titles=selected.map(row=>row.name||'项目 Skill');
    names.textContent=titles.length>2?titles.slice(0,2).join('、')+' 等 '+titles.length+' 项':titles.join('、')||'未选择';
    names.title=titles.join('、');
    for(const {row,check,role} of options.values()){
      const chosen=selected.find(item=>key(item)===key(row));
      check.checked=!!chosen;
      check.disabled=!chosen&&selected.length>=maximumSkills&&!selected.some(item=>item.id===row.id);
      check.parentElement.title=check.disabled?'最多选择 '+maximumSkills+' 个 Skill':'';
      role.hidden=chosen?.role!==primaryRole;
    }
  }

  function add(row){
    const label=element('label','script-skill-option'),check=element('input');check.type='checkbox';
    const name=element('span','script-skill-title',row.name);
    const version=element('span','script-skill-version',row.version?'v'+row.version:'');
    const status=element('span','script-skill-status',row.status);
    status.hidden=!row.status;
    const role=element('span','script-skill-role','主 Skill');
    check.setAttribute('aria-label',row.name+(row.version?' v'+row.version:''));
    check.onchange=()=>{
      const sameId=selected.find(item=>item.id===row.id);
      if(check.checked&&sameId)selected=selected.map(item=>item===sameId?{...item,id:row.id,name:row.name,version:row.version}:item);
      else if(check.checked)selected=[...selected,{id:row.id,name:row.name,version:row.version,role:selected.length?'visual-reference':primaryRole}];
      else selected=selected.filter(item=>key(item)!==key(row));
      if(selected.length&&!selected.some(item=>item.role===primaryRole))selected=selected.map((item,index)=>index===0?{...item,role:primaryRole}:item);
      delete draft.skillChoice;
      draft.skillChoices=selected;
      draft.skillBinding=scriptSkillIdentity(project);
      update();onChange();
    };
    label.append(check,name,version,status,role);choices.append(label);
    options.set(key(row),{row,check,role});
  }

  async function load(){
    choices.replaceChildren(element('p','script-skill-state','正在读取…'));
    try{
      const catalog=await loadSkills();
      if(!section.isConnected)return;
      choices.replaceChildren();options.clear();
      const rows=new Map(catalog.map(row=>[key(row),{id:row.id,name:row.title,version:row.version,status:row.quality?.human==='approved'?'':'待复核'}]));
      for(const row of [...bound,...selected])if(!rows.has(key(row)))rows.set(key(row),{...row,status:bound.some(item=>key(item)===key(row))?'项目版本':'版本有更新'});
      for(const row of rows.values())add(row);
      if(!rows.size)choices.append(element('p','script-skill-state','暂无 Skill'));
      loaded=true;update();
    }catch{
      if(!section.isConnected)return;
      const retry=element('button','','重试读取 Skill');retry.type='button';retry.onclick=load;
      choices.replaceChildren(retry);
    }
  }
  let loading=false;
  section.ontoggle=async()=>{
    if(!section.open||loaded||loading)return;
    loading=true;
    try{await load()}finally{loading=false}
  };
  update();return section;
}
