import path from 'node:path';
import {ensure} from './files';

export function modelExecutionPolicy(request: {directory: string; readOnly?: boolean; conversationConfigDirectory?: string}) {
  const configDirectory = request.conversationConfigDirectory || (!request.readOnly ? path.join(request.directory, '.studio', 'codex') : undefined);
  ensure(configDirectory && path.isAbsolute(configDirectory), '执行器缺少隔离配置目录');
  const features = {
    apps: false, plugins: false, multi_agent: false, browser_use: false, computer_use: false,
    in_app_browser: false, image_generation: false, skip_host_skill_discovery: true,
    ...(request.readOnly ? {shell_tool: false, unified_exec: false, view_image: false} : {}),
  };
  return {configDirectory, features, sandboxMode: request.readOnly ? 'read-only' as const : 'workspace-write' as const};
}
