import {
  AmbientLight, BoxGeometry, CanvasTexture, CylinderGeometry, DirectionalLight, EdgesGeometry,
  Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  NearestFilter, PlaneGeometry, Scene, SRGBColorSpace, Vector3
} from 'three';

const ink = 0x080808;
const paper = 0xfafafa;
const yellow = 0xffe500;
const chassis = 0xc6c6c6;
const unitBox = new BoxGeometry(1, 1, 1);
const boxEdges = new EdgesGeometry(unitBox);
const edgeInk = new LineBasicMaterial({color: ink});
const materials = new Map();

export const clamp = value => Math.max(0, Math.min(value, 1));
export const ease = value => {
  const amount = clamp(value);
  return amount * amount * (3 - 2 * amount);
};
const mix = (from, to, amount) => from + (to - from) * amount;

function material(color) {
  if (!materials.has(color)) {
    const Constructor = color === yellow ? MeshBasicMaterial : MeshLambertMaterial;
    materials.set(color, new Constructor({color, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1}));
  }
  return materials.get(color);
}

function group(parent, x = 0, y = 0, z = 0) {
  const node = new Group();
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

function block(parent, x, y, z, width, height, depth, color = paper, edges = true) {
  const mesh = new Mesh(unitBox, material(color));
  mesh.position.set(x, y, z);
  mesh.scale.set(width, height, depth);
  if (edges) mesh.add(new LineSegments(boxEdges, edgeInk));
  parent.add(mesh);
  return mesh;
}

function cylinder(parent, x, y, z, radius, depth, color, sides = 24, axis = 'z') {
  const mesh = new Mesh(new CylinderGeometry(radius, radius, depth, sides), material(color));
  mesh.position.set(x, y, z);
  if (axis === 'z') mesh.rotation.x = Math.PI / 2;
  if (axis === 'x') mesh.rotation.z = Math.PI / 2;
  parent.add(mesh);
  return mesh;
}

function joint(parent, start, end, width, color = ink) {
  const from = new Vector3(...start);
  const to = new Vector3(...end);
  const center = from.clone().lerp(to, .5);
  const beam = block(parent, center.x, center.y, center.z, width, from.distanceTo(to), width, color);
  beam.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), to.sub(from).normalize());
  return beam;
}

function pedestal(parent, width, depth) {
  block(parent, 0, -.27, 0, width - .16, .11, depth - .16, 0x343434);
  block(parent, 0, -.16, 0, width, .2, depth, 0x878787);
  block(parent, 0, -.039, 0, width, .045, depth, paper);
}

function machineScene() {
  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 1.33));
  const key = new DirectionalLight(0xffffff, 2.1);
  key.position.set(-5, 8, 7);
  scene.add(key);
  return {scene, root: group(scene)};
}

