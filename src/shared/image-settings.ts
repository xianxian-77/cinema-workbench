import type { ProductionSettings, ProjectAspectRatio } from './production-types';

export const grsaiBaseUrl = 'https://grsai.dakka.com.cn';
export function imageCredentialScope(settings: Pick<ProductionSettings['image'],'provider'|'baseUrl'>): string|undefined {
  const provider=imageProvider(settings);
  if(provider==='dreamina')return undefined;
  try{
    const url=new URL(settings.baseUrl.trim());
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)return undefined;
    return JSON.stringify([provider,url.origin+url.pathname.replace(/\/+$/u,'')]);
  }catch{return undefined;}
}
export const teamoBaseUrl = 'https://api.teamorouter.com/v1';
export const teamoModel = 'gpt-image-2.6-sunburst-4k-upscale';
export const teamoModelGroups = [
  {label: 'GPT Image 2.6', models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst-4k-upscale', 'gpt-image-2.6-flare-4k-upscale']},
  {label: 'GPT Image 2.5', models: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst-4k-upscale', 'gpt-image-2.5-flare-4k-upscale']},
];
export const teamoModels = teamoModelGroups.flatMap(group => group.models);
export const teamoUpscaleModel = (model: string): boolean => teamoModels.includes(model) && model.endsWith('-4k-upscale');
export const teamoImageEditSupported = (model: string): boolean => teamoModels.includes(model) && (!teamoUpscaleModel(model) || model === 'gpt-image-2.6-sunburst-4k-upscale');
export const teamoQualities = ['auto', 'low', 'medium', 'high'];
export const teamoSizes = [
  {value: 'project-2k', label: '跟随项目画幅 · 2K'},
  {value: 'project-4k', label: '跟随项目画幅 · 4K'},
  {value: '1024x1024', label: '正方形 · 1024 × 1024'},
  {value: '2048x2048', label: '正方形 · 2048 × 2048'},
  {value: '3840x2160', label: '横向 · 3840 × 2160'},
  {value: '2160x3840', label: '竖向 · 2160 × 3840'},
  {value: 'auto', label: '自动'},
];
export const grsaiModelGroups = [
  {label: 'GPT Image 2.6', models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6']},
  {label: 'GPT Image 2.5', models: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5']},
  {label: 'GPT Image 2', models: ['gpt-image-2', 'gpt-image-2-vip']},
  {label: 'Nano Banana', models: ['nano-banana-2', 'nano-banana-pro', 'nano-banana', 'nano-banana-fast', 'nano-banana-2-cl', 'nano-banana-2-2k-cl', 'nano-banana-2-4k-cl', 'nano-banana-2.1', 'nano-banana-pro-vt', 'nano-banana-pro-cl', 'nano-banana-pro-vip', 'nano-banana-pro-4k-vip']},
];
export const grsaiModels = grsaiModelGroups.flatMap(group => group.models);
export const dreaminaImageModels = ['3.0','3.1','4.0','4.1','4.5','4.6','4.7','5.0','5.0Pro','5.5'];
export function dreaminaImageSizes(model: string): string[] {
  if (model === '5.5') return ['1.5k','2k'];
  if (['3.0','3.1'].includes(model)) return ['1k','2k'];
  return model === '5.0Pro' ? ['1.5k','2k','4k'] : ['2k','4k'];
}
export function dreaminaImageParameters(settings: Pick<ProductionSettings['image'],'model'|'size'>, references=0) {
  if (!dreaminaImageModels.includes(settings.model)) throw new Error('请选择即梦图片模型');
  if (!dreaminaImageSizes(settings.model).includes(settings.size)) throw new Error('当前即梦模型不支持所选分辨率');
  if (references > 10) throw new Error('即梦图生图最多支持 10 张参考图，请在资产中减少参考图后重试');
  if (references && ['3.0','3.1'].includes(settings.model)) throw new Error('即梦 3.0 和 3.1 仅支持文生图，请选择 4.0 或更新的模型');
}
export function imageServiceConfigured(settings?: ProductionSettings['image']): boolean {
  return !!settings?.model?.trim() && (imageProvider(settings) === 'dreamina' || Boolean(settings.baseUrl && settings.hasKey));
}
export function imageSupportsRemoteQuery(settings?: Pick<ProductionSettings['image'],'baseUrl'|'provider'>): boolean {
  return !!settings && ['grsai','dreamina'].includes(imageProvider(settings));
}
export type ImageProvider = NonNullable<ProductionSettings['image']['provider']>;
export const imageProviderDefaults: Record<ImageProvider, Omit<ProductionSettings['image'], 'hasKey'>> = {
  grsai: {provider: 'grsai', baseUrl: grsaiBaseUrl, model: 'gpt-image-2.5-sunburst', size: '2K', quality: 'high'},
  teamorouter: {provider: 'teamorouter', baseUrl: teamoBaseUrl, model: teamoModel, size: 'project-2k', quality: 'high'},
  openai: {provider: 'openai', baseUrl: '', model: '', size: 'auto', quality: 'auto'},
  dreamina: {provider: 'dreamina', baseUrl: '', model: '5.0', size: '2k', quality: 'auto', dreaminaCanvasCliPath: '', dreaminaCreditCeiling: 0},
};

export function teamoImageSize(value: string, ratio: ProjectAspectRatio = '16:9'): string {
  let size = value.trim().toLowerCase().replace('×', 'x');
  if (size === 'project-2k' || size === 'project-4k') {
    if (!['16:9', '9:16', '1:1'].includes(ratio)) throw new Error('TeamoRouter 项目画幅无效');
    const large = size === 'project-4k';
    const landscape = large ? '3840x2160' : '2048x1152';
    size = ratio === '1:1' ? (large ? '2880x2880' : '2048x2048')
      : ratio === '9:16' ? landscape.split('x').reverse().join('x') : landscape;
  }
  if (size === 'auto') return size;
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) throw new Error('TeamoRouter 尺寸请填写宽x高像素，例如 2048x1152，或选择自动');
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!width || !height || width % 16 || height % 16)
    throw new Error('TeamoRouter 图片宽高须为 16 的正整数倍');
  if (Math.max(width, height) > 3840)
    throw new Error('TeamoRouter 图片最长边不能超过 3840 像素');
  if (Math.max(width, height) / Math.min(width, height) > 3)
    throw new Error('TeamoRouter 图片长宽比不能超过 3:1');
  if (width * height < 655360 || width * height > 8294400)
    throw new Error('TeamoRouter 图片总像素须在 655,360 到 8,294,400 之间');
  return `${width}x${height}`;
}

export function teamoParameters(settings: Pick<ProductionSettings['image'], 'model' | 'size' | 'quality'>, ratio?: ProjectAspectRatio, referenceCount = 0) {
  if (!teamoModels.includes(settings.model)) throw new Error('请选择支持的 TeamoRouter 图片模型');
  if (referenceCount && !teamoImageEditSupported(settings.model)) throw new Error('该 TeamoRouter 型号仅接入文生图；参考图修改请选择普通 Sunburst、Flare 或 2.6 Sunburst 4K Upscale');
  if (!teamoQualities.includes(settings.quality)) throw new Error('TeamoRouter 画质支持 auto、low、medium、high');
  return {model: settings.model, size: teamoImageSize(settings.size, ratio), quality: settings.quality, output_format: 'png', stream: false};
}

export function grsaiSizes(model: string): string[] {
  return ['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.6'].includes(model) ? ['1K'] : ['1K', '2K', '4K'];
}

export function grsaiQualities(model: string): string[] {
  if (model === 'gpt-image-2.5-sunburst') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (['gpt-image-2.5-flare', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'].includes(model)) return ['low', 'medium', 'high'];
  if (model === 'gpt-image-2-vip') return ['medium'];
  if (model.startsWith('gpt-image-')) return ['auto'];
  return [];
}

export function grsaiParameters(settings: Pick<ProductionSettings['image'], 'model' | 'size' | 'quality'>, ratio: ProjectAspectRatio): {aspectRatio: string; imageSize?: string; quality?: string} {
  if (!grsaiModels.includes(settings.model)) throw new Error('请选择支持的 Grsai 图片模型');
  if (!grsaiSizes(settings.model).includes(settings.size)) throw new Error(`${settings.model} 支持的分辨率为 ${grsaiSizes(settings.model).join('、')}`);
  if (!['16:9', '9:16'].includes(ratio)) throw new Error('项目图片画幅必须为 16:9 或 9:16');
  const qualities = grsaiQualities(settings.model);
  if (!qualities.length) return {aspectRatio: ratio, imageSize: settings.size};
  if (!qualities.includes(settings.quality)) throw new Error(`${settings.model} 支持的画质为 ${qualities.join('、')}`);
  if (['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.6'].includes(settings.model)) return {aspectRatio: ratio, quality: settings.quality};
  const landscape = { '1K': '1280x720', '2K': '2048x1152', '4K': '3840x2160' }[settings.size]!;
  return {aspectRatio: ratio === '16:9' ? landscape : landscape.split('x').reverse().join('x'), quality: settings.quality};
}

export function imageProvider(settings: Pick<ProductionSettings['image'], 'baseUrl' | 'provider'>): ImageProvider {
  if (settings.provider) return settings.provider;
  try {
    if (['grsaiapi.com', 'grsai.dakka.com.cn'].includes(new URL(settings.baseUrl).hostname)) return 'grsai';
    if (new URL(settings.baseUrl).hostname === 'api.teamorouter.com') return 'teamorouter';
  } catch {}
  return 'openai';
}

export function imageSpecification(settings: Pick<ProductionSettings['image'], 'baseUrl' | 'provider' | 'model' | 'size'>, ratio?: ProjectAspectRatio): string {
  if (imageProvider(settings) === 'teamorouter') {
    let size = settings.size;
    try { size = teamoImageSize(size, ratio); } catch {}
    return [settings.model, size].filter(Boolean).join(' · ');
  }
  return [imageProvider(settings) === 'dreamina' ? `即梦 ${settings.model}` : settings.model, settings.size, imageSupportsRemoteQuery(settings) ? ratio : undefined].filter(Boolean).join(' · ');
}
