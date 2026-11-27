import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createWechatBridge} from '../src/main/production/wechat';
import {monitorWechatLogin} from '../src/renderer/production/wechat-login';
import type {WechatLoginStatus} from '../src/shared/production-types';

test('微信二维码在本机生成可显示的 PNG，扫码状态明确，取消后迟到的确认不能保存登录凭证', async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  let status = 'wait';
  let release: ((response: Response) => void) | undefined;
  let hold = false;
  let saved = '';
  globalThis.fetch = async input => {
    const url = String(input); requests.push(url);
    if (url.includes('get_bot_qrcode')) return Response.json({qrcode: 'fixture-qr', qrcode_img_content: 'https://weixin.qq.com/fixture-login'});
    if (url.includes('get_qrcode_status')) {
      if (hold) return new Promise<Response>(resolve => {release = resolve;});
      return Response.json({status});
    }
    throw new Error('二维码生成不应访问其他服务');
  };
  const bridge = createWechatBridge({dataDir: '/unused', getSettings: () => {throw new Error('unused');}, secrets: {get: async () => undefined, set: async value => {saved = value;}}, onMessage: async () => ({text: ''})});
  try {
    const qr = await bridge.login();
    assert.match(qr.imageDataUrl, /^data:image\/png;base64,/);
    const pixels = await sharp(Buffer.from(qr.imageDataUrl.split(',')[1], 'base64')).metadata();
    assert.equal(pixels.width, 256); assert.equal(pixels.height, 256);
    assert.equal(requests.length, 1);
    assert.equal((await bridge.checkLogin(qr.qrCode)).status, 'waiting');
    status = 'scaned'; assert.equal((await bridge.checkLogin(qr.qrCode)).status, 'scanned');
    status = 'expired'; assert.equal((await bridge.checkLogin(qr.qrCode)).status, 'expired');
    status = 'need_verifycode'; assert.equal((await bridge.checkLogin(qr.qrCode)).status, 'blocked');
    hold = true;
    const check = bridge.checkLogin(qr.qrCode);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(release);
    bridge.cancelLogin!(qr.qrCode);
    release(Response.json({status: 'confirmed', bot_token: 'fixture-token', ilink_user_id: 'fixture-owner'}));
    assert.equal((await check).status, 'cancelled');
    const count = requests.length;
    assert.equal((await bridge.checkLogin(qr.qrCode)).status, 'cancelled');
    assert.equal(requests.length, count);
    assert.equal(saved, '');
    assert.ok(requests.every(url => url.startsWith('https://ilinkai.weixin.qq.com/')));
  } finally {bridge.stop(); globalThis.fetch = original;}
});

test('微信自动查询串行执行，取消忽略迟到响应，过期不再查询，隐藏时暂停', async () => {
  let resolveCheck: ((status: WechatLoginStatus) => void) | undefined;
  let calls = 0;
  const updates: WechatLoginStatus[] = [];
  let visible = false;
  const monitor = monitorWechatLogin({
    active: () => visible,
    check: async () => {calls++; return new Promise<WechatLoginStatus>(resolve => {resolveCheck = resolve;});},
    onUpdate: status => updates.push(status), onError: assert.fail,
  });
  assert.equal(calls, 0);
  visible = true; monitor.resume(); monitor.resume();
  assert.equal(calls, 1);
  monitor.stop(); resolveCheck!({connected: true, detail: 'late', status: 'connected'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.length, 0);
  const expired = monitorWechatLogin({active: () => true, check: async () => {calls++; return {connected: false, detail: 'expired', status: 'expired'};}, onUpdate: status => updates.push(status), onError: assert.fail});
  await new Promise(resolve => setImmediate(resolve));
  expired.resume();
  assert.equal(calls, 2);
  assert.equal(updates[0].status, 'expired');
  expired.stop();
});
