import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context, stages } from "../src/renderer/production/shared";
import { ProductionStageRail } from "../src/renderer/production/ProductionStageRail";
import { ProjectDashboard } from "../src/renderer/production/ProjectDashboard";
import { AppNavigation } from "../src/renderer/app/AppNavigation";
import type { ProductionProject } from "../src/shared/production-types";
const project: ProductionProject = {
    id: "navigation-fixture", title: "Navigation fixture", brief: "A story at dawn", styleGoal: "Soft window light",
    script: "The train arrives.", scriptRevisions: [], references: [],
    assets: [], shots: [], timeline: [], musicVolume: 0.2,
    skillId: "approved-style", skillVersion: "1.2.3", skillHash: "0123456789abcdef",
    createdAt: "2026-10-29T00:00:00.000Z", updatedAt: "2026-10-29T00:00:00.000Z",
};
function rail(overviewOpen = false, referenceOpen = false) {
    const context: React.ContextType<typeof Context> = {
        project, tasks: [], batches: [], act: async () => undefined, busy: "", dirty() { },
        hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { },
        settings: {
            image: { baseUrl: "", model: "", hasKey: false, quality: "auto", size: "1536x1024" },
            video: { model: "", resolution: "720p", ratio: "16:9", cliPath: "" },
            wechat: { enabled: false, baseUrl: "", connected: false }, movieSearchUrl: "",
        },
    };
    return renderToStaticMarkup(React.createElement(Context.Provider, { value: context }, React.createElement(ProductionStageRail, { step: 2, overviewOpen, referenceOpen, onOpenReference() { } })));
}
test("制作导航只呈现一组五阶段，概览和风格页不误标当前阶段", () => {
    const markup = rail();
    const nav = markup.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)?.[0];
    assert.ok(nav);
    assert.equal((nav.match(/<button\b/g) || []).length, stages.length);
    assert.equal((nav.match(/aria-current="step"/g) || []).length, 1);
    assert.match(nav, /aria-current="step"[^>]*>[\s\S]*?分镜脚本/);
    for (const stage of stages)
        assert.equal((nav.match(new RegExp(stage.label, "g")) || []).length, 1);
    assert.equal((markup.match(/项目风格/g) || []).length, 1);
    assert.doesNotMatch(rail(true), /aria-current="step"/);
    assert.doesNotMatch(rail(false, true), /aria-current="step"/);
});
test("项目概览保留下一步入口与待处理原因，技术详情默认收起", () => {
    const markup = renderToStaticMarkup(React.createElement(ProjectDashboard, { project, tasks: [], goToStage() { }, openReference() { } }));
    assert.equal((markup.match(/class="button primary"/g) || []).length, 1);
    assert.match(markup, /继续资产/);
    assert.match(markup, /整理角色与场景/);
    assert.match(markup, /从剧本提取需要准备的资产/);
    assert.match(markup, /<details class="production-project-details"><summary>项目详情<\/summary>/);
    assert.match(markup, /SHA256 0123456789ab/);
    assert.doesNotMatch(markup, /<details[^>]*\bopen(?:=|\s|>)/);
    assert.doesNotMatch(markup, /production-dashboard-stages|production-stage-progress/);
});
test("主导航用可访问状态标识当前页面，任务数量仍能到达", () => {
    const markup = renderToStaticMarkup(React.createElement(AppNavigation, {
        page: "projects", navigate() { }, onHome() { },
    }));
    assert.equal((markup.match(/aria-current="page"/g) || []).length, 1);
    assert.match(markup, /任务中心/);
    assert.match(markup, /设置/);
    assert.doesNotMatch(markup, /个人设置/);
});
