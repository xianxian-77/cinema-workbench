/** Shared by the desktop host and the standalone video director resources. */
export function normalizeFrameCameraConstraints(settings) {
  const result = {};
  const {maxShotSeconds, minSpecialShotPercent} = settings ?? {};
  if (maxShotSeconds != null) {
    if (!Number.isFinite(maxShotSeconds) || maxShotSeconds < 1 || maxShotSeconds > 120) throw new Error('单镜最长时长须为 1–120 秒，可填写小数');
    result.maxShotSeconds = maxShotSeconds;
  }
  if (minSpecialShotPercent != null) {
    if (!Number.isFinite(minSpecialShotPercent) || minSpecialShotPercent < 0 || minSpecialShotPercent > 100) throw new Error('特殊机位最低镜数占比必须是 0–100 之间的有限百分数');
    result.minSpecialShotPercent = minSpecialShotPercent;
  }
  return result;
}

export function frameCameraConstraintInstructions(settings = {}) {
  const limits = normalizeFrameCameraConstraints(settings);
  const parts = [];
  if (limits.maxShotSeconds !== undefined) parts.push(`每一镜时长上限为 ${limits.maxShotSeconds} 秒，从一次切镜算到下次切镜。`);
  if (limits.minSpecialShotPercent > 0) parts.push(`特殊机位至少占总镜数的 ${limits.minSpecialShotPercent}%，所需镜数向上取整，每镜最多计一次。特殊镜头在摄影正文写清机位与观察目标的空间关系，并在镜头顶层附 special_camera：kind 填 reflection（借镜面或倒影看见目标）、aperture（从孔缝或遮挡物内向外取景）、attached（相机固定于运动物并随它移动）或 nonhuman_pov（从非人角色或器物自身看向目标）。anchor、target 分别逐字摘录本镜摄影文字里的具体参照物和目标，relation 逐字摘录同一摄影字段内同时包含 anchor、target 并说明机位如何取景的一段话。nonhuman_pov 另填 anchor_kind 为 nonhuman 或 object。普通镜头可省略 special_camera；低角度、特写或运镜速度本身不计数。`);
  return parts.join('\n');
}

const cameraFields = ['position','framing','movement','focus','viewpoint','path_and_target','focus_and_readability','shot_size','camera_angle','camera_movement'];
const normalized = value => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase() : '';
const placeholder = /^(?:镜面|反射面|孔缝|遮挡物|移动物体|非人类|器物|机位|特殊机位|主体|目标|物体|载体|参照物|观察点|人物|对象|无|无关|待定|n\/a|subject|target|anchor|object|special camera)$/iu;
const declined = /(?:不(?:通过|透过|采用|使用|借助|随|跟|从|以|经由|看|固定|附着|贴附|向外)|未(?:采用|使用|通过|固定|附着|贴附)|取消|避免使用|without|do(?:es)? not|never|instead of)/iu;
function povOrigin(relation, anchor) {
  const position = /^(?:(?:自身|本身)的?|的)位置/u;
  const offset = /^\s*(?:的\s*)?(?:旁|边|附近|近旁|邻近|左侧|右侧|上方|下方|背后|前方|nearby\b)/iu;
  let origin;
  for (const suffix of relation.split(`从${anchor}`).slice(1)) {
    const location = position.exec(suffix);
    if (offset.test(suffix.slice(location?.[0].length ?? 0))) return 'nearby';
    if (location) origin = 'exact';
  }
  return origin;
}

const categoryRepair = {
  reflection: '明确反射表面及画面里通过该反射看见的目标，仅透过透明材质不成立',
  aperture: '明确前景中实际遮挡视野的开口、遮挡边缘或缝隙，以及被它框取的目标；坐在物体下方或隔着透明材质观察均不足以证明',
  attached: '明确相机实际固定于哪件运动载体，并随它产生什么位移，跟拍和靠近不算固定',
  nonhuman_pov: '明确相机就是器物或非人主体的视点，写出视线方向和所见目标，附近同高度不能替代其自身视点',
};

