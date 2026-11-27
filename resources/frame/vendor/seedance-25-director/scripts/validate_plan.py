#!/usr/bin/env python3
"""Check timeline arithmetic and local asset references; no network or generation."""
import argparse
import json
import math
import re
import sys


def validate(plan):
    errors = []
    def require(condition, message):
        if not condition:
            errors.append(message)
    def number(value, label):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(label + ' 必须为有限数字')
        return value
    def close(a, b):
        return abs(a - b) < 0.000001

    target = number(plan['target_seconds'], 'target_seconds')
    minimum = number(plan['min_generation_seconds'], 'min_generation_seconds')
    maximum = number(plan['max_generation_seconds'], 'max_generation_seconds')
    require(target > 0 and 0 < minimum <= maximum, '目标或生成限制不合法')
    assets = plan['assets']
    require(isinstance(assets, list) and all(isinstance(a, str) for a in assets), 'assets 必须为字符串列表')
    require(len(assets) == len(set(assets)), '全局资产 ID 重复')
    segments = plan['segments']
    require(bool(segments), '至少需要一个片段')
    cursor = 0
    ids = set()
    total_generation = 0
    for segment in segments:
        sid = segment['id']
        require(sid not in ids, f'{sid}: 段号重复')
        ids.add(sid)
        values = {key: number(segment[key], f'{sid}.{key}') for key in
                  ('start', 'end', 'generation_seconds', 'keep_start', 'keep_end')}
        start, end, generation, ks, ke = (values[k] for k in values)
        require(close(start, cursor), f'{sid}: 成片时间有缺口或重叠，应从 {cursor} 开始')
        require(end > start, f'{sid}: 净时长必须大于 0')
        require(minimum <= generation <= maximum, f'{sid}: 生成时长超出当前入口范围')
        require(0 <= ks < ke <= generation, f'{sid}: 取用区间超界')
        require(close(end-start, ke-ks), f'{sid}: 成片净时长与取用区间不一致')
        cursor = end
        total_generation += generation
        uploads = segment['uploads']
        require(isinstance(uploads, dict), f'{sid}: uploads 必须为映射')
        for alias, asset in uploads.items():
            require(bool(re.fullmatch(r'@(图片|视频|音频)[1-9]\d*', alias)), f'{sid}: 素材别名格式无效：{alias}')
            require(asset in assets, f'{sid}: 未定义全局资产 {asset}')
        refs = set(re.findall(r'@(?:图片|视频|音频)\d+', segment['prompt']))
        require(refs <= uploads.keys(), f'{sid}: 提示词引用未绑定素材 {sorted(refs-uploads.keys())}')
        require(uploads.keys() <= refs, f'{sid}: 上传素材未说明用途 {sorted(uploads.keys()-refs)}')
        shot_cursor = 0
        require(bool(segment['shots']), f'{sid}: 缺少本地时间轴')
        for shot in segment['shots']:
            a = number(shot['start'], f'{sid}.shot.start')
            b = number(shot['end'], f'{sid}.shot.end')
            require(close(a, shot_cursor), f'{sid}: 本地时间轴缺口或重叠，预期 {shot_cursor}')
            require(b > a, f'{sid}: 时间区间长度必须大于 0')
            shot_cursor = b
        require(close(shot_cursor, generation), f'{sid}: 时间轴没有覆盖完整生成时长')
    require(close(cursor, target), f'净成片 {cursor} 秒，与目标 {target} 秒不一致')
    return errors, {'segments': len(segments), 'net_seconds': cursor, 'generation_seconds': total_generation}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan')
    args = parser.parse_args()
    try:
        with open(args.plan, encoding='utf-8') as handle:
            plan = json.load(handle)
        errors, stats = validate(plan)
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        print('格式错误：' + str(exc), file=sys.stderr)
        return 2
    print(json.dumps({'ok': not errors, **stats, 'errors': errors}, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
