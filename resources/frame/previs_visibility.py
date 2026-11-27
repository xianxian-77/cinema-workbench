"""Camera-space bounds and evaluated mesh rays for explicitly declared sight targets."""
from collections import Counter
from mathutils import Vector
from itertools import product
import bpy


def covered(scene, camera, objects, primitives, targets):
    graph = bpy.context.evaluated_depsgraph_get()
    cam = camera.evaluated_get(graph)
    matrix = cam.matrix_world
    transform = matrix.inverted()
    origin = matrix.translation
    hits = []
    for corner in cam.data.view_frame(scene=scene):
        direction = matrix.to_3x3() @ corner
        hit, point, _, _, obj, _ = scene.ray_cast(graph, origin, direction.normalized())
        if not hit or obj.name in targets or primitives.get(obj.name) not in ('cube', 'sphere', 'cylinder', 'cone'):
            return None
        depth = -(transform @ point).z
        if depth <= cam.data.clip_start or depth >= cam.data.clip_end:
            return None
        hits.append((obj.name, depth))
    if len(set(name for name, _ in hits)) != 1:
        return None
    # A convex solid containing all four rays intersects every ray inside
    # their frustum before the furthest corner hit. The complete target group
    # must lie strictly behind that plane, including every animated child.
    furthest = max(depth for _, depth in hits)
    for name in targets:
        geometry = objects[name].evaluated_get(graph)
        local_to_camera = transform @ geometry.matrix_world
        if min(-(local_to_camera @ Vector(p)).z for p in geometry.bound_box) <= furthest + 1e-6:
            return None
    return hits[0][0]


def frame_coverage(scene, camera, objects, family, primitives, target):
    graph = bpy.context.evaluated_depsgraph_get()
    cam = camera.evaluated_get(graph)
    camera_matrix = cam.matrix_world
    inverse = camera_matrix.inverted()
    origin = camera_matrix.translation
    rotation = camera_matrix.to_3x3()
    corners = cam.data.view_frame(scene=scene)
    plane = -corners[0].z
    left, right = min(v.x for v in corners), max(v.x for v in corners)
    bottom, top = min(v.y for v in corners), max(v.y for v in corners)
    near, far = cam.data.clip_start, cam.data.clip_end

    def hit(u, v):
        x, y = left + u*(right-left), bottom + v*(top-bottom)
        direction = (rotation @ Vector((x, y, -plane))).normalized()
        found, _, _, face, obj, _ = scene.ray_cast(graph, origin, direction, distance=far)
        return (obj.name, face) if found else (None, None)

    boxes = []
    for name in sorted(family):
        obj = objects[name].evaluated_get(graph)
        to_camera = inverse @ obj.matrix_world
        verts = [to_camera @ Vector(corner) for corner in obj.bound_box]
        depth = [-p.z for p in verts]
        if max(depth) < near or min(depth) > far:
            continue
        # A box straddling the near plane may cover the whole screen. Do not
        # classify it offscreen by projecting corners behind the camera.
        if min(depth) <= near:
            boxes.append((0., 1., 0., 1.))
            continue
        us = [(p.x*plane/-p.z-left)/(right-left) for p in verts]
        vs = [(p.y*plane/-p.z-bottom)/(top-bottom) for p in verts]
        u0, u1 = max(0., min(us)), min(1., max(us))
        v0, v1 = max(0., min(vs)), min(1., max(vs))
        if u1 > u0 and v1 > v0:
            boxes.append((u0, u1, v0, v1))
    if not boxes:
        return 'offscreen', None, 0.

    # Screen rays describe the composition. A second grid inside each projected
    # component can see thin apertures or tiny, deliberately distant targets.
    hits = [hit((i+.5)/9., (j+.5)/9.) for i, j in product(range(9), repeat=2)]
    faces = Counter(hits)
    (name, face), count = faces.most_common(1)[0]
    if target.get('needsSurroundings') and count == len(hits) and name in family and primitives.get(name) == 'cube':
        return 'featureless-target', name, 1.
    subject_hits = sum(name in family for name, _ in hits)
    if target.get('inspectActionFrames') and name and name not in family and count >= len(hits)-1 and subject_hits <= 1:
        # A single background face fills virtually all the frame despite the target's
        # substantial projected extent. Tiny/distant inserts and intentional slit
        # compositions are not tested against this signal.
        if max((u1-u0)*(v1-v0) for u0,u1,v0,v1 in boxes) >= .08 and primitives[target['objectId']]=='cube':
            return 'background-dominates', name, count/len(hits)
    if subject_hits:
        return None, None, 0.
    blocking = Counter()
    for u0, u1, v0, v1 in boxes:
        for x, y in product((.1, .3, .5, .7, .9), repeat=2):
            name, _ = hit(u0+x*(u1-u0), v0+y*(v1-v0))
            if name in family:
                return None, None, 0.
            if name:
                blocking[name] += 1
    # When the entire target-probe grid misses, require the same near object
    # over most of the view too. Thin intentional foregrounds and decorative
    # cutouts do not warrant an automatic camera repair.
    if len(blocking) == 1:
        dominant, count = next(iter(blocking.items()))
        screen_hits = sum(name == dominant for name, _ in hits)
        if primitives.get(dominant) in ('cube','sphere','cylinder','cone') and count == 25*len(boxes) and screen_hits >= .9*len(hits):
            return 'occluded', dominant, screen_hits/len(hits)
    return None, None, 0.


