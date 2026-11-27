"""Read a focused local index and return a small set of reference candidates."""

import argparse
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
INDEX_FILES = {
    'lighting': '参考帧索引.json',
    'composition': '构图参考帧索引.json',
    'atmosphere': '情绪色彩氛围参考帧索引.json',
    'performance': '人物表演参考帧索引.json',
    'all': '人物表演参考帧索引.json',
}
MODULES = ('lighting', 'composition', 'atmosphere', 'performance')
SEARCH_FIELDS = {
    'lighting': ('tags', 'evidence', 'lighting_detail'),
    'composition': ('shot', 'placement', 'layers', 'geometry', 'space', 'relation', 'tags'),
    'atmosphere': ('palette', 'tone', 'setting', 'mechanism', 'reading', 'color_tags', 'mood_tags'),
    'performance': ('posture', 'gaze_face', 'hands_task', 'partner', 'expression_detail',
                    'emotional_reading', 'action_tags', 'relation_tags', 'expression_tags', 'emotion_tags'),
}
SUMMARY_FIELDS = {
    'lighting': ('evidence',),
    'composition': ('shot', 'placement'),
    'atmosphere': ('palette', 'reading'),
    'performance': ('posture', 'expression_detail', 'emotional_reading'),
}


def searchable_fields(frame, modules):
    fields = {key: str(frame[key]) for key in ('id', 'film', 'category', 'scene')}
    for module in modules:
        source = frame if module == 'lighting' else frame[module]
        for key in SEARCH_FIELDS[module]:
            value = source.get(key, '')
            fields[f'{module}.{key}'] = json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value
    return fields


def candidate(frame, modules, matches):
    result = {key: frame[key] for key in ('id', 'film', 'category', 'scene', 'timecode', 'source_url')}
    result['image'] = str(ROOT / frame['image'])
    result['cards'] = {}
    result['summary'] = {}
    for module in modules:
        card_key = 'card' if module == 'lighting' else f'{module}_card'
        result['cards'][module] = str(ROOT / frame[card_key])
        source = frame if module == 'lighting' else frame[module]
        result['summary'][module] = {key: source[key] for key in SUMMARY_FIELDS[module]}
    if 'composition' in modules:
        result['annotated_image'] = str(ROOT / frame['annotated_image'])
    result['matched_in'] = matches
    return result


def main():
    parser = argparse.ArgumentParser(description='只读检索本地参考库；候选需实际查看原图核验。')
    parser.add_argument('--focus', choices=INDEX_FILES, default='all')
    parser.add_argument('--scene', default='')
    parser.add_argument('--film', default='')
    parser.add_argument('--query', default='', help='空格分隔关键词，全部须匹配；不同词可命中不同字段。')
    parser.add_argument('--id', default='', help='完整稳定 ID，不受大小写影响。')
    parser.add_argument('--limit', type=int, default=3)
    args = parser.parse_args()
    if not 1 <= args.limit <= 10:
        parser.error('--limit 必须为 1–10；需要更多时分场景检索。')
    modules = list(MODULES) if args.focus == 'all' else [args.focus]
    frames = json.loads((ROOT / 'references' / INDEX_FILES[args.focus]).read_text(encoding='utf-8'))['frames']
    terms = args.query.casefold().split()
    ranked = []
    for frame in frames:
        if args.id and frame['id'].casefold() != args.id.casefold():
            continue
        if args.film.casefold() not in frame['film'].casefold():
            continue
        if args.scene.casefold() not in (frame['category'] + ' ' + frame['scene']).casefold():
            continue
        fields = searchable_fields(frame, modules)
        matches = sorted(key for key, value in fields.items() if any(term in value.casefold() for term in terms))
        if not all(any(term in value.casefold() for value in fields.values()) for term in terms):
            continue
        score = sum(8 if key in ('id', 'scene', 'category', 'film') else 4 if key.endswith('tags') else 1 for key in matches)
        ranked.append((score, frame, matches))
    ranked.sort(key=lambda item: -item[0])
    output = {
        'focus': args.focus, 'total_matches': len(ranked),
        'shown': min(args.limit, len(ranked)),
        'status': '候选标签与摘要不等于视觉核验；情绪读法属解释，创作建议未执行。',
        'results': [candidate(frame, modules, matches) for _, frame, matches in ranked[:args.limit]],
    }
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
