"""Measure the host's rigid, keyframed proxy meshes before rendering any images."""

from functools import cached_property
import json

import bpy
import numpy as np


AXES = 'xyz'
SCOPE = {
    'frames': 'Every rendered integer frame within each declared inclusive interval.',
    'collision': 'Evaluated closed mesh solids. Convex separating axes, including edge crosses and containment; torus divided into ring sectors; apertured blocks decomposed along their actual opening. Positive depth is the largest minimum separation of intersecting convex parts. Exact surface contact is allowed.',
    'support': 'Minimum signed distance along the declared positive world axis between the lower subject surface and upper support surface over their shared projection. Measures actual mesh triangles, including holes and overhangs.',
    'dimension': 'Empty otherId measures a single evaluated mesh local extent multiplied by its world axis length. otherId equal to subjectId measures the whole descendant assembly projected on that world-transformed subject axis.',
    'units': 'Physical meters using scene unitScale. Small allowances for floating-point geometry are relative to the involved mesh sizes and Blender transforms.',
    'subjectTranslationWorldMeters': 'Optional world-space displacement in meters for the subject relative to a stationary other at the sampled frame. Collision: along the minimum separating axis of the deepest intersecting convex pair, clearing all sectors on that ray. Support: translation along the declared axis to reach the expected gap. Other rules and frames still require verification.',
    'subjectTranslationLocalUnits': 'For a parented subject, the same relative correction converted to an addition to its position key at this frame, in parent-local scene units. Applies only with the parent and other held fixed.',
    'supportBoundsWorldMeters': 'For a failed support check, the world min/max of each entire mesh along the specified axis. These bounds describe component size and placement; only the triangle measurement above is the contact gap.',
    'footprintSeparationMeters': 'On missing support, unsigned AABB separations perpendicular to the support axis, keyed by world axis. Zero on both axes means the footprints have overlapping boxes but no shared triangle surface, as with apertures.',
    'coverage': 'Only listed objects, pairs, axes and intervals are assessed. No subframe sweep, rigid-body simulation or visual review.',
}


def directions(rows):
    """Unit separating axes, without duplicated antiparallel edges or faces."""
    if not len(rows):
        return np.empty((0, 3))
    norms = np.linalg.norm(rows, axis=1)
    valid = norms > 0
    rows = rows[valid] / norms[valid, None]
    leading = np.argmax(np.abs(rows), axis=1)
    rows *= np.sign(rows[np.arange(len(rows)), leading])[:, None]
    _, indices = np.unique(rows.round(13), axis=0, return_index=True)
    return rows[np.sort(indices)]


class Mesh:
    def __init__(self, evaluated, primitive):
        mesh = evaluated.data
        coords = np.empty(3 * len(mesh.vertices), dtype=np.float32)
        mesh.vertices.foreach_get('co', coords)
        self.vertices = coords.reshape(-1, 3).astype(np.float64)
        self.extent = np.ptp(self.vertices, axis=0)
        mesh.calc_loop_triangles()
        indices = np.empty(3 * len(mesh.loop_triangles), dtype=np.int32)
        mesh.loop_triangles.foreach_get('vertices', indices)
        self.triangles = indices.reshape(-1, 3)
        edges = np.array([tuple(edge.vertices) for edge in mesh.edges])
        if evaluated.get('previs_convex_cells'):
            # Each record is an occupied rectangular cell of the rendered mesh; the
            # opening has no cell. Three face normals and three edges suffice for SAT.
            self.parts = []
            for corners in json.loads(evaluated['previs_convex_cells']):
                vertices = np.array(corners)
                normals = vertices[[[0, 1, 2], [0, 2, 4], [0, 4, 1]]]
                axes = vertices[[[0, 1], [0, 2], [0, 4]]]
                self.parts.append((vertices, normals, axes))
            return
        if primitive != 'torus':
            self.parts = [(np.arange(len(self.vertices)), self.triangles, edges)]
            return
        # Blender orders the procedural torus in consecutive minor rings. Two
        # adjacent convex rings and their connecting faces form a convex sector.
        # Include both cap normals. Testing its outer convex hull would fill the hole.
        major, minor = 24, 12
        if len(self.vertices) != major * minor:
            raise ValueError('Unexpected procedural torus topology')
        self.parts = []
        for sector in range(major):
            next_sector = (sector + 1) % major
            rings = [np.arange(minor) + ring * minor for ring in (sector, next_sector)]
            vertices = np.concatenate(rings)
            mask = np.isin(self.triangles, vertices).all(axis=1)
            faces = np.concatenate([self.triangles[mask], [ring[:3] for ring in rings]])
            self.parts.append((vertices, faces, edges[np.isin(edges, vertices).all(axis=1)]))


