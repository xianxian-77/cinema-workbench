import {promises as fs} from 'node:fs';
import path from 'node:path';
import {extractDocument} from '../media';
import {ensure} from '../core/files';
import {text} from './validation';
import {checkedStoryInput} from '../../shared/script-input';

/** Reading into an editor never creates a project or adopts a screenplay. */
export async function readScriptFile(value: unknown): Promise<{name:string;text:string}> {
  const filename=text(value,'剧本文件'), extension=path.extname(filename).toLowerCase();
  ensure(['.docx','.txt','.md','.markdown','.pdf'].includes(extension),'请选择 DOCX、UTF-8 TXT、Markdown 或文字版 PDF 剧本');
  const stat=await fs.stat(filename);
  ensure(stat.isFile() && stat.size<=1024*1024,'剧本文件不能超过 1 MiB');
  let source:string;
  if(extension==='.docx'||extension==='.pdf'){
    const document=await extractDocument(filename,extension);
    ensure(!document.limited,'此文件无法完整读取，请拆分后导入');
    source=extension==='.pdf' ? document.text.replace(/^## 第 \d+ 页\n/gm,'') : document.text;
  } else {
    source=new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(filename));
  }
  const content=checkedStoryInput(source);
  ensure(content,'文件没有可读取的剧本文字');
  return {name:path.basename(filename),text:content};
}
