import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import path from 'node:path';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/media-lazy-browser';

test('media and project covers read files only when they approach the viewport',{timeout:30000},async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  const bundle=await build({entryPoints:['tests/fixtures/media-lazy-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:800,height:500}});await page.route('**/*',route=>route.abort());
  await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>window.__lazyMediaCalls.includes('production.asset:/visible.png'));
  await page.waitForTimeout(350);
  assert.equal((await page.evaluate(()=>window.__lazyMediaCalls)).some(call=>call.includes('/offscreen.png')||call.includes('/cover-')),false);
  await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
  await page.waitForFunction(()=>{const calls=window.__lazyMediaCalls;return calls.some(call=>call.includes('/offscreen.png'))&&calls.some(call=>call.includes('/cover-a.png'))&&calls.some(call=>call.includes('/cover-b.png'));});
});
