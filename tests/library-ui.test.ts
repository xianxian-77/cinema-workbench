import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bootstrap, LibraryOverview } from "../src/shared/types";
import { LibraryStorage } from "../src/renderer/pages/LibraryPage";
import { SettingsView } from "../src/renderer/pages/SettingsPage";
import { ProjectBackups } from "../src/renderer/pages/library/ProjectBackups";

const connected: LibraryOverview = {
  connected: true, root: "/Volumes/team/.skill-studio", initialized: false, detail: "Connected", libraryId: "library",
  folders: ["projects", "assets", "skills"].map((kind) => ({ kind: kind as "projects" | "assets" | "skills", path: `/Volumes/team/.skill-studio/${kind}`, exists: kind === "skills" })),
};

function storage(overview: LibraryOverview | null) {
  return renderToStaticMarkup(React.createElement(LibraryStorage, { overview, busy: false, onConnect() {}, onInitialize() {} }));
}

test("NAS只显示连接与建立入口，隐藏内部目录结构", () => {
  const markup = storage(connected);
  assert.match(markup, /NAS 已连接/);
  assert.doesNotMatch(markup, /目录结构|\/Volumes\/team|Skill 库/);
  assert.equal((markup.match(/>建立目录<\/button>/g) || []).length, 1);
  assert.doesNotMatch(storage({ ...connected, initialized: true }), />建立目录<\/button>/);
  assert.doesNotMatch(storage({ ...connected, connected: false, detail: "NAS 已断开" }), />建立目录<\/button>/);
});

test("团队库项目备份按需读取，折叠默认不扫描NAS，断线禁用读取", () => {
  const render = (online: boolean) => renderToStaticMarkup(React.createElement(ProjectBackups, { connected: online, libraryId: "library", busy: false, run: async () => { throw new Error("Rendering must not read backups"); }, onRestored() {} }));
  const online = render(true);
  assert.match(online, /<details class="library-project-backups">/);
  assert.doesNotMatch(online, /<details[^>]*\bopen(?:=|\s|>)/);
  assert.match(online, /读取备份/);
  assert.match(online, /恢复为新项目/);
  assert.match(render(false), /<button[^>]*disabled=""[^>]*>[\s\S]*?读取备份/);
});

test("NAS未核对或断线时不声称目录已建立，连接入口只有一个", () => {
  const loading = storage(null);
  assert.match(loading, /正在检查 NAS/);
  assert.doesNotMatch(loading, /NAS 已连接|>建立目录<\/button>/);
  const disconnected = storage({ ...connected, connected: false, detail: "NAS 已断开" });
  assert.equal((disconnected.match(/>连接 NAS/g) || []).length, 1);
  assert.match(disconnected, /NAS 已断开/);
  assert.doesNotMatch(disconnected, />已建立<\/span>/);
});

test("目录初始化不会在组件渲染时调用，只由建立按钮调用", () => {
  let calls = 0;
  const element = LibraryStorage({ overview: connected, busy: false, onConnect() {}, onInitialize() { calls++; } });
  function buttons(node: React.ReactNode): React.ReactElement<{ onClick?: () => void; children?: React.ReactNode }>[] {
    if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return [];
    return [
      ...(node.type === "button" ? [node as React.ReactElement<{ onClick?: () => void; children?: React.ReactNode }>] : []),
      ...React.Children.toArray(node.props.children).flatMap(buttons),
    ];
  }
  assert.equal(calls, 0);
  const initialize = buttons(element).find((button) => React.Children.toArray(button.props.children).includes("建立目录"));
  assert.ok(initialize?.props.onClick);
  initialize.props.onClick();
  assert.equal(calls, 1);
});

test("全局设置只配置一处NAS，去掉口号和重复信息，保留密钥及费用提示", () => {
  const data: Bootstrap = {
    settings: { author: "", workspacePath: "/workspace", nasPath: "", nasId: "", movieSearchUrl: "https://example.test", provider: { baseUrl: "", model: "", hasKey: false }, keyStorage: "none" },
    jobs: [], skills: [], releases: [], dependencies: [], version: "test",
  };
  const markup = renderToStaticMarkup(React.createElement(SettingsView, { data, run: async () => undefined, refresh: async () => {}, busy: "", navigate() {}, notify() {} }));
  assert.equal((markup.match(/class="field-label">NAS 共享目录/g) || []).length, 1);
  assert.equal((markup.match(/>连接 NAS<\/button>/g) || []).length, 1);
  assert.match(markup, /<select aria-label="NAS 共享目录"/);
  assert.equal((markup.match(/aria-label="重新搜寻 NAS"/g) || []).length, 1);
  assert.doesNotMatch(markup, /先保存基础设置，再连接 NAS/);
  assert.match(markup, /密钥仅保存在本机/);
  assert.match(markup, /可能产生费用/);
  assert.match(markup, /测试生成连接/);
  assert.match(markup, /生成连接测试最长等待 90 秒，不提交图片或视频/);
  assert.match(markup, /保存设置/);
  assert.equal((markup.match(/role="tab"/g) || []).length, 5);
  assert.equal((markup.match(/role="tabpanel"/g) || []).length, 5);
  assert.doesNotMatch(markup, /RP05|MAKE IT YOURS|settings-explainer/);
});
