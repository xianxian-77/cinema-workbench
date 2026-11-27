export function assistantActionLabel(action?: string): string | undefined {
  if (!action) return undefined;
  const labels: Record<string, string> = {
    planner: '正在分析下一步操作', 'planner-queue': '正在等待模型执行名额',
    'execution.plan': '正在调整项目执行计划',
    'storage.verify': '正在核验项目文件与NAS连接', 'storage.backups': '正在读取项目备份',
    'storage.catalog': '正在查找NAS中的项目备份', 'storage.backup': '正在校验并备份项目',
    'storage.restore': '正在恢复为独立新项目', 'storage.releases':'正在读取固定项目版本','storage.publish':'正在核验并发布固定版本','storage.import':'正在导入独立项目副本', 'video.probe': '正在检查视频服务连接',
    'scripts.generate': '正在拆解剧本、编写资产方案与分镜脚本', 'scripts.import': '正在读取剧本文档',
    'products.inspect': '正在检查当前制作产物', 'skills.inspect': '正在检查Skill内容与证据',
    'skills.bind': '正在保存项目的独立Skill版本', 'training.start': '正在提交风格研究任务',
    'assets.generate': '正在提交素材生成', 'assets.update': '正在修改资产方案',
    'videos.generate': '正在提交镜头视频生成', 'movies.search': '正在查找对标影片',
    'movies.detail': '正在读取影片资料', 'timelines.export': '正在导出成片',
  };
  return labels[action] || '正在执行当前制作步骤';
}
