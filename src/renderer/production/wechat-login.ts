import type {WechatLoginStatus} from '../../shared/production-types';

export function wechatLoginError(message: string): string {
  if (/timeout|timed out|超时/i.test(message)) return '微信响应超时，请重新检查或刷新二维码。';
  if (/fetch|network|ECONN|ENOTFOUND/i.test(message)) return '暂时无法连接微信，请检查网络后重试。';
  return '微信连接暂时不可用，请重试。';
}

export function monitorWechatLogin({check, onUpdate, onError, active, interval = 1800}: {
  check: () => Promise<WechatLoginStatus | undefined>;
  onUpdate: (result: WechatLoginStatus) => void;
  onError: (message: string) => void;
  active: () => boolean;
  interval?: number;
}) {
  let stopped = false;
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const query = async () => {
    if (stopped || checking || !active()) return;
    if (timer) clearTimeout(timer);
    checking = true;
    try {
      const result = await check();
      if (stopped) return;
      if (!result) throw new Error('未能查询微信授权，请重新检查。');
      const finished = result.connected || ['expired', 'blocked', 'cancelled'].includes(result.status || '');
      if (finished) stopped = true;
      onUpdate(result);
    } catch (error) {
      if (!stopped) {
        stopped = true;
        onError(error instanceof Error ? error.message : '查询失败，请重新检查。');
      }
    } finally {
      checking = false;
      if (!stopped && active()) timer = setTimeout(() => {void query();}, interval);
    }
  };
  void query();
  return {
    resume: () => {void query();},
    stop: () => {stopped = true; if (timer) clearTimeout(timer);},
  };
}
