"""Trusted host renderer: consume bounded JSON data; never evaluate model code.

All movement/camera poses are baked as per-frame keys. No handler, imported .blend,
network reference, external texture or model-authored Python is used.
"""
import bpy
import importlib.util
import json
from itertools import product
import math
import os
import sys
from mathutils import Vector, Quaternion


def interpolate(keys, frame, fields):
    left = keys[0]
    right = keys[-1]
    for key in keys:
        if key['frame'] <= frame:
            left = key
        if key['frame'] >= frame:
            right = key
            break
    t = 0 if left['frame'] == right['frame'] else (frame-left['frame'])/(right['frame']-left['frame'])
    result = {}
    for field in fields:
        a, b = left[field], right[field]
        if field == 'roll':
            delta = b-a
            if abs(delta) > 180:
                delta -= math.copysign(360, delta)
            result[field] = a+delta*t
        else:
            result[field] = [x+(y-x)*t for x, y in zip(a, b)] if isinstance(a, list) else a+(b-a)*t
    return result


def aperture_block(data):
    """Closed mesh with a through-opening. Neighboring solid cells share one exterior surface."""
    aperture = data['aperture']
    normal = 'xyz'.index(aperture['axis'])
    axes = [[-0.5, 0.5] for _ in range(3)]
    void = {}
    for axis, center, size in zip([i for i in range(3) if i != normal], aperture['center'], aperture['size']):
        lower, upper = center - size / 2, center + size / 2
        if abs(lower + 0.5) <= 1e-9:
            lower = -0.5
        if abs(upper - 0.5) <= 1e-9:
            upper = 0.5
        axes[axis] = sorted(set([-0.5, lower, upper, 0.5]))
        void[axis] = axes[axis].index(lower)
    solid = {cell for cell in product(*(range(len(axis) - 1) for axis in axes))
             if any(cell[i] != missing for i, missing in void.items())}
    # Bit positions in a cell corner are x, y and z, from least significant to most.
    face_corners = [(0, 4, 6, 2), (1, 3, 7, 5), (0, 1, 5, 4),
                    (2, 6, 7, 3), (0, 2, 3, 1), (4, 5, 7, 6)]
    vertices, faces, convex_cells, indices = [], [], [], {}
    for cell in sorted(solid):
        corners = []
        for mask in range(8):
            index = tuple(n + ((mask >> i) & 1) for i, n in enumerate(cell))
            if index not in indices:
                indices[index] = len(vertices)
                vertices.append(tuple(axes[i][k] for i, k in enumerate(index)))
            corners.append(indices[index])
        convex_cells.append(corners)
        for side, order in enumerate(face_corners):
            neighbor = list(cell)
            neighbor[side // 2] += 1 if side % 2 else -1
            if tuple(neighbor) not in solid:
                faces.append([corners[i] for i in order])
    mesh = bpy.data.meshes.new(data['id'])
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(data['id'], mesh)
    bpy.context.collection.objects.link(obj)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    obj['previs_convex_cells'] = json.dumps(convex_cells)


def make_primitive(data):
    primitive = data['primitive']
    if data.get('aperture'):
        aperture_block(data)
    elif primitive == 'cube':
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif primitive == 'sphere':
        bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=0.5)
    elif primitive == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.5, depth=1)
    elif primitive == 'cone':
        bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=0.5, radius2=0, depth=1)
    elif primitive == 'torus':
        bpy.ops.mesh.primitive_torus_add(major_segments=24, minor_segments=12, major_radius=0.4, minor_radius=0.1)
    else:
        raise ValueError('Unknown primitive')
    obj = bpy.context.object
    obj.name = data['id']
    obj['previs_id'] = data['id']
    obj['formal_name'] = data['name']
    obj['previs_role'] = data['role']
    obj['reference_use'] = 'Proxy only: motion and space; not formal appearance'
    obj.dimensions = data['dimensions']
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.color = (*data['color'], 1)
    mat = bpy.data.materials.new(data['id']+'_proxy')
    mat.diffuse_color = obj.color
    mat.roughness = {'environment': 0.82, 'actor': 0.53, 'prop': 0.52, 'effect': 0.48}[data['role']]
    mat.metallic = 0
    obj.data.materials.append(mat)
    if data.get('edgeStyle') != 'sharp' and not data.get('aperture'):
        # Round only rims and hard corners. Use local dimensions, so thin
        # markings stay thin and a small object cannot inherit a set-sized rim.
        if primitive in ('cube', 'cylinder'):
            fraction = 0.045 if data.get('edgeStyle') == 'soft' else (
                0.012 if data['role'] == 'environment' else 0.028)
            bevel = obj.modifiers.new('Proxy edges', 'BEVEL')
            bevel.width = min(data['dimensions']) * fraction
            bevel.segments = 2
            bevel.limit_method = 'ANGLE'
            bevel.harden_normals = True
        if primitive in ('sphere', 'torus', 'cone', 'cylinder'):
            for face in obj.data.polygons:
                # Preserve flat end caps and the original primitive's topology.
                face.use_smooth = primitive in ('sphere', 'torus') or abs(face.normal.z) < 0.999
        if primitive in ('cube', 'cylinder'):
            normal = obj.modifiers.new('Proxy face normals', 'WEIGHTED_NORMAL')
            normal.keep_sharp = True
    return obj


