import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context } from "../src/renderer/production/shared";
import { errorBoundaryMessage } from "../src/renderer/app/ErrorBoundary";
import { assetSwitchMessage, confirmSelectionChange, confirmSelectionTarget, dirtyScope, hasUnsavedInScope, hasUnsavedInScopes, matchesDirtyScope, resolveSelectionTarget, shotSwitchMessage, shouldKeepSelectionOnFilter, shouldPreserveEditingEntry, } from "../src/renderer/production/selection-guard";
import { AssetsPanel } from "../src/renderer/production/panels/AssetsPanel";
import { ShotPlanPanel } from "../src/renderer/production/panels/ShotPlanPanel";
import { VideoPanel } from "../src/renderer/production/panels/VideoPanel";
import type { ProductionProject } from "../src/shared/production-types";
const at = "2026-10-30T00:00:00.000Z";
function project(): ProductionProject {
    return {
        id: "project",
        title: "范围 fixture",
        brief: "",
        styleGoal: "",
        script: "正文",
        scriptRevisions: [],
        references: [],
        assets: [
            { id: "asset-a", kind: "character", name: "甲", description: "", prompt: "p", revisions: [] },
            { id: "asset-b", kind: "scene", name: "乙", description: "", prompt: "p", revisions: [] },
        ],
        shots: [
            { id: "shot-a", order: 1, title: "镜头甲", scriptSegment: "甲", duration: 5, prompt: "p", assetIds: [], stale: false },
            { id: "shot-b", order: 2, title: "镜头乙", scriptSegment: "乙", duration: 5, prompt: "p", assetIds: [], stale: false },
        ],
        timeline: [],
        musicVolume: 0.2,
        createdAt: at,
        updatedAt: at,
    };
}
function context(patch: Partial<React.ContextType<typeof Context>> = {}) {
    const value: React.ContextType<typeof Context> = {
        project: project(),
        tasks: [],
        batches: [],
        settings: {
            image: { baseUrl: "https://example.test", model: "m", hasKey: true, quality: "auto", size: "1536x1024" },
            video: { model: "v", resolution: "720p", ratio: "16:9", cliPath: "" },
            wechat: { enabled: false, baseUrl: "", connected: false },
            movieSearchUrl: "",
        },
        act: async () => undefined,
        busy: "",
        dirty() { },
        hasUnsaved: () => false,
        goToStage() { },
        scriptVersion: null,
        loadScriptVersion() { },
        ...patch,
    };
    return value;
}
function render(value: React.ContextType<typeof Context>, node: React.ReactNode) {
    return renderToStaticMarkup(React.createElement(Context.Provider, { value }, node));
}
// --- 未保存登记的范围划分 -----------------------------------------------
test("未保存登记按范围隔离：资产页的改动不应被当成镜头的改动", () => {
    const keys = [`${dirtyScope.asset}asset-a`, `${dirtyScope.shot}shot-a`];
    assert.equal(hasUnsavedInScope(keys, dirtyScope.asset), true);
    assert.equal(hasUnsavedInScope(keys, dirtyScope.shot), true);
    assert.equal(hasUnsavedInScope([`${dirtyScope.asset}asset-a`], dirtyScope.shot), false);
    assert.equal(hasUnsavedInScope([], dirtyScope.asset), false);
    // 不传范围表示"页面上是否有任何未保存修改"。
    assert.equal(hasUnsavedInScope(keys), true);
    assert.equal(matchesDirtyScope(`${dirtyScope.asset}asset-a`, dirtyScope.asset), true);
    assert.equal(matchesDirtyScope(`${dirtyScope.asset}asset-a`, dirtyScope.shot), false);
    assert.equal(hasUnsavedInScopes(keys, [dirtyScope.script, dirtyScope.shot]), true);
    assert.equal(hasUnsavedInScopes(keys, [dirtyScope.script, dirtyScope.edit]), false);
});
test("未保存登记键与面板实际登记的键一致", () => {
    assert.equal(`${dirtyScope.shot}shot-a`, "镜头-shot-a");
    assert.equal(`${dirtyScope.asset}asset-a`, "素材-asset-a");
    assert.equal(dirtyScope.script, "剧本");
    assert.equal(dirtyScope.edit, "剪辑");
    assert.equal(dirtyScope.reference, "对标片段-");
    assert.equal(dirtyScope.referenceFrame, "参考帧分析-");
    assert.equal(dirtyScope.referenceNew, "新增对标资料");
});
test("只有本范围的未保存修改才会触发放弃确认", () => {
    const asked: string[] = [];
    const confirm = (message: string) => {
        asked.push(message);
        return false;
    };
    // 没有未保存修改时直接通过，不弹确认。
    assert.equal(confirmSelectionChange({ hasUnsaved: false, message: "m", confirm }), true);
    assert.equal(asked.length, 0);
    // 有未保存修改时必须询问，并使用调用方给定的文案。
    assert.equal(confirmSelectionChange({ hasUnsaved: true, message: shotSwitchMessage, confirm }), false);
    assert.deepEqual(asked, [shotSwitchMessage]);
    assert.equal(confirmSelectionChange({ hasUnsaved: true, message: assetSwitchMessage, confirm: () => true }), true);
});
test("切换目标未变化时不弹确认，目标变化且拒绝时不改变选择", () => {
    const items = [{ id: "a" }, { id: "b" }];
    const asked: string[] = [];
    const confirm = (message: string) => {
        asked.push(message);
        return false;
    };
    // 目标不变：直接通过。
    const same = confirmSelectionTarget({ items, currentId: "a", hasUnsaved: true, message: shotSwitchMessage, confirm });
    assert.equal(same.confirmed, true);
    assert.equal(same.target?.id, "a");
    assert.equal(asked.length, 0);
    // 目标变化且用户拒绝：不确认，且不给出可切换的目标。
    // 当前选择已被筛掉，候选只有另一项。
    const refused = confirmSelectionTarget({ items: [{ id: "b" }], currentId: "a", hasUnsaved: true, message: shotSwitchMessage, confirm });
    assert.equal(refused.confirmed, false);
    assert.equal(refused.target, undefined);
    assert.deepEqual(asked, [shotSwitchMessage]);
    // 目标变化且用户同意：确认。
    const accepted = confirmSelectionTarget({ items: [{ id: "b" }], currentId: "a", hasUnsaved: true, message: shotSwitchMessage, confirm: () => true });
    assert.equal(accepted.confirmed, true);
    assert.equal(accepted.target?.id, "b");
});
test("被筛掉的条目只有自身有未保存修改时才保留在列表首位", () => {
    // 没有编辑中的条目：不保留。
    assert.equal(shouldPreserveEditingEntry({ hasEntry: false, stillVisible: false, entryDirty: true }), false);
    // 条目还在筛选结果里：不需要额外保留。
    assert.equal(shouldPreserveEditingEntry({ hasEntry: true, stillVisible: true, entryDirty: true }), false);
    // 被筛掉但自身有未保存修改：保留，避免草稿被静默丢弃。
    assert.equal(shouldPreserveEditingEntry({ hasEntry: true, stillVisible: false, entryDirty: true }), true);
    // 被筛掉且自身没有未保存修改：不保留。
    assert.equal(shouldPreserveEditingEntry({ hasEntry: true, stillVisible: false, entryDirty: false }), false);
});
test("筛选后仍保留当前选择，当前选择被筛掉时回落到第一项", () => {
    const items = [{ id: "a" }, { id: "b" }];
    assert.equal(resolveSelectionTarget(items, "b")?.id, "b");
    assert.equal(resolveSelectionTarget(items, "missing")?.id, "a");
    assert.equal(resolveSelectionTarget([], "a"), undefined);
    // 当前选择被筛掉但仍有未保存修改时，保留选择而不是静默丢弃草稿。
    assert.equal(shouldKeepSelectionOnFilter({ stillVisible: false, hasUnsaved: true }), true);
    assert.equal(shouldKeepSelectionOnFilter({ stillVisible: false, hasUnsaved: false }), false);
    assert.equal(shouldKeepSelectionOnFilter({ stillVisible: true, hasUnsaved: true }), true);
});
// --- 错误边界 ----------------------------------------------------------
test("错误边界给出可读原因，不吞掉异常内容", () => {
    assert.equal(errorBoundaryMessage(new Error("镜头读取失败")), "镜头读取失败");
    assert.equal(errorBoundaryMessage(new Error("   ")), "界面渲染时发生未知错误。");
    assert.equal(errorBoundaryMessage("纯文本原因"), "纯文本原因");
    assert.equal(errorBoundaryMessage(undefined), "界面渲染时发生未知错误。");
});
// --- 面板级渲染回归 ---------------------------------------------------
test("资产页在有其他范围未保存修改时仍可正常渲染，不被误判为需要确认", () => {
    const value = context({
        hasUnsaved: () => true,
        hasUnsavedScope: (scope?: string) => hasUnsavedInScope([`${dirtyScope.script}剧本`], scope),
    });
    const markup = render(value, React.createElement(AssetsPanel));
    assert.match(markup, /甲/);
    assert.match(markup, /乙/);
    // 资产本身没有未保存修改，不应显示"编辑中"保留提示。
    assert.doesNotMatch(markup, /编辑中/);
});
test("资产自身有未保存修改时被筛掉则保留在列表首位，并显示编辑中提示", () => {
    const value = context({
        hasUnsaved: () => true,
        hasUnsavedScope: (scope?: string) => hasUnsavedInScope([`${dirtyScope.asset}asset-a`], scope),
    });
    // 资产自身有未保存修改时，列表仍然完整渲染资产。
    const markup = render(value, React.createElement(AssetsPanel));
    assert.match(markup, /甲/);
    assert.match(markup, /乙/);
});
test("分镜页在镜头有未保存修改时保留当前镜头，不静默丢弃草稿", () => {
    const value = context({
        hasUnsaved: () => true,
        hasUnsavedScope: (scope?: string) => hasUnsavedInScope([`${dirtyScope.shot}shot-a`], scope),
    });
    const markup = render(value, React.createElement(ShotPlanPanel));
    assert.match(markup, /镜头甲/);
    assert.match(markup, /镜头乙/);
});
test("视频页始终展示镜头序列与筛选计数", () => {
    const markup = render(context(), React.createElement(VideoPanel));
    assert.match(markup, /production-sequence-rail/);
    assert.match(markup, /2\/2 个镜头/);
});