function specialCameraProblem(shot) {
  const evidence = shot?.special_camera;
  if (!evidence || typeof evidence !== 'object') return '普通镜头，未申报特殊机位';
  const anchor = normalized(evidence.anchor), target = normalized(evidence.target), relation = normalized(evidence.relation);
  if (!anchor || !target || !relation || anchor === target || placeholder.test(anchor) || placeholder.test(target)) return '需要具体且不同的参照物与目标，以及它们之间的取景关系';
  const camera = shot.camera ?? shot;
  const fields = typeof camera === 'string' ? [normalized(camera)] : cameraFields.map(key => normalized(camera?.[key]));
  if (![anchor,target,relation].every(quote => fields.some(field => field.includes(quote)))) return '取景关系、参照物和目标必须逐字引自本镜摄影字段';
  if (!relation.includes(anchor) || !relation.includes(target)) return '同一句取景关系必须同时包含参照物和目标';
  if (declined.test(relation)) return '引用句否定了该取景关系';
  // Require a camera-to-anchor relationship in the cited shot. A category tag,
  // the presence of a reflective prop, or a word in the action text is insufficient.
  let valid;
  switch (evidence.kind) {
    case 'reflection':
      valid = /(?:摄影机|相机|镜头|机位|画面|取景|框|从|借|通过|透过|camera|lens|view|fram)/iu.test(relation)
        && /(?:镜面|镜中|镜里|镜内|倒影|反光|反射|映出|映着|映在|映照|reflection|reflects?|mirrored)/iu.test(relation)
        && /(?:取景|框住|框取|看见|看到|观察|望见|捕捉|只拍|拍到|映出|映着|reflects?|shows?|fram(?:es?|ed|ing)|sees?)/iu.test(relation);
      break;
    case 'aperture':
      valid = /(?:孔|缝|隙|开口|洞|夹层|遮挡|格栅|狭口|aperture|opening|gap|slit|keyhole|grille)/iu.test(relation)
        && /(?:从|隔着|隔著|经由|透过|穿过|朝外|向外|通过|through|from (?:inside|within)|out (?:of|through))/iu.test(relation)
        && /(?:框|取景|望|看|观|拍|窥|对准|fram(?:es?|ed|ing)|look|see|aim)/iu.test(relation);
      break;
    case 'attached':
      valid = /(?:附着|贴附|固定在|固定于|架在|装在|装上|绑在|绑于|系在|吸附|挂在|绑缚|固连|mount(?:ed)?|attach(?:ed)?|strap(?:ped)?|fasten(?:ed)?)/iu.test(relation)
        && /(?:随|同步|一起|带动|一同|carried|moves? with|travels? with|rides? with)/iu.test(relation);
      break;
    case 'nonhuman_pov': {
      const origin = povOrigin(relation,anchor);
      valid = ['nonhuman','object'].includes(evidence.anchor_kind) && origin !== 'nearby'
        && (/(?:主观|第一人称|第一视角|视点|视角|眼中|眼里|目光|以其眼|眼部|pov|point of view|perspective|through .+ eyes)/iu.test(relation)
          || origin === 'exact' || relation.includes(`从${anchor}的视线`))
        && /(?:看|望|瞄|朝向|对准|正对|观察|盯|凝视|朝前拍|向前拍|向外拍|look|see|face[sd]?|aim|watch)/iu.test(relation);
      break;
    }
    default:
      return '未知的特殊机位类别';
  }
  return valid ? undefined : categoryRepair[evidence.kind];
}

// Internal repair feedback is grouped by cause to stay compact even for long scripts.
export function frameCameraRepairFeedback(shots, settings, requiredShots) {
  if (!(settings.minSpecialShotPercent > 0) || !Array.isArray(shots) || !shots.length) return '';
  const review = reviewFrameCameraConstraints(shots, settings);
  const missing = (requiredShots ?? review.requiredSpecialShotCount) - review.specialShotCount;
  if (missing <= 0) return '';
  const groups = new Map();
  for (const [index, shot] of shots.entries()) {
    const problem = specialCameraProblem(shot);
    if (!problem) continue;
    if (!groups.has(problem)) groups.set(problem, []);
    groups.get(problem).push(shot?.id || `第${index + 1}镜`);
  }
  const findings = Array.from(groups, ([reason, ids]) => `${ids.join('、')}：${reason}`);
  return ['摄影依据复核，还差 ' + missing + ' 镜。根据本镜剧情与已有物体重新设计可见的观察关系，保留已经达标的镜头，仅改标签或添加术语不能完成修复。', ...findings].join('\n');
}

export function requiredFrameSpecialShotCount(shotCount, percent) {
  const quota = percent * shotCount / 100;
  const nearest = Math.round(quota);
  return nearest > 0 && Math.abs(quota - nearest) <= Number.EPSILON * Math.max(1, nearest)
    ? nearest : Math.ceil(quota);
}

export function reviewFrameCameraConstraints(shots, settings = {}) {
  const limits = normalizeFrameCameraConstraints(settings);
  const shotCount = shots.length;
  const requiredSpecialShotCount = requiredFrameSpecialShotCount(shotCount, limits.minSpecialShotPercent || 0);
  const issues = [];
  let specialShotCount = 0;
  for (const [i, shot] of shots.entries()) {
    if (limits.maxShotSeconds !== undefined) {
      const duration = shot?.duration_sec;
      const label = shot?.id ? `第 ${i + 1} 镜（${shot.id}）` : `第 ${i + 1} 镜`;
      if (!Number.isFinite(duration) || duration <= 0) issues.push(label + '缺少有效的单镜时长');
      else if (duration - limits.maxShotSeconds > 4 * Number.EPSILON * Math.max(duration, limits.maxShotSeconds)) {
        issues.push(`${label}时长 ${duration} 秒，超过设定的单镜上限 ${limits.maxShotSeconds} 秒`);
      }
    }
    if (!specialCameraProblem(shot)) specialShotCount++;
  }
  if (!shotCount && (limits.maxShotSeconds !== undefined || limits.minSpecialShotPercent > 0)) issues.push('没有可核对摄影约束的镜头');
  if (specialShotCount < requiredSpecialShotCount) issues.push(`特殊机位有摄影关系依据的镜头为 ${specialShotCount}/${shotCount}，按 ${limits.minSpecialShotPercent}% 至少需要 ${requiredSpecialShotCount} 镜`);
  return {shotCount, specialShotCount, requiredSpecialShotCount, issues};
}
