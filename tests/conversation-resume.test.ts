import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunner } from '../src/main/core/model';
import { conversationFile, conversationIdentity } from '../src/main/core/conversation';

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-resume-'));
  const executable = path.join(directory, 'bundled-codex');
  const callsFile = path.join(directory, 'calls.jsonl');
  const lifecycleFile = path.join(directory, 'lifecycle.jsonl');
  const modeFile = path.join(directory, 'mode.txt');
  const config = path.join(directory, 'isolated');
  const source = `#!${process.execPath}
const fs = require('node:fs');
const {randomUUID} = require('node:crypto');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const resumed = args.includes('resume');
const modeFile = ${JSON.stringify(modeFile)};
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8') : '';
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({args, input}) + '\\n');
const record = type => fs.appendFileSync(${JSON.stringify(lifecycleFile)}, JSON.stringify({type, thread:resumed ? args[args.indexOf('resume') + 1] : ''}) + '\\n');
record('started');
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (mode === 'missing' && resumed) {
  fs.unlinkSync(modeFile);
  emit({type:'error',message:'No saved session found with id fixture'});
} else {
  const thread = resumed ? args[args.indexOf('resume') + 1] : randomUUID();
  emit({type:'thread.started',thread_id:thread});
  if (mode === 'disconnect' || mode === 'quota') {
    fs.unlinkSync(modeFile);
    emit({type:'turn.failed',error:{message:mode === 'quota' ? 'insufficient_quota' : 'stream disconnected before completion'}});
  } else {
    const complete = () => {
      record('completed');
      emit({type:'item.completed',item:{id:'answer',type:'agent_message',text:'saved'}});
      emit({type:'turn.completed',usage:{input_tokens:mode === 'high-input' ? 32000 : 5,output_tokens:2,cached_input_tokens:0}});
    };
    if (mode.startsWith('parallel:')) {
      const expected = Number(mode.split(':')[1]);
      const timer = setInterval(() => {
        const started = fs.readFileSync(${JSON.stringify(lifecycleFile)}, 'utf8').trim().split('\\n').filter(line => JSON.parse(line).type === 'started').length;
        if (started >= expected) { clearInterval(timer); complete(); }
      }, 10);
    } else setTimeout(complete, mode === 'slow' ? 80 : 0);
  }
}
`;
  await fs.writeFile(executable, source, {mode: 0o700});
  const runner = (model = 'fixture-model') => createRunner({baseUrl: 'https://example.test/v1', model, hasKey: true}, 'fixture-only-key', {codex: executable, python: process.execPath, ffmpeg: '/usr/bin/false', ffprobe: '/usr/bin/false', ytdlp: '/usr/bin/false'});
  const request = (project = 'first') => ({directory: path.join(directory, project), prompt: 'full bootstrap, goal and completed tool results', continuationPrompt: 'latest goal, state and new tool results', readOnly: true, conversationConfigDirectory: config});
  const checkpoint = (project = 'first') => conversationFile(config, conversationIdentity('https://example.test/v1', 'fixture-model', request(project).directory));
  return {directory, runner, request, checkpoint, mode: (value: string) => fs.writeFile(modeFile, value), calls: async () => (await fs.readFile(callsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {args: string[]; input: string}), lifecycle: async () => (await fs.readFile(lifecycleFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {type: string; thread: string}), cleanup: () => fs.rm(directory, {recursive: true, force: true})};
}

test('bundled SDK resumes the saved project after runner recreation, while project, model and tool changes stay isolated', async () => {
  const f = await fixture();
  try {
    await f.runner()(f.request());
    await f.runner()(f.request());
    await f.runner()(f.request('second'));
    await f.runner('other-model')(f.request());
    await f.runner()({...f.request(), conversationVersion: 'new-tools'});
    const calls = await f.calls();
    assert.equal(calls.length, 5);
    assert.ok(!calls[0].args.includes('resume'));
    assert.ok(calls[1].args.includes('resume'));
    assert.match(calls[0].input, /full bootstrap/);
    assert.match(calls[1].input, /latest goal/);
    assert.doesNotMatch(calls[1].input, /full bootstrap/);
    for (const call of calls.slice(2)) assert.ok(!call.args.includes('resume'));
    const filename = conversationFile(f.request().conversationConfigDirectory, conversationIdentity('https://example.test/v1', 'fixture-model', f.request().directory));
    const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
    assert.equal(calls[1].args[calls[1].args.indexOf('resume') + 1], saved.threadId);
    assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
    assert.doesNotMatch(await fs.readFile(filename, 'utf8'), /fixture-only-key|full bootstrap/);
  } finally {await f.cleanup();}
});

test('a disconnected first turn retains the thread; missing saved sessions rebuild full context once without hiding quota errors', async () => {
  const f = await fixture();
  try {
    await f.mode('disconnect');
    await assert.rejects(f.runner()(f.request()), /stream disconnected/);
    await f.runner()(f.request());
    assert.ok((await f.calls())[1].args.includes('resume'));
    await f.mode('missing');
    await f.runner()(f.request());
    let calls = await f.calls();
    assert.equal(calls.length, 4);
    assert.ok(calls[2].args.includes('resume'));
    assert.ok(!calls[3].args.includes('resume'));
    assert.match(calls[3].input, /full bootstrap/);
    await f.mode('quota');
    await assert.rejects(f.runner()(f.request()), /insufficient_quota/);
    calls = await f.calls();
    assert.equal(calls.length, 5);
    assert.ok(calls[4].args.includes('resume'));
  } finally {await f.cleanup();}
});

test('concurrent requests for one project serialize even across separate runner instances', async () => {
  const f = await fixture();
  try {
    await f.mode('slow');
    await Promise.all([f.runner()(f.request()), f.runner()(f.request())]);
    const calls = await f.calls();
    assert.equal(calls.length, 2);
    assert.ok(!calls[0].args.includes('resume'));
    assert.ok(calls[1].args.includes('resume'));
  } finally {await f.cleanup();}
});

test('five standalone asset plans start separate bundled Codex threads without modifying the project checkpoint', async () => {
  const f=await fixture();
  try{
    await f.runner()(f.request());
    const checkpoint=await fs.readFile(f.checkpoint(),'utf8');
    await f.mode('parallel:6');
    const signal=AbortSignal.timeout(8000);
    const {continuationPrompt:_continuation,...request}=f.request();
    const jobs=Array.from({length:5},(_,index)=>f.runner()({...request,prompt:`Asset plan ${index}`,signal,restartConversation:true,executionContext:{projectId:'first',stage:'资产设计',workload:'asset-plan'}}));
    const results=await Promise.allSettled(jobs);
    assert.ok(results.every(result=>result.status==='fulfilled'),JSON.stringify(results));
    assert.deepEqual((await f.lifecycle()).slice(2).map(event=>event.type),[
      ...Array(5).fill('started'),...Array(5).fill('completed'),
    ]);
    assert.ok((await f.calls()).slice(1).every(call=>!call.args.includes('resume')));
    assert.equal(await fs.readFile(f.checkpoint(),'utf8'),checkpoint);
    await f.mode('');
    await f.runner()(f.request());
    assert.ok((await f.calls()).at(-1)!.args.includes('resume'));
  }finally{await f.cleanup();}
});

test('an explicit recovery request starts a fresh thread with full current context', async () => {
  const f = await fixture();
  try {
    await f.runner()(f.request());
    const filename = conversationFile(f.request().conversationConfigDirectory, conversationIdentity('https://example.test/v1', 'fixture-model', f.request().directory));
    const firstThread = JSON.parse(await fs.readFile(filename, 'utf8')).threadId;
    await f.runner()({...f.request(), restartConversation: true});
    const calls = await f.calls();
    assert.equal(calls.length, 2);
    assert.ok(calls[0].args.includes('resume') === false);
    assert.ok(calls[1].args.includes('resume') === false);
    assert.match(calls[1].input, /full bootstrap/);
    const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
    assert.notEqual(saved.threadId, firstThread);
  } finally {await f.cleanup();}
});

test('sixteen turns persist across runner recreation and refresh the seventeenth request with full current context', async () => {
  const f = await fixture();
  try {
    const initialRunner = f.runner();
    for (let turn = 0; turn < 8; turn++) await initialRunner(f.request());
    const persisted = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(persisted.turns, 8);
    assert.equal(persisted.submittedCharacters, f.request().prompt.length + 7 * f.request().continuationPrompt.length);
    assert.equal(persisted.inputTokens, 5);
    const recreatedRunner = f.runner();
    for (let turn = 8; turn < 16; turn++) await recreatedRunner(f.request());
    const atBudget = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(atBudget.turns, 16);
    assert.equal(atBudget.threadId, persisted.threadId);
    const logs: string[] = [];
    await f.runner()({...f.request(), prompt: 'full bootstrap with latest asset state', log: text => logs.push(text)});
    const calls = await f.calls();
    assert.equal(calls.length, 17);
    assert.ok(!calls[0].args.includes('resume'));
    assert.equal(calls[0].input, f.request().prompt);
    for (const call of calls.slice(1, 16)) {
      assert.equal(call.args[call.args.indexOf('resume') + 1], persisted.threadId);
      assert.equal(call.input, f.request().continuationPrompt);
    }
    assert.ok(!calls[16].args.includes('resume'));
    assert.equal(calls[16].input, 'full bootstrap with latest asset state');
    const refreshed = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.notEqual(refreshed.threadId, persisted.threadId);
    assert.equal(refreshed.turns, 1);
    assert.equal(refreshed.submittedCharacters, calls[16].input.length);
    assert.equal(refreshed.inputTokens, 5);
    assert.equal(logs.filter(text => text.includes('上下文预算重建')).length, 1);
  } finally {await f.cleanup();}
});

test('reported input usage and submitted character budgets independently refresh a saved conversation', async () => {
  const f = await fixture();
  try {
    await f.mode('high-input');
    const result = await f.runner()(f.request());
    assert.equal(result.usageTokens, 32002);
    const highInput = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(highInput.turns, 1);
    assert.equal(highInput.inputTokens, 32000);
    await f.mode('');
    await f.runner()(f.request());
    const afterInput = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(afterInput.turns, 1);
    assert.equal(afterInput.inputTokens, 5);
    assert.notEqual(afterInput.threadId, highInput.threadId);
    const longRequest = {...f.request('long-context'), prompt: 'x'.repeat(95999), continuationPrompt: 'y'};
    await f.runner()(longRequest);
    await f.runner()(longRequest);
    const atCharacterBudget = JSON.parse(await fs.readFile(f.checkpoint('long-context'), 'utf8'));
    assert.equal(atCharacterBudget.turns, 2);
    assert.equal(atCharacterBudget.submittedCharacters, 96000);
    await f.runner()({...longRequest, prompt: 'full bootstrap with compacted current context'});
    const calls = await f.calls();
    assert.ok(!calls[1].args.includes('resume'));
    assert.equal(calls[1].input, f.request().prompt);
    assert.ok(calls[3].args.includes('resume'));
    assert.equal(calls[3].input, 'y');
    assert.ok(!calls[4].args.includes('resume'));
    assert.equal(calls[4].input, 'full bootstrap with compacted current context');
    const refreshed = JSON.parse(await fs.readFile(f.checkpoint('long-context'), 'utf8'));
    assert.equal(refreshed.turns, 1);
    assert.equal(refreshed.submittedCharacters, calls[4].input.length);
    assert.notEqual(refreshed.threadId, atCharacterBudget.threadId);
  } finally {await f.cleanup();}
});

test('concurrent requests crossing the turn budget serialize and resume the newly refreshed thread', async () => {
  const f = await fixture();
  try {
    await f.runner()(f.request());
    const original = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    await fs.writeFile(f.checkpoint(), JSON.stringify({...original, turns: 15}));
    await f.mode('slow');
    await Promise.all([f.runner()(f.request()), f.runner()(f.request()), f.runner()(f.request())]);
    const calls = await f.calls();
    assert.equal(calls.length, 4);
    assert.equal(calls[1].args[calls[1].args.indexOf('resume') + 1], original.threadId);
    assert.equal(calls[1].input, f.request().continuationPrompt);
    assert.ok(!calls[2].args.includes('resume'));
    assert.equal(calls[2].input, f.request().prompt);
    const saved = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(calls[3].args[calls[3].args.indexOf('resume') + 1], saved.threadId);
    assert.equal(calls[3].input, f.request().continuationPrompt);
    assert.notEqual(saved.threadId, original.threadId);
    assert.equal(saved.turns, 2);
    assert.deepEqual((await f.lifecycle()).map(event => event.type), ['started', 'completed', 'started', 'completed', 'started', 'completed', 'started', 'completed']);
  } finally {await f.cleanup();}
});

test('legacy checkpoints resume without budget fields and initialize tracking from the next submitted turn', async () => {
  const f = await fixture();
  try {
    await f.runner()(f.request());
    const original = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    const legacy = {version: 1, identity: original.identity, threadId: original.threadId, updatedAt: original.updatedAt};
    await fs.writeFile(f.checkpoint(), JSON.stringify(legacy));
    await f.runner()(f.request());
    const calls = await f.calls();
    assert.equal(calls[1].args[calls[1].args.indexOf('resume') + 1], original.threadId);
    assert.equal(calls[1].input, f.request().continuationPrompt);
    const saved = JSON.parse(await fs.readFile(f.checkpoint(), 'utf8'));
    assert.equal(saved.turns, 1);
    assert.equal(saved.submittedCharacters, f.request().continuationPrompt.length);
    assert.equal(saved.inputTokens, 5);
  } finally {await f.cleanup();}
});

test('damaged checkpoint metadata rebuilds full context instead of trapping the project in a retry loop', async () => {
  const f = await fixture();
  try {
    await f.runner()(f.request());
    const filename = conversationFile(f.request().conversationConfigDirectory, conversationIdentity('https://example.test/v1', 'fixture-model', f.request().directory));
    for (const damaged of ['null', '{broken-json', JSON.stringify({version: 1, identity: 'another-project', threadId: 'foreign-thread'})]) {
      await fs.writeFile(filename, damaged);
      await f.runner()(f.request());
      const last = (await f.calls()).at(-1)!;
      assert.ok(!last.args.includes('resume'));
      assert.match(last.input, /full bootstrap/);
    }
    for (const field of ['turns', 'submittedCharacters', 'inputTokens']) {
      for (const invalid of [-1, 1.5, '16', null, Number.MAX_SAFE_INTEGER + 1]) {
        const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
        await fs.writeFile(filename, JSON.stringify({...saved, [field]: invalid}));
        await f.runner()(f.request());
        const last = (await f.calls()).at(-1)!;
        assert.ok(!last.args.includes('resume'), `${field}: ${String(invalid)}`);
        assert.equal(last.input, f.request().prompt);
        const recovered = JSON.parse(await fs.readFile(filename, 'utf8'));
        assert.equal(recovered.turns, 1);
        assert.equal(recovered.inputTokens, 5);
      }
    }
    await f.runner()(f.request());
    assert.ok((await f.calls()).at(-1)!.args.includes('resume'));
  } finally {await f.cleanup();}
});
