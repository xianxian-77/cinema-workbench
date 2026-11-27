export {isLocalMediaPreparation} from '../../shared/task-state';

export class MediaPreparationPausedError extends Error {
  constructor() {super('已暂停生成准备，继续时会重新应用当前项目 Skill'); this.name = 'MediaPreparationPausedError';}
}
