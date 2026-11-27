import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {promptHash} from './prompt-compilation';
import {frameVideoModelCapabilities} from '../../shared/video-model-capabilities';
import {prepareImageReferencePng} from './image-reference-transport';
import {saveGeneratedImagePng} from './image-result-file';
import { boundedBytes, httpUrl, jsonResponse, SubmissionRejectedError, SubmissionUnknownError } from './image-http';
import { grsaiGenerate, grsaiQuery } from './image-grsai';
import {prepareDreaminaImage, queryDreaminaImage, submitDreaminaImage} from './image-dreamina';
import {queryDreaminaCanvasImage,submitDreaminaCanvasImage} from './image-dreamina-canvas';
import { imageCredentialScope, imageProvider, teamoParameters } from '../../shared/image-settings';
import { CodedError, DESKTOP_BLOCKER_CODES } from '../../shared/desktop-blocker-codes';
import {ensure} from '../core/files';
export { boundedBytes, httpUrl, SubmissionRejectedError, SubmissionUnknownError } from './image-http';
import type { ProductionAdapterOptions, ProductionAdapters, VideoResult } from '../../shared/production-types';
async function readReferencePng(filename: string): Promise<Buffer> {
    const bytes = await fs.readFile(filename);
    if (bytes.length > 50 * 1024 * 1024) throw new Error('参考图片超过 50 MB');
    return prepareImageReferencePng(bytes);
}
export class SubmissionNotStartedError extends CodedError {
    constructor(error: unknown) {
        super(error instanceof CodedError ? error.code : 'MEDIA_SUBMISSION_NOT_STARTED',error instanceof Error ? error.message : String(error),error instanceof CodedError ? error.details : {});
        this.name='SubmissionNotStartedError';
    }
}
export function parseCliJson(output: string): Record<string, any> {
    const lines = output.split('\n');
    for (let index = 0; index < lines.length; index++) {
        try {
            const value = JSON.parse(lines.slice(index).join('\n'));
            if (value && typeof value === 'object')
                return value;
        }
        catch { }
    }
    const start = output.indexOf('{');
    const end = output.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try {
            return JSON.parse(output.slice(start, end + 1));
        }
        catch { }
    }
    throw new Error('即梦未返回可识别的 JSON 结果，请查看 CLI 登录与版本状态');
}
export async function resolveDreaminaCli(
    configured: string,
    options: {home?: string; pathValue?: string; bundled?: string; command?: 'dreamina'|'dreamina-canvas'} = {},
): Promise<string> {
    const home=options.home||os.homedir();
    const pathValue=options.pathValue??process.env.PATH??'';
    const command=options.command||'dreamina';
    const names=process.platform==='win32'?[`${command}.exe`,`${command}.cmd`,command]:[command];
    const candidates:string[]=[];
    const custom=configured.trim();
    if(custom){
        const expanded=custom.startsWith('~/')?path.join(home,custom.slice(2)):custom;
        if(path.isAbsolute(expanded)||expanded.includes(path.sep))candidates.push(expanded);
        if(!path.isAbsolute(expanded)){
            for(const directory of pathValue.split(path.delimiter).filter(Boolean))
                for(const name of names)candidates.push(path.join(directory,name));
        }
    }
    if(options.bundled)candidates.push(options.bundled);
    for(const directory of pathValue.split(path.delimiter).filter(Boolean))
        for(const name of names)candidates.push(path.join(directory,name));
    const commonDirectories=[
        path.join(home,'.local','bin'),
        path.join(home,'bin'),
        path.join(home,'.npm-global','bin'),
        path.join(home,'.volta','bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
    ];
    for(const directory of commonDirectories)
        for(const name of names)candidates.push(path.join(directory,name));
    for(const candidate of [...new Set(candidates)]){
        try{
            await fs.access(candidate,constants.X_OK);
            return candidate;
        }catch{}
    }
    throw new Error(`即梦 ${command==='dreamina-canvas'?'画布 ':''}CLI 未找到。可以在本机安装官方 ${command}，或在设置中填写完整路径。路径留空时程序会自动检查系统 PATH、~/.local/bin、Homebrew 和 /usr/local/bin。`);
}
export const resolveDreaminaCanvasCli=(configured:string,options:Omit<Parameters<typeof resolveDreaminaCli>[1],'command'>={})=>resolveDreaminaCli(configured,{...options,command:'dreamina-canvas'});
const dataOfResult=(result:Record<string,any>)=>result.data&&typeof result.data==='object'?result.data:result;
const videoTaskId = (result: Record<string, any>) => String(dataOfResult(result).submit_id || result.submit_id || '');
const unknownVideoStatus = (remoteId: string): VideoResult => ({
    status: 'pending', remoteId, error: '即梦任务状态待核实；请查询原任务，无需重新提交',
});
export function runCli(program: string, args: string[], signal?: AbortSignal, timeout = 120000): Promise<string> {
    return new Promise((resolve, reject) => {
        let output = '';
        let errors = '';
        let settled = false;
        if (!program.trim()) {
            reject(new Error('即梦 CLI 路径为空，请在影视创作服务中保存设置后重试'));
            return;
        }
        const child = spawn(program, args, { shell: false, signal, stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => { child.kill('SIGTERM'); finish(new Error('即梦命令超时，提交状态可能未知')); }, timeout);
        const finish = (error?: Error) => { if (settled)
            return; settled = true; clearTimeout(timer); if (error) {
            Object.assign(error, { stdout: output });
            reject(error);
        }
        else
            resolve(output); };
        child.stdout.on('data', chunk => { output = (output + chunk.toString()).slice(-4000000); });
        child.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-2000); });
        child.on('error', error => finish((error as NodeJS.ErrnoException).code === 'ENOENT'
            ? new Error(`即梦 CLI 未找到：${program}。请在本机安装官方 ${path.basename(program)}，或在设置中填写有效路径`)
            : error));
        child.on('close', code => {
            const error=code === 0 ? undefined : new Error(`即梦命令失败 (${code})：${errors.replace(/(device_code|token)\s*[:=]\s*\S+/gi, '$1=[隐藏]').slice(-700) || '请检查登录授权与参数'}`);
            if(error)Object.assign(error,{exitCode:code});
            finish(error);
        });
    });
}
export function createProductionAdapters(options: ProductionAdapterOptions): ProductionAdapters {
    const cli = () => resolveDreaminaCli(options.getSettings().video.cliPath,{bundled:options.dreamina});
    const canvasCli = () => resolveDreaminaCanvasCli(options.getSettings().image.dreaminaCanvasCliPath||'',{bundled:options.dreaminaCanvas});
    const call = async (args: string[], signal?: AbortSignal, timeout?: number) =>
        runCli(await cli(), args, signal, timeout);
    async function capability(command: string, model: string, videos=false) {
        const help = await call([command, '-h'], undefined, 15000);
        if (!help.includes(model))
            throw new Error(`当前即梦 CLI 的 ${command} 不支持模型 ${model}；请升级 CLI 或检查设置`);
        if(videos&&!/--video(?:\s|[=,\[]|$)/m.test(help))throw new Error('当前即梦 CLI 未提供视频参考上传，请升级后再提交白模路线');
    }
    async function videoResult(result: Record<string, any>, remoteId: string, outputDir: string): Promise<VideoResult> {
        const data = dataOfResult(result);
        const status = data.gen_status || result.gen_status;
        if (status === 'fail')
            return { status: 'failed', remoteId, error: String(data.fail_reason || result.fail_reason || '即梦视频生成失败') };
        if (['querying', 'pending', 'queuing', 'queued', 'generating', 'running', 'processing'].includes(status))
            return { status: 'pending', remoteId, error: '即梦正在排队或生成；可稍后查询原任务' };
        if (status !== 'success')
            return unknownVideoStatus(remoteId);
        const waitingForDownload: VideoResult = { status: 'pending', remoteId, error: '即梦已生成，等待下载；请查询原任务以下载视频' };
        const base = await fs.realpath(outputDir).catch(() => undefined);
        if (!base) return waitingForDownload;
        const candidates: string[] = [];
        function collect(value: unknown) { if (typeof value === 'string' && /\.(mp4|mov|webm)(?:$|\?)/i.test(value))
            candidates.push(value);
        else if (Array.isArray(value))
            value.forEach(collect);
        else if (value && typeof value === 'object')
            Object.values(value).forEach(collect); }
        collect(data);
        for (const entry of await fs.readdir(base).catch(() => []))
            if (/\.(mp4|mov|webm)$/i.test(entry))
                candidates.push(path.join(base, entry));
        for (const filename of candidates.filter(value => !/^https?:/.test(value))) {
            try {
                const absolute = await fs.realpath(path.isAbsolute(filename) ? filename : path.join(base, filename));
                if (!absolute.startsWith(base + path.sep))
                    continue;
                const file = await fs.stat(absolute);
                if (file.isFile() && file.size > 16)
                    return { status: 'completed', remoteId, filePath: absolute };
            }
            catch { }
        }
        return waitingForDownload;
    }
    return {
        async imageGenerate(input) {
            try {
            const settings = input.executionSettings || options.getSettings().image;
            if (imageProvider(settings) === 'dreamina') throw new Error('即梦图片须通过异步图片任务提交');
            if (input.executionSettings && imageCredentialScope(settings)!==imageCredentialScope(options.getSettings().image))
                throw new Error('图片服务已切换，请恢复原服务及密钥后执行排队任务');
            const key = await options.getImageKey(settings);
            if (!key || !settings.baseUrl || !settings.model)
                throw new CodedError(DESKTOP_BLOCKER_CODES.imageService, '请先在创作设置中配置图片 API 地址、模型和密钥');
            if (imageProvider(settings) === 'grsai') {
                const result = await grsaiGenerate(input, settings, key, 'json');
                if (result.status === 'completed' && result.filePath) return result.filePath;
                if (result.status === 'failed') throw new SubmissionRejectedError(result.error || 'Grsai 生成失败');
                throw new SubmissionUnknownError(`Grsai 原任务 ${result.remoteId || ''} 尚未完成，请查询原任务`);
            }
            const base = httpUrl(settings.baseUrl);
            base.pathname = base.pathname.replace(/\/(?:images\/(?:generations|edits)|responses)\/?$/, '').replace(/\/$/, '');
            const isTeamo = imageProvider(settings) === 'teamorouter';
            if (isTeamo && !base.pathname.replace(/\//g, '')) base.pathname = '/v1';
            base.search = '';
            base.hash = '';
            const endpoint = base.toString().replace(/\/$/, '') + '/images/' + (input.references.length ? 'edits' : 'generations');
            const values = { model: settings.model, prompt: input.prompt, quality: settings.quality || 'auto', size: settings.size || 'auto', n: 1,
                ...(isTeamo ? teamoParameters(settings, input.executionSettings?.aspectRatio, input.references.length) : {}) };
            const signal = AbortSignal.any([AbortSignal.timeout(300000), ...(input.signal ? [input.signal] : [])]);
            let body: BodyInit;
            const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
            if (input.references.length && isTeamo && settings.model === 'gpt-image-2.6-sunburst-4k-upscale') {
                const images: string[] = [];
                for (const filename of input.references) {
                    const image = await readReferencePng(filename);
                    images.push(`data:image/png;base64,${image.toString('base64')}`);
                }
                headers['Content-Type'] = 'application/json';
                body = JSON.stringify({...values, image: images.length === 1 ? images[0] : images});
            }
            else if (input.references.length) {
                const form = new FormData();
                for (const [name, value] of Object.entries(values))
                    form.set(name, String(value));
                for (const filename of input.references) {
                    const image = await readReferencePng(filename);
                    form.append(input.references.length > 1 ? 'image[]' : 'image', new Blob([new Uint8Array(image)], { type: 'image/png' }), path.basename(filename) + '.png');
                }
                body = form;
            }
            else {
                headers['Content-Type'] = 'application/json';
                body = JSON.stringify(values);
            }
            let result: Record<string, any>;
            try {
                const response = await fetch(endpoint, { method: 'POST', headers, body, signal, redirect: 'error' });
                result = await jsonResponse(response, key);
            } catch (error) {
                if (error instanceof SubmissionRejectedError) throw error;
                throw new SubmissionUnknownError(`图片请求已发出但结果无法确认：${(error as Error).message}。请核对服务端记录，避免重复计费`);
            }
            try {
            const image = result.data?.[0];
            let bytes: Buffer;
            if (typeof image?.b64_json === 'string') {
                if (image.b64_json.length > 140 * 1024 * 1024)
                    throw new Error('图片响应超过大小限制');
                bytes = Buffer.from(image.b64_json, 'base64');
            }
            else if (typeof image?.url === 'string') {
                bytes = await boundedBytes(await fetch(httpUrl(image.url), { signal, redirect: 'error' }));
            }
            else
                throw new Error('图片接口未返回图片数据');
            return await saveGeneratedImagePng(bytes,input.outputDir);
            } catch (error) {
                throw new SubmissionUnknownError(`图片服务已返回，但文件尚未保存：${(error as Error).message}。请核对原生成结果后再重试`);
            }
            } catch(error) {
                if(error instanceof SubmissionUnknownError || error instanceof SubmissionRejectedError) throw error;
                throw new SubmissionNotStartedError(error);
            }
        },
        async imageSubmit(input) {
            try {
            const settings = input.executionSettings || options.getSettings().image;
            if (imageProvider(settings) === 'dreamina') {
                if(settings.model==='5.5'){
                    const program=await canvasCli();
                    const canvasCall=(args:string[],signal?:AbortSignal,timeout?:number)=>runCli(program,['--format','json','--non-interactive',...args],signal,timeout);
                    return submitDreaminaCanvasImage(input,canvasCall,parseCliJson);
                }
                const program=await cli();
                const imageCall=(args:string[],signal?:AbortSignal,timeout?:number)=>runCli(program,args,signal,timeout);
                const args=await prepareDreaminaImage(input,settings,imageCall);
                return await submitDreaminaImage(args,imageCall,parseCliJson,input.signal);
            }
            if (input.executionSettings && imageCredentialScope(settings)!==imageCredentialScope(options.getSettings().image))
                throw new Error('图片服务已切换，请恢复原服务及密钥后执行排队任务');
            if (imageProvider(settings) !== 'grsai') return {status: 'completed', filePath: await this.imageGenerate(input)};
            const key = await options.getImageKey(settings);
            if (!key) throw new Error('请先保存 Grsai API 密钥');
            return await grsaiGenerate(input, settings, key);
            } catch(error) {
                if(error instanceof SubmissionUnknownError || error instanceof SubmissionRejectedError || error instanceof SubmissionNotStartedError) throw error;
                throw new SubmissionNotStartedError(error);
            }
        },
        async imageQuery(remoteId, outputDir, signal, executionSettings) {
            const settings = executionSettings || options.getSettings().image;
            if (imageProvider(settings) === 'dreamina') {
                if(settings.model==='5.5'){
                    const program=await canvasCli();
                    const canvasCall=(args:string[],callSignal?:AbortSignal,timeout?:number)=>runCli(program,['--format','json','--non-interactive',...args],callSignal,timeout);
                    return queryDreaminaCanvasImage(remoteId,outputDir,settings,canvasCall,parseCliJson,signal);
                }
                return queryDreaminaImage(remoteId,outputDir,call,parseCliJson,signal);
            }
            if (imageProvider(settings) !== 'grsai') throw new Error('此图片接口不支持按任务编号查询，请导入原生成结果');
            const current = options.getSettings().image;
            if (imageCredentialScope(current)!==imageCredentialScope(settings)) throw new Error('图片服务地址已变更，请恢复原服务及密钥后查询此任务');
            const key = await options.getImageKey(settings);
            if (!key) throw new Error('请先保存 Grsai API 密钥');
            return grsaiQuery(remoteId, outputDir, settings, key, signal);
        },
        async imageProbe() {
            try {
                const settings=options.getSettings().image;
                if(imageProvider(settings)!=='dreamina')return {ready:false,detail:'当前图片服务不是即梦 CLI'};
                if(settings.model==='5.5'){
                    const program=await canvasCli();
                    const list=parseCliJson(await runCli(program,['--format','json','--non-interactive','model','find','Seedream 5.5','--type','image'],undefined,20000));
                    if(!dataOfResult(list).items?.length)throw Error('新版即梦画布 CLI 未提供 Seedream 5.5');
                    const account=parseCliJson(await runCli(program,['--format','json','--non-interactive','auth','account'],undefined,20000));
                    if(!account.ok)throw Error(account.error?.message||'即梦账号尚未授权或当前不可用');
                    return {ready:true,detail:'Seedream 5.5 图片生成可用；新版画布 CLI 已登录。实际模型权限和积分以提交报价为准。'};
                }
                const program=await cli();
                const textHelp=await runCli(program,['text2image','-h'],undefined,15000);
                const imageHelp=await runCli(program,['image2image','-h'],undefined,15000);
                if(!textHelp.includes('--model_version')||!imageHelp.includes('--images'))throw Error('当前即梦 CLI 不支持图片生成，请升级后重试');
                const account=parseCliJson(await runCli(program,['user_credit'],undefined,20000));
                if(account.error||account.errcode||account.code&&account.code!==0)throw Error('即梦账号尚未授权或当前不可用');
                return {ready:true,detail:`即梦图片生成可用；已登录 ${account.user_name||'当前账号'}；余额 ${account.total_credit??'未知'}。实际模型权限以提交结果为准。`};
            } catch(error) {
                return {ready:false,detail:(error as Error).message};
            }
        },
        async imageLogin() {
            const program=await canvasCli();
            const result=parseCliJson(await runCli(program,['--format','json','--non-interactive','auth','login','--no-browser'],undefined,30000));
            const data=dataOfResult(result);
            if(data.state?.loggedIn||data.status==='reused')
                return {detail:'新版即梦画布 CLI 已登录，账号可以继续使用'};
            const challenge=data.challenge;
            ensure(challenge&&typeof challenge.deviceCode==='string'&&challenge.deviceCode,'即梦画布登录未返回设备授权码');
            const url=[challenge.verificationUriComplete,challenge.verificationUri].find(value=>typeof value==='string'&&value);
            ensure(url,'即梦画布登录未返回官方授权地址');
            const userCode=typeof challenge.userCode==='string'?challenge.userCode:'';
            return {
                detail:userCode?`请打开即梦官方授权页，输入授权码 ${userCode} 并确认登录`:'请打开即梦官方授权页完成登录',
                url,
                deviceCode:challenge.deviceCode,
                ...(userCode?{userCode}:{}),
            };
        },
        async imageLoginWait(deviceCode) {
            const program=await canvasCli();
            try {
                const result=parseCliJson(await runCli(program,['--format','json','--non-interactive','auth','wait','--device-code',deviceCode,'--timeout','15s'],undefined,25000));
                const data=dataOfResult(result);
                const connected=Boolean(data.state?.loggedIn||['authorized','logged_in','success'].includes(String(data.status||'')));
                return {connected,detail:connected?'新版即梦画布授权成功，账号可用':'即梦画布授权尚未完成，请在浏览器确认后再次检查'};
            } catch(error) {
                if((error as Error & {exitCode?:number}).exitCode===20)
                    return {connected:false,detail:'即梦画布授权尚未完成，请在浏览器确认后再次检查'};
                throw error;
            }
        },
        async videoSubmit(input) {
            const settings = input.executionSettings || options.getSettings().video;
            const videos=input.videos||[];
            const command = 'multimodal2video';
            let outputDir:string;
            try {
            if(!input.images.length)throw new Error('视频生成至少需要一张实际参考图');
            await capability(command, settings.model,!!videos.length);
            if(videos.length){
                const capabilities=frameVideoModelCapabilities(settings.model);
                const limit=capabilities.maxDurationSec;
                if(videos.length>capabilities.maxImages)throw new Error('实际图片与视频参考超过当前模型上限');
                if(videos.some(video=>!Number.isFinite(video.duration)||video.duration<2||video.duration>limit)||videos.reduce((sum,video)=>sum+video.duration,0)>limit)throw new Error(`输入视频单个及合计时长必须为2–${limit}秒`);
                for(const video of videos)if(promptHash(await fs.readFile(video.path))!==video.hash)throw new Error('白模参考视频已变化，未提交生成');
            }
            if (!Number.isInteger(input.duration) || input.duration < 4 || input.duration > frameVideoModelCapabilities(settings.model).maxDurationSec)
                throw new Error(`视频时长必须为 4–${frameVideoModelCapabilities(settings.model).maxDurationSec} 秒整数`);
            if (!['480p', '720p', '1080p'].includes(settings.resolution))
                throw new Error('视频分辨率设置无效');
            if (input.images.length > frameVideoModelCapabilities(settings.model).maxImages)
                throw new Error(`当前模型最多接收 ${frameVideoModelCapabilities(settings.model).maxImages} 张参考图片`);
            for (const filename of input.images)
                await fs.access(filename);
            // Results are collected only from this directory, never from frozen inputs.
            outputDir=path.join(input.outputDir,'outputs');
            await fs.mkdir(outputDir, { recursive: true });
            const outputRoot=await fs.realpath(outputDir);
            for(const video of videos)if((await fs.realpath(video.path)).startsWith(outputRoot+path.sep))throw new Error('输入视频与输出目录重叠，未提交生成');
            input.signal?.throwIfAborted();
            } catch(error) {throw new SubmissionNotStartedError(error);}
            const args = [command, '--prompt', input.prompt, '--duration', String(input.duration), '--model_version', settings.model, '--video_resolution', settings.resolution, '--ratio', settings.ratio, '--poll', '0'];
            for (const filename of input.images)
                args.push('--image', filename);
            for(const video of videos)args.push('--video',video.path);
            let result: Record<string, any>;
            try {
                result = parseCliJson(await call(args, input.signal, 180000));
            }
            catch (error) {
                const partial = (error as Error & {
                    stdout?: string;
                }).stdout;
                let recovered: Record<string, any> | undefined;
                try {
                    if (partial)
                        recovered = parseCliJson(partial);
                }
                catch { }
                if (recovered && videoTaskId(recovered))
                    result = recovered;
                else
                    throw new SubmissionUnknownError(`${(error as Error).message}。请核对即梦任务历史后再决定是否重新提交，避免重复消耗积分`);
            }
            const data = dataOfResult(result);
            const remoteId = videoTaskId(result);
            if (!remoteId) {
                if (data.error || data.fail_reason || data.errmsg)
                    throw new Error(String(data.fail_reason || data.errmsg || data.error));
                throw new SubmissionUnknownError('即梦未返回任务编号，提交状态未知，请核对即梦任务历史');
            }
            return videoResult(result, remoteId, outputDir);
        },
        async videoQuery(remoteId, directory, signal) {
            const outputDir = path.join(directory, 'outputs');
            await fs.mkdir(outputDir, { recursive: true });
            const output = await call(['query_result', '--submit_id', remoteId, '--download_dir', outputDir], signal).catch(error => {
                signal?.throwIfAborted();
                if (!error.stdout) throw error;
                return error.stdout as string;
            });
            signal?.throwIfAborted();
            let result: Record<string, any>;
            try {
                result = parseCliJson(output);
            } catch {
                return unknownVideoStatus(remoteId);
            }
            const returnedId = videoTaskId(result);
            if (returnedId && returnedId !== remoteId) return unknownVideoStatus(remoteId);
            return videoResult(result, remoteId, outputDir);
        },
        async videoProbe() { try {
            const version = await call(['version'], undefined, 15000);
            await capability('multimodal2video', options.getSettings().video.model);
            const account = parseCliJson(await call(['user_credit'], undefined, 20000));
            if (account.error || account.errcode || account.code && account.code !== 0)
                throw new Error('账号尚未授权或当前不可用');
            return { ready: true, detail: `即梦 CLI 可用；${parseCliJson(version).version || '已检测版本'}；账号查询成功。模型运行权限以实际提交结果为准。` };
        }
        catch (error) {
            return { ready: false, detail: (error as Error).message };
        } },
        async videoLogin() { const output = await call(['login', '--headless'], undefined, 30000); const url = output.match(/verification_uri:\s*(https?:\/\/\S+)/)?.[1]; const deviceCode = output.match(/device_code:\s*(\S+)/)?.[1]; return { detail: url ? '请打开即梦官方授权页面完成登录' : 'CLI 返回：' + output.replace(/device_code:\s*\S+/g, 'device_code: [隐藏]').slice(0, 700), url, deviceCode }; },
        async videoLoginCheck(deviceCode) { await call(['login', 'checklogin', '--device_code', deviceCode, '--poll', '0'], undefined, 20000); const probe = await this.videoProbe(); return { connected: probe.ready, detail: probe.ready ? '即梦登录成功，账号可用' : probe.detail }; }
    };
}
