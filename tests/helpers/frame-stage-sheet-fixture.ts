import type { FrameStageSheet } from '../../src/shared/frame-types';

export function classroomStageSheet(): FrameStageSheet {
    return {
        worldStyle: '自然光下的普通教室，保留真实比例。',
        synopsis: { time: '清晨', location: '教室', events: '女孩进门开窗，把笔记本放在桌上。', lighting: '窗外晨光', environment: '桌椅安静地排列着。' },
        locations: [{ name: '教室', space: '入口和窗户隔着两排桌椅。', details: '桌面呈浅木色。' }],
        props: [{ name: '笔记本', form: '纸质软封面', functionDetails: '合拢后平放在桌上。' }],
        stages: [
            { name: '推开窗户', event: '女孩进门后打开窗户。', visual: '晨光落到座位旁。', performance: '她抬手轻推窗框。', sourceIds: ['S001'] },
            { name: '放下笔记本', event: '女孩说完话后把笔记本放到桌上。', visual: '笔记本贴在木桌表面。', performance: '她俯身松开手。', sourceIds: ['S002'] },
        ],
    };
}

export function stationStageSheet(): FrameStageSheet {
    return {
        worldStyle: '夜间车站，实景比例与低反差光线。',
        synopsis: { time: '夜晚', location: '候车室和车站门口', events: '林夏从候车室走到车站门口，发现对方还没走。', lighting: '室内顶灯和车灯', environment: '室内长椅与门外车道相接。' },
        locations: [{ name: '候车室', space: '长椅朝向出口。', details: '门外能看到班车灯光。' }],
        props: [{ name: '折伞', form: '收拢的布面伞', functionDetails: '放在长椅上，随后被拿起。' }],
        stages: [
            { name: '留在长椅旁', event: '林夏把折伞放在长椅上，打算继续等车。', visual: '折伞横放在座面。', performance: '她望向门外。', sourceIds: ['S002', 'S003'] },
            { name: '走到车站门口', event: '林夏拿伞出门，发现对方也还在。', visual: '班车灯光扫过她的脸。', performance: '她在门口停步。', sourceIds: ['S005', 'S006'] },
        ],
    };
}
