import test from 'node:test';
import assert from 'node:assert/strict';
import {importClassification,importClassificationFolders,importClassificationPrompt,libraryClassification,librarySubject} from '../src/main/production/library-asset-classification';
import {librarySubjectFolders,type LibraryAsset,type LibraryFolder} from '../src/shared/library-assets';
import type {ProductionAsset} from '../src/shared/production-types';

function image(id:string, overrides:Partial<LibraryAsset>={}):LibraryAsset{
  return {id,projectId:'film',projectName:'灯塔测试',episodeId:'film',assetId:id,revisionId:id,version:1,
    name:'红虫',subjectName:'红虫',subjectId:id,category:'角色',status:'completed',updatedAt:'',...overrides};
}

test('资料库保留同一个主体的水池边和水池内，只合并同义场景短语',()=>{
  const edge=image('red',{contextLabel:'水池边'});
  const subject=image('new',{subjectId:'red'});
  const classify=(contextLabel:string,prior:LibraryAsset[])=>libraryClassification(JSON.stringify({category:'角色',contextLabel}),subject,'角色',prior).contextLabel;
  assert.equal(classify('水池内',[edge]),'水池里');
  const inside=image('underwater',{subjectId:'red',contextLabel:'水池里'});
  assert.equal(classify('在水池中的红虫 V3',[edge,inside]),'水池里');
  assert.equal(classify('水池旁边',[inside,edge]),'水池边');
  assert.equal(classify('水池',[inside,edge]),'水池');
  assert.equal(classify('沙漠',[image('dune',{subjectId:'red',contextLabel:'沙漠里'})]),'沙漠里');
  assert.equal(classify('室内',[]),'室内');
});

test('自动分类用已知主体 ID，拒绝跨项目、跨类别或猜测同名目录',()=>{
  const known=importClassificationFolders('film',[
    image('red-rain',{contextLabel:'雨衣造型'}),
    image('red-stripe',{contextLabel:'水池里'}),
    image('other-film',{projectId:'other',contextLabel:'海滩'}),
    image('pool',{category:'场景',subjectName:'水池'}),
  ],[],{assets:[{id:'red-stripe',kind:'character',name:'红虫',aliases:['条纹红虫'],description:'背部有银色长条纹',prompt:'',revisions:[]}]});
  const classify=(folderId?:string,subjectName='红虫')=>
    importClassification(JSON.stringify({category:'角色',subjectName,contextLabel:'水池边',folderId}),known);
  assert.throws(()=>classify('red-stripe'),/缺少可区分的别名/);
  assert.deepEqual(classify('red-stripe','条纹红虫'),{category:'角色',subjectId:'red-stripe',subjectName:'红虫',contextLabel:'水池边'});
  assert.throws(()=>classify(),/已有目录同名/);
  assert.throws(()=>classify(''),/已有目录同名/);
  assert.throws(()=>classify('other-film'),/当前项目目录不一致/);
  assert.throws(()=>classify('pool','水池'),/当前项目目录不一致/);
  assert.deepEqual(classify('','双斑点红色甲虫'),{category:'角色',subjectName:'双斑点红色甲虫',subjectId:undefined,contextLabel:'水池边'});
  assert.throws(()=>importClassification('模型返回了别的内容',known),/分类结果无法读取/);
});

test('目录改名取代归档旧名，未归档项目主体可由已知别名关联',()=>{
  const folder:LibraryFolder={id:'red',projectId:'film',projectName:'灯塔测试',category:'角色',name:'红虫主角',updatedAt:''};
  const project={assets:[
    {id:'red',kind:'character' as const,name:'红虫',aliases:['主角甲虫'],description:'背上有两个白点',prompt:'',revisions:[]},
    {id:'coral-lamp',kind:'prop' as const,name:'珊瑚灯',aliases:['备用灯'],description:'灯芯在筒内',prompt:'',revisions:[]},
  ]};
  const known=importClassificationFolders('film',[image('red',{contextLabel:'白底'})],[folder],project);
  const prompt=importClassificationPrompt(image('upload'),known);
  assert.match(prompt,/"主体":"红虫主角"/);
  assert.match(prompt,/"别名":\["红虫","主角甲虫"\]/);
  assert.match(prompt,/"已知特征":"背上有两个白点"/);
  assert.match(prompt,/"已有场景或造型":\["白底"\]/);
  const match=importClassification('{"category":"道具","subjectName":"备用灯","folderId":"coral-lamp","contextLabel":"白底"}',known);
  assert.equal(match.subjectId,'coral-lamp');
  assert.equal(match.subjectName,'珊瑚灯');
});

test('同一座灯塔的时段与同一角色的服饰、表情、状态归在各自主体目录',()=>{
  const asset=(id:string,name:string,kind:ProductionAsset['kind'],details:Partial<ProductionAsset>={}):ProductionAsset=>
    ({id,name,kind,description:'',prompt:'',revisions:[],...details});
  const lighthouse=asset('lighthouse','灯塔','scene');
  const dawn=asset('dawn','清晨的灯塔','scene',{parentAssetId:'lighthouse'});
  const sunset=asset('sunset','落日的灯塔','scene',{parentAssetId:'lighthouse'});
  const keeper=asset('keeper','守塔人','character');
  const oldKeeper=asset('old-keeper','老守塔人','character',{library:{role:'subject',mergedIntoId:'keeper',traits:{}}});
  const uniform=asset('uniform','制服守塔人','character',{library:{role:'variant',subjectId:'old-keeper',traits:{costume:['制服']}}});
  const smiling=asset('smiling','微笑的守塔人','character',{parentAssetId:'keeper'});
  const injured=asset('injured','受伤的守塔人','character',{parentAssetId:'keeper'});
  const project={assets:[lighthouse,dawn,sunset,keeper,oldKeeper,uniform,smiling,injured]};
  const previous=image('legacy-fog',{assetId:'lighthouse',category:'氛围图',subjectId:'lighthouse',subjectName:'灯塔',contextLabel:'海雾'});
  const known=importClassificationFolders('film',[previous],[],project);
  assert.deepEqual(known.map(folder=>[folder.id,folder.category]),[['lighthouse','场景'],['keeper','角色']]);
  assert.equal(libraryClassification('{"category":"氛围图","contextLabel":"清晨"}',
    {...previous,category:'场景'},'场景',[previous]).category,'场景');

  const variants=[
    {variant:dawn,folderId:'lighthouse',category:'场景',contextLabel:'清晨'},
    {variant:sunset,folderId:'lighthouse',category:'场景',contextLabel:'落日'},
    {variant:uniform,folderId:'keeper',category:'角色',contextLabel:'制服'},
    {variant:smiling,folderId:'keeper',category:'角色',contextLabel:'微笑'},
    {variant:injured,folderId:'keeper',category:'角色',contextLabel:'受伤'},
  ] as const;
  const pictures=variants.map(({variant,folderId,category,contextLabel})=>{
    assert.equal(librarySubject(project,variant).subjectId,folderId);
    const placement=importClassification(JSON.stringify({category,subjectName:variant.name,contextLabel,folderId:''}),known);
    assert.equal(placement.subjectId,folderId);
    return image(variant.id,placement);
  });
  const folders=new Map(librarySubjectFolders(pictures).map(folder=>[folder.id,folder.images.map(photo=>photo.label)]));
  assert.equal(folders.size,2);
  assert.deepEqual(new Set(folders.get('lighthouse')),new Set(['清晨的灯塔','落日的灯塔']));
  assert.deepEqual(new Set(folders.get('keeper')),new Set(['制服的守塔人','微笑的守塔人','受伤的守塔人']));
});
