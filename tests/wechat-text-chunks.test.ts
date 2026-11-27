import { test } from "node:test";
import assert from "node:assert/strict";
import { createWechatBridge, wechatTextParts, type WechatInput } from "../src/main/production/wechat";
import { resultChunks } from "../src/main/production/assistant-results";
import type { ProductionSettings } from "../src/shared/production-types";

test("微信长正文按完整Unicode和自然换行分段，超过旧上限仍无丢失", () => {
  const text = ("镜头说明 😀\n".repeat(2200)) + "最后一句必须保留";
  const parts = wechatTextParts({ text });
  assert.ok(parts.length > 6);
  assert.equal(parts.map(part => part.replace(/^第 \d+ \/ 共 \d+ 段\n/, "")).join(""), text);
  assert.ok(parts.every(part => part.length <= 2000));
  assert.deepEqual(wechatTextParts({ text, textChunks: parts }), parts);
  assert.deepEqual(wechatTextParts({ text: "短消息" }), ["短消息"]);
  assert.deepEqual(wechatTextParts({ text: "摘要不重复", textChunks: ["正文1", "正文2"] }), ["第 1 / 共 2 段\n正文1", "第 2 / 共 2 段\n正文2"]);
});

test("项目长结果每段保留名称且只编号一次，包含标题仍不超过微信上限", () => {
  const title = "雨夜都市追逐短片".repeat(15);
  const text = `  开场👩🏽‍🚀\r\n\r\n${("角色与场景提示词🎬。".repeat(90) + "\r\n\r\n").repeat(30)}结尾👨‍👩‍👧‍👦e\u0301  `;
  const chunks = resultChunks(text, title)!;
  assert.ok(chunks.length > 9);
  const boundaries = new Set([...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(text)].map(item => item.index));
  boundaries.add(text.length);
  let offset = 0;
  const bodies = chunks.map((part, index) => {
    const prefix = `项目：${title} · 第 ${index + 1} / 共 ${chunks.length} 段\n`;
    assert.ok(part.startsWith(prefix));
    assert.ok(part.length <= 2000);
    const body = part.slice(prefix.length);
    assert.ok(boundaries.has(offset));
    offset += body.length;
    assert.ok(boundaries.has(offset));
    return body;
  });
  assert.equal(bodies.join(""), text);
  assert.deepEqual(wechatTextParts({ text, textChunks: chunks }), chunks);
  assert.equal(resultChunks("短结果👩🏽‍🚀", title), undefined);
});

test("微信分段依次优先段落、换行和中文句末，空白与标点完整保留", () => {
  const bodies = (text: string) => wechatTextParts({ text }).map(part => part.replace(/^第 \d+ \/ 共 \d+ 段\n/, ""));
  for (const separator of ["\n\n", "\r\n\r\n", "\r\n"]) {
    const first = "甲".repeat(1100) + separator;
    const text = first + "乙".repeat(700) + "。" + "丙".repeat(1000);
    const chunks = bodies(text);
    assert.equal(chunks[0], first);
    assert.equal(chunks.join(""), text);
  }
  const first = "甲".repeat(1490) + "。”";
  const text = first + "乙".repeat(1000);
  assert.equal(bodies(text)[0], first);
  assert.equal(bodies(text).join(""), text);
});

test("分段微信在发送中断和重启后续发，稳定消息ID且每段保留项目引用", async () => {
  const original = globalThis.fetch;
  let saved = JSON.stringify({ ownerId: "owner", token: "token", baseUrl: "https://ilinkai.weixin.qq.com", cursor: "", seen: [], contexts: {}, lastContextToken: "context" });
  const calls: any[] = [];
  const delivered: any[] = [];
  const received: WechatInput[] = [];
  let fail = true;
  let quoted = false;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("getupdates")) {
      if (!fail && delivered.length === 3 && !quoted) {
        quoted = true;
        return Response.json({ msgs: [{ message_id: "user-quote", from_user_id: "owner", message_type: 1, context_token: "context", item_list: [{ type: 1, text_item: { text: "确认" }, ref_msg: { svr_id: delivered[2].client_id } }] }] });
      }
      return Response.json({ msgs: [] });
    }
    if (String(input).includes("sendmessage")) {
      const message = JSON.parse(String(init?.body)).msg;
      calls.push(message);
      if (fail && delivered.length === 1) throw new Error("temporary outbound outage");
      delivered.push(message);
      return Response.json({ message_id: "server-" + message.client_id });
    }
    throw new Error("unexpected endpoint");
  };
  const settings: ProductionSettings = { image: { baseUrl: "", model: "", hasKey: false, quality: "auto", size: "auto" }, video: { cliPath: "", model: "", resolution: "720p", ratio: "16:9" }, wechat: { enabled: true, connected: true, baseUrl: "https://ilinkai.weixin.qq.com" }, movieSearchUrl: "" };
  const options = { dataDir: "/unused", getSettings: () => settings, secrets: { get: async () => saved, set: async (value: string) => { saved = value; } }, onMessage: async (message: WechatInput) => { received.push(message); return { text: "已确认" }; } };
  const first = createWechatBridge(options);
  let restarted: ReturnType<typeof createWechatBridge> | undefined;
  try {
    first.start();
    await first.sendTo!("owner", { text: "概览", textChunks: ["镜头一", "镜头二", "镜头三"], projectId: "project-one", assetId: "character-one", revisionId: "adopted", deliveryId: "logical-result" });
    for (let index = 0; index < 150 && calls.length < 2; index++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(JSON.parse(saved).outbox.next, 1);
    first.stop();
    fail = false;
    restarted = createWechatBridge(options);
    restarted.start();
    for (let index = 0; index < 250 && !received.length; index++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(delivered.slice(0, 3).map(message => message.item_list[0].text_item.text), ["第 1 / 共 3 段\n镜头一", "第 2 / 共 3 段\n镜头二", "第 3 / 共 3 段\n镜头三"]);
    assert.equal(calls[1].client_id, calls[2].client_id);
    assert.equal(received[0]?.text, "确认");
    assert.equal(received[0]?.replyContext?.projectId, "project-one");
    assert.equal(received[0]?.replyContext?.revisionId, "adopted");
    await restarted.sendTo!("owner", { text: "不应重复发送", deliveryId: "logical-result" });
    assert.equal(JSON.parse(saved).pendingReplies.some((item: any) => item.reply.deliveryId === "logical-result"), false);
  } finally { first.stop(); restarted?.stop(); globalThis.fetch = original; }
});