class Pose:
    def __init__(self, mesh, matrix, unit_scale):
        self.mesh = mesh
        self.matrix = np.array(matrix, dtype=np.float64)[:3] * unit_scale
        # Center before doing pairwise projection arithmetic. Camera and world
        # origin offsets need not dictate contact accuracy for small props.
        self.origin = self.matrix[:, 3]
        self.offsets = mesh.vertices @ self.matrix[:, :3].T
        self.low = self.origin + self.offsets.min(axis=0)
        self.high = self.origin + self.offsets.max(axis=0)

    @cached_property
    def parts(self):
        return [ConvexPart(self, indices, faces, edges) for indices, faces, edges in self.mesh.parts]

    @cached_property
    def triangles(self):
        return self.offsets[self.mesh.triangles]


class ConvexPart:
    def __init__(self, pose, vertices, faces, edges):
        self.origin = pose.origin
        self.offsets = pose.offsets[vertices]
        self.low = self.origin + self.offsets.min(axis=0)
        self.high = self.origin + self.offsets.max(axis=0)
        triangle = pose.offsets[faces]
        self.normals = directions(np.cross(triangle[:, 1] - triangle[:, 0], triangle[:, 2] - triangle[:, 0]))
        self.edges = directions(pose.offsets[edges[:, 1]] - pose.offsets[edges[:, 0]])


def aabb_depth(first, second):
    return float(np.minimum(first.high - second.low, second.high - first.low).min())


def edge_axes(first, second):
    crosses = np.cross(first.edges[:, None, :], second.edges[None, :, :]).reshape(-1, 3)
    return directions(crosses[np.linalg.norm(crosses, axis=1) > 1e-13])


def convex_penetration(first, second):
    # World axes give an upper bound, even for complete containment. Any
    # separating axis suffices to reject a pair; a positive result needs all.
    negative = first.high - second.low
    positive = second.high - first.low
    axis = np.argmin(np.minimum(negative, positive))
    depth = min(negative[axis], positive[axis])
    if depth <= 0:
        return 0.0, None
    direction = np.zeros(3)
    direction[axis] = 1 if positive[axis] <= negative[axis] else -1
    other = second.offsets + (second.origin - first.origin)

    def test_axes(axes):
        nonlocal depth, direction
        for start in range(0, len(axes), 128):
            batch = axes[start:start + 128].T
            left, right = first.offsets @ batch, other @ batch
            negative = left.max(axis=0) - right.min(axis=0)
            positive = right.max(axis=0) - left.min(axis=0)
            boundary = np.minimum(negative, positive)
            k = np.argmin(boundary)
            if boundary[k] <= 0:
                return False
            if boundary[k] < depth:
                depth = float(boundary[k])
                direction = batch[:, k] if positive[k] <= negative[k] else -batch[:, k]
        return True

    if not (test_axes(first.normals) and test_axes(second.normals) and test_axes(edge_axes(first, second))):
        return 0.0, None
    return float(depth), direction


def collision(first, second):
    if aabb_depth(first, second) <= 0:
        return 0.0, None
    depth, direction = 0.0, None
    for part in first.parts:
        for other in second.parts:
            if aabb_depth(part, other) > depth:
                candidate, normal = convex_penetration(part, other)
                if candidate > depth:
                    depth, direction = candidate, normal
    return depth, direction


