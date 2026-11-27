import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grsaiModels, grsaiParameters, grsaiQualities, grsaiSizes, imageProvider, imageSpecification } from '../src/shared/image-settings';
import { projectAspectRatio, projectFormat, projectFormats } from '../src/shared/project-format';

test('Grsai 模型分组展开后包含全部可选模型', () => {
  assert.ok(grsaiModels.includes('gpt-image-2.5'));
  assert.ok(grsaiModels.includes('gpt-image-2.6'));
  assert.ok(grsaiModels.includes('gpt-image-2.6-flare'));
  assert.ok(grsaiModels.includes('gpt-image-2.6-sunburst'));
  assert.ok(grsaiModels.includes('nano-banana-2'));
  assert.equal(new Set(grsaiModels).size, grsaiModels.length);
});

test('Grsai 分辨率按模型区分，只有 1K 的模型拒绝 2K', () => {
  assert.deepEqual(grsaiSizes('gpt-image-2'), ['1K']);
  assert.deepEqual(grsaiSizes('gpt-image-2.5'), ['1K']);
  assert.deepEqual(grsaiSizes('gpt-image-2.6'), ['1K']);
  assert.deepEqual(grsaiSizes('gpt-image-2.6-flare'), ['1K', '2K', '4K']);
  assert.deepEqual(grsaiSizes('gpt-image-2.6-sunburst'), ['1K', '2K', '4K']);
  assert.deepEqual(grsaiSizes('nano-banana-2'), ['1K', '2K', '4K']);
});

test('Grsai 画质按模型区分，未知模型没有可用画质', () => {
  assert.deepEqual(grsaiQualities('gpt-image-2.5-sunburst'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(grsaiQualities('gpt-image-2.5-flare'), ['low', 'medium', 'high']);
  assert.deepEqual(grsaiQualities('gpt-image-2.6'), ['auto']);
  assert.deepEqual(grsaiQualities('gpt-image-2.6-flare'), ['low', 'medium', 'high']);
  assert.deepEqual(grsaiQualities('gpt-image-2.6-sunburst'), ['low', 'medium', 'high']);
  assert.deepEqual(grsaiQualities('gpt-image-2-vip'), ['medium']);
  assert.deepEqual(grsaiQualities('gpt-image-2'), ['auto']);
  assert.deepEqual(grsaiQualities('nano-banana-2'), []);
  assert.deepEqual(grsaiQualities('unknown-model'), []);
});

test('Grsai 参数在竖屏画幅下交换分辨率宽高', () => {
  const result = grsaiParameters({model: 'gpt-image-2.5-sunburst', size: '2K', quality: 'high'}, '9:16');
  assert.equal(result.aspectRatio, '1152x2048');
  assert.equal(result.quality, 'high');
});

test('Grsai 参数在横屏画幅下保持分辨率宽高顺序', () => {
  const result = grsaiParameters({model: 'gpt-image-2.5-sunburst', size: '2K', quality: 'high'}, '16:9');
  assert.equal(result.aspectRatio, '2048x1152');
});

test('Grsai GPT Image 2.6 标准版发送比例，像素型号发送实际宽高', () => {
  assert.deepEqual(grsaiParameters({model: 'gpt-image-2.6', size: '1K', quality: 'auto'}, '16:9'), {aspectRatio: '16:9', quality: 'auto'});
  assert.deepEqual(grsaiParameters({model: 'gpt-image-2.6-flare', size: '2K', quality: 'high'}, '9:16'), {aspectRatio: '1152x2048', quality: 'high'});
  assert.deepEqual(grsaiParameters({model: 'gpt-image-2.6-sunburst', size: '4K', quality: 'high'}, '16:9'), {aspectRatio: '3840x2160', quality: 'high'});
});

test('Grsai 参数在未知模型时报错', () => {
  assert.throws(() => grsaiParameters({model: 'unknown', size: '2K', quality: 'auto'}, '16:9'), /支持的 Grsai 图片模型/);
});

test('Grsai 参数在分辨率不受支持时报错', () => {
  assert.throws(() => grsaiParameters({model: 'gpt-image-2', size: '4K', quality: 'auto'}, '16:9'), /支持的分辨率为/);
});

test('Grsai 参数在画幅不是 16:9 或 9:16 时报错', () => {
  assert.throws(() => grsaiParameters({model: 'nano-banana-2', size: '2K', quality: 'auto'}, '1:1' as never), /画幅必须为/);
});

test('Grsai 参数在画质不受支持时报错', () => {
  assert.throws(() => grsaiParameters({model: 'gpt-image-2-vip', size: '1K', quality: 'high'}, '16:9'), /支持的画质为/);
});

test('Grsai 参数在只支持 auto 画质的模型上返回原画幅', () => {
  const result = grsaiParameters({model: 'gpt-image-2.5', size: '1K', quality: 'auto'}, '16:9');
  assert.equal(result.aspectRatio, '16:9');
  assert.equal(result.quality, 'auto');
});

test('Grsai 参数在没有可用画质的模型上只返回画幅与分辨率标签', () => {
  const result = grsaiParameters({model: 'nano-banana-2', size: '2K', quality: 'auto'}, '16:9');
  assert.equal(result.aspectRatio, '16:9');
  assert.equal(result.imageSize, '2K');
  assert.equal(result.quality, undefined);
});

test('图片服务按显式设置优先判定', () => {
  assert.equal(imageProvider({provider: 'openai', baseUrl: 'https://grsai.dakka.com.cn'}), 'openai');
  assert.equal(imageProvider({provider: 'grsai', baseUrl: 'https://api.openai.com'}), 'grsai');
});

test('图片服务在没有显式设置时按地址域名判定', () => {
  assert.equal(imageProvider({baseUrl: 'https://grsai.dakka.com.cn/v1'}), 'grsai');
  assert.equal(imageProvider({baseUrl: 'https://grsaiapi.com/v1'}), 'grsai');
  assert.equal(imageProvider({baseUrl: 'https://api.openai.com/v1'}), 'openai');
});

test('图片服务在地址非法时退回 OpenAI', () => {
  assert.equal(imageProvider({baseUrl: 'not-a-url'}), 'openai');
});

test('图片规格描述按服务决定是否包含画幅', () => {
  assert.equal(imageSpecification({provider: 'grsai', baseUrl: '', model: 'nano-banana-2', size: '2K'}, '16:9'), 'nano-banana-2 · 2K · 16:9');
  assert.equal(imageSpecification({provider: 'openai', baseUrl: '', model: 'gpt-image-1', size: 'auto'}, '16:9'), 'gpt-image-1 · auto');
});

test('项目画幅优先使用显式设置', () => {
  assert.equal(projectAspectRatio({aspectRatio: '9:16', exportPreset: 'landscape'}), '9:16');
});

test('旧项目按导出预设推断画幅', () => {
  assert.equal(projectAspectRatio({exportPreset: 'portrait'}), '9:16');
  assert.equal(projectAspectRatio({exportPreset: 'square'}), '1:1');
  assert.equal(projectAspectRatio({exportPreset: 'landscape'}), '16:9');
});

test('完全没有画幅信息时退回横屏', () => {
  assert.equal(projectAspectRatio({}), '16:9');
});

test('项目格式返回画幅尺寸与导出预设', () => {
  assert.deepEqual(projectFormat({aspectRatio: '16:9', exportPreset: 'landscape'}), {aspectRatio: '16:9', ...projectFormats['16:9']});
  assert.equal(projectFormats['16:9'].width, 1920);
  assert.equal(projectFormats['9:16'].exportPreset, 'portrait');
});