function typewriter() {
  const {scene, root} = machineScene();
  pedestal(root, 6, 4.3);
  for (const x of [-1.78, 1.78]) {
    for (const z of [-.95, .99]) block(root, x, .075, z, .43, .17, .46, ink, false);
  }
  block(root, 0, .33, 0, 4.13, .42, 2.74, ink);
  block(root, 0, .63, -.21, 4.14, .34, 2.34);
  block(root, 0, 1.06, -.76, 4.21, .55, 1.15);
  block(root, 0, 1.35, -.67, 3.42, .05, .56, ink);
  block(root, 0, .49, 1.38, 3.88, .11, .11, chassis);
  const keyboard = group(root, 0, .76, .53);
  keyboard.rotation.x = .24;
  block(keyboard, 0, 0, 0, 3.93, .175, 1.49);
  const keys = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 10; column++) {
      const key = group(keyboard, (column - 4.5) * .32 + (row - 1) * .055, .126, (row - 1) * .34 - .1);
      block(key, 0, 0, 0, .25, .113, .25, ink, false);
      block(key, 0, .061, -.017, .06, .012, .048, chassis, false);
      keys.push(key);
    }
  }
  block(keyboard, 0, .12, .56, 1.96, .07, .2, ink, false);
  const carriage = group(root, 0, 1.54, -.69);
  cylinder(carriage, 0, 0, 0, .15, 3.79, ink, 16, 'x');
  for (const side of [-1, 1]) {
    block(carriage, side * 1.88, -.12, -.04, .24, .4, .48);
    cylinder(carriage, side * 2.06, 0, 0, .245, .24, ink, 12, 'x');
    cylinder(carriage, side * 2.2, 0, 0, .114, .08, chassis, 12, 'x');
  }
  const lever = group(carriage, -1.8, .08, 0);
  block(lever, -.28, .15, 0, .62, .08, .10, chassis).rotation.z = -.38;
  block(lever, -.56, .25, -.01, .17, .09, .19, ink);
  const sheet = group(carriage, 0, .045, -.108);
  sheet.rotation.x = -.19;
  block(sheet, 0, .81, 0, 2.64, 1.62, .045);
  block(sheet, -.55, 1.35, .028, 1.01, .065, .012, ink, false);
  const lines = [];
  for (let row = 0; row < 7; row++) {
    const width = [2, 1.58, 1.8, 1.36, 1.87, 1.55, 1.2][row];
    const line = group(sheet, -1.05, 1.11 - row * .134, .032);
    block(line, width / 2, 0, 0, width, .027, .014, ink, false);
    lines.push(line);
  }
  const cursor = block(sheet, -.99, .976, .045, .075, .068, .016, yellow, false);
  const pilot = block(root, 1.71, .73, .87, .21, .064, .16, yellow, false);
  return {scene, target: 1.42, size: 5.64, pose(start, run, finish, active) {
    const pass = (run % 3.95) / 3.95;
    const travel = Math.floor(clamp(pass / .86) * 22) / 22;
    const settled = pass > .87 ? 1 - ease((pass - .87) / .13) : 1;
    const cursorTravel = travel * settled;
    carriage.position.x = (start * .25 - cursorTravel * .80) * (1 - finish);
    lever.rotation.z = (start * .13 + .54 * Math.sin(Math.PI * ease((pass - .83) / .17))) * (1 - finish);
    const pedal = Math.floor(run * 8.2);
    const depth = .075 * Math.sin(Math.PI * clamp((run * 8.2 - pedal) / .72));
    const downKey = (pedal * 7 + Math.floor(pedal / 3)) % keys.length;
    keys.forEach((key, index) => { key.position.y = .126 - (index === downKey && active && run > 0 ? depth * (1 - finish) : 0); });
    sheet.position.y = .045 + .124 * cursorTravel + .67 * finish;
    sheet.position.z = -.108 + .19 * finish;
    sheet.rotation.x = -.19 + .11 * finish;
    lines.forEach((line, index) => {
      line.visible = index < 2 || active || finish > 0;
      line.scale.x = index < 2 ? 1 : Math.max(.001, mix(clamp(cursorTravel * 5 - index + 2), 1, finish));
    });
    cursor.visible = active && finish < .96;
    cursor.position.x = -1.035 + cursorTravel * 1.86;
    cursor.position.y = .976 - Math.floor(cursorTravel * 5) * .134;
    pilot.visible = active;
  }};
}

function scanDesign() {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#181818';
  ctx.fillRect(0, 0, 160, 96);
  ctx.fillStyle = '#2b2b2b';
  for (let x = 8; x < 160; x += 16) ctx.fillRect(x, 0, 1, 96);
  for (let y = 8; y < 96; y += 16) ctx.fillRect(0, y, 160, 1);
  ctx.fillStyle = '#d2d2d2';
  ctx.fillRect(41, 22, 10, 49);
  ctx.fillRect(38, 17, 16, 7);
  ctx.fillRect(39, 14, 14, 3);
  ctx.fillRect(42, 11, 8, 3);
  ctx.fillRect(35, 70, 22, 7);
  ctx.fillStyle = '#808080';
  ctx.fillRect(48, 22, 3, 49);
  ctx.fillStyle = '#111';
  ctx.fillRect(44, 32, 4, 4);
  ctx.fillRect(44, 48, 4, 5);
  ctx.fillRect(44, 64, 4, 6);
  ctx.fillStyle = '#777';
  for (let x = 0; x < 160; x += 2) {
    const y = Math.floor(69 + Math.sin(x * .079) * 5 + Math.sin(x * .14) * 4);
    ctx.fillRect(x, Math.max(x > 33 && x < 58 ? 77 : 0, y), 2, 3);
  }
  ctx.fillStyle = '#ababab';
  for (const [x, y, width] of [[76, 38, 21], [107, 54, 32], [84, 75, 13], [8, 81, 21]]) ctx.fillRect(x, y, width, 2);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter;
  return texture;
}