def collision_translation(first, second, depth, direction):
    if len(first.parts) == len(second.parts) == 1:
        return depth * direction
    # A single convex MTV can leave a different torus sector intersecting. For
    # a fixed translation direction each convex pair overlaps in one open time
    # interval. Find the first displacement outside the union containing zero.
    intervals = []
    for part in first.parts:
        for other in second.parts:
            axes = np.vstack((np.eye(3), part.normals, other.normals, edge_axes(part, other))).T
            left = part.offsets @ axes
            right = (other.offsets + (other.origin - part.origin)) @ axes
            start = right.min(axis=0) - left.max(axis=0)
            end = right.max(axis=0) - left.min(axis=0)
            speed = direction @ axes
            moving = abs(speed) > 1e-13
            if np.any((~moving) & ((start >= 0) | (end <= 0))):
                continue
            t0, t1 = start[moving] / speed[moving], end[moving] / speed[moving]
            enter, leave = np.minimum(t0, t1).max(), np.maximum(t0, t1).min()
            if enter < leave and leave > 0:
                intervals.append((enter, leave))
    travel = depth
    for enter, leave in sorted(intervals):
        if enter >= travel:
            break
        travel = max(travel, leave)
    return travel * direction


def cross2(left, right):
    return left[..., 0] * right[..., 1] - left[..., 1] * right[..., 0]


def projected_surface(pose, axis, upper, displacement):
    # Put the signed height last; this cyclic permutation preserves winding.
    order = [(axis + 1) % 3, (axis + 2) % 3, axis]
    tris = (pose.triangles + displacement)[:, :, order]
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    direction = normals[:, 2] if upper else -normals[:, 2]
    visible = direction > 1e-14 * np.linalg.norm(normals, axis=1)
    tris, normals = tris[visible], normals[visible]
    return tris[:, :, :2], tris[:, 0, 2], -normals[:, :2] / normals[:, 2, None]


def triangle_gap(left, right, left_height, right_height, left_slope, right_slope):
    """Minimum affine height difference over each convex triangle intersection."""
    def inside(points, triangle):
        edges = np.roll(triangle, -1, axis=1) - triangle
        sides = cross2(edges[:, None], points[:, :, None] - triangle[:, None])
        winding = np.sign(cross2(edges[:, 0], -edges[:, 2]))
        epsilon = 1e-12 * np.linalg.norm(edges, axis=2) * footprint[:, None]
        return (sides * winding[:, None, None] >= -epsilon[:, None]).all(axis=2)

    def gaps(points, valid):
        low = left_height[:, None] + ((points - left[:, :1]) * left_slope[:, None]).sum(axis=2)
        high = right_height[:, None] + ((points - right[:, :1]) * right_slope[:, None]).sum(axis=2)
        return np.where(valid, low - high, np.inf).min()

    footprint = np.maximum(np.ptp(left, axis=1).max(axis=1), np.ptp(right, axis=1).max(axis=1))
    best = min(gaps(left, inside(left, right)), gaps(right, inside(right, left)))
    # Vertices of the clipped footprint are contained vertices and crossings
    # of projected edges. This also finds crossed strips with no contained tip.
    a, b = left[:, :, None, :], right[:, None, :, :]
    u = np.roll(a, -1, axis=1) - a
    v = np.roll(b, -1, axis=2) - b
    det = cross2(u, v)
    finite = np.abs(det) > 1e-14 * np.linalg.norm(u, axis=3) * np.linalg.norm(v, axis=3)
    denom = np.where(finite, det, 1)
    t, s = cross2(b - a, v) / denom, cross2(b - a, u) / denom
    hit = finite & (t >= -1e-12) & (t <= 1 + 1e-12) & (s >= -1e-12) & (s <= 1 + 1e-12)
    points = (a + np.clip(t, 0, 1)[..., None] * u).reshape(len(left), 9, 2)
    return min(best, gaps(points, hit.reshape(len(left), 9)))


