import * as THREE from 'three';
import { loadActor, Performer, addLights, TILT, yawFor } from './actor.js';
import { Ragdoll } from './ragdoll.js';
import { Gaze } from './gaze.js';
import { Change } from './change.js';

const api = window.pet;
const canvas = document.getElementById('view');
const bubble = document.getElementById('bubble');
const nameTag = document.getElementById('name');

// Окно всегда одного размера относительно самого большого роста персонажа.
const { WIDE, TALL, FOOT } = api.frame;

const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
renderer.setClearColor(0, 0);
const scene = new THREE.Scene();
scene.matrixWorldAutoUpdate = false; // считаем сами в pose(), ещё до того как решим, рисовать ли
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
let gaze = null;
let change = null;
let stale = true; // картинку надо перерисовать, даже если поза та же
let shade = -1; // насколько тёмной нарисована тень
let state = { act: 'idle', dir: 1, size: 1, visible: false, alpha: 0, fade: 0, pace: 1, snap: 0 };
const shown = { size: 1, yaw: 0, yawSpeed: 0, alpha: 0 };
const fade = { from: 0, to: 0, t: 1, ms: 1 };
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
  stale = true;
}
window.addEventListener('resize', () => { resize(); wake(); });
canvas.addEventListener('webglcontextrestored', () => { stale = true; wake(); }); // обновился драйвер видеокарты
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
  gaze = new Gaze(actor);
  stage.add(actor.root);
  change = new Change(actor);
  stale = true;
  shown.size = 0.001; // новый персонаж мило вырастает из точки
  performer.setPace(state.pace);
  performer.set(state.act);
  api.ready({ clips: Object.keys(actor.clips), ratio: actor.ratio, stride: actor.stride });
});

api.onState((s) => {
  const landed = state.act === 'jump' && !['jump', 'drag', 'fly', 'flop'].includes(s.act);
  if (s.alpha !== state.alpha) Object.assign(fade, { from: shown.alpha, to: s.alpha, t: 0, ms: Math.max(1, s.fade) });
  if (s.snap !== state.snap) { shown.size = s.size; shown.yaw = s.dir * yawFor(s.act, performer ? performer.actor.clips : {}); shown.yawSpeed = 0; }
  state = { ...state, ...s };
  if (performer) {
    performer.setPace(state.pace);
    performer.set(state.act);
    doll.setAct(state.act);
    if (landed) doll.hit('floor', 0, 7);
  }
  if (s.name !== undefined) nameTag.textContent = s.name;
  if (state.alpha < 0.6) hush();
  wake();
});

// Окошко сдвинули: тело об этом узнаёт и отстаёт по инерции.
api.onShift(({ x, y }) => { if (doll) { doll.shift(x, -y); wake(); } });
api.onGrab(({ x, y }) => { if (doll) doll.grab(x, y); });
api.onImpact(({ kind, vx, vy }) => { if (doll) { doll.hit(kind, vx, vy); wake(); } });
api.onLook((p) => { if (gaze) gaze.look(p); });

let bubbleTimer = 0;
let talking = false;
api.onSay(({ text, ms }) => {
  speak(text, ms || 2200);
});

function speak(text, ms) {
  clearTimeout(bubbleTimer);
  bubble.textContent = text;
  bubble.classList.toggle('long', text.length > 24);
  talking = true;
  placeBubble();
  bubble.classList.add('on');
  bubbleTimer = setTimeout(hush, ms);
}
function hush() { talking = false; bubble.classList.remove('on'); }

/** Облачко держится над головой. Длинному сообщению там может не хватить места, тогда опускаем его пониже. */
function placeBubble() {
  const headY = (FOOT + Math.min(Math.max(0.001, shown.size) * 1.12, TALL - FOOT - 0.16)) / TALL;
  bubble.style.bottom = `${Math.round(Math.min(headY * innerHeight, innerHeight - bubble.offsetHeight - 3))}px`;
}

// --- Мышь: ловим её, только когда курсор действительно над персонажем, а не над пустотой вокруг ---
let probe = null;
let hover = false;
let dragging = false;
api.onCursor((p) => { probe = p; });

function readProbe() {
  if (dragging) return;
  let hit = false;
  if (probe && state.visible && state.alpha > 0.6) {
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
window.addEventListener('wheel', () => { if (!down) api.wheel(); }, { passive: true });
window.addEventListener('mouseup', release);
window.addEventListener('blur', release);
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.menu(); });

// --- Кадры ---

const AIR = new Set(['jump', 'fly', 'drag', 'pulled']);
const CALM = new Set(['sleep', 'sit']);
const LOOKS = new Set(['idle', 'sit', 'work', 'wave']);

/** Заметно ли он поворачивается: самый конец поворота, доли пикселя за кадр, плавности уже не требует. */
function turning() {
  const tall = (canvas.height / TALL) * shown.size; // рост в пикселях
  return (Math.abs(shown.yawSpeed) * 0.35 + (gaze ? gaze.pace : 0) * 0.25) * tall > 6; // пикселей в секунду
}

