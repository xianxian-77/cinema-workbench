export interface AuthoredDialogue {speaker:string;text:string;start:number;end:number;}
export function authoredDialogue(text:string,speakers?:string[]):AuthoredDialogue[];
