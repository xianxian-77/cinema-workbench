import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Context, ProductionProviders, useProductionActions, useProductionData, useProductionEditing, useProductionNavigation, type Action, } from "../src/renderer/production/shared";
import type { ProductionProject } from "../src/shared/production-types";
const at = "2026-10-30T00:00:00.000Z";
function project(): ProductionProject {
    return {
        id: "project",
        title: "上下文 fixture",
        brief: "",
        styleGoal: "",
        script: "正文",
        scriptRevisions: [],
        references: [],
        assets: [],
        shots: [],
        timeline: [],
        musicVolume: 0.2,
        createdAt: at,
        updatedAt: at,
    };
}
const settings = {
    image: { baseUrl: "https://example.test", model: "m", hasKey: true, quality: "auto", size: "1536x1024" },
    video: { model: "v", resolution: "720p", ratio: "16:9", cliPath: "" },
    wechat: { enabled: false, baseUrl: "", connected: false },
    movieSearchUrl: "",
};
/**
 * 漏包 Provider 的组件：以前会拿到 null，调用方解构直接抛 TypeError，
 * React 卸载整棵树 → 整个制作工作区白屏。
 */
function UnprovidedPanel() {
    const actions = useProductionActions();
    const data = useProductionData();
    const editing = useProductionEditing();
    const navigation = useProductionNavigation();
    return (<section>
      <p data-testid="busy">{actions.busy || "空闲"}</p>
      <p data-testid="title">{data.project.title || "无项目"}</p>
      <p data-testid="tasks">{String(data.tasks.length)}</p>
      <p data-testid="dirty">{String(editing.hasUnsaved())}</p>
      <p data-testid="scope">{String(editing.hasUnsavedScope?.("frame-asset"))}</p>
      <p data-testid="stage">{String(typeof navigation.goToStage)}</p>
    </section>);
}
test("在 ProductionProviders 之外使用生产上下文 hook 不会抛异常，也不会返回 null", () => {
    let html = "";
    assert.doesNotThrow(() => {
        html = renderToStaticMarkup(<UnprovidedPanel />);
    }, "漏包 Provider 必须降级为功能缺失，而不是让 React 树崩溃");
    assert.match(html, /无项目/);
    assert.match(html, /空闲/);
});
test("缺少 Provider 时兜底对象的调用不会抛异常", () => {
    const captured: {
        actions?: ReturnType<typeof useProductionActions>;
        data?: ReturnType<typeof useProductionData>;
        editing?: ReturnType<typeof useProductionEditing>;
        navigation?: ReturnType<typeof useProductionNavigation>;
    } = {};
    function Probe() {
        captured.actions = useProductionActions();
        captured.data = useProductionData();
        captured.editing = useProductionEditing();
        captured.navigation = useProductionNavigation();
        return null;
    }
    assert.doesNotThrow(() => renderToStaticMarkup(<Probe />));
    const actions = captured.actions;
    const data = captured.data;
    const editing = captured.editing;
    const navigation = captured.navigation;
    assert.ok(actions && data && editing && navigation, "hook 必须返回对象而不是 null");
    assert.equal(typeof actions.act, "function");
    assert.equal(typeof actions.busy, "string");
    assert.equal(actions.isActing?.("frame.asset.generate", { projectId: "p" }), false);
    assert.equal(actions.activeAction?.({ projectId: "p" }), "");
    assert.equal(actions.actionError?.("frame.asset.generate", { projectId: "p" }), "");
    assert.deepEqual(data.tasks, []);
    assert.deepEqual(data.batches, []);
    assert.equal(data.project.id, "");
    assert.equal(data.settings.image.baseUrl, "");
    assert.equal(editing.hasUnsaved(), false);
    assert.equal(editing.hasUnsavedScope?.("frame-asset"), false);
    assert.doesNotThrow(() => editing.dirty("k", true));
    assert.equal(navigation.focus ?? null, null);
    assert.doesNotThrow(() => navigation.goToStage(1));
});
test("兜底对象的引用稳定，不会因为每次渲染变化而触发额外更新", () => {
    const first = renderToStaticMarkup(<UnprovidedPanel />);
    const second = renderToStaticMarkup(<UnprovidedPanel />);
    assert.equal(first, second);
});
test("包了 ProductionProviders 后读取到的是宿主提供的值，而不是兜底值", () => {
    const act: Action = (async () => undefined) as unknown as Action;
    function Probe() {
        const actions = useProductionActions();
        const data = useProductionData();
        const editing = useProductionEditing();
        const navigation = useProductionNavigation();
        return (<section>
        <p data-testid="busy">{actions.busy}</p>
        <p data-testid="title">{data.project.title}</p>
        <p data-testid="stage">{navigation.focus?.id ?? "none"}</p>
        <p data-testid="dirty">{String(editing.hasUnsaved())}</p>
      </section>);
    }
    const html = renderToStaticMarkup(<ProductionProviders actions={{ act, busy: "生成中" }} data={{ project: project(), tasks: [], batches: [], settings }} editing={{ dirty: () => { }, hasUnsaved: () => true }} navigation={{ goToStage: () => { }, focus: { kind: "asset", id: "asset-1" }, scriptVersion: null, loadScriptVersion: () => { } }}>
      <Probe />
    </ProductionProviders>);
    assert.match(html, /生成中/);
    assert.match(html, /上下文 fixture/);
    assert.match(html, /asset-1/);
    assert.match(html, /true/);
});
test("旧版 Context 仍然可用，并按细粒度 Provider 的形状裁剪出完整字段", () => {
    const act: Action = (async () => undefined) as unknown as Action;
    function Probe() {
        const actions = useProductionActions();
        const data = useProductionData();
        const editing = useProductionEditing();
        const navigation = useProductionNavigation();
        return (<section>
        <p data-testid="busy">{actions.busy}</p>
        <p data-testid="title">{data.project.title}</p>
        <p data-testid="tasks">{String(data.tasks.length)}</p>
        <p data-testid="dirty">{String(editing.hasUnsaved())}</p>
        <p data-testid="focus">{navigation.focus?.id ?? "none"}</p>
      </section>);
    }
    const html = renderToStaticMarkup(<Context.Provider value={{
            act,
            busy: "旧版忙碌",
            project: project(),
            tasks: [],
            batches: [],
            settings,
            dirty: () => { },
            hasUnsaved: () => false,
            goToStage: () => { },
            scriptVersion: null,
            loadScriptVersion: () => { },
        }}>
      <Probe />
    </Context.Provider>);
    assert.match(html, /旧版忙碌/);
    assert.match(html, /上下文 fixture/);
    assert.match(html, /false/);
});
