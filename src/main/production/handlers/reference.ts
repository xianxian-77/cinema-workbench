import { ensure } from "../../core/files";
import { normalizeHttpUrl } from "../../core/model";
import { number, record, text } from "../validation";
import { UNHANDLED } from "../contracts";
import type { ProductionRuntime } from "../contracts";
import type { ProductionProject } from "../../../shared/production-types";
import type { TrainingJob } from "../../../shared/types";
import { mergeProjectEvidence, syncProjectEvidence } from "../evidence";
import type {EvidenceSyncRuntime} from '../evidence';

type ReferenceRuntime=EvidenceSyncRuntime & Pick<ProductionRuntime,'getProject'|'saveProject'|'uid'|'resolveAsset'>;

/**
 * 参考资料的显式状态。
 *
 * 历史上 references.update / references.confirm 只返回整份项目记录，
 * 模型分不清「已经保存」和「已经人工确认」，于是把一次普通的片段修正
 * 当成「参考已确认」继续往下走训练。
 *
 * 这里在保留原有项目字段的前提下补一段明确状态：
 * confirmed 说明这条参考当前是否已人工确认，requiresReview 说明是否还需要人审。
 */
function referenceStatus(
  project: ProductionProject,
  reference: ProductionProject["references"][number],
  note?: string,
) {
  const confirmed = reference.confirmed === true;
  return {
    ...project,
    reference: { ...reference },
    confirmed,
    requiresReview: !confirmed,
    status: confirmed ? "confirmed" : "pending-review",
    message: confirmed
      ? "参考片段已人工确认，可以作为训练输入"
      : note || "参考片段尚未人工确认，需要用户在手机上明确确认后才能开始训练",
  };
}

/**
 * 人工复核被作废时的显式说明。
 *
 * 「重新核验画面」和「修改四维分析」都会把此前的人工复核重置，
 * 但历史上工具只返回项目记录，模型与用户都看不出复核已经作废，
 * 于是拿着旧结论继续往下走。这里把作废事实直接写进结果。
 */
function reviewInvalidation(reviewedIds: string[], reason: string) {
  if (!reviewedIds.length) return undefined;
  return {
    reviewInvalidated: {
      scope: "analysis-card",
      ids: reviewedIds,
      previousReviewed: true,
      reason,
      requiresReview: true,
      message: `本次改动已作废 ${reviewedIds.length} 项已通过的四维分析人工复核（${reviewedIds.join("、")}）：${reason}必须重新人工复核。`,
    },
  };
}

