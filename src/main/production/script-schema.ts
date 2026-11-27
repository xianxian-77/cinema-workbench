export const scriptSchema = {
  type: "object",
  additionalProperties: false,
  required: ["script", "assets", "shots"],
  properties: {
    script: { type: "string" },
    assets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "kind", "name", "description", "prompt", "sourceFrameIds", "purpose", "parentKey", "promptPlan"],
        properties: {
          key: { type: "string" },
          kind: { type: "string", enum: ["character", "scene", "prop"] },
          name: { type: "string" },
          description: { type: "string" },
          prompt: { type: "string" },
          purpose: {type: "string", enum: ["identity", "look", "environment", "prop", "color", "effect"]},
          parentKey: {type: "string", description: "母图资产 key，没有则为空字符串"},
          promptPlan: {
            type: "object", additionalProperties: false,
            required: ["facts", "design", "worldModel", "scaleLogic", "viewpoint", "structure", "layout", "materials", "lighting", "fixed", "changes", "referenceRoles", "avoid", "acceptance"],
            properties: Object.fromEntries(["facts", "design", "worldModel", "scaleLogic", "viewpoint", "structure", "layout", "materials", "lighting", "fixed", "changes", "referenceRoles", "avoid", "acceptance"].map((key) => [key, {type: "string", minLength: 1}])),
          },
          sourceFrameIds: { type: "array", items: { type: "string" } },
        },
      },
    },
    shots: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "scriptSegment", "duration", "prompt", "assetKeys", "scene", "timeOfDay", "dialogue", "action", "cameraMovement", "continuity", "sourceFrameIds"],
        properties: {
          title: { type: "string" },
          scriptSegment: { type: "string" },
          duration: { type: "number" },
          prompt: { type: "string" },
          assetKeys: { type: "array", items: { type: "string" } },
          scene: { type: "string", minLength: 1, description: "本镜头的具体场景，结合原文与场景资产自动提取" },
          timeOfDay: { type: "string", minLength: 1, description: "原文或相邻场景的时段，无法确定时填写未指定" },
          dialogue: { type: "string", description: "仅提取原文对白或旁白，无对白为空字符串" },
          action: { type: "string", minLength: 1, description: "人物动作或画面事件，自动从对应剧本段落拆出" },
          cameraMovement: { type: "string", minLength: 1, description: "根据叙事设计景别、机位与摄影运动" },
          continuity: { type: "string", minLength: 1, description: "承接状态 → 本镜主要动作与反应 → 结束状态" },
          sourceFrameIds: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};