def support(first, second, axis):
    transverse = [(axis + 1) % 3, (axis + 2) % 3]
    if np.any(np.minimum(first.high, second.high)[transverse] < np.maximum(first.low, second.low)[transverse]):
        return None
    low, lh, ls = projected_surface(first, axis, False, np.zeros(3))
    high, hh, hs = projected_surface(second, axis, True, second.origin - first.origin)
    # Broad-phase triangle footprint filtering, followed by the exact projected
    # triangle intersection. No ray grid that can miss small/hollow supports.
    low_min, low_max = low.min(axis=1), low.max(axis=1)
    high_min, high_max = high.min(axis=1), high.max(axis=1)
    best = np.inf
    for start in range(0, len(low), 32):
        overlap = ((low_max[start:start + 32, None] >= high_min) &
                   (high_max >= low_min[start:start + 32, None])).all(axis=2)
        ii, jj = np.nonzero(overlap)
        ii += start
        for offset in range(0, len(ii), 256):
            i, j = ii[offset:offset + 256], jj[offset:offset + 256]
            best = min(best, triangle_gap(low[i], high[j], lh[i], hh[j], ls[i], hs[j]))
    return None if not np.isfinite(best) else float(best)


def measure(rule, poses):
    kind, axis = rule['kind'], AXES.index(rule['axis'])
    first = poses[0]
    if kind == 'collision':
        return collision(first, poses[1])
    if kind == 'support':
        return support(first, poses[1], axis), None
    if kind != 'dimension':
        raise ValueError('Unknown geometry check')
    direction = first.matrix[:, axis]
    length = np.linalg.norm(direction)
    if not rule['otherId']:
        return float(first.mesh.extent[axis] * length), None
    if length == 0:
        raise ValueError('Degenerate assembly dimension axis')
    unit = direction / length
    minimum, maximum = np.inf, -np.inf
    for pose in poses:
        projection = pose.offsets @ unit + (pose.origin - first.origin) @ unit
        minimum = min(minimum, projection.min())
        maximum = max(maximum, projection.max())
    return float(maximum - minimum), None


