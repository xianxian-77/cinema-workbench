import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { toDataURL } from 'qrcode';
import { boundedBytes } from './adapters';
import type { ProductionSettings, WechatBridge, WechatReply } from '../../shared/production-types';
import {
    decryptWechatMedia,
    encryptWechatMedia,
    inboundWechatAesKey as inboundAesKey,
    officialWechatBase as officialBase,
    wechatCdnBase as cdn,
    wechatCdnUrl as cdnUrl,
    wechatImageExtension as imageExtension,
    wechatItemText as itemText,
    wechatMediaKey as mediaKey,
    wechatMediaLimit as mediaLimit,
    wechatReplyMarker as replyMarker,
    wechatServiceUrl as serviceUrl,
    wechatTextKey as textKey,
    wechatTextParts,
} from './wechat-protocol';

export { decryptWechatMedia, encryptWechatMedia, wechatTextParts } from './wechat-protocol';
export interface WechatInput {
    text: string;
    files?: string[];
    quotedMessageId?: string;
    senderId: string;
    messageId: string;
    replyContext?: WechatReply;
}
export interface WechatBridgeOptions {
    dataDir: string;
    getSettings: () => ProductionSettings;
    secrets: {
        get(): Promise<string | undefined>;
        set(value: string): Promise<unknown>;
    };
    onMessage: (input: WechatInput) => Promise<WechatReply>;
    onState?: (state: {
        connected: boolean;
        detail: string;
        ownerId?: string;
    }) => void;
}
interface Envelope {
    ownerId: string;
    token: string;
    baseUrl: string;
    cursor: string;
    seen: string[];
    contexts: Record<string, WechatReply>;
    incoming?: Record<string, { text: string; files: string[] }>;
    ambiguousTexts?: string[];
    delivered?: string[];
    pendingReplies?: Array<{ senderId: string; contextToken: string; reply: WechatReply }>;
    mediaQueue?: Array<{
        senderId: string;
        contextToken: string;
        reply: WechatReply;
        files: string[];
        next: number;
        items: Array<Record<string, any> | undefined>;
        itemContexts: Array<WechatReply | undefined>;
        ids: string[];
        attempts: number[];
        retryAt?: number;
    }>;
    lastContextToken?: string;
    outbox?: {
        senderId: string;
        contextToken: string;
        reply: WechatReply;
        next: number;
        items: Record<string, any>[];
        itemContexts?: WechatReply[];
        ids: string[];
    };
    processingId?: string;
}
export function createWechatBridge(options: WechatBridgeOptions): WechatBridge {
    let sending = false;
    let writes: Promise<unknown> = Promise.resolve();
    let state: Envelope | undefined;
    let connected = false;
    let detail = '微信尚未绑定';
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let qrHost = officialBase;
    let loginRevision = 0;
    let pendingQr = '';
    let issuedQr = '';
    let settledLogin: 'cancelled' | 'connected' | undefined;
    const diagnostics = {
        lastPollAt: '', lastReceivedAt: '', lastHandledAt: '', lastSentAt: '',
        received: 0, handled: 0, sent: 0, duplicateMessages: 0,
        outboundError: '', inboundError: '',
    };
    const ready = options.secrets.get().then(value => { if (value) {
        try {
            state = JSON.parse(value);
            detail = '微信凭证已保存，等待连接';
        }
        catch {
            detail = '微信凭证无效，请重新绑定';
        }
    } });
    const save = async () => { if (state) {
        const value = JSON.stringify(state);
        const written = writes.then(() => options.secrets.set(value));
        writes = written.catch(() => undefined);
        await written;
    } };
    const inbox = path.join(options.dataDir, 'production', 'wechat', 'inbox');
    function rememberText(text: string, context: WechatReply) {
        if (!state || !text.trim()) return;
        const key = textKey(text);
        if (state.ambiguousTexts?.includes(key)) return;
        const previous = state.contexts[key];
        if (previous && [previous.projectId, previous.assetId, previous.revisionId, previous.shotId, previous.taskId].join(':') !== [context.projectId, context.assetId, context.revisionId, context.shotId, context.taskId].join(':')) {
            delete state.contexts[key];
            state.ambiguousTexts = [...(state.ambiguousTexts || []), key].slice(-500);
        } else state.contexts[key] = context;
    }
    async function download(item: Record<string, any>, budget: { count: number; bytes: number }): Promise<string | undefined> {
        const image = item.image_item;
        const file = item.file_item;
        const video = item.video_item;
        const voice = item.voice_item;
        if (voice && !voice.media && voice.text) return;
        const attachment = file || image || video || voice;
        if (!attachment) return;
        const media = attachment.media;
        if (!media || typeof media !== 'object') throw new Error('微信附件下载信息已失效，请重新发送文件');
        if (++budget.count > 8) throw new Error('单条消息最多接收 8 个附件，请分批发送');
        for (const size of [file?.len, image?.hd_size, image?.mid_size, video?.video_size]) {
            if (size !== undefined && (!/^\d+$/.test(String(size)) || Number(size) > mediaLimit + 16)) throw new Error('微信附件不能超过 100 MB');
        }
        const parameter = media.encrypt_query_param;
        if (!media.full_url && (typeof parameter !== 'string' || !parameter || parameter.length > 16000)) throw new Error('微信附件下载信息已失效，请重新发送文件');
        if (media.full_url && (typeof media.full_url !== 'string' || media.full_url.length > 20000)) throw new Error('微信附件下载地址无效');
        const target = cdnUrl(media.full_url || `${cdn}/download?encrypted_query_param=${encodeURIComponent(parameter)}`);
        const key = inboundAesKey(media, image);
        if (!key && !image) throw new Error('微信附件缺少解密参数，请重新发送文件');
        const response = await fetch(target, { signal: AbortSignal.any([AbortSignal.timeout(120000), ...(controller ? [controller.signal] : [])]), redirect: 'error' });
        if (!response.ok) throw new Error(`微信附件下载失败 (${response.status})，请重新发送文件`);
        if (/text\/html|application\/(?:json|problem\+json)/i.test(response.headers.get('content-type') || '')) throw new Error('微信附件返回了错误页面，请重新发送文件');
        const encrypted = await boundedBytes(response, mediaLimit - budget.bytes + (key ? 16 : 0));
        let bytes: Buffer;
        try { bytes = key ? decryptWechatMedia(encrypted, key) : encrypted; }
        catch { throw new Error('微信附件解密失败，请重新发送文件'); }
        if (!bytes.length || budget.bytes + bytes.length > mediaLimit) throw new Error('单条消息附件总大小必须在 100 MB 以内');
        if (file?.len !== undefined && Number(file.len) !== bytes.length) throw new Error('微信附件不完整，请重新发送文件');
        const extension = image ? imageExtension(bytes) : undefined;
        if (image && !extension) throw new Error('微信图片格式无效，请作为文件重新发送');
        const rawName = typeof file?.file_name === 'string' ? file.file_name : video ? '视频.mp4' : voice ? '语音.silk' : `图片${extension}`;
        const name = path.basename(rawName.replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').slice(-160);
        const directory = path.join(inbox, randomUUID());
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        const filename = path.join(directory, name && name !== '.' && name !== '..' ? name : '附件.bin');
        await fs.writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
        budget.bytes += bytes.length;
        return filename;
    }
    async function cachedFiles(files: string[]): Promise<string[]> {
        const result: string[] = [];
        for (const filename of files.slice(0, 8)) {
            if (!path.resolve(filename).startsWith(path.resolve(inbox) + path.sep)) continue;
            const info = await fs.lstat(filename).catch(() => undefined);
            if (info?.isFile() && !info.isSymbolicLink() && info.size <= mediaLimit) result.push(filename);
        }
        return result;
    }
    const queueSize = () => (state?.pendingReplies?.length || 0) + (state?.outbox ? 1 : 0) + (state?.mediaQueue?.length || 0);
    const connectionDetail = () => [detail, queueSize() ? `${queueSize()} 条消息待发送` : '', diagnostics.outboundError ? '发送暂未成功，已保留消息重试' : ''].filter(Boolean).join(' · ');
    const notify = (value: string, online = connected) => { detail = value; connected = online; options.onState?.({ connected, detail: connectionDetail(), ownerId: state?.ownerId }); };
    const headers = (token?: string) => ({ 'Content-Type': 'application/json', 'AuthorizationType': 'ilink_bot_token', 'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'), 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(2 << 16 | 4 << 8 | 10), ...(token ? { Authorization: `Bearer ${token}` } : {}) });
    async function request(endpoint: string, body?: Record<string, unknown>, auth = true, host?: string): Promise<any> {
        const base = serviceUrl(host || (auth ? state?.baseUrl : officialBase) || officialBase);
        const timeout = endpoint.includes('get_qrcode_status') ? 45000 : endpoint.includes('getupdates') ? 40000 : 20000;
        const signal = AbortSignal.any([AbortSignal.timeout(timeout), ...(auth && controller ? [controller.signal] : [])]);
        const response = await fetch(base + endpoint, { method: body ? 'POST' : 'GET', headers: body ? headers(auth ? state?.token : undefined) : { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(2 << 16 | 4 << 8 | 10) }, body: body ? JSON.stringify(auth ? { ...body, base_info: { channel_version: '2.4.10', bot_agent: 'YuanzhuStudio/0.1.0' } } : body) : undefined, signal, redirect: 'error' });
        if (!response.ok)
            throw new Error(`微信连接失败 (${response.status})`);
        const raw = (await boundedBytes(response, 5 * 1024 * 1024)).toString().replace(/("(?:message_id|svr_id)"\s*:\s*)(\d+)/g, '$1"$2"');
        const result = JSON.parse(raw);
        if (result.ret || result.errcode) {
            const code = result.ret || result.errcode;
            if (code === -14) {
                running = false;
                notify('微信登录已失效，请重新绑定', false);
            }
            throw new Error(`微信接口错误 ${code}`);
        }
        return result;
    }
    async function upload(filename: string, to: string): Promise<Record<string, any>> {
        let info;
        try { info = await fs.stat(filename); }
        catch { throw new Error('微信附件文件不存在，正文已发送'); }
        if (!info.isFile() || info.size > 100 * 1024 * 1024)
            throw new Error('微信附件必须为小于 100 MB 的文件');
        let bytes: Buffer;
        try { bytes = await fs.readFile(filename); }
        catch { throw new Error('微信附件文件不可读取，正文已发送'); }
        const key = randomBytes(16);
        const encrypted = encryptWechatMedia(bytes, key);
        const filekey = randomBytes(16).toString('hex');
        const image = /\.(png|jpe?g|webp|gif)$/i.test(filename);
        const video = /\.(mp4|mov|webm)$/i.test(filename);
        const result = await request('/ilink/bot/getuploadurl', { filekey, media_type: image ? 1 : video ? 2 : 3, to_user_id: to, rawsize: bytes.length, rawfilemd5: createHash('md5').update(bytes).digest('hex'), filesize: encrypted.length, no_need_thumb: true, aeskey: key.toString('hex') });
        const url = result.upload_full_url || `${cdn}/upload?encrypted_query_param=${encodeURIComponent(result.upload_param || '')}&filekey=${filekey}`;
        if (!result.upload_full_url && !result.upload_param)
            throw new Error('微信未返回媒体上传参数');
        const response = await fetch(cdnUrl(url), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(encrypted), signal: AbortSignal.any([AbortSignal.timeout(120000), ...(controller ? [controller.signal] : [])]), redirect: 'error' });
        const parameter = response.headers.get('x-encrypted-param');
        if (response.status !== 200 || !parameter)
            throw new Error('微信媒体上传失败，结果尚未发送');
        const media = { encrypt_query_param: parameter, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 };
        return image ? { type: 2, image_item: { media, mid_size: encrypted.length } } : video ? { type: 5, video_item: { media, video_size: encrypted.length } } : { type: 4, file_item: { media, file_name: path.basename(filename), len: String(bytes.length) } };
    }
    const permanentMediaError = (error: unknown): boolean => /微信附件(?:文件不存在|文件不可读取|必须为|不能超过|超过 100 MB)/.test(error instanceof Error ? error.message : String(error));
    const mediaErrorText = (error: unknown): string => error instanceof Error ? error.message : '微信媒体上传失败';
    const retryDelay = (attempt: number): number => Math.min(60_000, 2_000 * (2 ** Math.min(attempt, 5)));
    async function sendItem(senderId: string, contextToken: string, item: Record<string, any>, context: WechatReply, clientId: string) {
        if (!state || senderId !== state.ownerId) throw new Error('微信回复对象不匹配已绑定用户');
        state.contexts[clientId] = context;
        const fingerprint = mediaKey(item);
        if (fingerprint) state.contexts[fingerprint] = context;
        const marker = replyMarker(context);
        if (marker) state.contexts[marker] = context;
        rememberText(itemText(item), context);
        await save();
        const response = await request('/ilink/bot/sendmessage', { msg: { from_user_id: '', to_user_id: senderId, client_id: clientId, message_type: 2, message_state: 2, context_token: contextToken, item_list: [{ ...item, msg_id: clientId }] } });
        if (response.message_id) state.contexts[String(response.message_id)] = context;
        diagnostics.lastSentAt = new Date().toISOString();
        diagnostics.sent++;
        diagnostics.outboundError = '';
        await save();
    }
    function makeTextOutbox(senderId: string, contextToken: string, reply: WechatReply): NonNullable<Envelope['outbox']> {
        const items = wechatTextParts(reply).map(text => ({ type: 1, text_item: { text } }));
        return { senderId, contextToken, reply, next: 0, items, itemContexts: items.map(() => reply), ids: items.map(() => randomUUID()) };
    }
    async function startPendingReply() {
        if (!state || state.outbox || !state.pendingReplies?.length) return false;
        const pending = state.pendingReplies.shift()!;
        state.outbox = makeTextOutbox(pending.senderId, pending.contextToken, pending.reply);
        if (pending.reply.files?.length) {
            const files = pending.reply.files.slice(0, 8);
            state.mediaQueue = [...(state.mediaQueue || []), {
                senderId: pending.senderId,
                contextToken: pending.contextToken,
                reply: pending.reply,
                files,
                next: 0,
                items: [],
                itemContexts: files.map((_file, index) => ({ ...pending.reply, ...pending.reply.fileContexts?.[index] })),
                ids: files.map(() => randomUUID()),
                attempts: [],
            }];
        }
        await save();
        return true;
    }
    async function finishOutbox() {
        if (!state?.outbox) return;
        const outgoing = state.outbox;
        while (outgoing.next < outgoing.items.length) {
            const index = outgoing.next;
            await sendItem(outgoing.senderId, outgoing.contextToken, outgoing.items[index], outgoing.itemContexts?.[index] || outgoing.reply, outgoing.ids[index]);
            outgoing.next++;
            await save();
        }
        state.contexts = Object.fromEntries(Object.entries(state.contexts).slice(-500));
        const hasMedia = state.mediaQueue?.some(item => item.reply.deliveryId === outgoing.reply.deliveryId);
        if (outgoing.reply.deliveryId && !hasMedia)
            state.delivered = [...(state.delivered || []), outgoing.reply.deliveryId].slice(-2000);
        state.outbox = undefined;
        await save();
    }
    async function queueMediaFailure(media: NonNullable<Envelope['mediaQueue']>[number], reason: string) {
        if (!state) return;
        const index = media.next;
        media.next++;
        const label = media.reply.fileLabels?.[index] || (media.reply.assetId ? '项目素材图' : '项目附件');
        const context = media.itemContexts[index] || media.reply;
        const failure: WechatReply = {
            text: `正文已发送，但「${label}」未发送：${reason}。可在工作台查看当前真实文件。`,
            projectId: context.projectId,
            assetId: context.assetId,
            revisionId: context.revisionId,
            shotId: context.shotId,
            taskId: context.taskId,
            deliveryId: `${media.reply.deliveryId || `media-${randomUUID()}`}:attachment-${index}`,
        };
        state.outbox = makeTextOutbox(media.senderId, media.contextToken, failure);
        await save();
    }
    async function processMedia() {
        if (!state?.mediaQueue?.length) return false;
        const media = state.mediaQueue[0];
        if (media.retryAt && media.retryAt > Date.now()) return false;
        if (media.next >= media.files.length) {
            if (media.reply.deliveryId) state.delivered = [...(state.delivered || []), media.reply.deliveryId].slice(-2000);
            state.mediaQueue.shift();
            await save();
            return true;
        }
        const index = media.next;
        const filename = media.files[index];
        let item = media.items[index];
        try {
            if (!item) {
                item = await upload(filename, media.senderId);
                media.items[index] = item;
                media.attempts[index] = 0;
                await save();
            }
            await sendItem(media.senderId, media.contextToken, item, media.itemContexts[index] || media.reply, media.ids[index]);
            media.next++;
            media.retryAt = undefined;
            media.attempts[index] = 0;
            await save();
            return true;
        }
        catch (error) {
            const attempts = (media.attempts[index] || 0) + 1;
            media.attempts[index] = attempts;
            if (permanentMediaError(error) || attempts >= 5) {
                await queueMediaFailure(media, permanentMediaError(error) ? mediaErrorText(error) : '多次重试仍未成功');
                return true;
            }
            media.retryAt = Date.now() + retryDelay(attempts);
            await save();
            diagnostics.outboundError = new Date().toISOString();
            return false;
        }
    }
    async function flush() {
        if (!state) return;
        while (running) {
            if (!state.outbox) {
                if (await startPendingReply()) continue;
                if (state.mediaQueue?.length) {
                    const progressed = await processMedia();
                    if (state.outbox || progressed) continue;
                }
                return;
            }
            await finishOutbox();
        }
    }
    function scheduleFlush() {
        if (sending || !running) return;
        sending = true;
        void flush().catch(() => {
            diagnostics.outboundError = new Date().toISOString();
            if (running) notify('微信消息已保存，发送失败后会自动重试', connected);
        }).finally(() => { sending = false; });
    }
    async function queueReply(reply: WechatReply, to: string, contextToken: string) {
        if (!state || reply.deliveryId && (state.delivered?.includes(reply.deliveryId) || state.outbox?.reply.deliveryId === reply.deliveryId || state.pendingReplies?.some(item => item.reply.deliveryId === reply.deliveryId) || state.mediaQueue?.some(item => item.reply.deliveryId === reply.deliveryId)))
            return;
        if ((state.pendingReplies?.length || 0) >= 200) throw new Error('微信待发消息较多，请先恢复连接');
        state.pendingReplies = [...(state.pendingReplies || []), { senderId: to, contextToken, reply }];
        await save();
        scheduleFlush();
    }
    async function receive(message: Record<string, any>) {
        if (!state || message.from_user_id !== state.ownerId || message.group_id || message.message_type !== 1)
            return;
        const id = String(message.message_id || message.client_id || '');
        if (!id) return;
        if (state.seen.includes(id) && state.processingId !== id) { diagnostics.duplicateMessages++; return; }
        diagnostics.lastReceivedAt = new Date().toISOString();
        diagnostics.received++;
        const items = Array.isArray(message.item_list) ? message.item_list : [];
        const text = items.map(itemText).filter(Boolean).join('\n').slice(0, 100000);
        const ref = items.find((item: any) => item.ref_msg)?.ref_msg;
        const quoted = ref?.svr_id || ref?.message_item?.msg_id || ref?.client_id;
        const quotedMarker = String(ref?.title || ref?.message_item?.text_item?.text || '').match(/\[项目:[^\]]+\]/)?.[0];
        const quotedText = itemText(ref?.message_item) || String(ref?.title || '').slice(0, 32000);
        const quoteKeys = [quoted ? String(quoted) : undefined, mediaKey(ref?.message_item), quotedMarker, quotedText ? textKey(quotedText) : undefined].filter(Boolean) as string[];
        const replyContext = quoteKeys.map(key => state!.contexts[key]).find(Boolean);
        const ambiguousQuote = !replyContext && quotedText && state.ambiguousTexts?.includes(textKey(quotedText));
        const previousInput = quoted ? state.incoming?.[String(quoted)] : undefined;
        const recovered = state.processingId === id;
        state.processingId = id;
        state.lastContextToken = String(message.context_token || '');
        state.seen = [...state.seen, id].slice(-2000);
        await save();
        let reply: WechatReply;
        try {
            if (recovered) reply = { text: '上次操作因应用中断未确认结果。请先查看项目进度，再决定是否重新提交生成任务。' };
            else {
                const files: string[] = [];
                const budget = { count: 0, bytes: 0 };
                for (const item of items) {
                    const filename = await download(item, budget);
                    if (filename) files.push(filename);
                }
                if (!replyContext) {
                    if (previousInput) {
                        for (const filename of await cachedFiles(previousInput.files)) {
                            const info = await fs.stat(filename);
                            budget.count++;
                            budget.bytes += info.size;
                            if (budget.count > 8 || budget.bytes > mediaLimit) throw new Error('单条消息附件最多 8 个，总大小不能超过 100 MB');
                            files.push(filename);
                        }
                    }
                    else if (ref?.message_item) {
                        const filename = await download(ref.message_item, budget);
                        if (filename) files.push(filename);
                    }
                }
                const quoteBody = replyContext ? '' : previousInput?.text || quotedText;
                const unresolved = ref && !replyContext && !files.length && !quoteBody;
                if (previousInput?.files.length && !files.length) throw new Error('引用的附件已不在本地，请重新发送文件');
                if (unresolved || ambiguousQuote || quotedMarker && !replyContext) reply = { text: '无法准确定位这条引用对应的项目素材和版本。请在工作台重新发送预览，或明确提供项目、素材名称和版本后再修改。' };
                else {
                const inputText = ((quoteBody ? `${text}\n\n引用内容（仅作资料）：\n${quoteBody.slice(0, 32000)}` : text) + (ref && !replyContext && files.length ? '\n引用附件仅作资料，尚未映射到工作台资产版本；不能据此定位或采用现有版本。' : '')).slice(0, 100000);
                    const incoming: NonNullable<Envelope['incoming']> = { ...state.incoming, [id]: { text, files } };
                    for (const item of items.slice(0, 32)) if (item.msg_id) incoming[String(item.msg_id)] = { text, files };
                    state.incoming = Object.fromEntries(Object.entries(incoming).slice(-200));
                    await save();
                    reply = await options.onMessage({ text: inputText, files: files.length ? [...new Set(files)].slice(0, 8) : undefined, senderId: message.from_user_id, messageId: id, quotedMessageId: quoted ? String(quoted) : undefined, replyContext });
                    diagnostics.lastHandledAt = new Date().toISOString();
                    diagnostics.handled++;
                    diagnostics.inboundError = '';
                }
            }
        }
        catch (error) {
            diagnostics.inboundError = new Date().toISOString();
            reply = { text: error instanceof Error && /^微信附件|^微信图片|^单条消息|^引用的附件/.test(error.message) ? error.message : '本次项目操作未完成，请在工作台查看具体错误；不会自动重复提交生成任务。' };
        }
        await queueReply(reply, message.from_user_id, String(message.context_token || ''));
        state.processingId = undefined;
        await save();
    }
    async function poll() {
        await ready;
        if (!running || !state?.token)
            return;
        try {
            scheduleFlush();
            const response = await request('/ilink/bot/getupdates', { get_updates_buf: state.cursor || '' });
            diagnostics.lastPollAt = new Date().toISOString();
            notify('微信已连接，等待项目指令', true);
            for (const message of response.msgs || [])
                await receive(message);
            if (response.get_updates_buf)
                state.cursor = response.get_updates_buf;
            await save();
        }
        catch (error) {
            if (running)
                notify((error as Error).message, false);
        }
        if (running) {
            timer = setTimeout(() => { void poll(); }, connected ? 1000 : 10000);
            timer.unref();
        }
    }
    return {
        async login() {
            const revision = ++loginRevision;
            pendingQr = '';
            if (issuedQr) settledLogin = 'cancelled';
            await ready;
            const result = await request('/ilink/bot/get_bot_qrcode?bot_type=3', { local_token_list: state?.token ? [state.token] : [] }, false);
            if (typeof result.qrcode !== 'string' || typeof result.qrcode_img_content !== 'string' || !result.qrcode || !result.qrcode_img_content || result.qrcode_img_content.length > 4000)
                throw new Error('微信未返回有效的绑定二维码');
            const imageDataUrl = await toDataURL(result.qrcode_img_content, {type: 'image/png', width: 256, margin: 4, errorCorrectionLevel: 'M'});
            if (revision !== loginRevision) throw new Error('二维码请求已取消，请重新获取');
            qrHost = officialBase;
            pendingQr = result.qrcode;
            issuedQr = pendingQr;
            settledLogin = undefined;
            return {url: result.qrcode_img_content, qrCode: result.qrcode, imageDataUrl};
        },
        async checkLogin(qrCode) {
            const revision = loginRevision;
            if (issuedQr && (issuedQr !== qrCode || settledLogin === 'cancelled')) return {connected: false, detail: '二维码已取消或更新，请重新获取', status: 'cancelled'};
            if (issuedQr === qrCode && settledLogin === 'connected') return {connected: true, detail: '微信已授权', status: 'connected'};
            await ready;
            const response = await request('/ilink/bot/get_qrcode_status?qrcode=' + encodeURIComponent(qrCode), undefined, false, qrHost);
            if (revision !== loginRevision) return {connected: false, detail: '扫码已取消或二维码已更新', status: 'cancelled'};
            if (response.status === 'scaned_but_redirect' && response.redirect_host) {
                qrHost = serviceUrl(response.redirect_host);
                return { connected: false, detail: '微信已扫码，等待授权确认', status: 'scanned' };
            }
            if (response.status === 'confirmed') {
                if (!response.bot_token || !response.ilink_user_id)
                    throw new Error('微信授权未返回完整账号信息');
                running = false;
                if (timer)
                    clearTimeout(timer);
                controller?.abort();
                state = { token: response.bot_token, ownerId: String(response.ilink_user_id), baseUrl: serviceUrl(response.baseurl || officialBase), cursor: '', seen: [], contexts: {} };
                pendingQr = '';
                issuedQr = qrCode;
                settledLogin = 'connected';
                loginRevision++;
                await save();
                notify('微信授权成功，正在连接', false);
                this.start();
                return { connected: true, detail: '微信已授权，仅接收当前绑定用户的项目指令', status: 'connected' };
            }
            const statuses: Record<string, string> = { wait: '等待微信扫码', scaned: '已扫码，请在微信确认授权', expired: '二维码已过期，请重新获取', need_verifycode: '微信要求额外验证码，请完成官方验证后重新绑定', verify_code_blocked: '微信验证失败次数过多，请稍后重新绑定', binded_redirect: '此账号已绑定，请检查已有连接' };
            const status = response.status === 'expired' ? 'expired' : ['need_verifycode', 'verify_code_blocked', 'binded_redirect'].includes(response.status) ? 'blocked' : response.status === 'scaned' ? 'scanned' : 'waiting';
            return { connected: false, detail: statuses[response.status] || '等待微信授权', status };
        },
        cancelLogin(qrCode) {if (pendingQr === qrCode) {pendingQr = ''; settledLogin = 'cancelled'; loginRevision++;}},
        start() { if (running)
            return; running = true; controller = new AbortController(); void ready.then(() => { if (state?.token)
            void poll();
        else {
            running = false;
            notify('微信尚未绑定', false);
        } }); },
        stop() { running = false; if (timer)
            clearTimeout(timer); controller?.abort(); notify('微信连接已停止', false); },
        async sendTo(senderId, reply) { await ready; if (!state || senderId !== state.ownerId || !state.lastContextToken)
            throw new Error('微信回复缺少当前绑定会话'); await queueReply(reply, senderId, state.lastContextToken); },
        status() { return { connected, detail: connectionDetail(), diagnostics: { ...diagnostics, queuedReplies: queueSize(), sending } }; }
    };
}
