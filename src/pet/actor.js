// Персонаж: загрузка модели, подбор анимаций, движение. Общий код для рабочего стола и окна настроек.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// Что искать в названиях анимаций для каждого действия. Первое совпадение выигрывает.
const WANT = {
  idle: [/^idle$/, /^unarmed ?idle$/, /^flying ?idle$/, /idle(?!.*(hit|jump|sit|lie|melee|combat))/, /stand/, /breath/],
  idle2: [/^idle ?2$/, /^idle ?b$/, /look/],
  walk: [/^walking ?a$/, /^walk$/, /^walk(?!.*back)/, /^fast ?flying$/, /walk(?!.*back)/, /^run/, /gallop$/],
  sitDown: [/sit ?floor ?down/],
  sit: [/sit ?floor ?idle/, /sit(?!.*(down|up|pose))/],
  lieDown: [/^lie ?down$/],
  sleep: [/^lie ?idle$/, /sleep/, /^idle.*head ?low$/, /\blay|\blying/],
  wave: [/^wave$/, /wav(e|ing)/, /greet|hello/, /^cheer$/, /^yes$/],
  happy: [/^cheer$/, /^dance$/, /danc/, /^yes$/, /^jump to ?idle$/, /^jump$/, /happy|joy/],
  dance: [/^dance$/, /danc/, /^cheer$/],
  eat: [/^eating$/, /eat/],
  work: [/^interact$/, /^use ?item$/, /^pick ?up$/, /^eating$/, /^yes$/],
  look: [/^pick ?up$/, /^no$/, /^idle ?2$/, /look/],
  air: [/^jump ?idle$/, /^gallop ?jump$/, /^flying ?idle$/, /^jump/],
};
const AVOID = /death|die|attack|hit|punch|kick|bite|shoot|t-?pose|block|weapon/;

function cleanName(name) {
  return name.split('|').pop().toLowerCase().replace(/[_.\-]+/g, ' ').trim();
}

function pickClips(clips) {
  const found = {};
  const list = clips.map((clip) => ({ clip, n: cleanName(clip.name) })).filter((x) => !AVOID.test(x.n) && x.clip.duration > 0.05);
  for (const [slot, rules] of Object.entries(WANT)) {
    for (const re of rules) {
      const hit = list.find((x) => re.test(x.n));
      if (hit) { found[slot] = hit.clip; break; }
    }
  }
  if (!found.idle && list.length === 1) found.idle = list[0].clip;
  return found;
}

// У рыцарей и магов в руках сразу всё оружие из набора. Прячем: они пришли отдыхать.
const PROPS = /^(1h_|2h_|knife|throwable|spellbook|mug|badge|rectangle|round|spike|.*shield|.*crossbow|.*sword|.*axe|.*staff|.*wand)/i;

/** Обрезает прозрачные поля вокруг рисунка, чтобы он стоял на полу, а не висел над ним. */
async function trimmed(bytes) {
  const full = await createImageBitmap(new Blob([bytes]));
  const k = Math.min(1, 1024 / Math.max(full.width, full.height));
  const w = Math.max(1, Math.round(full.width * k));
  const h = Math.max(1, Math.round(full.height * k));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(full, 0, 0, w, h);
  const { data } = g.getImageData(0, 0, w, h);
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] < 16) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error('рисунок полностью прозрачный');
  return createImageBitmap(canvas, x0, y0, x1 - x0 + 1, y1 - y0 + 1, { imageOrientation: 'flipY' });
}

export async function loadActor(bytes, type) {
  const root = new THREE.Group();
  const inner = new THREE.Group();
  root.add(inner);
  let clips = [];
  let flat = false;

  if (type === 'png') {
    flat = true;
    const bmp = await trimmed(bytes);
    const tex = new THREE.Texture(bmp);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.needsUpdate = true;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(bmp.width / bmp.height, 1),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.02, side: THREE.DoubleSide }),
    );
    inner.add(mesh);
  } else {
    const gltf = await new GLTFLoader().parseAsync(bytes, '');
    inner.add(gltf.scene);
    clips = pickClips(gltf.animations);
    const isKit = gltf.animations.some((a) => a.name === 'Sit_Floor_Idle');
    gltf.scene.traverse((o) => {
      if (isKit && (o.isMesh || o.isGroup) && PROPS.test(o.name)) o.visible = false;
      if (o.isMesh) {
        o.frustumCulled = false;
        for (const m of [].concat(o.material)) {
          if ('metalness' in m) m.metalness = Math.min(m.metalness, 0.15);
          if ('roughness' in m) m.roughness = Math.max(m.roughness, 0.6);
          if (/eye.*white|white.*eye|^eyes?$|^white$/i.test(m.name) && m.color && m.color.getHSL({}).l > 0.15) m.color.set(0xfaf7f2);
        }
      }
    });
  }

  const mixer = new THREE.AnimationMixer(inner);
  // Меряем в нескольких моментах анимации: у летающих тело и крылья сильно ходят вверх-вниз.
  const box = new THREE.Box3();
  if (!flat && clips.idle) mixer.clipAction(clips.idle).play();
  for (let i = 0; i < 4; i++) {
    if (!flat && clips.idle) mixer.setTime((clips.idle.duration * i) / 4);
    measure(inner, box);
  }
  const ratio = fit(inner, box);
  const lift = flat ? {} : lifts(inner, mixer, clips);
  const stride = flat ? 0 : strideOf(inner, mixer, clips);
  mixer.stopAllAction();
  mixer.setTime(0);
  return { root, inner, mixer, clips, flat, ratio, lift, stride };
}

