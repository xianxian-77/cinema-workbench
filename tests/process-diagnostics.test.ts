import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createProcessDiagnostics} from '../src/main/process-diagnostics';

test('进程诊断只写固定事件与安全原因，并限制日志大小',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-process-events-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const diagnostics=createProcessDiagnostics(directory);
  diagnostics.record('started');
  diagnostics.record('renderer-gone','oom');
  diagnostics.record('child-gone','private prompt or token');
  const filename=path.join(directory,'diagnostics','process-events.jsonl');
  const rows=(await fs.readFile(filename,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(rows.map(row=>[row.event,row.reason]),[['started',undefined],['renderer-gone','oom'],['child-gone','other']]);
  assert.ok(!(await fs.readFile(filename,'utf8')).includes('private prompt'));
  await fs.writeFile(filename,'x'.repeat(256*1024+1));
  diagnostics.record('clean-exit');
  assert.equal(JSON.parse(await fs.readFile(filename,'utf8')).event,'clean-exit');
  assert.equal((await fs.stat(`${filename}.previous`)).size,256*1024+1);
  await fs.writeFile(filename,'y'.repeat(256*1024+1));
  diagnostics.record('main-fatal','abnormal-exit');
  assert.equal((await fs.stat(`${filename}.previous.2`)).size,256*1024+1);
});
