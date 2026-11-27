import test from 'node:test';
import assert from 'node:assert/strict';
import {shotSceneLabel} from '../src/renderer/production/frame/shot-scene-label';

test('unknown scene-time fields are omitted without inventing a time or changing the scene identity',()=>{
  for(const time of ['时间未指定','时间未制定','时段：未标注','日夜未知']){
    assert.equal(shotSceneLabel(`第1场 · 洗碗池边缘 · ${time}`),'第1场 · 洗碗池边缘');
    assert.equal(shotSceneLabel(`内景 | ${time} | 厨房`),'内景 · 厨房');
    assert.equal(shotSceneLabel(`第1场 · 厨房 · ${time} · 4`),'第1场 · 厨房 · 4');
  }
});
test('independent Chinese scene-time labels are omitted from display headings',()=>{
  for(const time of ['日','夜','白天','日间','夜间','夜晚','早晨','清晨','凌晨','黎明','正午','中午','午后','下午','傍晚','黄昏','深夜','午夜']){
    assert.equal(shotSceneLabel(`第5场 · 微波炉门口与厨房台面 · ${time}`),'第5场 · 微波炉门口与厨房台面');
    assert.equal(shotSceneLabel(`第 1 场 厨房台面 ${time}`),'第 1 场 厨房台面');
    assert.equal(shotSceneLabel(`第2场｜日光温室｜${time}`),'第2场 · 日光温室');
  }
});
test('location names, continuity and narrative words remain verbatim',()=>{
  for(const text of ['内景 · 房间 · 连续','第2场 · 夏日咖啡馆','第3场 · 日光温室','第4场 · 清晨咖啡馆','第5场 · 夜市入口','第1场 · New Day Cafe','第1场 · 白天 咖啡馆','时间未指定的车票掉落','厨房·地点未指定','第1场 · 未知小镇','未知','不明','内景 · 未指定',''])assert.equal(shotSceneLabel(text),text);
});
test('a subtitle after the time token remains visible',()=>{
  for(const time of ['日','夜','DAY','NIGHT'])assert.equal(shotSceneLabel(`第1场 · 厨房台面 · ${time}：争入纸盒`),'第1场 · 厨房台面 · 争入纸盒');
  assert.equal(shotSceneLabel('第 1 场 日光温室 DAY: 开门'),'第 1 场 日光温室 开门');
  assert.equal(shotSceneLabel('第1场 · 日光温室：争入纸盒'),'第1场 · 日光温室：争入纸盒');
});

test('raw English screenplay time codes are omitted only as independent heading tokens',()=>{
  for(const time of ['DAY','NIGHT','DAYTIME','NIGHTTIME']){
    assert.equal(shotSceneLabel(`第1场 厨房台面 ${time}`),'第1场 厨房台面');
    assert.equal(shotSceneLabel(`第1场 · 厨房 · ${time}`),'第1场 · 厨房');
    assert.equal(shotSceneLabel(`${time} · 厨房`),'厨房');
  }
  for(const name of ['DAY咖啡店','SUNDAY','HOLIDAY','NIGHT站台','门牌上写着DAY','第1场 · DAY咖啡店'])assert.equal(shotSceneLabel(name),name);
  assert.equal(shotSceneLabel('第1场 · DAY咖啡店 · 日'),'第1场 · DAY咖啡店');
  assert.equal(shotSceneLabel('INT. Kitchen / night'),'INT. Kitchen');
});