/**
 * С какой скоростью (ростов в секунду) должен идти персонаж, чтобы ступни не скользили по полу.
 * Смотрим, как быстро стоящая на полу ступня уходит назад в анимации ходьбы. 0, если ног нет.
 */
function strideOf(inner, mixer, clips) {
  if (!clips.walk) return 0;
  const feet = [];
  inner.traverse((o) => { if (o.isBone && /foot|^ff[._]?[lr]?|^ffb|toe|paw|hoof/i.test(o.name) && !/control|ik/i.test(o.name)) feet.push(o); });
  if (!feet.length) return 0;
  mixer.stopAllAction();
  mixer.clipAction(clips.walk).reset().play();
  const steps = 48;
  const { duration } = clips.walk;
  const track = feet.map(() => []);
  const v = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) {
    mixer.setTime((duration * i) / steps);
    inner.updateMatrixWorld(true);
    feet.forEach((f, k) => { v.setFromMatrixPosition(f.matrixWorld); track[k].push({ y: v.y, z: v.z }); });
  }
  const speeds = [];
  for (const t of track) {
    const low = Math.min(...t.map((p) => p.y));
    const high = Math.max(...t.map((p) => p.y));
    if (high - low < 0.01) continue;
    for (let i = 1; i < t.length; i++) if (t[i].y < low + (high - low) * 0.22 && t[i - 1].y < low + (high - low) * 0.22) speeds.push(((t[i - 1].z - t[i].z) * steps) / duration);
  }
  speeds.sort((a, b) => a - b);
  const mid = speeds[speeds.length >> 1] || 0;
  return mid > 0.1 ? mid : 0;
}

export const TILT = 0.2; // камера смотрит чуть сверху
const sinT = Math.sin(TILT);
const cosT = Math.cos(TILT);

/** Поворот к зрителю. Кто умеет ложиться, спит боком, а не ногами вперёд. */
export function yawFor(act, clips) {
  if (act === 'walk' || act === 'jump' || act === 'crouch') return 1.15;
  return act === 'sleep' && clips.lieDown ? 1.35 : 0.38;
}

/** Насколько приподнять персонажа, чтобы сидя или лёжа он не проваливался ниже пола. */
function lifts(inner, mixer, clips) {
  const out = {};
  for (const slot of ['idle', 'sit', 'sleep']) {
    if (!clips[slot]) continue;
    mixer.stopAllAction();
    mixer.clipAction(clips[slot]).reset().play();
    mixer.setTime(clips[slot].duration / 2);
    let low = 0;
    const yaw = yawFor(slot, clips);
    eachPoint(inner, (v) => { low = Math.min(low, v.y * cosT - (v.z * Math.cos(yaw) + Math.abs(v.x) * Math.sin(yaw)) * sinT); });
    out[slot] = Math.min(0.35, -low / cosT);
  }
  // Ноги у стоящего чуть заходят за линию пола, так естественнее. Лишнее поднимаем только сидя и лёжа.
  const base = out.idle || 0;
  return { sit: Math.max(0, (out.sit || 0) - base * 0.4), sleep: Math.max(0, (out.sleep || 0) - base * 0.4) };
}

function measure(inner, box) {
  eachPoint(inner, (v) => box.expandByPoint(v));
}

function eachPoint(inner, fn) {
  inner.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  inner.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) {
      if (o.isSkinnedMesh) o.getVertexPosition(i, v); else v.fromBufferAttribute(pos, i);
      fn(v.applyMatrix4(o.matrixWorld));
    }
  });
}

/** Приводит любую модель к росту 1 и ставит ногами на ноль. Длинных зверей меряем и по длине. */
function fit(inner, box) {
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.z);
  // Круглых (ширина почти как рост) чуть уменьшаем, чтобы не казались больше остальных.
  const round = Math.min(size.x, size.z) > size.y * 0.8;
  const k = 1 / Math.max(size.y, longest / (round ? 0.95 : 1.25), 1e-6);
  const mid = box.getCenter(new THREE.Vector3());
  inner.scale.multiplyScalar(k);
  inner.position.set(-mid.x * k, -box.min.y * k, -mid.z * k);
  return longest * k;
}

/** Управляет анимациями: плавные переходы и запасное движение для моделей без анимаций. */
export class Performer {
  constructor(actor) {
    this.actor = actor;
    this.act = '';
    this.current = null;
    this.time = 0;
    this.actTime = 0;
    this.onEnd = null;
    actor.mixer.addEventListener('finished', () => { const f = this.onEnd; this.onEnd = null; if (f) f(); });
  }

