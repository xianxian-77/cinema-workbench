import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import {authoredRuntimeSeconds} from '../resources/frame/script-runtime.mjs';

test('只读取整片或单集的明确时长',()=>{
    for(const [source,seconds] of [
        ['单集时长：3分20秒',200],['目标时长：2分25s',145],['第一集 雨夜追凶（定稿·3分钟）',180],
        ['本集时长：三分半',210],['作品名｜时长：03:40｜风格：写实',220],['成片时长 00:03:05',185],
        ['单集时长 ２分５０秒',170],['镜头1：时长 4 秒\n角色：三分钟后回家。',null],
        ['镜头 1：总时长：5秒',null],['本集时长：180秒\n单集时长：240秒',null],['总时长：120秒以内',null],
    ] as const)assert.equal(authoredRuntimeSeconds(source),seconds,source);
});

test('从剧本入口带入单集时长，保存手动目标后重开并按实际秒数生成分场',{timeout:30000},async t=>{
    const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
    t.after(()=>browser.close());
    const page=await browser.newPage({reducedMotion:'reduce'});page.setDefaultTimeout(5000);
    await page.route('**/*',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="zh"><body></body></html>'}));
    await page.goto('https://studio-runtime.test/');
    for(const style of ['studio.css','workstation-ui.css','control-feedback.css','manuscript.css','script-parameters.css','script-reference-window.css'])
        await page.addStyleTag({path:path.resolve('studio-3d',style)});
    await page.evaluate(()=>{Object.assign(window,{studio:{call(){}}});});
    const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:[
        "import {bindProject} from './production-link.js';import {scriptWindow} from './script-window.js';",
        "const project=window.project={id:'episode',title:'第一集',script:'',frame:{programs:[],breakdownCandidates:[],creativeReferences:[]},shots:[],assets:[]};",
        "window.calls=[]; window.studio.call=async(method,{action,payload}={})=>{",
        "if(method==='bootstrap')return {skills:[]};window.calls.push({action,payload});",
        "if(action==='workbench.project')return {selectedProject:structuredClone(project)};",
        "if(action==='frame.script.draft'){project.script=payload.text;project.frame.scriptSettings=payload.timing;}",
        "else if(action==='frame.script.breakdown'){const id=String(project.frame.breakdownCandidates.length+1);project.frame.breakdownCandidates.push({id,stageSheet:{stages:[]},sourceText:payload.expectedText,settings:payload,output:{scenes:[{id:'s'}],shots:[]}});}",
        "else if(action==='frame.script.breakdown.select')project.frame.selectedBreakdownId=payload.candidateId;",
        "else throw Error(action);return structuredClone(project);};",
        "const editor=scriptWindow(()=>{},()=>{});window.reopen=()=>editor.open(()=>true,0,0);bindProject('episode').then(window.reopen);",
    ].join('\n')},bundle:true,write:false});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const editor=page.locator('dialog.script-window'),body=editor.getByRole('textbox',{name:'剧本正文'});
    const parameters=editor.getByRole('button',{name:'创作参数',exact:true}),duration=editor.getByRole('spinbutton',{name:'目标时长（秒）'});
    const back=editor.getByRole('button',{name:'正文',exact:true}),close=editor.getByRole('button',{name:'关闭剧本浮窗'});
    async function reopen(){
        const closed=editor.evaluate(dialog=>new Promise<void>(resolve=>dialog.addEventListener('close',()=>resolve(),{once:true})));
        await close.click();await closed;await page.evaluate(()=>(window as any).reopen());
    }
    const nav=editor.getByRole('navigation',{name:'剧本工作区'});
    await back.waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(),['正文','创作参数','参考图']);
    await page.setViewportSize({width:390,height:700});
    await body.fill('高架桥面上的雨渐渐停了。\n'.repeat(200));
    const position=await body.evaluate((input:HTMLTextAreaElement)=>{
        input.setSelectionRange(680,694);input.scrollTop=400;
        return [input.selectionStart,input.selectionEnd,input.scrollTop];
    });
    assert.ok(position[2]>0);
    await parameters.click();
    await nav.getByRole('button',{name:'参考图',exact:true}).click();
    assert.equal(await editor.getByRole('button',{name:'生成分场',exact:true}).count(),0);
    assert.equal(await editor.getByRole('button',{name:'返回正文'}).count(),0);
    await back.click();
    assert.deepEqual(await body.evaluate((input:HTMLTextAreaElement)=>[input.selectionStart,input.selectionEnd,input.scrollTop]),position);
    assert.ok(await editor.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
    await page.setViewportSize({width:1180,height:780});
    const script='第一集 雨夜\n单集时长：3分20秒\n第一场 高架\n汽车驶入雨中。';
    await body.fill(script);await parameters.click();
    assert.equal(await duration.inputValue(),'200');
    assert.equal(await editor.locator('.pace-legend output').count(),5);
    await editor.getByRole('slider').first().press('ArrowRight');
    const weights=[16,19,25,25,15];
    await back.click();
    await editor.getByRole('button',{name:'保存剧本',exact:true}).click();
    await editor.getByText('剧本已保存。',{exact:true}).waitFor();
    assert.equal(await editor.getByRole('button',{name:'前往资产柜',exact:true}).isVisible(),true);
    assert.equal(await editor.getByRole('button',{name:'查看分场',exact:true}).isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.action.startsWith('frame.script.breakdown'))),[]);
    await editor.getByRole('button',{name:'生成分场',exact:true}).click();
    const waitForSelection=async(id:string)=>{
        await page.waitForFunction(id=>(window as any).project.frame.selectedBreakdownId===id||document.querySelector('.script-status .feedback-retry'),id)
            .catch(async error=>{throw Error((await editor.locator('.script-status').textContent())+' '+JSON.stringify(await page.evaluate(()=>(window as any).calls)),{cause:error})});
        assert.equal(await page.evaluate(()=>(window as any).project.frame.selectedBreakdownId),id,await editor.locator('.script-status').textContent()??'');
    };
    await waitForSelection('1');
    await editor.getByRole('button',{name:'查看分场',exact:true}).waitFor();
    await page.setViewportSize({width:390,height:700});
    const footer=editor.locator('footer');
    assert.ok(await footer.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
    await page.setViewportSize({width:1180,height:780});
    const first=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.action==='frame.script.breakdown')[0].payload);
    assert.equal(first.targetDurationSec,200);assert.deepEqual(first.pacing.stage_weights,weights);assert.equal(first.expectedText,script);
    await parameters.click();await duration.fill('90');await reopen();
    await body.fill(script.replace('3分20秒','4分钟'));
    await parameters.click();assert.equal(await duration.inputValue(),'90');
    await back.click();await editor.getByRole('button',{name:'生成分场',exact:true}).click();
    await waitForSelection('2');
    assert.equal(await page.evaluate(()=>(window as any).project.frame.scriptSettings.durationSource),'manual');
    await parameters.click();await editor.getByRole('button',{name:'采用剧本时长 · 240 秒'}).click();
    assert.equal(await duration.inputValue(),'240');
    await reopen();
    await parameters.click();assert.equal(await duration.inputValue(),'240');
    assert.equal(await page.evaluate(()=>(window as any).project.frame.scriptSettings.durationSource),'script');
    await back.click();
    await editor.locator('input[type=file]').setInputFiles({name:'第二集.txt',mimeType:'text/plain',buffer:Buffer.from('第二集｜时长：03:15\n第一场 夜外\n车灯熄灭。')});
    await editor.getByRole('button',{name:'替换内容'}).click();await parameters.click();
    assert.equal(await duration.inputValue(),'195');
});

