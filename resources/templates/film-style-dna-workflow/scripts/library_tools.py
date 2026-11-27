"""Build, verify and package local film-style evidence; never infer image content."""
import argparse
from collections import Counter
from datetime import date
import hashlib
from html import escape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit
import zipfile

BUNDLE = Path(__file__).resolve().parent.parent
MODULES = {
    'lighting': ('光影', '参考帧索引.json', '光影参考库.html', 'card'),
    'composition': ('构图', '构图参考帧索引.json', '构图参考库.html', 'composition_card'),
    'atmosphere': ('情绪色彩氛围', '情绪色彩氛围参考帧索引.json', '情绪色彩氛围参考库.html', 'atmosphere_card'),
    'performance': ('人物表演', '人物表演参考帧索引.json', '人物表演参考库.html', 'performance_card'),
}
DETAIL_FIELDS = {
    'lighting_detail': ('direction', 'quality', 'levels', 'color', 'optical', 'certainty'),
    'lighting_proposal': ('placement', 'rig', 'size', 'fill', 'exposure', 'cct', 'lens', 'filter', 'acceptance', 'status'),
    'composition': ('shot', 'placement', 'layers', 'geometry', 'space', 'relation', 'recipe', 'tags'),
    'atmosphere': ('palette', 'tone', 'setting', 'mechanism', 'reading', 'alternative', 'transfer', 'color_tags', 'mood_tags'),
    'performance': ('posture', 'gaze_face', 'hands_task', 'partner', 'scene_support', 'reading', 'direction', 'limit', 'next_check', 'expression_visibility', 'expression_detail', 'emotional_reading', 'emotional_alternative', 'emotional_direction', 'action_tags', 'relation_tags', 'expression_tags', 'emotion_tags'),
}
LABELS = dict(zip(
    'evidence recipe caution direction quality levels color optical certainty placement rig size fill exposure cct lens filter acceptance status shot layers geometry space relation palette tone setting mechanism reading alternative transfer posture gaze_face hands_task partner scene_support limit next_check expression_visibility expression_detail emotional_reading emotional_alternative emotional_direction'.split(),
    '可见证据 可迁移关系 判断边界 入光方向 光质与遮挡 明暗层次 光色与材质 局部成像 确认程度 位置关系 布光建议 光面与覆盖 补光与负补光 曝光差测试 色温与白平衡 镜头试拍 滤镜试拍 画面验收 证据状态 景别与观看 前中后景 线条与块面 空域与配重 人物关系 颜色落点 冷暖与反差 环境与材质 形式机制 可能读法 替代解释 创作迁移 身体姿态 头眼与可读范围 手物任务 对手任务 场景支撑 判断限制 连续待核验 表情可读等级 眉眼嘴形态 情绪解释 情绪替代读法 情绪创作指令'.split()))
