import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inputParts} from '../src/shared/materials';

test('单一素材入口分离说明、链接和中文标点', () => {
  assert.deepEqual(inputParts('学习窗光和人物表演\nhttps://tv.example.test/play?id=1。'), {
    notes: '学习窗光和人物表演',
    urls: ['https://tv.example.test/play?id=1']
  });
  assert.deepEqual(inputParts('补充夜景，参考 https://tv.example.test/a，同时保留旧证据。'), {
    notes: '补充夜景，参考，同时保留旧证据。',
    urls: ['https://tv.example.test/a']
  });
});

test('单一素材入口去重链接并保留纯文字资料', () => {
  const repeated = inputParts('https://tv.example.test/a\nhttps://tv.example.test/a');
  assert.deepEqual(repeated.urls, ['https://tv.example.test/a']);
  assert.equal(repeated.notes, '');
  assert.deepEqual(inputParts('只粘贴一段审校规范'), {
    notes: '只粘贴一段审校规范',
    urls: []
  });
});
