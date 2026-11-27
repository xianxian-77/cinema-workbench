export interface ModelUsage {inputTokens:number;outputTokens:number;cachedInputTokens?:number;}
export type ModelTimingPhase = 'queue' | 'attachments' | 'response' | 'fallback';
export interface ModelTimingEvent {phase:ModelTimingPhase;state:'started'|'completed'|'failed';at:string;durationMs?:number;}
export type ModelTimingObserver = (event:ModelTimingEvent)=>void;
export interface ModelCallMetric {id:string;projectId?:string;frameAutomationRunId?:string;sessionId?:string;identity?:string;staticContext?:import('./model-execution').ModelExecutionContext['staticContext'];directory:string;stage:string;startedAt:string;durationMs:number;queuedAt?:string;queueDurationMs?:number;inputCharacters:number;images:number;status:'completed'|'failed';usageTokens?:number;usage?:ModelUsage;error?:string;}
export interface SkillMetrics {calls:number;durationMs:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;unknownUsageCalls:number;stages:Array<{stage:string;calls:number;durationMs:number;failed:number}>;compiled:number;reused:number;submitted:number;completed:number;adopted:number;retries:number;}