def main(audit_only=False):
    args = sys.argv[sys.argv.index('--')+1:]
    if len(args) != 2:
        raise ValueError('Expected scene.json and execution directory')
    source, directory = map(os.path.realpath, args)
    if os.path.dirname(source) != directory:
        raise ValueError('Scene must be inside execution directory')
    with open(source, encoding='utf8') as f:
        data = json.load(f)
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = data['frameCount']
    scene.render.fps = data['fps']
    scene.render.fps_base = 1
    scene.render.resolution_x = data['width']
    scene.render.resolution_y = data['height']
    scene.render.resolution_percentage = 100
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.studio_light = 'paint.sl'
    scene.display.shading.color_type = 'MATERIAL'
    # Workbench's hard cast-shadow pass can black out an entire enclosed set.
    # Studio fill and local contact shading keep flat panels and joins legible.
    scene.display.shading.show_shadows = False
    scene.display.shading.show_cavity = True
    scene.display.shading.cavity_type = 'BOTH'
    scene.display.shading.cavity_ridge_factor = 0.65
    scene.display.shading.cavity_valley_factor = 0.85
    scene.display.shading.curvature_ridge_factor = 0.9
    scene.display.shading.curvature_valley_factor = 0.75
    scene.display.shading.show_specular_highlight = True
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.display.shading.background_type = 'WORLD'
    scene.world.color = (0.08, 0.08, 0.08)
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = data['unitScale']
    scene['previs_note'] = 'Proxy animation; visual and physical review remain separate.'
    objects = {o['id']: make_primitive(o) for o in data['objects']}
    for item in data['objects']:
        obj = objects[item['id']]
        if item['parentId']:
            obj.parent = objects[item['parentId']]
        for frame in range(1, data['frameCount']+1):
            pose = interpolate(item['keys'], frame, ['position', 'rotation', 'scale'])
            obj.location = pose['position']
            obj.rotation_euler = [math.radians(x) for x in pose['rotation']]
            obj.scale = pose['scale']
            obj.keyframe_insert(data_path='location', frame=frame)
            obj.keyframe_insert(data_path='rotation_euler', frame=frame)
            obj.keyframe_insert(data_path='scale', frame=frame)
            if item.get('colorKeys'):
                mat = obj.active_material
                mat.diffuse_color = (*interpolate(item['colorKeys'], frame, ['color'])['color'], 1)
                mat.keyframe_insert(data_path='diffuse_color', frame=frame)
    for shot in data['shots']:
        camera_data = bpy.data.cameras.new(shot['id'])
        camera = bpy.data.objects.new('camera_'+shot['id'], camera_data)
        scene.collection.objects.link(camera)
        camera_data.lens = shot['lens']
        camera_data.clip_start = 0.001
        camera_data.clip_end = 1000000
        camera.rotation_mode = 'QUATERNION'
        camera['shot_description'] = shot['description']
        previous = None
        for frame in range(shot['startFrame'], shot['endFrame']+1):
            pose = interpolate(shot['keys'], frame, ['position', 'target', 'roll'])
            direction = Vector(pose['target']) - Vector(pose['position'])
            if direction.length < 0.000001:
                raise ValueError('Interpolated camera position equals target at frame '+str(frame))
            rotation = direction.to_track_quat('-Z', 'Y') @ Quaternion((0, 0, 1), math.radians(pose['roll']))
            if previous and rotation.dot(previous) < 0:
                rotation.negate()
            previous = rotation.copy()
            camera.location = pose['position']
            camera.rotation_quaternion = rotation
            camera.keyframe_insert(data_path='location', frame=frame)
            camera.keyframe_insert(data_path='rotation_quaternion', frame=frame)
        marker = scene.timeline_markers.new(shot['id'], frame=shot['startFrame'])
        marker.camera = camera
        if shot['startFrame'] == 1:
            scene.camera = camera
    scene.frame_set(1)
    scene.render.filepath = '//frames/'
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(directory, 'scene.blend'), relative_remap=False)
    # Evaluated bounds are evidence only, not a claim of collision/contact verification.
    sampled = {(data['frameCount'] + 1) // 2}
    for shot in data['shots']:
        sampled.update((shot['startFrame'], shot['endFrame']))
        sampled.update((shot.get('qaFrames') or {}).values())
    records = []
    for frame in sorted(sampled):
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        row = {'frame': frame, 'objects': []}
        for name, obj in objects.items():
            evaluated = obj.evaluated_get(graph)
            bounds = [evaluated.matrix_world @ Vector(corner) for corner in evaluated.bound_box]
            row['objects'].append({'id': name, 'min': [min(p[i] for p in bounds) for i in range(3)],
                                   'max': [max(p[i] for p in bounds) for i in range(3)]})
        records.append(row)
    with open(os.path.join(directory, 'geometry-report.json'), 'w', encoding='utf8') as f:
        json.dump({'scope': 'Evaluated world bounding boxes at cut boundaries, segment midpoint and authored action samples', 'frames': records}, f, ensure_ascii=False)
    # Blender doesn't add the installed host script directory to its module
    # search path. Load this trusted sibling by path, never from the scene directory.
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('previs_geometry', os.path.join(os.path.dirname(os.path.realpath(__file__)), 'previs_geometry.py'))
    geometry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(geometry)
    audit = geometry.evaluate_geometry(scene, objects, data)
    with open(os.path.join(directory, 'audit.json'), 'w', encoding='utf8') as f:
        json.dump(audit, f, ensure_ascii=False, allow_nan=False, indent=2)
    if audit['status'] == 'failed':
        failed = next(check for check in audit['checks'] if check['violationCount'])
        event = failed['firstViolation']
        raise ValueError(f"PREVIS geometry {event['reason']} at frame {event['frame']}: {failed['subjectId']} {failed['otherId']}; see audit.json")
    print('PREVIS geometry '+audit['status'], flush=True)
    target_file = os.path.join(directory, 'sight-targets.json')
    if os.path.isfile(target_file):
        spec = importlib.util.spec_from_file_location('previs_visibility', os.path.join(os.path.dirname(os.path.realpath(__file__)), 'previs_visibility.py'))
        visibility = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(visibility)
        with open(target_file, encoding='utf8') as f:
            findings = visibility.inspect(scene, data, json.load(f))
        with open(os.path.join(directory, 'occlusion.json'), 'w', encoding='utf8') as f:
            json.dump(findings, f, ensure_ascii=False)
        if findings:
            if not audit_only:
                for row in findings:
                    frame = row.get('probeFrame', row['firstFrame'])
                    scene.frame_set(frame)
                    scene.camera = bpy.data.objects['camera_'+row['shotId']]
                    scene.render.filepath = os.path.join(directory, str(frame).zfill(6)+'.png')
                    bpy.ops.render.render(write_still=True)
            raise ValueError('PREVIS camera readability check failed; see occlusion.json')
    if any(shot.get('motionBeats') for shot in data['shots']):
        spec = importlib.util.spec_from_file_location('previs_motion', os.path.join(os.path.dirname(os.path.realpath(__file__)), 'previs_motion.py'))
        motion = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(motion)
        with open(os.path.join(directory, 'motion-samples.json'), 'w', encoding='utf8') as f:
            json.dump(motion.samples(scene, data, objects), f)
    if audit_only:
        return
    for frame in range(1, data['frameCount']+1):
        scene.frame_set(frame)
        # Explicit camera selection while rendering; stored markers retain offline switching.
        shot = next(s for s in data['shots'] if s['startFrame'] <= frame <= s['endFrame'])
        scene.camera = bpy.data.objects['camera_'+shot['id']]
        scene.render.filepath = os.path.join(directory, 'frames', str(frame).zfill(6)+'.png')
        bpy.ops.render.render(write_still=True)
        print('PREVIS frame '+str(frame)+'/'+str(data['frameCount']), flush=True)
    sample_file = os.path.join(directory, 'set-only-samples.json')
    if os.path.isfile(sample_file):
        with open(sample_file, encoding='utf8') as f:
            samples = json.load(f)
        # Execute after the master and editable scene have been saved. A component
        # marked environment under a character, prop or effect stays with its parent.
        for obj in objects.values():
            if obj['previs_role'] != 'environment':
                obj.hide_render = True
                for child in obj.children_recursive:
                    child.hide_render = True
        output = os.path.join(directory, 'set-only')
        os.mkdir(output)
        for sample in samples:
            frame = sample['frame']
            scene.frame_set(frame)
            scene.camera = bpy.data.objects['camera_'+sample['shot']]
            scene.render.filepath = os.path.join(output, str(frame).zfill(6)+'.png')
            bpy.ops.render.render(write_still=True)
    print('PREVIS render-completed', flush=True)


if __name__ == '__main__':
    main()