export async function handleReferenceAction(
  action: string,
  input: Record<string, unknown>,
  runtime: ReferenceRuntime,
): Promise<unknown | typeof UNHANDLED> {
  const {
    getProject,
    saveProject,
    uid,
  } = runtime;

  switch (action) {
      case "evidence.sync": {
        const project = getProject(input.projectId);
        ensure(project.trainingJobId, "项目尚未关联风格研究任务");
        const job = await runtime.options.core.call("jobs.get", { id: project.trainingJobId }) as TrainingJob;
        await syncProjectEvidence(runtime, project, job);
        return saveProject(mergeProjectEvidence(getProject(project.id), project));
      }
case "evidence.review": {
        const project = getProject(input.projectId);
        const frame = project.referenceFrames?.find((item) => item.id === input.frameId);
    ensure(frame && frame.status === "ready" && frame.imagePath, "请先读取实际参考画面");
        await runtime.resolveAsset(project.id, frame.imagePath);
        ensure(["verified", "inferred", "unverified"].includes(String(input.certainty)), "证据核验状态无效");
        let invalidation: ReturnType<typeof reviewInvalidation>;
        if (frame.certainty !== input.certainty) {
          frame.certainty = input.certainty as typeof frame.certainty;
          const reviewedIds: string[] = [];
          for (const card of project.analysisCards || []) {
            if (card.frameId === frame.id) { if (card.reviewed) reviewedIds.push(card.id); card.certainty = frame.certainty; card.reviewed = false; }
          }
          invalidation = reviewInvalidation(reviewedIds, "该帧的证据确定性已修改，依赖它的四维分析复核不再成立。");
        }
        if (input.detail !== undefined) frame.detail = String(input.detail).slice(0, 10000);
        const saved = saveProject(project);
        return invalidation ? {...saved, ...invalidation} : saved;
      }
      case "analysis.save": {
        const project = getProject(input.projectId);
        const frame = project.referenceFrames?.find((item) => item.id === input.frameId);
        ensure(frame?.status === "ready", "找不到实际参考画面");
        const patch = record(input.patch);
        project.analysisCards ||= [];
        let card = project.analysisCards.find((item) => item.frameId === frame.id);
        if (!card) { card = { id: uid(), frameId: frame.id, reviewed: false, createdAt: runtime.timestamp(), certainty: "unverified" }; project.analysisCards.push(card); }
        for (const dimension of ["lighting", "composition", "atmosphere", "performance"] as const) {
          if (patch[dimension] !== undefined) {
            ensure(typeof patch[dimension] === "string" && patch[dimension].length <= 100000, "分析内容无效或过长");
            card[dimension] = patch[dimension].trim();
          }
        }
        const invalidated = card.reviewed ? [card.id] : [];
        card.reviewed = false;
        const saved = saveProject(project);
        // 修改四维分析会作废此前的人工复核：显式说明，避免旧结论被继续引用。
        const invalidation = reviewInvalidation(invalidated, "四维分析内容已修改，此前通过的人工复核不再适用。");
        return invalidation ? {...saved, ...invalidation} : saved;
      }
      case "analysis.review": {
        const project = getProject(input.projectId);
        const card = project.analysisCards?.find((item) => item.id === input.cardId);
        ensure(card, "找不到分析卡");
        if (input.reviewed === true) {
          const frame = project.referenceFrames?.find((item) => item.id === card.frameId);
          ensure(frame?.status === "ready" && frame.imagePath && frame.certainty !== "unverified", "请先查看画面并核验其证据状态");
          await runtime.resolveAsset(project.id, frame.imagePath);
          ensure([card.lighting, card.composition, card.atmosphere, card.performance].every((value) => !!value?.trim()), "四维分析尚有缺项，请先补全或说明不适用原因");
          card.certainty = frame.certainty;
        }
        const wasReviewed = card.reviewed;
        card.reviewed = input.reviewed === true;
        const saved = saveProject(project);
        // 撤销复核也要显式说明，否则用户不知道此前已通过的结论被收回。
        if (wasReviewed && !card.reviewed) {
          return {...saved, reviewInvalidated: {
            scope: "analysis-card",
            ids: [card.id],
            previousReviewed: true,
            reason: "本次人工复核已被撤销。",
            requiresReview: true,
            message: `分析卡 ${card.id} 的人工复核已撤销，必须重新人工复核。`,
          }};
        }
        return {...saved, reviewStatus: {cardId: card.id, reviewed: card.reviewed, certainty: card.certainty}};
      }
      case "references.add": {
        const project = getProject(input.projectId);
        const kind = input.kind;
        ensure(["file", "url", "text"].includes(String(kind)), "来源类型无效");
        const value =
          kind === "url"
            ? normalizeHttpUrl(String(input.value), "影片网址")
            : text(input.value, "影片来源");
        const start = number(input.startSeconds ?? 0, "片段起点", 0, 86400);
        const end =
          input.endSeconds === undefined || input.endSeconds === ""
            ? undefined
            : number(input.endSeconds, "片段终点", start + 0.01, 86400);
        project.references.push({
          id: uid(),
          name: String(input.name || value).slice(0, 200),
          kind: kind as "file" | "url" | "text",
          value,
          startSeconds: start,
          endSeconds: end,
          confirmed: false,
          frameIds: [],
        });
        // 新加的参考还没经过人工确认，明确返回状态而不是让模型误以为已确认。
        return referenceStatus(saveProject(project), project.references.at(-1)!);
      }
      case "references.confirm": {
        const project = getProject(input.projectId);
        const reference = project.references.find(
          (item) => item.id === input.referenceId,
        );
        ensure(reference, "找不到参考影片");
        reference.confirmed = input.confirmed === true;
        return referenceStatus(saveProject(project), reference);
      }
      case "references.update": {
        const project = getProject(input.projectId);
        const reference = project.references.find(
          (item) => item.id === input.referenceId,
        );
        ensure(reference, "找不到参考影片");
        const patch = input.patch ? record(input.patch) : input;
        const original = JSON.stringify(reference);
        if (patch.name !== undefined)
          reference.name = text(patch.name, "影片名称", 200);
        if (patch.value !== undefined)
          reference.value =
            reference.kind === "url"
              ? normalizeHttpUrl(String(patch.value), "影片网址")
              : text(patch.value, "影片来源");
        if (patch.startSeconds !== undefined)
          reference.startSeconds = number(
            patch.startSeconds,
            "片段起点",
            0,
            86400,
          );
        if (patch.endSeconds !== undefined)
          reference.endSeconds =
            patch.endSeconds === "" || patch.endSeconds === null
              ? undefined
              : number(
                  patch.endSeconds,
                  "片段终点",
                  reference.startSeconds + 0.01,
                  86400,
                );
        ensure(
          reference.endSeconds === undefined ||
            reference.endSeconds > reference.startSeconds,
          "片段终点必须晚于起点",
        );
        const changed = JSON.stringify(reference) !== original;
        if (changed) reference.confirmed = false;
        // 修改后的参考必须重新人工确认，这里明确返回状态而不是「看起来保存成功」。
        const saved = saveProject(project);
        return referenceStatus(saved, reference, changed ? "片段或来源已修改，需重新人工确认后才能开始训练" : undefined);
      }
      case "references.remove": {
        const project = getProject(input.projectId);
        project.references = project.references.filter(
          (item) => item.id !== input.referenceId,
        );
        return saveProject(project);
      }
    default:
      return UNHANDLED;
  }
}
