import * as THREE from 'three';
import { loadActor, Performer, addLights, TILT, yawFor } from './actor.js';
import { Ragdoll } from './ragdoll.js';

const api = window.pet;
const canvas = document.getElementById('view');
const bubble = document.getElementById('bubble');
const nameTag = document.getElementById('name');

// Окно всегда одного размера относительно самого большого роста персонажа.
const { WIDE, TALL, FOOT } = api.frame;

const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
renderer.setClearColor(0, 0);
const scene = new THREE.Scene();
addLights(scene);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 30);

const body = new THREE.Group(); // наклон, когда персонаж болтается
const stage = new THREE.Group(); // рост и поворот
body.add(stage);
scene.add(body);

const shadow = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(45,30,60,.42)');
  grad.addColorStop(0.6, 'rgba(45,30,60,.18)');
  grad.addColorStop(1, 'rgba(45,30,60,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.5), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.002;
  m.renderOrder = -1;
  scene.add(m);
  return m;
})();

let performer = null;
let doll = null;
let state = { act: 'idle', dir: 1, size: 1, visible: true };
let shown = { size: 0.001, yaw: 0 };
let loadId = 0;

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(w, h, false);
  camera.left = -WIDE / 2; camera.right = WIDE / 2;
  camera.top = TALL - FOOT; camera.bottom = -FOOT;
  camera.position.set(0, Math.sin(TILT) * 10, Math.cos(TILT) * 10);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

api.onModel(async ({ bytes, type }) => {
  const id = ++loadId;
  let actor;
  try {
    actor = await loadActor(bytes, type);
  } catch (e) {
    api.failed(String(e && e.message ? e.message : e));
    return;
  }
  if (id !== loadId) return;
  if (performer) stage.remove(performer.actor.root);
  performer = new Performer(actor);
  doll = new Ragdoll(actor, body);
  doll.setAct(state.act);
  stage.add(actor.root);
  shown.size = 0.001; // новый персонаж мило вырастает из точки
  performer.set(state.act);
  api.ready({ clips: Object.keys(actor.clips), ratio: actor.ratio });
});

api.onState((s) => {
  const landed = (state.act === 'jump' || state.act === 'fall') && !['jump', 'fall', 'drag', 'pulled', 'flop'].includes(s.act);
  state = { ...state, ...s };
  if (performer) {
    performer.set(state.act);
    doll.setAct(state.act);
    if (landed) performer.bounce();
  }
  if (s.name !== undefined) nameTag.textContent = s.name;
});

// Окошко сдвинули: тело об этом узнаёт и отстаёт по инерции.
api.onShift(({ x, y }) => { if (doll) doll.shift(x, -y); });
api.onGrab(({ x, y }) => { if (doll) doll.grab(x, y); });

let bubbleTimer = 0;
api.onSay(({ text, ms }) => {
  clearTimeout(bubbleTimer);
  bubble.textContent = text;
  bubble.classList.add('on');
  bubbleTimer = setTimeout(() => bubble.classList.remove('on'), ms || 2200);
});

// --- Мышь: ловим её, только когда курсор действительно над персонажем, а не над пустотой вокруг ---
let probe = null;
let hover = false;
let dragging = false;
api.onCursor((p) => { probe = p; });

function readProbe() {
  if (dragging) return;
  let hit = false;
  if (probe && state.visible) {
    const gl = renderer.getContext();
    const x = Math.round((probe.x / probe.w) * gl.drawingBufferWidth);
    const y = gl.drawingBufferHeight - Math.round((probe.y / probe.h) * gl.drawingBufferHeight);
    const px = new Uint8Array(4 * 25);
    gl.readPixels(x - 2, y - 2, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, px);
    for (let i = 3; i < px.length; i += 4) if (px[i] > 200) { hit = true; break; }
  }
  if (hit !== hover) {
    hover = hit;
    nameTag.classList.toggle('on', hit && Boolean(nameTag.textContent));
    api.hover(hit);
  }
}

let down = null;
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY };
});
window.addEventListener('mousemove', (e) => {
  if (!down || dragging) return;
  if (Math.hypot(e.screenX - down.x, e.screenY - down.y) > 4) { dragging = true; api.drag(true); }
});
function release() {
  if (!down) return;
  if (dragging) api.drag(false); else api.poke();
  down = null;
  dragging = false;
}
window.addEventListener('mouseup', release);
window.addEventListener('blur', release);
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.menu(); });

// --- Кадры ---
let last = performance.now();
let zzz = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // Обычно хватает 30 кадров в секунду, а когда персонаж болтается, рисуем плавно.
  if (now - last < (doll && doll.awake ? 6 : 30)) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const want = state.visible ? state.size : 0;
  shown.size += (want - shown.size) * Math.min(1, dt * 9);
  if (!state.visible && shown.size < 0.01) { renderer.clear(); hover && api.hover(false); hover = false; return; }

  const flat = performer && performer.actor.flat;
  const yaw = flat ? 0 : state.dir * yawFor(state.act, performer ? performer.actor.clips : {});
  shown.yaw += (yaw - shown.yaw) * Math.min(1, dt * 8);
  stage.rotation.y = shown.yaw;
  const k = Math.max(0.001, shown.size);
  stage.scale.set(flat && state.dir < 0 ? -k : k, k, k);
  const air = ['jump', 'fall', 'drag', 'pulled'].includes(state.act);
  shadow.scale.setScalar(k);
  shadow.material.opacity += ((air ? 0 : 1) - shadow.material.opacity) * Math.min(1, dt * 12);

  if (performer) {
    doll.restore();
    performer.update(dt);
    doll.step(Math.min(dt, 0.04), k);
  }
  renderer.render(scene, camera);
  readProbe();

  const headY = (FOOT + Math.min(k * 1.12, TALL - FOOT - 0.16)) / TALL;
  bubble.style.bottom = `${headY * 100}%`;
  if (state.act === 'sleep') {
    zzz += dt;
    if (zzz > 6) { zzz = 0; bubble.textContent = 'z z z'; bubble.classList.add('on'); clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => bubble.classList.remove('on'), 2400); }
  } else zzz = 3;
}
requestAnimationFrame(frame);
