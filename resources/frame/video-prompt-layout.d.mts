import type {FrameVideoPromptDocument} from '../../src/shared/frame-video-prompt-document';

export function formatVideoSceneNumber(value?:number):string;
export function resolveFrameVideoStyleConcept(worldStyle?:string,projectStyle?:string):string|undefined;
export function renderVideoPromptDocument(document:FrameVideoPromptDocument):string;
export function wholeSecondShotEnds(ends:number[],total:number):number[]|undefined;