test('screenplay saves before references and recovered drafts do not overwrite newer text', {timeout:30000}, async t=>{
    const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
    t.after(()=>browser.close());
    const page=await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(5000);
    await page.route('**/*',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="zh"><body></body></html>'}));
    await page.goto('http://studio-script-save.test/');
    await page.evaluate(()=>{Object.assign(window,{studio:{call(){}}});});
    const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
        import {bindProject} from './production-link.js';
        import {productionManuscript,saveProductionScript} from './production-script.js';
        import {scriptWindow} from './script-window.js';
        import {openStore,stored} from './studio-data.js';
        const project={id:'fixture',title:'剧本项目',script:'原正文',shots:[],assets:[],frame:{programs:[],creativeReferences:[]}};
        window.calls=[];
        window.studio.call=async(_method,{action,payload})=>{
            window.calls.push(action);
            if(action==='workbench.project')return {selectedProject:structuredClone(project)};
            if(action==='frame.script.draft'){
                if(project.script!==payload.expectedText)throw Error('正文已变更');
                project.script=payload.text;
                return structuredClone(project);
            }
            if(action==='frame.references.upload')throw Error('参考图无法读取');
            throw Error(action);
        };
        window.testIndependentSave=async()=>{
            await bindProject(project.id);
            const basis=structuredClone(project),draft=productionManuscript(basis).source;
            draft.body='已经保存的正文';draft.refs=[{name:'已失效的参考图',kind:'场景',path:'/fixture/old.png'}];
            try{await saveProductionScript(basis,draft,false,()=>{});}catch(error){return {text:project.script,error:error.message,calls:window.calls.slice()}}
        };
        window.openRecovered=async()=>{
            const draft=productionManuscript(project).source;
            draft.body='本地旧草稿';
            await stored(await openStore(),true,{draft,base:'原正文',edited:true,titleEdited:false},'manuscript-draft');
            project.script='其他窗口的新正文';
            window.editor=scriptWindow(()=>{},()=>{});
            await window.editor.open(()=>true,0,0);
        };
        window.reopen=()=>window.editor.open(()=>true,0,0);
    `},bundle:true,write:false});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const result=await page.evaluate(()=>(window as any).testIndependentSave());
    assert.deepEqual(result,{text:'已经保存的正文',error:'参考图无法读取',calls:['workbench.project','workbench.project','frame.script.draft','frame.references.upload']});
    await page.evaluate(()=>(window as any).openRecovered());
    const editor=page.getByRole('dialog',{name:'剧本',exact:true});
    const close=()=>editor.getByRole('button',{name:'关闭剧本浮窗'}).click();
    await editor.getByText('项目已保存新正文；本地草稿保留',{exact:true}).waitFor();
    assert.equal(await editor.getByRole('textbox',{name:'剧本正文'}).inputValue(),'本地旧草稿');
    await close();
    await editor.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>(window as any).calls.filter((action:string)=>action==='frame.script.draft').length),1);
    await page.evaluate(()=>(window as any).reopen());
    await editor.getByText('项目已保存新正文；本地草稿保留',{exact:true}).click();
    await editor.getByText('其他窗口的新正文',{exact:true}).waitFor();
    await editor.getByRole('button',{name:'用本地草稿替换项目正文'}).click();
    await close();
    await editor.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>(window as any).calls.filter((action:string)=>action==='frame.script.draft').length),2);
});
