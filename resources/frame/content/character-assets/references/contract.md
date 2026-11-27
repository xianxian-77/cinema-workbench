# 请求与输出

请求字段以 `assets/request.schema.json` 为准；`mode` 固定为 `identity`。`subject` 包含 `name` 与 `description`，另有 `notes`、`genre`、`story`、`visual_style`、`visual_references` 和可选 `project_style`。

参考图元数据为 `{id,type,name,note}`，type 为 character、scene 或 form。调用端必须按 id 附上实际图片；不能把元数据、文件名或链接当成已看过的图片。只采用 note 指定的用途。

输出字段为 `schema_version, mode, card_standard_version, title, character_profile, visual_setting, character_setting, scene_setting, image_text_policy, prompt, frames, poster_prompt, post_text, layout, card_sections, reference_application`。字段结构以 `assets/output.schema.json` 为准。`schema_version` 固定为 `1.0`，`card_standard_version` 固定为 `character-card-v2`。`image_text_policy` 默认为 `controlled_character_card_labels`；只有用户明确要求图内无文字时才使用 `no_text_numbers_labels`。

`title` 使用角色名与 `CHARACTER CARD` 组成的主标题，可附中文角色名。`character_profile` 保存角色名、定位、性格、2–6 项特点、3–8 个关键词和当前项目厘米尺寸；卡面默认显示五类资料，尺寸作为可选技术资料行或图外元数据，数值必须来自当前项目尺寸锁。

`frames` 是同一张完整角色设定卡内的 15–18 个设计区域，不是等尺寸四宫格或剧情时间线。前 15 个区域固定为：1 主形象；2 正视图；3 严格侧视图；4 后视图；5–8 四种表情；9–12 四种动作；13–15 三处细节（至少覆盖眼部或头部感知结构、表面材质或纹理、腹面/尾端/连接结构中的实际可见特征）。16–18 只在角色结构确实需要时补充。`card_sections` 必须分别声明主形象、三视图、表情展示、动作参考、细节特写的双语标题及真实 `frame_numbers`。`layout` 记录左侧资料与主形象、右上三视图、右侧表情、左下动作、右下细节的排布。`post_text.items` 与设计区域对应并保存与图内标注一致的后期文字。`reference_application` 对每张实际附图恰好一条，区域号必须真实存在。无图时数组为空，不补造参考来源。

主形象是下游整张角色卡的识别中心，必须能独立识别角色：角色本体完整、姿态与支撑可读，区域内不得出现会遮挡身份的说明、边框、水印或其他角色。头身比、眼部与眼睑、口器曲度、触角、翅鞘连接、足数/足型和连接关系以实际采用参考为准，不按物种常识或画风偏好重新标准化。

`frames[].prompt` 必须含有具体的分区画面描述，可以用简洁的短句。三项设定、分区说明、视觉重点和参考图备注也可以简洁表达。整卡构图和各区必要的视觉细节写入整卡 `prompt`，该字段由宿主直接用于生图。`poster_prompt` 保存可独立使用的海报备选提示词，准确交代版式与标注即可。

`prompt` 和 `poster_prompt` 均为完整、自足的正向生图提示词，不写“沿用上文”或依赖其他字段自动拼接，也不输出负面提示词。默认图内使用 `title`、`character_profile`、`card_sections` 和 `frames[].name` 明确给出的角色标题、资料栏、双语分区标题与子图标签。用户明确要求无字时，正向提示词直接描述干净画面并设置 `no_text_numbers_labels`。计划通过格式检查不等于图片已经生成或视觉结果已经通过。