def evaluate_geometry(scene, objects, data):
    checks = [{**rule, 'framesChecked': 0, 'violationCount': 0, 'firstViolation': None, 'worstViolation': None,
               'observedMinMeters': None, 'observedMaxMeters': None} for rule in data.get('geometryChecks', [])]
    report = {'version': '1.0', 'status': 'unassessed', 'unitScale': data['unitScale'], 'scope': SCOPE,
              'checkedFrames': 0, 'checks': checks}
    if not checks:
        return report

    by_name = {item['id']: item for item in data['objects']}
    dependencies = []
    for rule in checks:
        owner = rule['subjectId']
        ids = [owner]
        if rule['kind'] != 'dimension':
            ids.append(rule['otherId'])
        elif rule['otherId'] == owner:
            for name in objects:
                parent = by_name[name]['parentId']
                parent = parent or by_name[name].get('physicalOwnerId')
                while parent and parent != owner:
                    parent = by_name[parent]['parentId'] or by_name[parent].get('physicalOwnerId')
                if parent == owner:
                    ids.append(name)
        dependencies.append(ids)

    # Host meshes are immutable after construction; only matrices are animated.
    # Cache a single pose per object and one result per rule, bounded regardless
    # of clip length. Re-evaluate child world transforms even when only a parent moves.
    meshes, latest_pose = {}, {}
    last_inputs, last_failure = [None] * len(checks), [None] * len(checks)
    worst_errors = [-1.0] * len(checks)
    for frame in range(1, data['frameCount'] + 1):
        active = [i for i, rule in enumerate(checks) if rule['start'] <= frame <= rule['end']]
        if not active:
            continue
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        poses = {}
        for name in {n for i in active for n in dependencies[i]}:
            evaluated = objects[name].evaluated_get(graph)
            if name not in meshes:
                meshes[name] = Mesh(evaluated, by_name[name]['primitive'])
            matrix = evaluated.matrix_world
            key = tuple(tuple(row) for row in matrix)
            if name not in latest_pose or key != latest_pose[name][0]:
                latest_pose[name] = (key, Pose(meshes[name], matrix, data['unitScale']))
            poses[name] = latest_pose[name][1]
        report['checkedFrames'] += 1
        for i in active:
            check = checks[i]
            inputs = tuple(poses[n] for n in dependencies[i])
            check['framesChecked'] += 1
            if inputs == last_inputs[i]:
                if last_failure[i]:
                    check['violationCount'] += 1
                continue
            last_inputs[i] = inputs
            last_failure[i] = False
            measured, normal = measure(check, inputs)
            if measured is None:
                reason, error = 'missing-support', np.inf
            else:
                if not np.isfinite(measured):
                    raise ValueError('Non-finite geometry measurement')
                for field, aggregate in [('observedMinMeters', min), ('observedMaxMeters', max)]:
                    check[field] = measured if check[field] is None else aggregate(check[field], measured)
                error = abs(measured - check['expectedMeters'])
                if error <= check['toleranceMeters']:
                    continue
                # Blender stores its transforms/vertices as floats. Keep the
                # rounding allowance proportional to the measured physical length,
                # including the cancellation in a nearly zero contact gap.
                precision = max(abs(measured), abs(check['expectedMeters'])) * 4e-7
                if check['kind'] != 'dimension':
                    axis = AXES.index(check['axis'])
                    if check['kind'] == 'support':
                        precision += 2e-7 * min(p.high[axis] - p.low[axis] for p in inputs)
                    else:
                        precision += 2e-7 * min(np.min(p.high - p.low) for p in inputs)
                if error <= check['toleranceMeters'] + precision:
                    continue
                reason = {'collision': 'penetration', 'support': 'support-gap', 'dimension': 'dimension-mismatch'}[check['kind']]
            last_failure[i] = True
            check['violationCount'] += 1
            if check['firstViolation'] is not None and error <= worst_errors[i]:
                continue
            evidence = {'frame': frame, 'reason': reason, 'measuredMeters': measured}
            if normal is not None:
                evidence['subjectTranslationWorldMeters'] = collision_translation(*inputs, measured, normal).tolist()
            elif reason == 'support-gap':
                movement = [0., 0., 0.]
                movement[AXES.index(check['axis'])] = check['expectedMeters'] - measured
                evidence['subjectTranslationWorldMeters'] = movement
            if check['kind'] == 'support':
                axis = AXES.index(check['axis'])
                subject, other = inputs
                evidence['supportBoundsWorldMeters'] = {
                    name: [float(pose.low[axis]), float(pose.high[axis])]
                    for name, pose in [('subject', subject), ('other', other)]}
                if measured is None:
                    evidence['footprintSeparationMeters'] = {
                        AXES[k]: float(max(0., subject.low[k] - other.high[k], other.low[k] - subject.high[k]))
                        for k in range(3) if k != axis}
            delta = evidence.get('subjectTranslationWorldMeters')
            parent = objects[check['subjectId']].parent
            if delta is not None and parent is not None:
                matrix = np.array(parent.evaluated_get(graph).matrix_world.to_3x3(), dtype=np.float64)
                try:
                    local_delta = np.linalg.solve(matrix, np.array(delta) / data['unitScale'])
                except np.linalg.LinAlgError:
                    local_delta = None
                if local_delta is not None and np.all(np.isfinite(local_delta)):
                    evidence['subjectTranslationLocalUnits'] = local_delta.tolist()
            if check['firstViolation'] is None:
                check['firstViolation'] = evidence
            if error > worst_errors[i]:
                check['worstViolation'] = evidence
                worst_errors[i] = error
    report['status'] = 'failed' if any(item['violationCount'] for item in checks) else 'passed'
    return report
