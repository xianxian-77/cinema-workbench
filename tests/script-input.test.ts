import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {checkedStoryInput,STORY_TEXT_LIMIT} from '../src/shared/script-input';
import {readScriptFile} from '../src/main/production/script-file';

test('story input counts Unicode consistently and rejects overflow without truncating it',()=>{
 const value='🙂'.repeat(STORY_TEXT_LIMIT);
 assert.equal(checkedStoryInput(value),value);
 assert.throws(()=>checkedStoryInput(value+'尾'),/全文已保留/);
});
test('text, Markdown and DOCX imports expose the complete editable contents and validate failures',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'script-read-'));try{
  const story='测试故事。'.repeat(2800)+'最后一行🙂';
  for(const ext of ['txt','md','markdown']){const file=path.join(root,'故事二.'+ext);await fs.writeFile(file,story);const result=await readScriptFile(file);assert.equal(result.text,story);assert.equal(result.name,'故事二.'+ext);}
  const zip=new AdmZip();zip.addFile('word/document.xml',Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+story+'</w:t></w:r></w:p></w:body></w:document>'));const docx=path.join(root,'故事.docx');zip.writeZip(docx);assert.equal((await readScriptFile(docx)).text,story);
  const bad=path.join(root,'bad.txt');await fs.writeFile(bad,Buffer.from([0xff,0xff]));await assert.rejects(readScriptFile(bad));
  await fs.writeFile(bad,'');await assert.rejects(readScriptFile(bad),/没有可读取/);
  await fs.writeFile(bad,'字'.repeat(STORY_TEXT_LIMIT+1));await assert.rejects(readScriptFile(bad),/100,000/);
  await assert.rejects(readScriptFile(path.join(root,'bad.png')),/DOCX/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
