import type { WechatBridge,WechatReply } from '../../shared/production-types';
import { failureMessage,replyFiles } from './assistant-protocol';
import type { Session } from './assistant-types';

export interface AssistantExecutionLifecyclePorts {
  get(senderId: string): Session | undefined;
  current(senderId: string, epoch: number): Session | undefined;
  save(session: Session): Session;
  reply(session: Session, message: string): WechatReply;
  run(senderId: string): Promise<WechatReply>;
  bridge(): Pick<WechatBridge, 'sendTo'>;
  settled(): void;
}

export function createAssistantExecutionLifecycle(ports: AssistantExecutionLifecyclePorts) {
  const {get, current, save, reply, run} = ports;
  const locks = new Map<string, Promise<WechatReply>>();
  const controllers = new Map<string, AbortController>();
  const delivering = new Set<string>();
  let closed = false;
  async function flush(senderId: string) {
    if (closed || delivering.has(senderId) || !ports.bridge().sendTo) return;
    delivering.add(senderId);
    try {
      while (!closed) {
        const session = get(senderId);
        const next = session?.outbox[0];
        if (!session || !next) break;
        const outgoing = {...next};
        delete outgoing.documentsRequested;
        if (session.ownerId !== "desktop" && session.senderId !== "desktop") await ports.bridge().sendTo!(session.ownerId || senderId, {
          ...outgoing, files: replyFiles(outgoing.files, next.documentsRequested === true),
        });
        const fresh = get(senderId)!;
        fresh.outbox = fresh.outbox.filter((item) => item.deliveryId !== next.deliveryId);
        save(fresh);
      }
    } catch {
      // The bridge keeps a durable delivery queue; retry this same delivery ID.
    } finally {
      delivering.delete(senderId);
      ports.settled();
    }
  }
  function drain(senderId: string, notify: boolean): Promise<WechatReply> {
    const previous = locks.get(senderId);
    if (previous) return previous.then(() => {
      const session = get(senderId);
      return session?.status === "ready" && !closed ? drain(senderId, notify) : session?.lastReply || { text: "当前执行进度已保存。" };
    });
    const epoch = get(senderId)!.epoch;
    let begin: () => void = () => {};
    const executing = new Promise<WechatReply>((resolve, reject) => {
      begin = () => {try {resolve(run(senderId));} catch (error) {reject(error);}};
    });
    const work = executing.catch(error => {
      const session = current(senderId, epoch);
      if (!session) return get(senderId)?.lastReply || {text: '已更新目标。'};
      session.status = 'blocked';
      return reply(session, `当前步骤未完成：${failureMessage(error)}。原进度已保留，可查看结果后继续或直接说明修改要求。`);
    }).then(async (result) => {
      const session = get(senderId);
      if (notify && session && session.epoch === epoch && !closed && session.status !== "ready") {
        await flush(senderId);
      }
      return result;
    }).finally(() => {
      if (locks.get(senderId) === work) locks.delete(senderId);
      ports.settled();
    });
    locks.set(senderId, work);
    begin();
    return work;
  }

  return {
    drain, flush,
    isClosed: () => closed,
    isRunning: (senderId: string) => locks.has(senderId),
    isBusy: () => locks.size > 0 || delivering.size > 0,
    controller: (senderId: string) => controllers.get(senderId),
    attach: (senderId: string, controller: AbortController) => controllers.set(senderId, controller),
    release: (senderId: string, controller: AbortController) => {if (controllers.get(senderId) === controller) controllers.delete(senderId);},
    close: () => {closed = true; for (const controller of controllers.values()) controller.abort();},
  };
}
