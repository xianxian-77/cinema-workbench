// Asset-board instructions describe how a reference image was made, not what
// may happen in a film. Keep this projection pure; saved assets stay untouched.
const clauses = text => String(text || '').split(/[。；;\n]+/u).map(part => part.trim()).filter(Boolean);
const unique = parts => [...new Set(parts.map(part => part.replace(/[，,\s]+$/u, '').trim()).filter(Boolean))];
const videoScope = /(?:视频|成片|全片|本段|当前镜头|镜头中|影片中)/u;
const handIdentity = text => /人手|手部|掌心|手背/u.test(text);
const emptyBoard = /(?:不(?:要)?(?:添加|出现|绘制|生成|画)|禁止(?:添加|出现|绘制)?|无)(?:任何)?(?:人手|手部|手|人物|角色|剧情)(?:[、，,\/或及与和]*(?:人手|手部|手|人物|角色|剧情))*(?![\u3400-\u9fff])/gu;

export function videoReferenceText(value, {kind, hand = false} = {}) {
  let explicitVideo = false;
  return unique(clauses(value).flatMap(part => {
    if (/^(?:视频|成片|全片|本段)(?:用途|要求|限制|排除项)?[:：]/u.test(part)) explicitVideo = true;
    if (/^(?:资产|生图|制图)(?:用途|要求|限制)?[:：]/u.test(part)) explicitVideo = false;
    if (explicitVideo || videoScope.test(part)) return [part];
    // Hand poses on a reference sheet establish anatomy, not mandatory action.
    if (hand && /搬|托(?:住|起|举|盒)|抓取|端起|拿起|伸向|移动.*盒/u.test(part) && !/禁止|不得|不要|不能/u.test(part)) return [];
    const clean = part.replace(emptyBoard, '').replace(/(?:纯)?空场景(?:参考)?(?:图|板)?/gu, '').replace(/(?:^|[，,])\s*(?:仅|只)?(?:制作|生成|绘制).{0,12}(?:九宫格|四视图|资产板|参考板)/gu, '');
    if (kind === 'scene' && /九宫格|九格|各格|解析图|参考板|机位图标|辅助线/u.test(clean)) return [];
    return [clean.replace(/^[，,、\s]+|[，,、\s]+$/gu, '')];
  })).join('；');
}

export function projectVideoReference(asset, notes = '', index = 0) {
  const hand = asset.kind === 'character' && handIdentity(asset.name + '\n' + asset.description);
  const role = asset.purpose === 'atmosphere' ? '仅参考本集光影、色彩与情绪；角色身份由角色图确定'
    : hand ? '仅固定同一人物的手部身份与可见结构，是否出场及动作由本段原稿决定'
    : asset.kind === 'character' ? '角色身份与可见身体结构参考，按本段原稿表演'
    : asset.kind === 'scene' ? '同一空间的布局、材质与光线参考；若卡内含全景和多个角度，先用全景建立边界，再用侧向、反向、细节或俯视角度核对同一布局，按剧情重新设计机位'
    : asset.kind === 'prop' ? '同一道具的外形、材质、尺度与组成参考，使用动作按本段原稿'
    : '按本段剧情采用图中可见特征';
  const settings = {kind:asset.kind,hand};
  const descriptions = hand ? '以实际附图保持手部外形、肤色、纹理与可见身体结构' : videoReferenceText(asset.description, settings);
  const requested = videoReferenceText(notes, settings);
  return {id:asset.id,alias:'@图片'+(index+1),kind:asset.kind,subject:asset.name,purpose:role,
    adopt:unique([descriptions,requested]).join('；') || '采用实际附图中与本段用途相符的可见特征',
    exclude:'不照搬参考图的排版、分格、文字、箭头或机位符号；不直接复制参考图构图与视角'};
}

export function compactVideoReferenceBinding(binding, reference) {
  // These exact strings are emitted by projectVideoReference above. This is
  // presentation-only shortening, not keyword-based interpretation of rules.
  // A modified/custom purpose (even a one-character change) stays verbatim.
  const purposes = new Map([
    ['仅参考本集光影、色彩与情绪；角色身份由角色图确定', '仅光影/色彩/情绪；身份依角色图'],
    ['仅固定同一人物的手部身份与可见结构，是否出场及动作由本段原稿决定', '同一人手身份/可见结构；出场及动作依本段原稿'],
    ['角色身份与可见身体结构参考，按本段原稿表演', '身份/可见身体结构；表演依本段原稿'],
    ['同一空间的布局、材质与光线参考；若卡内含全景和多个角度，先用全景建立边界，再用侧向、反向、细节或俯视角度核对同一布局，按剧情重新设计机位', '同一空间布局/材质/光线；全景先建边界，多角度核对同一布局，依剧情重设机位'],
    ['同一道具的外形、材质、尺度与组成参考，使用动作按本段原稿', '同一道具外形/材质/尺度/组成；动作依本段原稿'],
    ['按本段剧情采用图中可见特征', '图中可见特征；依本段剧情'],
  ]);
  const purpose = String(binding.purpose || '');
  // The request projection already separates asset-board instructions. At this
  // point adopt/exclude are video rules: do not re-filter or trim custom text.
  const parts = [binding.subject, purposes.get(purpose) ?? purpose, binding.adopt]
    .map(value => String(value || '')).filter(value => value.length > 0);
  return {text:parts.join('；'),exclude:String(binding.exclude || '')};
}