function screen(parent, width, height, texture, z) {
  const panel = new Mesh(new PlaneGeometry(width, height), new MeshBasicMaterial({map: texture}));
  panel.position.z = z;
  parent.add(panel);
  return panel;
}

function developingCabinet() {
  const {scene, root} = machineScene();
  pedestal(root, 6, 4.3);
  block(root, 0, 1.135, -.24, 4.12, 2.27, 2.15, ink);
  for (const side of [-1, 1]) block(root, side * 2.07, 1.12, -.22, .25, 2.28, 2.29);
  block(root, 0, 2.27, -.24, 4.35, .18, 2.31);
  block(root, 0, .14, -.2, 4.35, .22, 2.19, chassis);
  for (const height of [.52, 1.025, 1.53]) {
    block(root, 0, height, .896, 3.93, .44, .12);
    block(root, -.99, height, .968, .76, .114, .043, ink, false);
    block(root, 1.48, height, .968, .36, .16, .043, chassis, false);
  }
  const drawer = group(root, 0, 2.002, .96);
  block(drawer, 0, 0, 0, 3.93, .39, .13);
  block(drawer, 0, -.161, -.55, 3.82, .069, 1.1, chassis);
  for (const side of [-1, 1]) block(drawer, 1.87 * side, -.035, -.55, .08, .26, 1.13);
  block(drawer, -.99, .013, .076, .76, .114, .043, ink, false);
  const drawerSignal = block(drawer, 1.48, .011, .077, .33, .12, .049, yellow, false);
  const supports = [-1.13, 1.13].map(x => block(root, x, 2.43, -.39, .19, .23, .20, ink));
  const frame = group(root, 0, 3.18, -.42);
  frame.rotation.x = -.14;
  block(frame, 0, 0, 0, 3.88, 2.36, .14, chassis);
  block(frame, 0, 0, .087, 3.71, 2.19, .08);
  block(frame, 0, .04, .132, 3.37, 1.92, .024, ink);
  const technical = screen(frame, 3.24, 1.824, scanDesign(), .155);
  technical.position.y = .04;
  const mask = block(frame, 0, 0, .179, 3.24, 1, .015, ink, false);
  const scanner = group(frame, 0, .92, .223);
  block(scanner, 0, 0, 0, 3.58, .068, .13, yellow, false);
  for (const side of [-1, 1]) block(scanner, 1.79 * side, 0, 0, .16, .18, .17, ink, false);
  return {scene, target: 1.91, size: 6.65, pose(start, run, finish, active) {
    const pass = (run % 4.6) / 4.6;
    const sweep = .5 - Math.cos(pass * Math.PI * 2) * .5;
    const opened = start * (1 - finish * .85);
    drawer.position.z = .96 + .91 * opened;
    frame.position.y = 3.18 + .48 * start - .15 * finish;
    frame.position.z = -.42 + .41 * start;
    frame.rotation.x = -.14 + .065 * start;
    for (const support of supports) {
      const height = Math.max(.15, frame.position.y - 3.31);
      support.scale.y = height;
      support.position.y = 2.35 + height / 2;
      support.position.z = frame.position.z + .09;
    }
    const line = mix(.91 - sweep * 1.74, -.86, finish);
    scanner.position.y = line;
    scanner.visible = active && start > .4 && finish < .97;
    mask.visible = scanner.visible;
    mask.scale.y = Math.max(.001, line + .872);
    mask.position.y = (line - .872) / 2;
    drawerSignal.visible = active;
  }};
}

