import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assistantProjectGroups, assistantProjectLabel } from '../src/shared/assistant-episodes';
import { assistantEpisodeIndex, routeAssistantEpisode } from '../src/main/production/assistant-episode-routing';
import { Store } from '../src/main/core/store';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { createProductionService } from '../src/main/production/service';
import type { AssistantChat, AssistantChatPage } from '../src/shared/assistant-conversations';
import type { ProductionProject, ProductionState, ProductionTask } from '../src/shared/production-types';
const root = { id: 'root', title: '雨夜' };
const second = { id: 'second', title: '雨夜', parentProjectId: 'root', episodeNumber: 2, episodeTitle: '重逢' };
const third = { id: 'third', title: '雨夜', parentProjectId: 'root', episodeNumber: 3 };
test('分集导航聚合根项目且保留独立执行ID，旧项目兼容第1集', () => {
    const groups = assistantProjectGroups([second, root, third]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].episodes.map(project => project.id), ['root', 'second', 'third']);
    assert.equal(assistantProjectLabel(root), '雨夜 / 第1集');
    assert.equal(assistantProjectLabel(second), '雨夜 / 第2集 · 重逢');
    assert.equal(assistantProjectLabel({ ...root, episodeTitle: '第3集' }), '雨夜 / 第1集 · 集名：第3集');
    assert.equal(assistantProjectLabel({ ...root, episodeTitle: '第三集' }), '雨夜 / 第1集 · 集名：第三集');
    assert.equal(assistantProjectLabel({ ...root, episodeTitle: '第 1 集' }), '雨夜 / 第1集');
    assert.equal(routeAssistantEpisode({ projects: [root], text: '快速查看进度' }).projectId, root.id);
});
test('微信在当前根项目内解析中文集数，缺集与名称歧义都不猜测或创建', () => {
    assert.equal(routeAssistantEpisode({ projects: [root, second, third], text: '第三集：快速查看进度', selectedProjectId: second.id }).projectId, third.id);
    const missing = routeAssistantEpisode({ projects: [root, second], text: '雨夜 / 第三集：生成资产' });
    assert.equal(missing.projectId, undefined);
    assert.match(missing.error!, /还没有第3集/);
    assert.match(missing.error!, /第1集[\s\S]*第2集/);
    const unspecified = routeAssistantEpisode({ projects: [root, second], text: '雨夜：生成资产' });
    assert.equal(unspecified.projectId, undefined);
    assert.match(unspecified.error!, /请选择.*集数/);
    assert.equal(routeAssistantEpisode({ projects: [root, second, { id: 'other', title: '雨夜追车' }], text: '雨夜追车 / 第1集：生成资产' }).projectId, 'other');
    const similarlyNamed = routeAssistantEpisode({ projects: [root, second, { id: 'other', title: '雨夜追车' }], text: '雨夜和雨夜追车 / 第1集：生成资产' });
    assert.equal(similarlyNamed.projectId, undefined);
    assert.match(similarlyNamed.error!, /多个项目[\s\S]*雨夜[\s\S]*雨夜追车/);
    assert.equal(routeAssistantEpisode({ projects: [root, second, { id: 'other', title: '另一个项目', episodeNumber: 3 }], text: '第3集：生成资产', selectedProjectId: root.id }).projectId, undefined);
});
test('固定桌面对话和微信引用不会被文本或当前选择悄悄改属，微信可单独明确切集', () => {
    const projects = [root, second, third];
    const quoted = routeAssistantEpisode({ projects, text: '快速查看进度', replyProjectId: second.id, selectedProjectId: root.id });
    assert.equal(quoted.projectId, second.id);
    const conflict = routeAssistantEpisode({ projects, text: '第3集：生成视频', fixedProjectId: second.id, selectedProjectId: root.id });
    assert.match(conflict.error!, /固定关联.*第2集/);
    assert.equal(conflict.projectId, second.id);
    assert.equal(routeAssistantEpisode({ projects, text: '切换到第3集', selectedProjectId: second.id }).selectionOnly, true);
    assert.equal(routeAssistantEpisode({ projects, text: '雨夜 / 第二集：暂停', selectedProjectId: root.id }).commandText, '暂停');
    assert.equal(routeAssistantEpisode({ projects: [...projects, { id: 'other', title: '外片' }], text: '参考外片的色调调整本集', fixedProjectId: second.id }).projectId, second.id);
    const numberedTitle = { id: 'numeric', title: '倒数第3集计划2026' };
    const numericSecond = { ...numberedTitle, id: 'numeric-second', parentProjectId: numberedTitle.id, episodeNumber: 2 };
    assert.equal(routeAssistantEpisode({ projects: [numberedTitle, numericSecond], text: '倒数第3集计划2026 / 第2集：快速查看进度' }).projectId, numericSecond.id);
    assert.match(routeAssistantEpisode({ projects: [numberedTitle, numericSecond], text: '倒数第3集计划2026 / 第1集：生成', fixedProjectId: numericSecond.id }).error!, /固定关联/);
});
test('助手轻量导航支持无title的raw child；任务查询区分根全组、本集与共享图片', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-assistant-episode-tools-'));
    const store = new Store(directory);
    try {
        const complete = (id: string, episodeNumber: number): ProductionProject => ({ id, title: '雨夜', ...(id !== 'root' ? { parentProjectId: 'root' } : {}), episodeNumber, episodeTitle: `第${episodeNumber}集`, brief: '', styleGoal: '', aspectRatio: '16:9', script: id === 'root' ? '第一集全文不应加载' : '第二集剧情', scriptRevisions: [], assets: [], shots: [], references: [], timeline: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now' });
        const projects = [complete('root', 1), complete('second', 2)];
        store.put('project', 'root', projects[0]);
        store.put('project', 'second', { id: 'second', parentProjectId: 'root', episodeNumber: 2, script: '第二集剧情', updatedAt: 'now' });
        const nav = assistantEpisodeIndex(store);
        assert.equal(nav.find(project => project.id === 'second')?.title, '雨夜');
        assert.doesNotMatch(JSON.stringify(nav), /全文|剧情|script/);
        assert.equal(routeAssistantEpisode({ projects: nav, text: '雨夜 / 第2集：快速查看进度' }).projectId, 'second');
        for (const [id, projectId, kind] of [['ep1-video', 'root', 'video'], ['ep2-video', 'second', 'video'], ['shared-image', 'second', 'image']] as const) {
            store.put('task', id, { id, projectId, kind, status: 'running', prompt: '', inputRevisionIds: [], createdAt: 'now', updatedAt: 'now' });
        }
        const loaded: string[] = [];
        const runtime = { store, root: directory, projectRoot: (id: string) => path.join(directory, id), getProject: (id: string) => { loaded.push(id); return projects.find(project => project.id === id)!; }, settings: { image: {}, video: {} }, options: { core: { call: async () => ({ skills: [], jobs: [], releases: [] }) } } } as unknown as ProductionRuntime;
        const tools = createAssistantTools(runtime, async () => { throw new Error('不得提交制作'); });
        const group = await tools.execute('tasks.list', { projectId: 'root' }, { senderId: 'unselected' });
        assert.deepEqual(new Set((group.value as ProductionTask[]).map(task => task.id)), new Set(['ep1-video', 'ep2-video', 'shared-image']));
        const ep1 = await tools.execute('tasks.list', {}, { senderId: 'fixed', projectId: 'root', fixedProjectId: 'root' });
        assert.deepEqual(new Set((ep1.value as ProductionTask[]).map(task => task.id)), new Set(['ep1-video', 'shared-image']));
        const ep2 = await tools.execute('tasks.list', {}, { senderId: 'fixed', projectId: 'second', fixedProjectId: 'second' });
        assert.deepEqual(new Set((ep2.value as ProductionTask[]).map(task => task.id)), new Set(['ep2-video', 'shared-image']));
        await assert.rejects(tools.execute('tasks.list', { projectId: 'root', episodeId: 'other' }, { senderId: 'fixed', projectId: 'root', fixedProjectId: 'root' }), /只能读取当前集/);
        loaded.length = 0;
        const context = await tools.context('second');
        assert.deepEqual(loaded, ['second'], '导航只查轻量字段，不能读取其他集全文');
        assert.doesNotMatch(JSON.stringify(context), /第一集全文/);
        assert.match(JSON.stringify(context), /第二集剧情/);
        assert.deepEqual(((context as {
            tasks: ProductionTask[];
        }).tasks).map(task => task.id).sort(), ['ep2-video', 'shared-image']);
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
async function until(check: () => Promise<boolean> | boolean) {
    for (let attempt = 0; attempt < 300; attempt++) {
        if (await check())
            return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('分集对话未完成');
}
test('真实业务：微信明确选集、桌面对话固定ID、模型创建分集目录和本集资料隔离', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-assistant-episodes-'));
    const secret = { get: async () => undefined, set: async () => { } };
    const prompts: string[] = [];
    const decisions: Array<{
        kind: string;
        action: string;
        input: string;
        message: string;
        attachments: string;
    }> = [];
    let service: Awaited<ReturnType<typeof createProductionService>> | undefined;
    const decision = (kind: string, action = '', input: Record<string, unknown> = {}, message = '') => ({ kind, action, input: JSON.stringify(input), message, attachments: 'none' });
    try {
        service = await createProductionService({ dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secret, wechatSecrets: secret, emit() { }, core: {
                call: async (action) => { assert.equal(action, 'bootstrap'); return { skills: [], jobs: [], releases: [] }; },
                runProduction: async () => { throw new Error('不得启动付费媒体生成'); },
                runConversation: async (_directory, prompt) => {
                    prompts.push(prompt);
                    const next = decisions.shift();
                    assert.ok(next, '不应额外调用模型');
                    const pending = /当前候选消息标识：(\[[^\n]*\])。预览/.exec(prompt);
                    if (next.kind === 'reply' && pending)
                        next.input = JSON.stringify({ resolvedRequestIds: JSON.parse(pending[1]) });
                    return { text: JSON.stringify(next) };
                },
            }, createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }), sendTo: async () => { } }) });
        const project = await service.dispatch({ action: 'projects.create', payload: { title: '星河' } }) as ProductionProject;
        const episode = await service.dispatch({ action: 'episodes.create', payload: { projectId: project.id, title: '返程' } }) as ProductionProject;
        await service.dispatch({ action: 'scripts.save', payload: { projectId: project.id, text: '第一集专属资料，不得自动拼进另一集上下文。' } });
        await service.dispatch({ action: 'scripts.save', payload: { projectId: episode.id, text: '第二集专属资料：列车到站。' } });
        const missing = await service.assistant!.handle({ senderId: 'mock-wechat', text: '星河 / 第3集：生成资产' });
        assert.match(missing.text, /还没有第3集/);
        assert.equal(prompts.length, 0);
        const ambiguous = await service.assistant!.handle({ senderId: 'mock-wechat', text: '星河：生成资产' });
        assert.match(ambiguous.text, /请选择.*集数/);
        assert.equal(prompts.length, 0);
        const selected = await service.assistant!.handle({ senderId: 'mock-wechat', text: '星河 / 第二集' });
        assert.equal(selected.projectId, episode.id);
        assert.match(selected.text, /星河 \/ 第2集 · 返程/);
        decisions.push(decision('tool', 'projects.get', { scope: 'script' }), decision('reply', '', {}, '本集剧本已读取。'));
        const quick = await service.assistant!.handle({ senderId: 'mock-wechat', text: '快速查看剧本' });
        assert.equal(quick.projectId, episode.id);
        assert.match(quick.text, /第二集专属资料/);
        assert.doesNotMatch(quick.text, /第一集专属资料/);
        const conflictQuote = await service.assistant!.handle({ senderId: 'mock-wechat', text: '第1集：生成视频', replyContext: { text: '', projectId: episode.id } });
        assert.match(conflictQuote.text, /固定关联.*第2集/);
        assert.equal(prompts.length, 2, '旧快捷短语也由模型读取真实内容，不绕过制作助手');
        const chat = await service.dispatch({ action: 'conversations.create', payload: { projectId: episode.id } }) as AssistantChat;
        const firstChat = await service.dispatch({ action: 'conversations.create', payload: { projectId: project.id } }) as AssistantChat;
        const read = async () => await service!.dispatch({ action: 'conversations.get', payload: { id: chat.id } }) as AssistantChatPage;
        decisions.push(decision('reply', '', {}, '本集资料已读取。'));
        await service.dispatch({ action: 'conversations.message', payload: { id: chat.id, text: '说明当前集剧情，不开始生成', requestId: 'episode-scope' } });
        await until(async () => (await read()).messages.some(message => message.role === 'assistant'));
        assert.match(prompts[2], /第二集专属资料/);
        assert.doesNotMatch(prompts[2], /第一集专属资料/);
        assert.match(prompts[2], /episodes\.list/);
        assert.equal((await read()).conversation.projectId, episode.id);
        assert.equal((await service.dispatch({ action: 'conversations.get', payload: { id: firstChat.id } }) as AssistantChatPage).messages.length, 0);
        await service.dispatch({ action: 'conversations.message', payload: { id: chat.id, text: '第1集：把视频生成出来', requestId: 'cannot-rebind' } });
        await until(async () => (await read()).messages.some(message => message.text.includes('固定关联'))).catch(async (error) => { throw new Error(`${error}\n${JSON.stringify(await read())}\n${JSON.stringify(service!.assistant!.status())}`); });
        assert.equal(prompts.length, 3);
        decisions.push(decision('tool', 'projects.select', { projectId: project.id }), decision('reply', '', {}, '本对话固定关联当前集。'));
        await service.dispatch({ action: 'conversations.message', payload: { id: chat.id, text: '检查当前对话范围', requestId: 'guard-switch' } });
        await until(async () => (await read()).messages.some(message => message.text.includes('本对话固定关联当前集。')));
        const currentChat = await read();
        assert.equal(service.assistant!.status().find(session => session.id === currentChat.conversation.sessionId)?.projectId, episode.id);
        decisions.push(decision('tool', 'episodes.list', { projectId: episode.id }), decision('reply', '', {}, '分集目录已读取。'));
        await service.dispatch({ action: 'conversations.message', payload: { id: chat.id, text: '查看各集目录', requestId: 'episode-list' } });
        await until(async () => (await read()).messages.some(message => message.text.includes('分集目录已读取')));
        assert.match(prompts.at(-1)!, /返程/);
        assert.doesNotMatch(prompts.at(-1)!, /第一集专属资料/);
        decisions.push(decision('tool', 'episodes.create', { projectId: episode.id, title: '终点' }), decision('reply', '', {}, '新一集已建立。'));
        await service.dispatch({ action: 'conversations.message', payload: { id: chat.id, text: '在这个项目新增一集，集名终点', requestId: 'episode-create' } });
        await until(async () => (await read()).messages.some(message => message.text.includes('新一集已建立')));
        const episodes = await service.dispatch({ action: 'episodes.list', payload: { projectId: project.id } }) as {
            episodes: {
                id: string;
                number: number;
                title: string;
            }[];
        };
        assert.deepEqual(episodes.episodes.map(item => item.number), [1, 2, 3]);
        assert.equal((await read()).conversation.projectId, episode.id);
        const state = await service.dispatch({ action: 'state' }) as ProductionState;
        assert.equal(state.projects.find(item => item.id === project.id)!.script, '第一集专属资料，不得自动拼进另一集上下文。');
        assert.equal(state.projects.find(item => item.id === episode.id)!.script, '第二集专属资料：列车到站。');
        assert.equal(prompts.some(prompt => prompt.includes('第一集专属资料')), false);
    }
    finally {
        service?.close();
        if (service)
            await until(() => !service!.assistant!.isBusy());
        await fs.rm(directory, { recursive: true, force: true });
    }
});
