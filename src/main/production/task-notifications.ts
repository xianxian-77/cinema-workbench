import type { Store } from "../core/store";
import type { ProductionProject, ProductionTask, WechatReply } from "../../shared/production-types";

interface TaskNotificationOptions {
  store: Pick<Store,'delete'|'get'|'query'>;
  getProject: (id: unknown) => ProductionProject;
  assetOf: (project: ProductionProject, id: unknown) => ProductionProject["assets"][number];
  sendTo?: (senderId: string, reply: WechatReply) => Promise<unknown>;
  isClosed?: () => boolean;
  onIdle?: () => void;
  onError?: (scope:string,error:unknown) => void;
}

export function createTaskNotifications(options: TaskNotificationOptions) {
  let notifying = false;
  async function pollTasks() {
    if (notifying || options.isClosed?.() || !options.sendTo) return;
    notifying = true;
    try {
      const watched=options.store.query<{payload:string}>("SELECT task.payload FROM records AS task JOIN records AS watcher ON watcher.kind='wechat-task' AND watcher.id=task.id WHERE task.kind='task' AND CASE WHEN json_valid(task.payload) THEN json_extract(task.payload,'$.status') IN ('completed','failed','cancelled','unknown') ELSE 0 END ORDER BY task.rowid DESC");
      for (const row of watched) {
        if (options.isClosed?.()) return;
        try {
          const task=JSON.parse(row.payload) as ProductionTask;
          const watcher = options.store.get<{senderId: string}>("wechat-task", task.id);
          if (!watcher || !["completed", "failed", "cancelled", "unknown"].includes(task.status)) continue;
          const project = options.getProject(task.projectId);
          const reply: WechatReply = {
            text: task.status === "completed" ? `${project.title}：任务完成。` : task.error || "任务未完成",
            projectId: project.id,
            taskId: task.id,
            deliveryId: `task-${task.id}`,
          };
          if (task.kind === "image" && task.status === "completed") {
            const asset = options.assetOf(project, task.targetId);
            const revision = asset.revisions.find((item) => item.imagePath === task.filePath);
            if (!revision) continue;
            reply.assetId = asset.id;
            reply.revisionId = revision.id;
            reply.text = `${asset.name} 第 ${revision.number} 版已生成。可引用图片说明是否采用或需要怎样调整。`;
            const previous = asset.revisions.find((item) => (task.inputRevisionIds || []).includes(item.id));
            reply.files = [...(previous ? [previous.imagePath] : []), revision.imagePath];
            reply.fileLabels = [...(previous ? [`${asset.name} 第 ${previous.number} 版`] : []), `${asset.name} 第 ${revision.number} 版`];
            reply.fileContexts = [
              ...(previous ? [{projectId: project.id, assetId: asset.id, revisionId: previous.id}] : []),
              {projectId: project.id, assetId: asset.id, revisionId: revision.id},
            ];
          } else if (task.kind === 'video' && task.status === 'completed') {
            if(task.targetType==='segment'){
              const program=project.frame?.programs.find(item=>item.id===task.frame?.programId);
              const segment=program?.segments.find(item=>item.id===task.targetId);
              if(!segment||!task.filePath)continue;
              reply.segmentId=segment.id;
              reply.text=`片段 ${segment.order+1} · ${segment.title} 的视频已生成。可引用视频说明是否采用或需要怎样调整。`;
              reply.files=[task.filePath];
              reply.fileLabels=[`片段 ${segment.order+1} · ${segment.title}`];
              reply.fileContexts=[{projectId:project.id,segmentId:segment.id,taskId:task.id}];
            }else{
            const shot = project.shots.find(item => item.id === task.targetId);
            if (!shot || !task.filePath) continue;
            reply.shotId = shot.id;
            reply.text = `镜头 ${shot.order} · ${shot.title} 的视频已生成。可引用视频说明是否采用或需要怎样调整。`;
            reply.files = [task.filePath];
            reply.fileLabels = [`镜头 ${shot.order} · ${shot.title}`];
            reply.fileContexts = [{projectId: project.id, shotId: shot.id, taskId: task.id}];
            }
          } else if (task.status === 'completed' && task.filePath) {
            reply.files = [task.filePath];
            reply.fileContexts = [{projectId: project.id, taskId: task.id}];
          }
          await options.sendTo(watcher.senderId, reply);
          if (options.isClosed?.()) return;
          options.store.delete("wechat-task", task.id);
        } catch(error) {
          if (options.isClosed?.()) return;
          options.onError?.('task-notification.delivery',error);
        }
      }
    } catch(error) {
      if(!options.isClosed?.())options.onError?.('task-notification.poll',error);
      return;
    } finally {
      notifying = false;
      options.onIdle?.();
    }
  }
  return {
    get busy() {
      return notifying;
    },
    poll: pollTasks,
  };
}
