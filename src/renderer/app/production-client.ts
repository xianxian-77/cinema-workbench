import type {AssistantChat, AssistantChatPage} from '../../shared/assistant-conversations';
import type {AssistantOverview} from '../../shared/task-center-types';
import type {ProductionAction, ProductionArguments, ProductionPayload, ProductionResult} from '../../shared/production-commands';
import {parseProductionPayload, parseProductionResult} from '../../shared/production-command-validation';

export function call(action: 'conversations.get', payload: {id: string; metadataOnly: true}): Promise<AssistantChat>;
export function call(action: 'conversations.get', payload: {id: string; before?: string; metadataOnly?: false}): Promise<AssistantChatPage>;
export function call(action: 'assistant.status', payload?: {senderId?: undefined}): Promise<AssistantOverview[]>;
export function call(action: 'assistant.status', payload: {senderId: string}): Promise<AssistantOverview | undefined>;
export function call<Action extends ProductionAction>(...args: ProductionArguments<Action>): Promise<ProductionResult<Action>>;
export async function call<Action extends ProductionAction>(action: Action, payload: ProductionPayload<Action> = {} as ProductionPayload<Action>): Promise<ProductionResult<Action>> {
  return invokeProductionCommand(action, payload);
}

export async function invokeProductionCommand<Action extends ProductionAction>(action: Action, payload: NoInfer<ProductionPayload<Action>>): Promise<ProductionResult<Action>> {
  const input = parseProductionPayload(action, payload);
  const output: unknown = await window.studio.call('production.call', {action, payload: {...input}});
  return parseProductionResult(action, output);
}

export type ProductionActionInvoker = <Action extends ProductionAction>(...args: ProductionArguments<Action>) => Promise<ProductionResult<Action> | undefined>;

/** Keep dynamic operation bookkeeping outside the typed command and its transport. */
export function createProductionAction(execute: (action: ProductionAction, payload: Record<string, unknown>, invoke: () => Promise<unknown>) => Promise<unknown>): ProductionActionInvoker {
  return async <Action extends ProductionAction>(...args: ProductionArguments<Action>): Promise<ProductionResult<Action> | undefined> => {
    const [action, supplied] = args;
    const payload = parseProductionPayload(action, supplied || {});
    const result = await execute(action, {...payload}, () => window.studio.call('production.call', {action, payload: {...payload}}));
    return result === undefined ? undefined : parseProductionResult(action, result);
  };
}
