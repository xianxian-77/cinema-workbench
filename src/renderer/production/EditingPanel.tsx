import {usePageSave} from '../app/page-save';
import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { ProductionSettings } from "../../shared/production-types";
import { Button, Field, type Action } from "./shared";
import { WechatConnection } from "./WechatConnection";
import { DEFAULT_VIDEO_CODEX_SETTINGS } from "../../shared/video-codex-settings";
import { dreaminaImageModels, dreaminaImageSizes, grsaiBaseUrl, grsaiModelGroups, grsaiModels, grsaiSizes, grsaiQualities, imageCredentialScope, imageProvider, imageProviderDefaults, imageServiceConfigured, teamoBaseUrl, teamoModelGroups, teamoModels, teamoQualities, teamoSizes, teamoImageEditSupported, type ImageProvider } from "../../shared/image-settings";
export { EditingPanel } from "./TimelineWorkbench";

type VideoCodexSettings = NonNullable<ProductionSettings['videoCodex']>;
function sameVideoCodexSettings(a:VideoCodexSettings,b:VideoCodexSettings){
  return a.baseUrl===b.baseUrl && a.model===b.model && a.reasoningEffort===b.reasoningEffort && a.keySource===b.keySource;
}

export function ProductionConfig({
  settings,
  act,
  busy,
  onSaved,
  dirty,
}: {
  settings: ProductionSettings;
  act: Action;
  busy: string;
  onSaved: () => void;
  dirty: (key: string, value: boolean) => void;
}) {
  const normalizeImageDraft = (value: ProductionSettings['image']) => imageProvider(value) === 'teamorouter'
    ? {...value, quality: teamoQualities.includes(value.quality) ? value.quality : 'high'}
    : value;
  /**
   * provider 必须显式存在于草稿里。
   * 以前渲染层从不发送 provider，服务端只能从 baseUrl 反推：
   * 用户选 Grsai 后把地址改成内部域名 → provider 静默变 openai；
   * 选 OpenAI 兼容接口但填 grsai 的地址 → 静默变回 grsai。
   * 界面按 provider 分支渲染，下游拿到的却是另一个 provider 的参数。
   */
  const [provider, setProvider] = useState<ImageProvider>(() => imageProvider(settings.image));
  const [image, setImage] = useState(() => ({...normalizeImageDraft(settings.image), provider: imageProvider(settings.image)}));
  const [customTeamoSize, setCustomTeamoSize] = useState(() => !teamoSizes.some(size => size.value === settings.image.size));
  const imageDrafts = useRef<Partial<Record<ImageProvider, ProductionSettings['image']>>>({});
  const [key, setKey] = useState("");
  const [video, setVideo] = useState(settings.video);
  const savedCodex = settings.videoCodex ?? DEFAULT_VIDEO_CODEX_SETTINGS;
  const [codex, setCodex] = useState<VideoCodexSettings>(savedCodex);
  const [codexKey, setCodexKey] = useState("");
  const previousCodex = useRef(savedCodex);
  useEffect(() => {
    const previous = previousCodex.current;
    previousCodex.current = savedCodex;
    setCodex(draft => sameVideoCodexSettings(draft,previous) ? savedCodex : draft);
  }, [savedCodex]);
  const [result, setResult] = useState("");
  const [authUrl, setAuthUrl] = useState("");
  const [device, setDevice] = useState("");
  const [imageDevice, setImageDevice] = useState("");
  const isTeamo = provider === 'teamorouter';
  const isDreamina = provider === 'dreamina';
  const draftScope=imageCredentialScope({...image,provider});
  const imageHasSavedKey=!!draftScope&&(settings.imageCredentialScopes?.includes(draftScope)
    ?? (settings.image.hasKey&&draftScope===imageCredentialScope(settings.image)));
  const imageSizes = provider === 'grsai'
    ? grsaiSizes(image.model).map(value => ({value, label: value}))
    : isDreamina ? dreaminaImageSizes(image.model).map(value=>({value,label:value.toUpperCase()})) : isTeamo ? teamoSizes : [
      {value: '1536x1024', label: '横向 · 1536 × 1024'},
      {value: '1024x1536', label: '竖向 · 1024 × 1536'},
      {value: 'auto', label: '自动'},
    ];
  const imageQualities = provider === 'grsai'
    ? grsaiQualities(image.model)
    : isDreamina ? [] : isTeamo ? teamoQualities : ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
  const imageModified =
    !!key ||
    image.baseUrl !== settings.image.baseUrl ||
    provider !== imageProvider(settings.image) ||
    image.model !== settings.image.model ||
    image.quality !== settings.image.quality ||
    image.size !== settings.image.size ||
    (image.dreaminaCanvasCliPath || '') !== (settings.image.dreaminaCanvasCliPath || '') ||
    Number(image.dreaminaCreditCeiling || 0) !== Number(settings.image.dreaminaCreditCeiling || 0);
  const videoModified = JSON.stringify(video) !== JSON.stringify(settings.video);
  const codexModified = !!codexKey || !sameVideoCodexSettings(codex,savedCodex);
  const modified = imageModified || videoModified || codexModified;
  useEffect(() => {
    dirty("影视创作服务", modified);
    return () => dirty("影视创作服务", false);
  }, [dirty, modified]);
  /**
   * 服务端保存时会对地址做 trim。草稿不跟着回填就会一直与已保存值不一致，
   * 让"设置未保存"和保存按钮永远亮着。
   *
   * 保存成功后用服务端返回的归一化值回填草稿；
   * 保存以外的外部变更（别的窗口改了设置）不覆盖用户正在输入的内容。
   */
  const savedImageRef = useRef(settings.image);
  const savedVideoRef = useRef(settings.video);
  useEffect(() => {
    const imageChanged = savedImageRef.current !== settings.image;
    const videoChanged = savedVideoRef.current !== settings.video;
    if (!imageChanged && !videoChanged) return;
    savedImageRef.current = settings.image;
    savedVideoRef.current = settings.video;
    if (imageChanged) {
      setImage(current => {
        // 只在"本地差异只是空白/归一化差异"时回填；用户真正改过的字段保持不动。
        const sameMeaning = current.baseUrl.trim() === settings.image.baseUrl.trim()
          && current.model === settings.image.model
          && current.quality === settings.image.quality
          && current.size === settings.image.size;
        if (!sameMeaning) return current;
        return {...normalizeImageDraft(settings.image), provider: imageProvider(settings.image)};
      });
      setProvider(current => (current !== imageProvider(settings.image) ? current : imageProvider(settings.image)));
      setCustomTeamoSize(!teamoSizes.some(size => size.value === settings.image.size));
    }
    if (videoChanged) setVideo(current => (JSON.stringify(current) !== JSON.stringify(settings.video) ? current : settings.video));
  }, [settings.image, settings.video]);
  /**
   * 保存成功后立刻用服务端返回值回填草稿。
   * settings.save 的返回值就是归一化后的完整设置（含 trim 后的地址），
   * 直接用它对齐本地草稿，避免"保存成功但仍显示未保存"。
   */
  const applySavedSettings = (saved: ProductionSettings | undefined) => {
    if (!saved?.image) return;
    savedImageRef.current = saved.image;
    savedVideoRef.current = saved.video;
    imageDrafts.current[imageProvider(saved.image)]=saved.image;
    setImage({...normalizeImageDraft(saved.image), provider: imageProvider(saved.image)});
    setProvider(imageProvider(saved.image));
    setCustomTeamoSize(!teamoSizes.some(size => size.value === saved.image.size));
    if (saved.video) setVideo(saved.video);
    if (saved.videoCodex) setCodex(saved.videoCodex);
  };
  const saveServices=async()=>{
    if(busy)return false;
    const updated=await act("settings.save",{
      ...(imageModified ? {image:{...image,provider,apiKey:key||undefined}} : {}),
      ...(videoModified ? {video} : {}),
      ...(codexModified ? {videoCodex:{
        baseUrl:codex.baseUrl.trim(),model:codex.model.trim(),reasoningEffort:codex.reasoningEffort,keySource:codex.keySource,
        ...(codex.keySource === 'dedicated' && codexKey.trim() ? {apiKey:codexKey.trim()} : {}),
      }} : {}),
    });
    if(!updated)return false;
    setKey("");setCodexKey("");applySavedSettings(updated);onSaved();return true;
  };
  usePageSave(modified,saveServices);
  return (
    <div className="production-config">
      <details className="production-service-settings">
        <summary><span>图片生成</span><small>{imageServiceConfigured(settings.image) ? "已设置" : "待设置"}</small></summary>
        <div className="production-service-fields">
        <Field label="图片服务">
          <select value={provider} onChange={(event) => {
            const nextProvider = event.target.value as ImageProvider;
            imageDrafts.current[provider] = image;
            const saved = imageProvider(settings.image) === nextProvider ? settings.image : settings.imageProfiles?.[nextProvider];
            const nextImage = {...normalizeImageDraft(imageDrafts.current[nextProvider] || saved || {...imageProviderDefaults[nextProvider], hasKey: false}), provider: nextProvider};
            setProvider(nextProvider);
            setImage(nextImage);
            setCustomTeamoSize(!teamoSizes.some(size => size.value === nextImage.size));
            setKey('');
          }}><option value="grsai">Grsai</option><option value="teamorouter">TeamoRouter</option><option value="openai">OpenAI 兼容接口</option><option value="dreamina">即梦 CLI</option></select>
        </Field>
        {!isDreamina && <Field label="图片 API 地址">
          <input
            value={image.baseUrl}
            onChange={(event) =>
              setImage({ ...image, baseUrl: event.target.value })
            }
            placeholder={provider === 'grsai' ? grsaiBaseUrl : isTeamo ? teamoBaseUrl : "https://…/v1"}
          />
        </Field>}
        {isDreamina && image.model==='5.5' ? <>
          <Field label="即梦画布 CLI 路径">
            <input value={image.dreaminaCanvasCliPath||''} onChange={event=>setImage({...image,dreaminaCanvasCliPath:event.target.value})} placeholder="留空自动查找 dreamina-canvas" />
          </Field>
          <Field label="单张最多消耗积分">
            <input type="number" min="0" max="1000000" step="1" value={image.dreaminaCreditCeiling??0} onChange={event=>setImage({...image,dreaminaCreditCeiling:Number(event.target.value)||0})} />
          </Field>
        </> : isDreamina ? <Field label="即梦 CLI 路径">
          <input value={video.cliPath} onChange={event=>setVideo({...video,cliPath:event.target.value})} placeholder="留空自动查找 dreamina" />
        </Field> : null}
        <Field label="模型名称">
          {isDreamina ? <select value={image.model} onChange={event=>{
            const model=event.target.value,sizes=dreaminaImageSizes(model);
            setImage({...image,model,size:sizes.includes(image.size)?image.size:'2k'});
          }}>{dreaminaImageModels.map(model=><option key={model} value={model}>即梦 {model}{['3.0','3.1'].includes(model)?'（仅文生图）':''}</option>)}</select> : provider === 'grsai' ? <select value={image.model} onChange={event => {
            const model = event.target.value;
            const sizes = grsaiSizes(model);
            const qualities = grsaiQualities(model);
            setImage({...image, model,
              size: sizes.includes(image.size) ? image.size : sizes[0],
              quality: !qualities.length ? 'auto' : qualities.includes(image.quality) ? image.quality : qualities.includes('high') ? 'high' : qualities[0]});
          }}>
            {!grsaiModels.includes(image.model) && <option value={image.model}>{image.model}（当前配置）</option>}
            {grsaiModelGroups.map(group => <optgroup key={group.label} label={group.label}>{group.models.map(model => <option key={model} value={model}>{model}</option>)}</optgroup>)}
          </select> : isTeamo ? <select value={image.model} onChange={event => setImage({...image, model:event.target.value})}>
            {!teamoModels.includes(image.model) && <option value={image.model} disabled>{image.model || '请选择模型'}（当前配置）</option>}
            {teamoModelGroups.map(group => <optgroup key={group.label} label={group.label}>{group.models.map(model =>
              <option key={model} value={model}>{model.slice('gpt-image-'.length).replace('-4k-upscale', ' 4K Upscale')}{!teamoImageEditSupported(model) ? '（仅文生图）' : ''}</option>)}</optgroup>)}
          </select> : <input
            value={image.model}
            onChange={(event) =>
              setImage({ ...image, model: event.target.value })
            }
            placeholder="服务商提供的模型标识"
          />}
        </Field>
        {!isDreamina && <Field
          label={
            imageHasSavedKey ? "API 密钥 · 已保存" : "API 密钥"
          }
        >
          <input
            type="password"
            autoComplete="new-password"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={imageHasSavedKey ? "留空使用此服务的已保存密钥" : "输入此服务的 API 密钥"}
          />
        </Field>}
        <div className="production-two">
          {imageQualities.length > 0 && <Field label="画质">
            <select
              value={image.quality}
              onChange={(event) =>
                setImage({ ...image, quality: event.target.value })
              }
            >
              {!isTeamo && !imageQualities.includes(image.quality) && <option value={image.quality}>{image.quality}（当前配置）</option>}
              {imageQualities.map(
                (value) => (
                  <option key={value}>{value}</option>
                ),
              )}
            </select>
          </Field>}
          <Field label={provider === 'grsai' || isDreamina ? '分辨率' : '尺寸'}>
            <select
              value={isTeamo && customTeamoSize ? 'custom' : image.size}
              onChange={(event) => {
                const custom = isTeamo && event.target.value === 'custom';
                setCustomTeamoSize(custom);
                setImage({ ...image, size: custom ? (/^\d+x\d+$/.test(image.size) ? image.size : '2048x1152') : event.target.value });
              }}
            >
              {!isTeamo && !imageSizes.some(size => size.value === image.size) &&
                <option value={image.size}>{image.size || '未设置'}（当前配置）</option>}
              {imageSizes.map(size => <option key={size.value} value={size.value}>{size.label}</option>)}
              {isTeamo && <option value="custom">自定义像素尺寸</option>}
            </select>
          </Field>
        </div>
        {isTeamo && customTeamoSize && <Field label="自定义尺寸 · 宽 × 高（像素）">
          <input value={image.size} onChange={event => setImage({...image, size: event.target.value})} placeholder="例如 2048x1152" />
        </Field>}
        {provider === 'grsai' && <p className="production-note">画幅跟随项目 · 支持生图与参考图修改</p>}
        {isDreamina && <div className="button-row">
          {image.model==='5.5'&&<Button disabled={!!busy || modified} onClick={async()=>{
            const login=await act('image.login');
            if(login){setResult(login.detail);setAuthUrl(login.url||'');setImageDevice(login.deviceCode||'');}
          }}>登录即梦画布</Button>}
          {image.model==='5.5'&&imageDevice&&<Button disabled={!!busy} onClick={async()=>{
            const checked=await act('image.loginWait',{deviceCode:imageDevice});
            if(checked){setResult(checked.detail);if(checked.connected){setImageDevice('');setAuthUrl('');}}
          }}>检查画布授权</Button>}
          <Button disabled={!!busy || modified} onClick={async()=>{const checked=await act('image.probe');if(checked)setResult(checked.detail)}}>检查即梦图片可用性</Button>
          <span className="production-note">{image.model==='5.5'?'Seedream 5.5 使用新版画布 CLI，生成前会按单张积分上限提交；上限为 0 时不会执行付费生成。':'与下方即梦视频共用 CLI 登录；检查不会生成图片或消耗积分。'}</span>
        </div>}
        {isTeamo && <p className="production-note">{!teamoImageEditSupported(image.model) ? '仅文生图。' : '支持生图与参考图修改。'}跟随项目时按画幅生成；自定义尺寸按填写的像素生成。自动尺寸由模型决定，按实际出图尺寸计费。</p>}
        </div>
      </details>
      <details className="production-service-settings">
        <summary><span>即梦视频</span><small>视频模型与共用授权</small></summary>
        <div className="production-service-fields">
        <Field label="CLI 路径">
          <input
            value={video.cliPath}
            placeholder="留空自动查找 dreamina"
            onChange={(event) =>
              setVideo({ ...video, cliPath: event.target.value })
            }
          />
        </Field>
        <p className="production-note">安装包已随附官方 dreamina CLI；路径留空时优先使用随包版本，再检查系统 PATH、~/.local/bin、Homebrew 和 /usr/local/bin。首次使用请在下方完成账号授权；也可以先在即梦网页或客户端生成视频，再到“视频生成”页导入。</p>
        <Field label="视频模型">
          <input
            value={video.model}
            onChange={(event) =>
              setVideo({ ...video, model: event.target.value })
            }
          />
        </Field>
        <div className="production-two">
          <Field label="分辨率">
            <select
              value={video.resolution}
              onChange={(event) =>
                setVideo({ ...video, resolution: event.target.value })
              }
            >
              {["480p", "720p", "1080p"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </Field>
          <Field label="画幅">
            <select
              value={video.ratio}
              onChange={(event) =>
                setVideo({ ...video, ratio: event.target.value })
              }
            >
              {video.ratio === "1:1" && <option value="1:1" hidden>旧版方形（兼容）</option>}
              {["16:9", "9:16", "4:3", "3:4", "21:9"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="button-row">
          <Button
            disabled={!!busy || modified}
            onClick={async () => {
              const result = await act("video.probe");
              if (result) setResult(result.detail);
            }}
          >
            检查可用性
          </Button>
          <Button
            disabled={!!busy || modified}
            onClick={async () => {
              const result = await act("video.login");
              if (result) {
                setResult(result.detail);
                setAuthUrl(result.url || "");
                setDevice(result.deviceCode || "");
              }
            }}
          >
            登录即梦
          </Button>
          {device && (
            <Button
              disabled={!!busy}
              onClick={async () => {
                const result = await act("video.loginCheck", { deviceCode: device });
                if (result) {
                  setResult(result.detail);
                  if (result.connected) setDevice("");
                }
              }}
            >
              检查即梦授权
            </Button>
          )}
        </div>
        </div>
      </details>
      <details className="production-service-settings">
        <summary><span>视频复看 Codex</span><small>{savedCodex.model} · {savedCodex.reasoningEffort}</small></summary>
        <div className="production-service-fields">
          <Field label="密钥来源"><select aria-label="密钥来源" value={codex.keySource} onChange={event=>{
            const keySource=event.target.value as typeof codex.keySource;
            setCodex({...codex,keySource,baseUrl:keySource==='teamo-image'?DEFAULT_VIDEO_CODEX_SETTINGS.baseUrl:savedCodex.baseUrl});
            setCodexKey('');
          }}>
            <option value="teamo-image">复用 TeamoRouter 图片服务密钥</option>
            <option value="dedicated">使用独立密钥</option>
          </select></Field>
          <Field label="Codex 服务地址"><input type="url" value={codex.baseUrl} readOnly={codex.keySource==='teamo-image'}
            onChange={event=>{setCodex({...codex,baseUrl:event.target.value});setCodexKey('');}} /></Field>
          <div className="production-two">
            <Field label="Codex 模型"><input value={codex.model} placeholder={DEFAULT_VIDEO_CODEX_SETTINGS.model}
              onChange={event=>setCodex({...codex,model:event.target.value})} /></Field>
            <Field label="推理强度"><select aria-label="推理强度" value={codex.reasoningEffort}
              onChange={event=>setCodex({...codex,reasoningEffort:event.target.value as typeof codex.reasoningEffort})}>
              <option value="low">低 · low</option><option value="medium">中 · medium</option><option value="high">高 · high</option>
            </select></Field>
          </div>
          {codex.keySource==='dedicated'
            ? <Field label="Codex 专用密钥"><input type="password" autoComplete="new-password" value={codexKey} onChange={event=>setCodexKey(event.target.value)}
                placeholder={savedCodex.keySource==='dedicated'&&savedCodex.hasKey&&savedCodex.baseUrl===codex.baseUrl?'留空保留已保存的密钥':'填写此服务的密钥'} /></Field>
            : <p className="production-note">{savedCodex.keySource==='teamo-image'&&savedCodex.hasKey
              ? '已配置 TeamoRouter 密钥。' : '在「图片生成」中配置 TeamoRouter 密钥，或选择独立密钥。'}</p>}
        </div>
      </details>
      <WechatConnection connected={settings.wechat.connected}/>
      {(modified || result || authUrl) && <footer className="production-config-footer">
        {modified && <>
        <Button
          primary
          disabled={!!busy}
          onClick={saveServices}
        >
          <Check size={15} />
          保存服务设置
        </Button>
        <span className="production-config-unsaved" role="status">设置未保存</span>
        </>}
        {result && <p role="status">{result}</p>}
        {authUrl && (
          <div className="production-note">
            <Field label="官方授权地址">
              <textarea readOnly value={authUrl} />
            </Field>
          </div>
        )}
      </footer>}
    </div>
  );
}