/** Сколько миллисекунд должно пройти между кадрами: когда персонаж движется, рисуем плавно, а когда сидит, бережём компьютер. */
function pause() {
  if (doll && doll.awake) return 4;
  if (AIR.has(state.act) || state.act === 'walk' || state.act === 'crouch' || fade.t < 1 || turning()) return 9;
  return state.slow ? 90 : CALM.has(state.act) ? 56 : 48;
}

let last = performance.now();
let zzz = 0;
let blank = false;
let frozen = false; // компьютер заблокирован: рисовать не для кого
api.onFreeze((v) => { frozen = v; if (!v) { stale = true; wake(); } });

let napTimer = 0;
let resting = false; // кадры не идут совсем: рисовать нечего или не для кого
/** Просим следующий кадр только тогда, когда он нужен: пока персонаж спокоен, компьютер между кадрами отдыхает. */
function next() {
  if (frozen || (blank && !state.visible)) { resting = true; return; }
  const ms = pause();
  if (ms < 12) requestAnimationFrame(frame);
  else napTimer = setTimeout(calmly, ms - 2);
}
/** Случилось что-то важное: не ждём, рисуем ближайший кадр. */
function wake() {
  if (!napTimer && !resting) return;
  clearTimeout(napTimer);
  napTimer = 0;
  if (resting) {
    last = performance.now() - 16; // всё это время персонаж не жил, догонять нечего
    if (blank) { shown.size = state.size; shown.yaw = facing(); shown.yawSpeed = 0; }
  }
  resting = false;
  requestAnimationFrame(frame);
}

/** Персонаж движется: рисуем в такт монитору. */
function frame(now) {
  if (frozen) { resting = true; return; }
  try { if ((stale || now - last >= pause()) && pose(now)) paint(); } finally { next(); }
}
/** Персонаж спокоен: сначала считаем позу, а кадр просим, только если она заметно изменилась. */
function calmly() {
  napTimer = 0;
  let news = false;
  try { news = pose(performance.now()); } finally {
    if (news) requestAnimationFrame(() => { try { paint(); } finally { next(); } }); else next();
  }
}

/** Куда персонаж должен быть повёрнут. */
function facing() { return performer && performer.actor.flat ? 0 : state.dir * yawFor(state.act, performer ? performer.actor.clips : {}); }

/** Считает, как персонаж выглядит сейчас. Возвращает, надо ли это рисовать. */
function pose(now) {
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
  last = now;

  if (fade.t < 1) {
    fade.t = Math.min(1, fade.t + (dt * 1000) / fade.ms);
    shown.alpha = fade.from + (fade.to - fade.from) * fade.t * fade.t * (3 - 2 * fade.t);
    canvas.style.opacity = shown.alpha.toFixed(3);
  }
  if (shown.alpha < 0.004) {
    if (!blank) { blank = true; stale = true; renderer.clear(); if (hover) api.hover(false); hover = false; }
    if (!state.visible) return false;
  } else blank = false;

  shown.size += (state.size - shown.size) * (1 - Math.exp(-dt * 10));
  const flat = performer && performer.actor.flat;
  const yaw = facing();
  // Поворот на пружине: мягко начинается и мягко заканчивается.
  const n = Math.max(1, Math.ceil(dt / 0.01));
  for (let i = 0; i < n; i++) {
    shown.yawSpeed += (120 * (yaw - shown.yaw) - 21 * shown.yawSpeed) * (dt / n);
    shown.yaw += shown.yawSpeed * (dt / n);
  }
  stage.rotation.y = shown.yaw;
  const k = Math.max(0.001, shown.size);
  const squash = doll ? doll.squash : 0;
  const wide = k * (1 - squash * 0.5);
  stage.scale.set(flat && state.dir < 0 ? -wide : wide, k * (1 + squash), wide);
  shadow.scale.setScalar(k * (1 - squash * 0.4));
  shadow.material.opacity += ((AIR.has(state.act) || !state.shadow ? 0 : 1) - shadow.material.opacity) * (1 - Math.exp(-dt * 13));

  if (performer) {
    doll.restore();
    gaze.restore();
    performer.update(dt);
    gaze.step(dt, shown.yaw, LOOKS.has(state.act) && doll.weight < 0.2);
    doll.step(Math.min(dt, 0.05), k);
  }
  if (talking) placeBubble();
  if (state.act === 'sleep' && state.alpha > 0.6) {
    zzz += dt;
    if (zzz > 6) { zzz = 0; speak('z z z', 2400); }
  } else zzz = 3;

  scene.updateMatrixWorld();
  // Курсор рядом: точка под ним проверяется по свежему кадру, см. readProbe().
  return stale || Boolean(probe) || hover || Math.abs(shadow.material.opacity - shade) > 0.01 || !change || change.seen(camera, canvas.width, canvas.height);
}

function paint() {
  renderer.render(scene, camera);
  if (change) change.keep();
  shade = shadow.material.opacity;
  stale = false;
  readProbe();
}
requestAnimationFrame(frame);
