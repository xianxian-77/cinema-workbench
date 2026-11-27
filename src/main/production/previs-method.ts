import {readSkillRules} from '../core/skill-rules';
import {ensure} from '../core/files';

/** Preserve the logical file names and document order of frozen white-model tasks. */
export async function readPrevisMethod(root:string):Promise<string> {
  const docs=(await readSkillRules(root)).split(/\n\n(?=文件：)/u);
  const shared='文件：references/shared-video-writing.md\n';
  const dedicated='文件：references/previs-video-writing.md\n';
  const white=docs.find(doc=>doc.startsWith(dedicated));
  ensure(white && docs.some(doc=>doc.startsWith(shared)), '白模提示词回流方法缺失');
  return docs.filter(doc=>doc!==white)
    .map(doc=>doc.startsWith(shared)?shared+white.slice(dedicated.length):doc)
    .join('\n\n');
}
