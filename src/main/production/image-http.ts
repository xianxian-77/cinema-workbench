export class SubmissionUnknownError extends Error {
    submittedUnknown = true;
}
export class SubmissionRejectedError extends Error {}
export function httpUrl(value: string): URL {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw new Error('服务地址必须为不含账号密码的 HTTP(S) 地址');
    return url;
}
export async function boundedBytes(response: Response, maximum = 100 * 1024 * 1024): Promise<Buffer> {
    if (!response.ok)
        throw new Error(`媒体下载失败 (${response.status})`);
    if (Number(response.headers.get('content-length')) > maximum)
        throw new Error('媒体文件超过大小限制');
    const reader = response.body?.getReader();
    if (!reader)
        throw new Error('媒体响应为空');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done)
                break;
            size += result.value.length;
            if (size > maximum)
                throw new Error('媒体文件超过大小限制');
            chunks.push(result.value);
        }
    }
    finally {
        await reader.cancel().catch(() => { });
    }
    return Buffer.concat(chunks);
}
export async function jsonResponse(response: Response, key?: string): Promise<Record<string, any>> {
    const body = (await boundedBytes(new Response(response.body, { status: 200 }), 140 * 1024 * 1024)).toString();
    let result: Record<string, any>;
    try {
        result = JSON.parse(body);
    }
    catch {
        throw new Error(`图片接口返回了非 JSON 内容 (${response.status})`);
    }
    if (!response.ok || result.error) {
        let detail = String(result.error?.message || result.message || '接口请求失败').slice(0, 500);
        if (key)
            detail = detail.split(key).join('[隐藏]');
        throw new SubmissionRejectedError(`图片接口错误 (${response.status})：${detail}`);
    }
    return result;
}