function reel(parent, x, y, z, radius) {
  const wheel = group(parent, x, y, z);
  cylinder(wheel, 0, 0, 0, radius, .28, ink);
  cylinder(wheel, 0, 0, .159, radius * .95, .06, paper);
  const bore = radius * .173;
  for (let index = 0; index < 6; index++) {
    const angle = index * Math.PI / 3;
    cylinder(wheel, Math.cos(angle) * radius * .60, Math.sin(angle) * radius * .60, .195, bore, .021, ink, 10);
  }
  cylinder(wheel, 0, 0, .213, radius * .25, .10, ink, 12);
  cylinder(wheel, 0, 0, .277, radius * .09, .07, chassis, 10);
  return wheel;
}

function cameraRig() {
  const {scene, root} = machineScene();
  pedestal(root, 6, 4.3);
  const tripodFeet = [[-1.42, .014, .99], [1.50, .014, .89], [-.43, .014, -1.23]];
  for (const feet of tripodFeet) {
    joint(root, [-.20, 1.79, -.16], feet, .147);
    joint(root, [-.20, 1.74, -.16], [mix(-.2, feet[0], .65), .72, mix(-.16, feet[2], .65)], .089, chassis);
    block(root, feet[0], .042, feet[2], .23, .096, .21, ink);
  }
  block(root, -.18, 1.79, -.15, 1.22, .21, .72, ink);
  const camera = group(root, -.12, 2.45, -.37);
  block(camera, 0, 0, 0, 2.86, 1.32, 1.56);
  block(camera, 0, -.57, .015, 2.9, .19, 1.58, ink);
  block(camera, .79, .734, -.08, .60, .25, .59, chassis);
  block(camera, 1.45, .05, .02, .10, .8, 1.08, chassis);
  block(camera, 1.51, .05, .0, .035, .68, .92, ink);
  const belt = group(camera, 1.538, .052, 0);
  const strip = [];
  for (let index = 0; index < 7; index++) {
    const frame = group(belt, 0, 0, -.4 + index * .13);
    block(frame, 0, .00, 0, .016, .26, .095, chassis, false);
    block(frame, .006, .214, 0, .014, .064, .066, paper, false);
    block(frame, .006, -.214, 0, .014, .064, .066, paper, false);
    strip.push(frame);
  }
  const gate = block(camera, 1.562, .052, -.01, .015, .62, .038, yellow, false);
  const lens = group(camera, .505, .02, .735);
  cylinder(lens, 0, 0, .145, .62, .32, ink);
  cylinder(lens, 0, 0, .37, .635, .18, paper);
  cylinder(lens, 0, 0, .55, .73, .23, ink);
  cylinder(lens, 0, 0, .69, .686, .066, paper);
  cylinder(lens, 0, 0, .734, .57, .05, ink);
  cylinder(lens, 0, 0, .766, .38, .039, 0x515151);
  cylinder(lens, -.09, .13, .79, .08, .02, chassis, 8);
  cylinder(lens, .142, -.13, .792, .043, .02, chassis, 8);
  const shutter = block(lens, 0, 0, .811, .75, .55, .04, ink, false);
  const small = reel(camera, .90, .97, -.03, .47);
  const large = reel(camera, -.58, 1.22, -.08, .765);
  block(camera, -.862, .125, .79, .26, .36, .085, ink);
  const signal = block(camera, -.862, .125, .843, .114, .127, .041, yellow, false);
  return {scene, target: 2.04, size: 6.65, pose(start, run, finish, active) {
    const roll = run * 1.35;
    camera.rotation.x = -.078 * start * (1 - finish) + .018 * Math.sin(run * 1.7) * (1 - finish);
    large.rotation.z = roll;
    small.rotation.z = roll * -1.62;
    strip.forEach((frame, index) => {
      frame.position.z = -.46 + ((index * .13 + run * .33) % .91);
      frame.visible = Math.abs(frame.position.z) < .373;
    });
    gate.visible = signal.visible = active;
    shutter.scale.y = mix(.55, .052, start * (1 - finish * .65));
  }};
}

export const modelFactories = {text: typewriter, image: developingCabinet, video: cameraRig};
