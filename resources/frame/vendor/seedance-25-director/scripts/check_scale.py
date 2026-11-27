#!/usr/bin/env python3
"""Estimate framing, not rendered model accuracy. All linear inputs are millimetres."""
import argparse
import json
import math


def positive(x):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) or x <= 0:
        raise ValueError('尺寸、距离、焦距与倍率必须为有限正数，统一使用毫米')
    return x


def estimate(case):
    size = positive(case['subject_mm'])
    sensor = positive(case['sensor_axis_mm'])
    mode = case['mode']
    if mode == 'distant':
        f = positive(case['focal_mm'])
        z = positive(case['depth_mm'])
        if z < 20*f:
            raise ValueError('近距离不使用远景针孔近似；改用已知放大倍率或具体镜头模型')
        field = sensor*z/f
    elif mode == 'macro':
        field = sensor/positive(case['magnification'])
    else:
        raise ValueError('mode 必须为 distant 或 macro')
    fraction = size/field
    target = case.get('target_fraction', [0, 1])
    if len(target) != 2 or not all(isinstance(n,(int,float)) and not isinstance(n,bool) and math.isfinite(n) for n in target) or not 0 <= target[0] < target[1]:
        raise ValueError('target_fraction 必须为递增非负区间')
    return {'field_mm': round(field, 3), 'frame_fraction': round(fraction, 6),
            'within_target': target[0] <= fraction <= target[1],
            'full_extent_fits': fraction <= 1}


def relative_ratio(size_a, depth_a, size_b, depth_b):
    return positive(size_a)/positive(size_b)*positive(depth_b)/positive(depth_a)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file',help='含 cases 数组的 JSON；输入轴向尺寸须与传感器轴一致')
    args=parser.parse_args()
    with open(args.file,encoding='utf-8') as f:
        cases=json.load(f)['cases']
    results=[]
    for c in cases:
        results.append({'id':c['id'],**estimate(c)})
    print(json.dumps({'scope':'近似构图检查，不验证Seedance输出、景深、遮挡或机身可达性','results':results},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