REQUIRED_FILES = (
    'SKILL.md', 'agents/openai.yaml', 'scripts/find_references.py',
    'references/library.json', 'references/来源登记.json', 'references/场景地图.md', 'references/覆盖矩阵.md',
    'references/光影分类草案.md', 'references/构图分类草案.md',
    'references/情绪色彩氛围分类.md', 'references/人物表演分类与观察方法.md',
    'references/场景光影研究.md', 'references/场景构图研究.md',
    'references/场景情绪色彩氛围研究.md', 'references/场景人物表演研究.md',
    'references/逐片研究.md', 'references/风格规则.md',
    'references/光影参数与重建方法.md', 'references/表情与情绪表演方法.md',
    'references/研究与创作规范.md', 'references/MJ提示词适配.md',
    'references/视频光影与调色写法.md', 'references/用户提示词表达经验.md',
    'references/提示词与测试记录.json', 'references/排除与纠错.json',
    'references/快速使用.md', 'references/安装与迁移.md', 'references/交付验收.md',
)
SKIP_PARTS = {'.git', '__pycache__', '.DS_Store', 'work', '.venv', 'node_modules'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def json_text(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + '\n'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def local_file(root, relative):
    require(isinstance(relative, str) and relative and not urlsplit(relative).scheme,
            f'需要包内相对文件路径: {relative!r}')
    require(not Path(relative).is_absolute(), f'不可携带绝对路径: {relative}')
    path = (root / relative).resolve()
    require(path.is_relative_to(root.resolve()) and path.is_file(), f'文件缺失或越界: {relative}')
    require(path.stat().st_size > 0, f'文件为空: {relative}')
    return path


def files(root):
    result = []
    for path in sorted(root.rglob('*')):
        relative = path.relative_to(root)
        if any(part in SKIP_PARTS for part in relative.parts):
            continue
        require(not path.is_symlink(), f'不可打包符号链接: {relative}')
        if path.is_file() and path.suffix not in ('.pyc', '.pyo'):
            require(path.suffix.lower() not in ('.mp4', '.mov', '.mkv', '.webm', '.zip', '.har'),
                    f'请将视频、存档或会话记录移至work目录: {relative}')
            result.append(path)
    return result


def validate_frames(root, frames):
    require(isinstance(frames, list) and len(frames) > 0, '正式库不能没有有效样本')
    ids = [frame.get('id') for frame in frames]
    require(all(isinstance(i, str) and re.fullmatch(r'[A-Za-z0-9-]+', i) for i in ids), 'ID需为稳定字母数字与连字符')
    require(len(ids) == len(set(ids)), '存在重复ID')
    paths = {'image': set(), 'annotated_image': set()}
    paths.update({values[3]: set() for values in MODULES.values()})
    for frame in frames:
        fid = frame['id']
        for key in ('film', 'source_id', 'timecode', 'category', 'scene', 'evidence', 'recipe', 'caution'):
            require(isinstance(frame.get(key), str) and frame[key].strip(), f'{fid} 缺少 {key}')
        require(isinstance(frame.get('source_url'), str), f'{fid} 缺source_url；本地来源可用空字符串并另登记')
        require(isinstance(frame.get('tags'), list) and frame['tags']
                and all(isinstance(tag, str) and tag.strip() for tag in frame['tags']),
                f'{fid} 光影标签须为非空文字列表')
        for key, fields in DETAIL_FIELDS.items():
            block = frame.get(key, {})
            for field in fields:
                value = block.get(field)
                require(isinstance(value, (str, list)) and bool(value), f'{fid} 缺少 {key}.{field}；不适用须说明原因')
                if field == 'tags' or field.endswith('_tags'):
                    require(isinstance(value, list) and all(isinstance(tag, str) and tag.strip() for tag in value), f'{fid} {key}.{field}须为非空文字列表')
                else:
                    require(isinstance(value, str) and value.strip(), f'{fid} {key}.{field}须为文字')
        for key, used in paths.items():
            path = local_file(root, frame.get(key))
            require(path.stem == fid, f'{fid}: {key} 文件名必须同ID: {path.name}')
            require(frame[key] not in used, f'{fid}: 多帧共用 {key} 文件')
            used.add(frame[key])
            if key.endswith('card') or key == 'card':
                require(fid in path.read_text(encoding='utf-8'), f'{key} 与ID不对应: {fid}')
        if frame.get('sha256'):
            require(digest(root / frame['image']) == frame['sha256'], f'原图校验值不符: {fid}')
    for folder, key in (('assets/原始帧', 'image'), ('assets/构图标注', 'annotated_image')):
        actual = {str(p.relative_to(root)) for p in (root / folder).rglob('*') if p.is_file() and p.name != '.DS_Store'}
        require(actual == paths[key], f'{folder} 存在未索引或已排除残留文件: {sorted(actual ^ paths[key])[:8]}')
    card_paths = set().union(*(paths[values[3]] for values in MODULES.values()))
    require(len(card_paths) == 4 * len(frames), '每帧须有4份独立卡')
    actual_cards = {str(p.relative_to(root)) for folder in ('逐帧分析', '构图分析', '情绪色彩氛围分析', '人物表演分析')
                    for p in (root / 'references' / folder).rglob('*.md')}
    require(actual_cards == card_paths, f'分析卡存在未索引或已排除残留: {sorted(actual_cards ^ card_paths)[:8]}')
    return {'frames': len(frames), 'originals': len(paths['image']), 'annotations': len(paths['annotated_image']),
            'cards': len(card_paths), 'film_counts': dict(Counter(f['film'] for f in frames))}


def validate_groups(groups, frames):
    ids = {f['id'] for f in frames}
    require(isinstance(groups, list) and groups, '每个维度需实际对照组；尚缺则为阶段库')
    for group in groups:
        members = group.get('ids', [])
        require(len(set(members)) >= 2 and set(members) <= ids, f'无效对照组: {group.get("title")}')
        for key in ('title', 'kind', 'observation', 'lesson', 'boundary'):
            require(isinstance(group.get(key), str) and group[key].strip(), f'对照缺字段 {key}')


def module_tags(frame, focus):
    if focus == 'lighting':
        return frame['tags']
    block = frame[focus]
    return list(dict.fromkeys(tag for key in ('tags', 'color_tags', 'mood_tags', 'action_tags', 'relation_tags', 'expression_tags', 'emotion_tags') for tag in block.get(key, [])))


def link(target, label):
    return f'<a href="{escape(target, quote=True)}">{escape(label)}</a>'


def rows(block):
    return ''.join(f'<div class="label">{escape(LABELS.get(key, key))}</div><p>{escape(str(value))}</p>'
                   for key, value in block.items() if isinstance(value, str))


def render_card(frame, focus):
    fid = escape(frame['id'])
    image, annotated = escape(frame['image'], quote=True), escape(frame['annotated_image'], quote=True)
    tags = ''.join(f'<span class="tag">{escape(tag)}</span>' for tag in module_tags(frame, focus))
    if focus == 'lighting':
        summary = rows({key: frame[key] for key in ('evidence', 'recipe', 'caution')})
        details = '<h4>细化观察</h4>' + rows(frame['lighting_detail']) + '<h4>创作试拍建议，非原片实测</h4>' + rows(frame['lighting_proposal'])
    else:
        block = dict(frame[focus])
        if focus == 'performance':
            block['身体表演指令'] = block.pop('direction')
        summary = rows(block)
        details = '<p>标签与情绪读法需回到原图核验，创作指令不代表原片导演指令。</p>'
    links = [link(frame['image'], '原图'), link(frame['annotated_image'], '标注图')]
    for module, (label, _, page, card_field) in MODULES.items():
        links.extend([link(frame[card_field], label + '卡'), link(page + '#' + frame['id'], '同帧' + label)])
    if frame['source_url']:
        require(urlsplit(frame['source_url']).scheme in ('https', 'http'), f'来源仅支持http(s): {fid}')
        links.append(link(frame['source_url'], '来源定位'))
    return (f'<article id="{fid}" data-id="{fid}" class="card"><a class="figure" href="{image}">'
            f'<img class="frame" loading="lazy" src="{image}" data-original="{image}" data-annotation="{annotated}" alt="{escape(frame["scene"], quote=True)}"></a>'
            f'<div class="body"><div class="meta">{fid} · {escape(frame["film"])} · {escape(frame["timecode"])}</div>'
            f'<h3>{escape(frame["scene"])}</h3><p class="annotation-note">标注为关系示意，可用顶部按钮切换。</p>'
            f'<div class="tags">{tags}</div>{summary}<details><summary>展开观察与重建说明</summary>{details}</details>'
            f'<div class="links">{"".join(links)}</div></div></article>')


def render_groups(groups, frames):
    by_id = {frame['id']: frame for frame in frames}
    output = []
    for group in groups:
        pictures = ''.join(f'<a href="#{escape(fid)}"><img src="{escape(by_id[fid]["image"], quote=True)}" loading="lazy" alt="{escape(by_id[fid]["scene"], quote=True)}">{escape(fid)} · {escape(by_id[fid]["scene"])}</a>' for fid in group['ids'])
        output.append(f'<section class="compare" data-ids="{escape(json.dumps(group["ids"]), quote=True)}"><h3>{escape(group["title"])}</h3><p>{escape(group["kind"])}</p><p>{escape(group["observation"])}</p><p>{escape(group["lesson"])}</p><p class="muted">{escape(group["boundary"])}</p><div class="comparison-grid">{pictures}</div></section>')
    return '\n'.join(output)


def build(root):
    data = read_json(root / 'references/library.json')
    frames = data['frames']
    counts = validate_frames(root, frames)
    require(isinstance(data.get('title'), str) and data['title'].strip(), 'library.json 缺title')
    require(re.fullmatch(r'[a-z0-9-]{1,64}', data.get('name', '')) is not None, 'library.json 缺有效skill name')
    for focus in MODULES:
        validate_groups(data.get('comparisons', {}).get(focus), frames)
    template = (BUNDLE / 'assets/gallery.html').read_text(encoding='utf-8')
    for focus, (label, index_name, page_name, _) in MODULES.items():
        groups = data['comparisons'][focus]
        payload = {'version': data.get('version', '1.0.0'), 'focus': focus,
                   'frames': frames, 'comparison_groups': groups}
        (root / 'references' / index_name).write_text(json_text(payload), encoding='utf-8')
        values = {
            'TITLE': escape(data['title'] + ' · ' + label + '参考库'), 'FOCUS': focus.upper(),
            'COUNTS': escape(' · '.join([f'{counts["frames"]} 帧', f'{len(groups)} 组对照'] + [f'{film} {count} 帧' for film, count in counts['film_counts'].items()])),
            'NAV': ' · '.join(link(item[2], item[0] + '参考库') for item in MODULES.values()),
            'ROWS': '\n'.join(render_card(frame, focus) for frame in frames),
            'GROUPS': render_groups(groups, frames),
            'DATA': json.dumps(payload, ensure_ascii=False).replace('<', '\\u003c'),
        }
        html = re.sub(r'__(TITLE|FOCUS|COUNTS|NAV|ROWS|GROUPS|DATA)__', lambda m: values[m[1]], template)
        (root / page_name).write_text(html, encoding='utf-8')
    (root / 'scripts').mkdir(exist_ok=True)
    helper = root / 'scripts/find_references.py'
    source = BUNDLE / 'scripts/find_references.py'
    if source.resolve() != helper.resolve():
        shutil.copyfile(source, helper)
    return {'status': 'built', 'counts': counts, 'note': '仅构建派生文件；仍须check与人工验收。'}


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.targets = []

    def handle_starttag(self, tag, attrs):
        self.targets.extend(value for key, value in attrs if key in ('src', 'href') and value)


def check(root):
    root = root.resolve()
    require(root.is_dir(), f'目标目录不存在: {root}')
    for relative in REQUIRED_FILES:
        local_file(root, relative)
    entry = (root / 'SKILL.md').read_text(encoding='utf-8')
    require(entry.startswith('---\n') and '\n---\n' in entry[4:], 'SKILL.md缺有效frontmatter边界')
    header = entry.split('---', 2)[1]
    name = re.search(r'^name:\s*([a-z0-9-]+)\s*$', header, re.M)
    require(name is not None and name[1] == root.name, 'skill name须与根目录一致')
    source = read_json(root / 'references/library.json')
    canonical = source['frames']
    group_counts = {}
    for focus, (_, index_name, page_name, _) in MODULES.items():
        index = read_json(root / 'references' / index_name)
        frames = index['frames']
        counts = validate_frames(root, frames)
        require(frames == canonical, f'四索引数据不同步: {index_name}')
        groups = index.get('comparison_groups', [])
        validate_groups(groups, frames)
        require(groups == source.get('comparisons', {}).get(focus), f'对照组与源数据不同步: {index_name}')
        group_counts[focus] = len(groups)
        html = local_file(root, page_name).read_text(encoding='utf-8')
        embedded = re.search(r'<script id="data" type="application/json">(.*?)</script>', html, re.S)
        require(embedded is not None and json.loads(embedded[1]) == index, f'图册数据与索引不一致: {page_name}')
        for frame in frames:
            require(f'id="{frame["id"]}" data-id="{frame["id"]}"' in html, f'图册缺卡片: {page_name} {frame["id"]}')
    link_count = 0
    for path in files(root):
        if path.suffix in ('.md', '.html', '.json', '.yaml', '.py'):
            content = path.read_text(encoding='utf-8')
            machine_paths = (r'/Us' r'ers/[^/\s]+/|/var/' r'folders/|file:/{2}|[A-Za-z]:\\Us' r'ers\\')
            require(not re.search(machine_paths, content), f'原电脑路径残留: {path.relative_to(root)}')
            if path.suffix == '.md':
                targets = re.findall(r'\]\(([^)]+)\)', content)
            elif path.suffix == '.html':
                parser = Links()
                parser.feed(content)
                targets = parser.targets
            else:
                targets = []
            for target in targets:
                parts = urlsplit(target)
                if not parts.scheme and not parts.netloc and parts.path:
                    local_file(root, str((path.parent / unquote(parts.path)).relative_to(root)))
                    link_count += 1
    records = read_json(root / 'references/排除与纠错.json')
    retired = {row['id'] for row in records.get('excluded', []) if row.get('id')}
    require(not retired.intersection(f['id'] for f in canonical), '已排除ID仍在有效库中')
    for focus in (*MODULES, 'all'):
        result = subprocess.run([sys.executable, str(root / 'scripts/find_references.py'), '--focus', focus,
                                 '--id', canonical[0]['id']], cwd=root.parent, capture_output=True, text=True, check=True)
        output = json.loads(result.stdout)
        require(output['shown'] == output['total_matches'] == 1, f'检索失效: {focus}')
        found = output['results'][0]
        for target in [found['image'], *found['cards'].values()]:
            require(Path(target).is_relative_to(root) and Path(target).is_file(), f'检索路径未迁移: {target}')
    counts['comparison_groups'] = group_counts
    return {'status': 'structure_passed', 'counts': counts, 'local_links_checked': link_count,
            'manual_required': '须另核验逐帧观察、构图标注、覆盖、浏览器控件、DNA与新故事提示词；本结果不代表对齐成品或生成验证。'}


def package(root, output):
    report = check(root)
    output = output.resolve()
    require(not output.exists(), '输出已存在；请使用新的版本文件名，保留旧包。')
    require(not output.is_relative_to(root), 'ZIP须保存在目标Skill目录之外')
    content = [p for p in files(root) if p.name != 'package-manifest.json']
    manifest = {'name': root.name, 'date': str(date.today()), 'counts': report['counts'],
                'validation': report, 'files': {str(p.relative_to(root)): {'bytes': p.stat().st_size, 'sha256': digest(p)} for p in content}}
    (root / 'package-manifest.json').write_text(json_text(manifest), encoding='utf-8')
    with tempfile.TemporaryDirectory(prefix='film-style-package-') as temporary:
        staged = Path(temporary) / 'package.zip'
        with zipfile.ZipFile(staged, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for path in [*content, root / 'package-manifest.json']:
                archive.write(path, str(Path(root.name) / path.relative_to(root)))
        with zipfile.ZipFile(staged) as archive:
            require(archive.testzip() is None, 'ZIP CRC错误')
            archive.extractall(Path(temporary) / 'relocated')
        relocated = Path(temporary) / 'relocated' / root.name
        for relative, item in manifest['files'].items():
            path = local_file(relocated, relative)
            require(path.stat().st_size == item['bytes'] and digest(path) == item['sha256'], f'解压校验不符: {relative}')
        require(check(relocated)['counts'] == report['counts'], '迁移后检查不一致')
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(staged, output)
    return {'status': 'packaged_structure_passed', 'archive': str(output), 'sha256': digest(output),
            'files': len(content) + 1, **{'counts': report['counts'], 'manual_required': report['manual_required']}}


def main():
    parser = argparse.ArgumentParser(description='用已核验数据构建、检查、打包完整风格库；只依赖Python标准库。')
    parser.add_argument('command', choices=('build', 'check', 'package'))
    parser.add_argument('root', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    root = args.root.resolve()
    try:
        if args.command == 'build':
            result = build(root)
        elif args.command == 'check':
            result = check(root)
        else:
            require(args.output is not None, 'package需--output 新版本.zip')
            result = package(root, args.output)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
        print(json_text({'status': 'failed', 'reason': str(error)}), file=sys.stderr)
        return 1
    print(json_text(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
