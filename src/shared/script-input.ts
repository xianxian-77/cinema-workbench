/** Shared by the editor, file reader and generation entry points. Never truncate input. */
import {FRAME_PRODUCT_CAPACITY,FRAME_SCRIPT_MAX_CHARS} from './frame-production';
export const STORY_TEXT_LIMIT = FRAME_SCRIPT_MAX_CHARS;
export const REVISION_NOTE_LIMIT = FRAME_PRODUCT_CAPACITY.revisionNoteChars;
export const storyLength = (value: string) => [...value].length;
export function storyInputProblem(value: string): string {
  return storyLength(value) > STORY_TEXT_LIMIT ? `故事内容超过 ${STORY_TEXT_LIMIT.toLocaleString('zh-CN')} 字；全文已保留，请分集整理后提交。` : '';
}
export function checkedStoryInput(value: unknown): string {
  if (typeof value !== 'string') throw new Error('故事内容须为文字');
  const problem = storyInputProblem(value);
  if (problem) throw new Error(problem);
  return value.trim();
}
