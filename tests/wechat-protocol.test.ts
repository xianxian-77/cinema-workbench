import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptWechatMedia,
  encryptWechatMedia,
  inboundWechatAesKey,
  wechatCdnUrl,
  wechatImageExtension,
  wechatItemText,
  wechatMediaKey,
  wechatReplyMarker,
  wechatServiceUrl,
  wechatTextKey,
} from '../src/main/production/wechat-protocol';

const key = Buffer.from('0123456789abcdef');

test('微信媒体加解密可以还原原始字节', () => {
  const raw = Buffer.from('附件内容', 'utf8');
  assert.deepEqual(decryptWechatMedia(encryptWechatMedia(raw, key), key), raw);
});

test('微信服务地址拒绝非官方域名', () => {
  assert.throws(() => wechatServiceUrl('https://evil.test/wechat'), /官方 weixin\.qq\.com/);
});

test('微信服务地址拒绝非 HTTPS 协议', () => {
  assert.throws(() => wechatServiceUrl('http://ilinkai.weixin.qq.com/x'), /官方 weixin\.qq\.com/);
});

test('微信服务地址接受官方子域名并归一化为来源', () => {
  assert.equal(wechatServiceUrl('https://ilinkai.weixin.qq.com/api/send?x=1'), 'https://ilinkai.weixin.qq.com');
});

test('微信媒体地址拒绝非官方域名', () => {
  assert.throws(() => wechatCdnUrl('https://cdn.example.test/a'), /官方服务/);
});

test('微信媒体地址接受官方 CDN 地址', () => {
  assert.equal(wechatCdnUrl('https://novac2c.cdn.weixin.qq.com/c2c/a').hostname, 'novac2c.cdn.weixin.qq.com');
});

test('微信媒体密钥只从带加密参数的媒体项读取', () => {
  assert.equal(wechatMediaKey({image_item: {media: {encrypt_query_param: 'abc'}}}), 'media:abc');
});

test('微信媒体项没有加密参数时没有密钥', () => {
  assert.equal(wechatMediaKey({image_item: {media: {}}}), undefined);
});

test('微信回复标记在无项目时为空字符串', () => {
  assert.equal(wechatReplyMarker({text: 'x'}), '');
});

test('微信回复标记包含项目与素材版本信息', () => {
  assert.equal(
    wechatReplyMarker({text: 'x', projectId: 'p1', assetId: 'a1', revisionId: 'r1'}),
    '[项目:p1 素材:a1 版本:r1]',
  );
});

test('微信文本键忽略首尾空白差异', () => {
  assert.equal(wechatTextKey(' 内容 '), wechatTextKey('内容'));
});

test('微信文本键对不同内容给出不同键', () => {
  assert.notEqual(wechatTextKey('内容一'), wechatTextKey('内容二'));
});

test('微信文本项只读取文字或语音转写内容', () => {
  assert.equal(wechatItemText({text_item: {text: '你好'}}), '你好');
});

test('微信文本项在没有文字内容时返回空字符串', () => {
  assert.equal(wechatItemText({}), '');
});

test('微信图片类型按文件头识别 PNG', () => {
  assert.equal(wechatImageExtension(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])), '.png');
});

test('微信图片类型按文件头识别 JPEG', () => {
  assert.equal(wechatImageExtension(Buffer.from([255, 216, 255, 0])), '.jpg');
});

test('微信图片类型按文件头识别 WebP', () => {
  assert.equal(wechatImageExtension(Buffer.from('RIFF0000WEBP', 'ascii')), '.webp');
});

test('无法识别的文件头没有图片扩展名', () => {
  assert.equal(wechatImageExtension(Buffer.from('not an image', 'utf8')), undefined);
});

test('入站微信图片使用十六进制 aeskey 解密', () => {
  const aeskey = 'a'.repeat(32);
  assert.deepEqual(inboundWechatAesKey({}, {aeskey}), Buffer.from(aeskey, 'hex'));
});

test('入站微信图片的 aeskey 非法时拒绝解密', () => {
  assert.throws(() => inboundWechatAesKey({}, {aeskey: 'zz'}), /解密参数无效/);
});

test('入站微信附件的 aes_key 长度非法时拒绝解密', () => {
  assert.throws(() => inboundWechatAesKey({aes_key: 'short'}), /解密参数无效/);
});

test('入站微信附件的 aes_key 为合法十六进制时按十六进制解析', () => {
  const aeskey = 'b'.repeat(32);
  assert.deepEqual(inboundWechatAesKey({aes_key: Buffer.from(aeskey, 'ascii').toString('base64')}), Buffer.from(aeskey, 'hex'));
});

test('入站微信附件没有加密参数时不返回密钥', () => {
  assert.equal(inboundWechatAesKey({}), undefined);
});
