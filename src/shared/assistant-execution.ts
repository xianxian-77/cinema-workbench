export interface ExecutionStep {
  title: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface AssistantTargetScope {
  assetIds?: string[];
  shotIds?: string[];
  baseRevisionId?: string;
  baseTaskId?: string;
}

export interface ExecutionRequirement {
  title: string;
  kind: 'result' | 'source-analysis';
  status: 'pending' | 'completed';
  evidenceIds: string[];
  sourceName?: string;
}

export interface RequestReceipt {
  id: string;
  action: string;
  targetId?: string;
  mutation: boolean;
  sources?: Array<{id: string; name: string; sampledFrames: number}>;
}

export interface AssistantRequestState {
  revision: number;
  requiresChecklist: boolean;
  refusals?: number;
  requirements?: ExecutionRequirement[];
  receipts: RequestReceipt[];
}

export interface AssistantExecution {
  objective: string;
  revision: number;
  needsReplan: boolean;
  targetScope?: AssistantTargetScope;
  steps: ExecutionStep[];
  operations: Array<{ action: string; at: string; targetId?: string }>;
}
