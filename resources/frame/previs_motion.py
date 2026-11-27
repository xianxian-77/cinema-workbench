"""Measure the named action proxy or camera in the evaluated scene."""
from mathutils import Vector
from math import hypot
import bpy


def camera_sample(scene, shot, beat, data):
    """Measure the shift of stationary world points at the shot's working distance."""
    changes = []
    landmarks = []
    camera_object = bpy.data.objects['camera_' + shot['id']]
    threshold = max(.5, min(data['width'], data['height']) / 850.)
    for frame in range(beat['startFrame'], beat['endFrame'] + 1):
        scene.frame_set(frame)
        camera = camera_object.evaluated_get(bpy.context.evaluated_depsgraph_get())
        world = camera.matrix_world
        inverse = world.inverted()
        plane = camera.data.view_frame(scene=scene)
        half_x = max(v.x for v in plane) / -plane[0].z
        half_y = max(v.y for v in plane) / -plane[0].z
        moved = False
        for point, x, y in landmarks:
            p = inverse @ point
            if p.z >= -camera.data.clip_start or hypot(
                    (p.x / -p.z / half_x - x) * data['width'] / 2,
                    (p.y / -p.z / half_y - y) * data['height'] / 2) >= threshold:
                moved = True
                break
        if not landmarks or moved:
            if moved:
                changes.append(frame)
            # Rotation, trucking and push-ins all project differently; using several
            # points also distinguishes a zoom towards a static centre from no move.
            key = min(shot['keys'], key=lambda k: abs(k['frame'] - frame))
            depth = max(camera.data.clip_start * 2, (Vector(key['target']) - Vector(key['position'])).length)
            landmarks = [(world @ Vector((x * half_x * depth, y * half_y * depth, -depth)), x, y)
                         for x, y in ((0, 0), (-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5))]
    return dict(shotId=shot['id'], startFrame=beat['startFrame'],
                endFrame=beat['endFrame'], changedFrames=changes)


def target_changes(scene, data, shot, beat, root, color_tracks):
    members = {root, *root.children_recursive}
    anchors = {}
    for obj in members:
        faces = obj.data.polygons
        # Stable local surface points, also usable after a bevel modifier.
        # A nearest first-hit check below discards samples hidden by other objects.
        count = min(13, len(faces))
        anchors[obj] = [faces[i * len(faces) // count].center.copy() for i in range(count)]
    initial = {}
    initial_colors = {}
    changes = []
    for frame in range(beat['startFrame'], beat['endFrame'] + 1):
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        camera = bpy.data.objects['camera_' + shot['id']].evaluated_get(graph)
        inverse = camera.matrix_world.inverted()
        origin = camera.matrix_world.translation
        plane = camera.data.view_frame(scene=scene)
        span_x = max(v.x for v in plane)-min(v.x for v in plane)
        span_y = max(v.y for v in plane)-min(v.y for v in plane)
        focal = -plane[0].z
        near = camera.data.clip_start
        far = camera.data.clip_end

        def project(point):
            p = inverse @ point
            if -p.z <= near or -p.z >= far:
                return None
            return (p.x*focal/(-p.z*span_x)*data['width'],
                    p.y*focal/(-p.z*span_y)*data['height'])

        current = {obj: obj.evaluated_get(graph).matrix_world.copy() for obj in members}
        colors = {obj: tuple(obj.active_material.evaluated_get(graph).diffuse_color[:3])
                  for obj in members if obj.name in color_tracks}
        if not initial:
            initial = current
            initial_colors = colors
            continue
        moved = False
        for obj, local_points in anchors.items():
            color_change = obj in colors and max(abs(a-b) for a,b in zip(colors[obj], initial_colors[obj])) >= .025
            if initial[obj] == current[obj] and not color_change:
                continue
            for local in local_points:
                point = current[obj] @ local
                # Project both world poses through the *same* camera.
                # A pan or tracking shot alone cannot account for performance.
                now, old = project(point), project(initial[obj] @ local)
                if now is None or abs(now[0]) > data['width']/2 or abs(now[1]) > data['height']/2:
                    continue
                threshold = max(.5, min(data['width'], data['height']) / 850.)
                if not color_change and old and hypot(now[0]-old[0], now[1]-old[1]) < threshold:
                    continue
                delta = point-origin
                direction = delta.normalized()
                skip = near * delta.length / -(inverse @ point).z
                found, _, _, _, hit, _ = scene.ray_cast(
                    graph, origin+direction*skip, direction, distance=delta.length-skip+max(1e-5,delta.length*1e-5))
                if found and hit.name == obj.name:
                    moved = True
                    break
            if moved:
                break
        if moved:
            changes.append(frame)
            initial = current
            initial_colors = colors
    return changes


def samples(scene, data, objects):
    """Separate independent performers. Declaring a rig and its child tracks it once."""
    evidence = []
    color_tracks = {item['id'] for item in data['objects'] if item.get('colorKeys')}
    for shot in data['shots']:
        for beat in shot.get('motionBeats', []):
            if beat['mode'] == 'camera':
                evidence.append(camera_sample(scene, shot, beat, data))
            elif beat['mode'] == 'action':
                declared = {objects[name] for name in beat['objectIds']}
                targets = []
                for name in beat['objectIds']:
                    root = objects[name]
                    parent = root.parent
                    while parent and parent not in declared:
                        parent = parent.parent
                    if parent:
                        continue
                    changes = target_changes(scene, data, shot, beat, root, color_tracks)
                    targets.append(dict(objectId=name, changedFrames=changes))
                evidence.append(dict(shotId=shot['id'], startFrame=beat['startFrame'],
                                     endFrame=beat['endFrame'], targets=targets,
                                     changedFrames=sorted({f for t in targets for f in t['changedFrames']})))
    return evidence
