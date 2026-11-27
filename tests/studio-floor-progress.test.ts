import assert from 'node:assert/strict';
import test from 'node:test';

test('三维楼层按分集历史成果开放，未完成的白模与其他分集的成片不算本集进度',async t=>{
  const saved=new Map<string,string>();
  let tasks:Record<string,unknown>[]=[];
  const context={
    window:{studio:{call:async (_method:string,{action}:{action:string})=>{
      if(action==='frame.state')return {frame:{programs:[]},breakdownAvailable:false};
      if(action==='workbench.projectActivity')return {tasks};
      throw Error(action);
    }}},
    localStorage:{getItem:(key:string)=>saved.get(key)??null,setItem:(key:string,value:string)=>saved.set(key,value)},
  };
  for(const [name,value] of Object.entries(context)){
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>original?Object.defineProperty(globalThis,name,original):Reflect.deleteProperty(globalThis,name));
  }
  const {unlockedLevel}=await import(new URL('../studio-3d/src/floor-progress.js',import.meta.url).href);
  const episode=(id:string,frame:Record<string,unknown>={})=>({id,frame:{programs:[],...frame},shots:[],timeline:[]});
  const segments=['one','two'].map(id=>({id,prompt:'镜头内容'}));
  const unfinished={id:'pending',route:'previs',segments};
  const past={id:'past',route:'direct',segments};
  const take=(targetId:string,projectId:string,status='completed')=>({projectId,targetId,kind:'video',targetType:'segment',status,filePath:'take.mp4'});

  assert.equal(await unlockedLevel(episode('blank')),0);
  const incomplete={id:'direct-draft',route:'direct',segments:[{id:'draft',prompt:'',preparationIssue:{prompt:'',message:'片段待补写'}}]};
  assert.equal(await unlockedLevel(episode('incomplete-direct',{programs:[incomplete]})),3);
  assert.equal(await unlockedLevel(episode('incomplete-previs',{programs:[{...incomplete,route:'previs'}]})),2);
  assert.equal(await unlockedLevel({...episode('saved-script'),script:'她把信放在窗边。'}),1,'saving the script unlocks the asset cabinet before breakdown');
  const stage={id:'board',stageSheet:{stages:[{name:'开场'}]}};
  assert.equal(await unlockedLevel(episode('story',{breakdownCandidates:[stage]})),1);
  assert.equal(await unlockedLevel(episode('story',{breakdownCandidates:[stage],selectedBreakdownId:stage.id})),2);
  tasks=[take('one','sibling'),take('two','sibling'),take('one','production','running')];
  assert.equal(await unlockedLevel(episode('production',{programs:[unfinished]})),2);
  assert.equal(await unlockedLevel(episode('production',{productionRoute:'previs',programs:[past,unfinished]})),3);
  tasks.push(take('one','production'));
  assert.equal(await unlockedLevel(episode('production',{programs:[past]})),3);
  tasks.push(take('two','production'));
  assert.equal(await unlockedLevel(episode('production',{programs:[past]})),4);
  assert.equal(await unlockedLevel(episode('production')),4);
  assert.equal(await unlockedLevel(episode('sibling')),0);

  saved.clear();tasks=[];
  assert.equal(await unlockedLevel(episode('production',{programs:[past]})),3);
  assert.equal(await unlockedLevel(episode('production',{programs:[unfinished]})),3);
  assert.equal(await unlockedLevel({...episode('assembled'),timeline:[{videoPath:'media.mp4'}]}),4);
});
