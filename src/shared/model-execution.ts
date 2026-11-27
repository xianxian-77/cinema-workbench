/** Business attribution is independent from the model's working directory. */
export interface ModelExecutionContext {
  projectId?: string;
  sessionId?: string;
  stage: string;
  workload?: 'asset-plan';
  identity?: string;
  staticContext?: {contentHash: string; bytes: number; documents: number; cacheHit: boolean};
}

export interface ModelExecutionOptions {
  executionContext?: ModelExecutionContext;
}

export interface CreativeExecutionOptions extends ModelExecutionOptions {
  modelScope?: 'video-codex';
  signal?: AbortSignal;
  images?: string[];
  stage?: string;
  maxTokens?: number;
  onTiming?: import('./model-metrics').ModelTimingObserver;
  continuationPrompt?: string;
  conversationVersion?: string;
  restartConversation?: boolean;
}

export interface ConversationExecutionOptions extends CreativeExecutionOptions {
  workbenchTools?: Array<{name: string; description: string; input: unknown; mutates?: boolean; approval?: boolean; core?: boolean}>;
  workbenchGuide?: string;
}

export interface ModelExecutionResult {
  text: string;
  usageTokens?: number;
  usage?: import('./model-metrics').ModelUsage;
  toolCalls?: import('./assistant-parallel').ParallelToolCall[];
}

export interface ModelGateway {
  runFrame(directory: string, prompt: string, schema: unknown, options?: CreativeExecutionOptions): Promise<ModelExecutionResult>;
  runProduction(directory: string, prompt: string, schema: unknown, options?: CreativeExecutionOptions): Promise<ModelExecutionResult>;
  runConversation(directory: string, prompt: string, schema: unknown, options?: ConversationExecutionOptions): Promise<ModelExecutionResult>;
}