def feature_coverage(scene, camera, subject):
    """Test actual near-surface points on one named mesh at the authored moment."""
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = subject.evaluated_get(graph)
    cam = camera.evaluated_get(graph)
    inverse = cam.matrix_world.inverted()
    origin = cam.matrix_world.translation
    corners = cam.data.view_frame(scene=scene)
    left, right = min(v.x for v in corners), max(v.x for v in corners)
    bottom, top = min(v.y for v in corners), max(v.y for v in corners)
    plane = -corners[0].z
    faces = mesh.data.polygons
    if not faces:
        return None, None, 0.
    # All analytic primitives are bounded in detail. Spread a fixed probe budget
    # across faces plus vertices so a small exposed edge need not contain a face centre.
    verts = mesh.data.vertices
    def distributed(items, limit):
        count = min(len(items), limit)
        return [items[i*len(items)//count] for i in range(count)]
    points = [p.center for p in distributed(faces, 192)] + [v.co for v in distributed(verts, 96)]
    blockers = Counter()
    projected = 0
    for point in points:
        world = mesh.matrix_world @ point
        local = inverse @ world
        depth = -local.z
        if not (cam.data.clip_start < depth < cam.data.clip_end and
                left <= local.x*plane/depth <= right and bottom <= local.y*plane/depth <= top):
            continue
        projected += 1
        delta = world-origin
        direction = delta.normalized()
        # Match the camera's clipping plane; surfaces between the lens and this
        # plane disappear on render. Count occluders only strictly ahead of the target.
        near = cam.data.clip_start*delta.length/depth
        tolerance = max(1e-6, delta.length*1e-6)
        hit, at, _, _, obj, _ = scene.ray_cast(graph, origin+direction*near, direction,
                                              distance=delta.length-near+tolerance)
        if hit and obj.name == subject.name:
            return None, None, 0.
        if hit and (at-origin).length < delta.length-tolerance:
            blockers[obj.name] += 1
    if not projected:
        # Face/vertex probes may miss a small unoccluded area of an oversized
        # mesh intersecting the frustum. Its projected box is conservative.
        bounds = [inverse @ (mesh.matrix_world @ Vector(p)) for p in mesh.bound_box]
        if all(-p.z < cam.data.clip_start for p in bounds) or all(-p.z > cam.data.clip_end for p in bounds):
            return 'offscreen', None, 0.
        if all(-p.z >= cam.data.clip_start for p in bounds):
            uv = [(p.x*plane/-p.z,p.y*plane/-p.z) for p in bounds]
            if (max(x for x,y in uv)<left or min(x for x,y in uv)>right or
                    max(y for x,y in uv)<bottom or min(y for x,y in uv)>top):
                return 'offscreen', None, 0.
        return None, None, 0.
    if blockers and sum(blockers.values()) == projected:
        name, count = blockers.most_common(1)[0]
        return 'occluded', name, count/projected
    return None, None, 0.


def inspect(scene, data, targets):
    objects = {obj['id']: bpy.data.objects[obj['id']] for obj in data['objects']}
    primitives = {obj['id']: obj['primitive'] for obj in data['objects']}
    shots = {shot['id']: shot for shot in data['shots']}
    failures = []
    for target in targets:
        shot = shots[target['shotId']]
        root = objects[target['objectId']]
        family = {obj.name for obj in (root, *root.children_recursive)}
        camera = bpy.data.objects['camera_' + shot['id']]
        first, last = shot['startFrame'], shot['endFrame']
        total = last-first+1
        if target.get('directFrames'):
            frames = sorted(set(target['directFrames']))
            bad_frames = []
            for frame in frames:
                scene.frame_set(frame)
                reason, blocker, fraction = feature_coverage(scene, camera, root)
                if reason:
                    bad_frames.append((frame, reason, blocker, fraction))
            if bad_frames and (target.get('requireEveryFrame') or len(bad_frames)==len(frames)):
                contact = (shot.get('qaFrames') or {}).get('contact', (first+last)//2)
                frame, reason, blocker, fraction = min(bad_frames, key=lambda row: abs(row[0]-contact))
                failures.append(dict(target, firstFrame=bad_frames[0][0], lastFrame=bad_frames[-1][0],
                                     reason=reason, blockerId=blocker, probeFrame=frame,
                                     dominantObject=blocker, dominantFraction=round(fraction,3)))
            continue
        bad = []
        full_cover = Counter()
        readable = []
        for frame in range(first, last+1):
            scene.frame_set(frame)
            blocker = covered(scene, camera, objects, primitives, family)
            if blocker:
                full_cover[blocker] += 1
                reason, dominant, ratio = 'occluded', blocker, 1.
            elif target.get('fullOcclusionOnly'):
                break
            else:
                reason, dominant, ratio = frame_coverage(scene, camera, objects, family, primitives, target)
            if reason:
                bad.append((frame, reason, dominant, ratio))
            else:
                readable.append(frame)
        # Keep the previous exact proof and on-disk format for fully blocked shots.
        if len(full_cover) == 1 and sum(full_cover.values()) == total:
            failures.append(dict(target, blockerId=next(iter(full_cover)), firstFrame=first, lastFrame=last))
            continue
        if not bad or target.get('fullOcclusionOnly'):
            continue
        phases = shot.get('qaFrames') or {}
        critical = {phases.get('contact'), phases.get('end')}
        failed = {row[0] for row in bad}
        contact_end_missing = (target.get('inspectActionFrames') and len(critical)==2 and
                               critical <= failed and len(bad) >= min(total, max(3, data['fps']//4)))
        isolated = len(readable) <= max(1, total//12) and len(readable) < total/3
        if readable and (target.get('allowBriefReveal') or not (isolated or contact_end_missing)):
            continue
        reasons = Counter(row[1] for row in bad)
        reason = reasons.most_common(1)[0][0]
        candidates = [row for row in bad if row[1] == reason]
        contact = (shot.get('qaFrames') or {}).get('contact', (first+last)//2)
        if contact_end_missing:
            candidates = [row for row in bad if row[0] in critical]
        probe, probe_reason, dominant, ratio = min(candidates, key=lambda row: abs(row[0]-contact))
        failures.append(dict(target, blockerId=dominant if probe_reason == 'occluded' else None,
                             firstFrame=bad[0][0], lastFrame=bad[-1][0], reason=probe_reason if contact_end_missing else ('intermittent' if readable else reason),
                             readableFrames=len(readable), shotFrames=total, probeFrame=probe,
                             dominantObject=dominant, dominantFraction=round(ratio, 3)))
    return failures
