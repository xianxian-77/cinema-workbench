# 源筑接入边界

## 已核对的基线

用户提供 `Skill与代码变更-20261102.zip`，manifest 声明源码提交 `19393f5c9920927e37e13c0f352bb9e5430d5c59`。以下事实来自该快照；实施前重新核对真实代码版本，不冒充当前运行应用已经一致。

- `src/shared/frame-types.ts:4`：六阶段是 script/shots/assets/prompts/video/edit；白模适合作为 prompts 内可选旁路，不设第七强制阶段。
- `src/renderer/production/frame/FrameProgram.tsx`：当前方案/片段与版本编辑入口。
- `src/main/production/frame/prompts.ts:20`、`:150`：生成任务保存结构化段落；`:158` 以后保存正式 program 时只保留 prompt、duration 和来源引用等。
- `src/shared/frame-types.ts:50`：正式 `FrameVideoSegment` 没有完整结构化摄影时间线；手改后不能把原任务计划当作当前真源。
- `src/main/production/frame/production-context.ts:12`：已允许在当前目标内重排建议时长/切点，保护剧情与明确锁定项。
- `src/main/core/index.ts:1123`、`core/model.ts:191`：已存在内置 Codex，当前文字创作为只读用途。
- `src/main/core/model.ts:145`、`:235`：通用命令事件中有 Blender/桌面应用拦截；仅把 readOnly 改成 false 不构成白模执行能力。
- `src/main/production/frame/video.ts:98`、`src/shared/production-types.ts:381`：现提交以图片为输入；预演视频参考需新增真实适配，不能凭文字声称已发送。

## 已确定设计

当前提示词方案 → 可选白模任务 → 内置 Codex 编制/制作 → Blender 烘焙与渲染 → 审片 → 采用修订为新版提示词 / 采用对应运动参考。

复用内置 Codex 的二进制和模型配置。方法资源建议放 `resources/frame/content/blender-previs/`，由宿主显式加载 Skill、契约、schema 及真实精度图片。不是安装到用户级 Skill 目录便能自动接入，也不是放进所有创作阶段都会读取的电影风格包。

需要新增专用预演任务/工作目录/执行策略与后台 Blender 调用；普通 runFrame 和训练任务保持原用途。任务状态、恢复、修复预算、取消和真实日志由宿主管理。宿主在进程启动前校验路径与能力，不依赖启动后的命令事件发现越界。

白模精度仅作用于代理。项目完整风格仍保留，但按阶段职责解释：正式造型不能因预演简化而被改掉，图片制图排版要求不能误用在影片中。

实际视频参考需增加适配器/参数/限额和输入签名。是否支持由安装的工具及当前模型能力决定；未适配时保留审片产物并明确缺项，不默默把MP4塞到图片参数。

实现时以本文件和契约定位接入点，再核对实际代码；任务书必须针对当前副本生成，不能将历史快照行号当作实时状态。本 Skill 可独立用于任务编制、本地制作和提示词回流，用户级安装不代表源筑内部已加载。