  has(slot) { return Boolean(this.actor.clips[slot]); }

  play(slot, { once = false, fade = 0.22, speed = 1 } = {}) {
    const clip = this.actor.clips[slot];
    if (!clip) return false;
    const next = this.actor.mixer.clipAction(clip);
    next.timeScale = speed;
    if (next === this.current && next.isRunning()) return true;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.fadeIn(fade).play();
    if (this.current && this.current !== next) this.current.fadeOut(fade);
    this.current = next;
    return true;
  }

  set(act) {
    if (act === this.act) return;
    this.act = act;
    this.actTime = 0;
    this.onEnd = null;
    const idle = () => this.play('idle');
    switch (act) {
      case 'walk': if (!this.play('walk', { speed: this.pace || 1 })) idle(); break;
      case 'sit':
        if (this.has('sitDown')) { this.play('sitDown', { once: true }); this.onEnd = () => this.act === 'sit' && this.play('sit', { fade: 0.1 }); } else if (!this.play('sit')) idle();
        break;
      case 'sleep':
        if (this.has('lieDown')) { this.play('lieDown', { once: true }); this.onEnd = () => this.act === 'sleep' && this.play('sleep', { fade: 0.1, speed: 0.7 }); } else if (!this.play('sleep', { speed: 0.5 })) idle();
        break;
      case 'jump': if (!this.play('air')) idle(); break;
      case 'idle': case 'crouch': case 'pulled': case 'drag': case 'fly': case 'flop': idle(); break; // остальное сделает рэгдолл
      default: if (!this.play(act)) idle();
    }
  }

  update(dt) {
    this.time += dt;
    this.actTime += dt;
    this.actor.mixer.update(dt);
    const g = this.actor.root;
    const t = this.time;
    const { clips } = this.actor;
    let y = 0; let rz = 0; let sx = 1; let sy = 1; let rx = 0;
    const own = (slot) => Boolean(clips[slot]);
    if (!own('idle') && this.act !== 'sleep') { const b = Math.sin(t * 2.4) * 0.018; sy += b; sx -= b; }
    switch (this.act) {
      case 'walk': if (!own('walk')) { rz = Math.sin(t * 9) * 0.11; y = Math.abs(Math.sin(t * 9)) * 0.07; } break;
      case 'happy': case 'dance': case 'wave':
        if (!own(this.act)) { y = Math.abs(Math.sin(t * 7)) * 0.13; rz = Math.sin(t * 7) * 0.08; } break;
      case 'work': case 'look': case 'eat': if (!own(this.act)) rx = Math.max(0, Math.sin(t * 3)) * 0.18; break;
      case 'sit': if (!own('sit')) { sy = 0.88; sx = 1.05; } break;
      case 'sleep': if (!own('sleep')) { const b = Math.sin(t * 1.5) * 0.025; sy = 0.74 + b; sx = 1.12 - b; } break;
      default:
    }
    y += this.actor.lift[this.act] || 0;
    const k = Math.min(1, dt * 14);
    g.position.y += (y - g.position.y) * (this.act === 'walk' ? 1 : k);
    g.rotation.z += (rz - g.rotation.z) * k;
    g.rotation.x += (rx - g.rotation.x) * k;
    g.scale.set(g.scale.x + (sx - g.scale.x) * k, g.scale.y + (sy - g.scale.y) * k, g.scale.z + (sx - g.scale.z) * k);
  }

  /** Скорость шагов: подстраиваем под то, как быстро персонаж идёт на самом деле. */
  setPace(v) {
    this.pace = v;
    if (this.act === 'walk' && this.current) this.current.timeScale = v;
  }
}

export function addLights(scene) {
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd9c7e8, 2.1));
  const key = new THREE.DirectionalLight(0xfff1dc, 2.2);
  key.position.set(1.5, 3, 4);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xcfe0ff, 0.9);
  rim.position.set(-3, 2, -2);
  scene.add(rim);
}

/** Маленький портрет персонажа для окна настроек. Возвращает PNG как data URL. */
export async function portrait(bytes, type, size = 220) {
  const actor = await loadActor(bytes, type);
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(size, size);
  const scene = new THREE.Scene();
  addLights(scene);
  scene.add(actor.root);
  const p = new Performer(actor);
  p.set('idle');
  p.update(0.3);
  actor.root.position.set(0, 0, 0);
  actor.root.rotation.set(0, actor.flat ? 0 : 0.5, 0);
  const cam = new THREE.OrthographicCamera(-0.68, 0.68, 0.68, -0.68, 0.1, 20);
  cam.position.set(0, 1.4, 5);
  cam.lookAt(0, 0.5, 0);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/png');
  renderer.dispose();
  renderer.forceContextLoss();
  return { url, clips: Object.fromEntries(Object.entries(actor.clips).map(([k, c]) => [k, c.name])) };
}
