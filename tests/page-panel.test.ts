import {test} from 'node:test';
import assert from 'node:assert/strict';
import React, {lazy} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PagePanel} from '../src/renderer/app/PagePanel';

test('未打开的页面不初始化组件，也不加载其代码', () => {
  let loads = 0;
  const Deferred = lazy(async () => {
    loads++;
    return {default: () => React.createElement('p', null, 'Deferred page')};
  });
  const markup = renderToStaticMarkup(React.createElement(PagePanel,
    {active: false, label: '设置', resetKey: 'projects', children: React.createElement(Deferred)}));
  assert.equal(loads, 0);
  assert.doesNotMatch(markup, /Deferred page|正在打开/);
  assert.match(markup, /hidden/);
});

test('正在加载的当前页面提供进度，已就绪的页面直接展示内容', () => {
  const Deferred = lazy(() => new Promise<never>(() => {}));
  const pending = renderToStaticMarkup(React.createElement(PagePanel,
    {active: true, label: '任务中心', resetKey: 'jobs', children: React.createElement(Deferred)}));
  assert.match(pending, /正在打开任务中心/);
  const ready = renderToStaticMarkup(React.createElement(PagePanel,
    {active: true, label: '任务中心', resetKey: 'jobs', children: React.createElement('p', null, 'Current task list')}));
  assert.match(ready, /Current task list/);
  assert.doesNotMatch(ready, /正在打开任务中心|hidden/);
});
