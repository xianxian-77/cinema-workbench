import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('视频复看分区保留原稿、镜头时间和逐字复制，历史与纯文本回复可阅读',async t=>{
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {ChatMessage} from './src/renderer/assistant/AssistantConversations';
    const host=createRoot(document.getElementById('app'));
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text;}}});
    window.showRevision=(prompt,history=false)=>{
      const message={id:'reply',role:'assistant',createdAt:'2026-11-25T10:00:00Z',
        text:'问题：逆光较强。\\n调整建议：保留 **侧光**。\\n\x60\x60\x60txt\\n问题：这是引用\\n\x60\x60\x60',
        result:{videoRevision:{projectId:'p',segmentId:'s',taskId:'v',requestId:'r',summary:'回复',prompt}}};
      flushSync(()=>host.render(<ChatMessage message={message} projectId="p" project={history?undefined:{id:'p'}} tasks={history?undefined:[]}/>));
    };
  `},bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<!doctype html><html lang="zh"><main id="app"></main></html>');
  await page.addScriptTag({content:outputFiles[0].text});
  const prompt='风格＋概念： 侧光\r\n分场二｜雨巷\r\n分场描述：车灯照进雨幕。\r\n@图片1 为环境参考。\r\n\r\n镜头１｜远景｜２秒｜推近。\r\n镜头２｜近景｜1.5秒｜司机低声说：「\r\n镜头3｜反打｜2秒｜别把这句当镜头。\r\n」\r\n';
  const show=(text:string,history=false)=>page.evaluate(({text,history})=>(window as any).showRevision(text,history),{text,history});
  await show(prompt);
  const card=page.getByRole('region',{name:'视频修改稿'}),details=card.locator('.video-revision-prompt');
  const open=async()=>{const summary=details.locator('summary');await summary.waitFor();if(!await details.evaluate(el=>(el as HTMLDetailsElement).open))await summary.press('Enter');await details.locator('.video-revision-prompt-section').first().waitFor();};
  await open();
  const shots=details.locator('[data-kind="shot"]');
  assert.deepEqual(await shots.locator('.video-revision-prompt-time').allTextContents(),['0–2 秒','2–3.5 秒']);
  assert.deepEqual(await shots.locator('.video-revision-prompt-heading>span').allTextContents(),['镜头１｜远景｜２秒｜','镜头２｜近景｜1.5秒｜']);
  assert.match(await shots.nth(1).innerText(),/镜头3｜反打｜2秒｜别把这句当镜头/);
  assert.deepEqual(await details.locator('[data-kind="section"] h4>span').allTextContents(),['风格＋概念： ','分场二｜','分场描述：','参考素材']);
  await details.getByRole('button',{name:'复制提示词原文'}).click();
  assert.equal(await page.evaluate(()=>(window as any).copied),prompt);
  const reply=page.locator('.assistant-chat-message-body');
  assert.deepEqual(await reply.locator('strong').allTextContents(),['问题：','调整建议：','侧光']);
  assert.match(await reply.locator('pre code').innerText(),/问题：这是引用/);
  const legacy='【场景】\n  长廊\n【时间线】\n  0–1s：转身。\n1–3 秒：离开。';
  await show(legacy,true);
  await open();
  await details.getByRole('region',{name:'【时间线】'}).waitFor();
  assert.equal(await shots.count(),2);
  await details.getByRole('button',{name:'复制提示词原文'}).click();
  assert.equal(await page.evaluate(()=>(window as any).copied),legacy);
  const plain='  保留空格。\n\n\t下一行是原文。\n';
  await show(plain,true);
  await details.locator('[data-kind="text"]').waitFor();
  assert.equal(await details.locator('pre').textContent(),plain);
  assert.equal(await details.locator('h4').count(),0);
  assert.deepEqual(errors,[]);
});
