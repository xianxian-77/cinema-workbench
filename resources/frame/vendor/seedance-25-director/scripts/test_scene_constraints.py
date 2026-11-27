"""Design-constraint fixtures, not a Seedance client or video evaluator."""
import argparse
import json
from pathlib import Path
from math import isclose

results = []
def check(scene, case, actual, expected):
    passed = actual == expected
    results.append(dict(scene=scene, case=case, actual=actual, expected=expected, passed=passed))
    assert passed, results[-1]

# Depth is positive downward; a rising bubble reduces depth. No waves modeled.
def submerged(depth, speed, seconds):
    return min(depth, depth + speed * seconds) > 0
check('水下', '镜头深度2米全程不变', submerged(2, 0, 8), True)
check('水下', '气泡深度2米以0.25米每秒上升4秒仍在水中', submerged(2, -.25, 4), True)
check('水下', '声称全程水下却从2米深升高3米', submerged(2, -.5, 6), False)
check('水下', '气泡穿过水面后仍按水中运动描述', submerged(2, -.25, 12), False)

# Vertical mirror is y=0, x in [-1,1]. Camera and real person lie at y>0.
def mirror_visible(camera, person):
    cx, cy = camera
    px, py = person
    if cy <= 0 or py <= 0:
        return False
    t = cy / (cy + py)
    hit_x = cx + t * (px - cx)
    return -1 <= hit_x <= 1
check('镜面', '偏轴机位能看到人物虚像', mirror_visible((2.4,4),(0,2)), True)
check('镜面', '摄影机自身反射在镜面横向边界之外', mirror_visible((2.4,4),(2.4,4)), False)
check('镜面', '正对镜面的中央机位会进入自身反射范围', mirror_visible((0,4),(0,4)), True)
check('镜面', '镜框外的反射射线不能声称可见', mirror_visible((6,4),(0,2)), False)

# A hand/object crosses closed glass only if an explicit opening or break exists.
def legal_crossing(start_y, end_y, opening):
    return start_y * end_y >= 0 or opening
check('玻璃', '只接近内侧不穿透', legal_crossing(.3,.01,False), True)
check('玻璃', '明确开门后穿过门洞', legal_crossing(.3,-.3,True), True)
check('玻璃', '未开窗却跨到外侧', legal_crossing(.3,-.3,False), False)
check('玻璃', '对焦到远处不能使实体手穿玻璃', legal_crossing(.2,-.1,False), False)

def gap(g0, leader, pursuer, seconds):
    return g0 + (leader - pursuer) * seconds
check('追逐', '6秒后间距2米', isclose(gap(8,6,7,6),2), True)
check('追逐', '两者同速才保持8米间距', isclose(gap(8,6,6,6),8), True)
check('追逐', '追者更快却声称间距始终8米', isclose(gap(8,6,7,6),8), False)
check('追逐', '追者8秒后才追平，6秒不能声称超越', gap(8,6,7,6)<0, False)

# Orthographic screen-space planning proxy; occluder [0,2], body width .5.
# center x=t-1. Full hiding requires entire body behind occluder.
def fully_hidden(t):
    center = t - 1
    return center - .25 >= 0 and center + .25 <= 2
check('遮挡', '2秒时全身投影藏在柱后', fully_hidden(2), True)
check('遮挡', '2.5秒时仍完全被遮挡', fully_hidden(2.5), True)
check('遮挡', '1秒时仍有部分身体露出', fully_hidden(1), False)
check('遮挡', '3秒时已经开始露出', fully_hidden(3), False)

def continuous_support(intervals, start=0, end=8):
    reach = start
    for a,b in sorted(intervals):
        if b < a or a > reach:
            return False
        reach = max(reach,b)
    return reach >= end
check('交接', '接者3秒握住，递者4秒放开', continuous_support([(0,4),(3,8)]), True)
check('交接', '先放桌上再拿起可由桌面接续支撑', continuous_support([(0,2),(2,5),(5,8)]), True)
check('交接', '递者2秒松手，接者3秒才抓住产生悬空', continuous_support([(0,2),(3,8)]), False)
check('交接', '结尾丢失所有支撑却声称道具静止', continuous_support([(0,4),(3,7)]), False)

# Stylized designed zones: warm x<=-0.5, transition -0.5<x<0.5, cool x>=0.5.
def zone(x):
    return '暖' if x <= -.5 else ('冷' if x >= .5 else '过渡')
check('跨光区', '起点在暖区', zone(-2)=='暖', True)
check('跨光区', '路径中点处于过渡区', zone(0)=='过渡', True)
check('跨光区', '还未越过边界却完全变冷', zone(-1)=='冷', False)
check('跨光区', '走到终点仍按起点暖区照明', zone(2)=='暖', False)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--json', type=Path, help='Optional JSON report path; parent directory must exist')
args = parser.parse_args()
if args.json:
    args.json.write_text(json.dumps({'scope':'text design constraints only; no generated video', 'checks':results, 'passed':sum(x['passed'] for x in results),'total':len(results)},ensure_ascii=False,indent=2)+'\n')
print(f'{len(results)}/{len(results)} constraint assertions passed; {sum(x["expected"] is False for x in results)} deliberately invalid claims rejected. No video generated.')
