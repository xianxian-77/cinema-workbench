export interface SourceEvidenceClause {start:number;end:number;text:string;}
export interface SourceEvidenceEntry {field:string;quote:string;}
export interface SourceEvidenceItem {aspect:string;source_quote:string;occurrence?:number;status:'addressed'|'uncertain'|'missing';detail:string;evidence?:SourceEvidenceEntry[];}
export interface SourceEvidenceCheck {aspect:string;source_quote:string;occurrence:number;status:'addressed'|'uncertain'|'missing';detail:string;evidence:SourceEvidenceEntry[];clause_index:number;range:{start:number;end:number};verification:'host_checked_evidence_pending_semantic_review';}
export interface SourceEvidenceReview {
  scope:'source_grounded_text_only';
  status:'needs_attention'|'evidence_complete';
  clauses:SourceEvidenceClause[];
  checks:SourceEvidenceCheck[];
  invalid:Array<{index:number;reason:string;item:unknown}>;
  uncovered:Array<{clause_index:number;start:number;end:number;text:string}>;
  missing_aspects:string[];
  warnings:string[];
  limitations:string[];
}
export function sourceEvidenceClauses(source:string):SourceEvidenceClause[];
export function validateSourceEvidence(input:{source:string;items:unknown;output?:Record<string,string>;aspects?:string[];requireCoverage?:boolean;requiredAspects?:string[]}):SourceEvidenceReview;
export function sourceEvidenceSignature(review:unknown):string;
