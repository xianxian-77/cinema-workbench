import {OrthographicCamera, WebGLRenderer} from 'three';
import {generationArtwork, generationKind} from '../../shared/generation-artwork';
import {ease, modelFactories} from './generation-models.js';

const views = new Set();
const models = new Map();
const width = 640, height = 416;
let renderer, camera, reduced, frame = 0, unavailable = false;

function requestPaint() {
  if (!frame && views.size && !document.hidden && !unavailable) frame = requestAnimationFrame(paint);
}

function useFallback() {
  unavailable = true;
  for (const view of views) {
    view.canvas.hidden = true;
    delete view.host.dataset.webgl;
  }
}

function context() {
  if (renderer) return renderer;
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2', {antialias: true, alpha: true, powerPreference: 'low-power'});
  if (!gl) return null;
  const instance = new WebGLRenderer({canvas: probe, context: gl, antialias: true, alpha: true});
  instance.setSize(width, height, false);
  instance.setScissorTest(true);
  probe.addEventListener('webglcontextlost', useFallback);
  camera = new OrthographicCamera(-4, 4, 3, -3, .1, 40);
  renderer = instance;
  return renderer;
}

function draw(view, activeRenderer, time) {
  const {canvas, host, kind, phase, startedAt, since, transparent} = view;
  const viewWidth = host.clientWidth, viewHeight = host.clientHeight;
  const scale = Math.min(devicePixelRatio, 1.25, width / viewWidth, height / viewHeight);
  const pixelsWide = Math.max(1, Math.floor(viewWidth * scale)), pixelsHigh = Math.max(1, Math.floor(viewHeight * scale));
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  if (!models.has(kind)) models.set(kind, modelFactories[kind]());
  const model = models.get(kind);
  const quiet = reduced.matches;
  const age = Math.max(0, (time - startedAt) / 1000);
  const finishing = phase === 'finishing';
  const running = phase === 'running';
  const finish = finishing ? quiet ? 1 : ease((time - since) / 620) : 0;
  const activeTime = running ? time - since : phase === 'starting' ? time - since - 770 : 0;
  const run = quiet ? 0 : finishing ? view.lastRun : Math.max(0, activeTime / 1000);
  if (!finishing) view.lastRun = run;
  const boot = quiet ? 1 : ease(age / .77);
  const opening = phase === 'queued' ? .22 * boot : boot;
  model.pose(opening, run, finish, phase !== 'queued' && finish < 1);
  const aspect = viewWidth / viewHeight;
  const half = model.size * .5 * Math.max(1, 1.20 / aspect);
  const target = model.target - .21 + (kind === 'text' ? finish * .29 : 0);
  const dock = viewWidth < 150;
  const bearing = .55 + (!dock && !quiet ? .073 * Math.sin(age * .48) : 0);
  camera.left = -half * aspect; camera.right = half * aspect;
  camera.top = half; camera.bottom = -half;
  camera.zoom = dock ? .86 : .92 + .018 * opening;
  camera.position.set(Math.sin(bearing) * 10, 5.8 + target, Math.cos(bearing) * 10);
  camera.lookAt(0, target, 0);
  camera.updateProjectionMatrix();
  activeRenderer.setViewport(0, 0, pixelsWide, pixelsHigh);
  activeRenderer.setScissor(0, 0, pixelsWide, pixelsHigh);
  activeRenderer.setClearColor(0x141414, transparent ? 0 : 1);
  activeRenderer.render(model.scene, camera);
  if (transparent) view.context.clearRect(0, 0, pixelsWide, pixelsHigh);
  view.context.drawImage(activeRenderer.domElement, 0, height - pixelsHigh, pixelsWide, pixelsHigh, 0, 0, pixelsWide, pixelsHigh);
  canvas.hidden = false;
  if (!host.hasAttribute('data-webgl')) host.dataset.webgl = '';
}

function paint(stamp) {
  frame = 0;
  let moving = false;
  const time = Date.now();
  try {
    for (const view of views) {
      if (!view.host.isConnected || !view.host.clientWidth || !view.host.clientHeight || !view.host.getClientRects().length) continue;
      const activeRenderer = context();
      if (!activeRenderer) {useFallback();return;}
      const inMotion = !reduced.matches && (view.phase === 'finishing' ? time - view.since < 660 :
        view.phase !== 'queued' || time - view.startedAt < 800);
      moving ||= inMotion;
      const interval = view.host.clientWidth < 150 ? 52 : 22;
      if (!view.dirty && (!inMotion || stamp - view.painted < interval)) continue;
      draw(view, activeRenderer, time);
      view.painted = stamp;
      view.dirty = false;
    }
  } catch {
    useFallback();
  }
  if (moving) requestPaint();
}

export function mountGenerationMotion(host, title, {startedAt = Date.now(), phase = 'running', phaseStartedAt = startedAt, transparent = false} = {}) {
  const fallback = document.createElement('div'), canvas = document.createElement('canvas');
  fallback.className = 'generation-motion-fallback';
  fallback.innerHTML = generationArtwork(title);
  canvas.className = 'generation-motion-canvas';
  canvas.hidden = true;
  host.classList.add('generation-motion');
  const kind = generationKind(title);
  host.dataset.motion = kind;
  host.dataset.phase = phase;
  host.replaceChildren(fallback, canvas);
  const view = {host, canvas, context:canvas.getContext('2d'), kind, startedAt, phase, since:phaseStartedAt, transparent, lastRun:0, painted:0, dirty:true};
  reduced ||= matchMedia('(prefers-reduced-motion: reduce)');
  const refresh = () => {view.dirty = true;requestPaint();};
  if (!views.size) {
    reduced.addEventListener('change', repaint);
    document.addEventListener('visibilitychange', requestPaint);
  }
  views.add(view);
  const resize = new ResizeObserver(refresh);
  resize.observe(host);
  requestPaint();
  return {
    setPhase(next, since = Date.now()) {
      if (view.phase === next) return;
      view.phase = next;
      view.since = since;
      host.dataset.phase = next;
      refresh();
    },
    dispose() {
      resize.disconnect();
      views.delete(view);
      if (!views.size) {
        reduced.removeEventListener('change', repaint);
        document.removeEventListener('visibilitychange', requestPaint);
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
      }
      delete host.dataset.webgl;
      host.replaceChildren();
    },
  };
}

function repaint() {
  for (const view of views) view.dirty = true;
  requestPaint();
}
