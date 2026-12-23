// Рэгдолл: пока персонажа тащат или он летит, тело болтается по законам физики, а не по заготовленной анимации.
// Туловище наклоняется против движения на мягкой пружине, а руки, ноги, голова, уши, хвост и крылья висят на нём и отстают.
// Сила болтанки плавно зависит от скорости: лёгкий сдвиг чуть покачивает, рывок делает персонажа тряпичным.
// Единица длины: рост персонажа обычного размера. Скорости считаем относительно экрана, а не окошка персонажа.
import * as THREE from 'three';

const GRAVITY = 14;
const AIR = 2.4; // сопротивление воздуха: из-за него всё, что болтается, вытягивается против движения
const TOP_SPEED = 12; // быстрее не разгоняем, иначе при рывке через весь экран конечности закручивает
const CENTER = 0.45; // высота центра тяжести
const STEP = 1 / 200; // шаг расчёта в секундах, не зависит от частоты монитора
const FOLLOW = 34; // как быстро догоняем настоящее положение окошка: сглаживает неровные сообщения о сдвиге

// limit: насколько сустав может отклониться от позы (радианы), stiff: насколько сильно тянется обратно по сравнению с GRAVITY.
const KINDS = {
  arm: { limit: 2.1, stiff: 3, damp: 5 },
  leg: { limit: 1.15, stiff: 7, damp: 6 },
  head: { limit: 0.45, stiff: 60, damp: 11 },
  ear: { limit: 0.9, stiff: 26, damp: 6 },
  tail: { limit: 0.9, stiff: 20, damp: 5 },
  wing: { limit: 0.7, stiff: 22, damp: 6 },
};

/** Что это за кость, по названию. null: часть туловища или кисть, отдельно не болтается. */
export function kindOf(name) {
  if (/IK|^ik/.test(name)) return null;
  const n = name.toLowerCase();
  if (/armature|pole|target|control|hand|finger|thumb|index|middle|pinky|wrist|slot|foot|toe|_end$/.test(n)) return null;
  if (/arm|elbow/.test(n)) return 'arm';
  if (/leg|thigh|calf|shin|knee/.test(n)) return 'leg';
  if (/tail/.test(n)) return 'tail';
  if (/wing/.test(n)) return 'wing';
  if (/head|neck/.test(n)) return 'head';
  if (/(^|left|right|[_\d])ear/.test(n)) return 'ear';
  return null;
}

const sideOf = (name) => (/left|[._ ]?l$/i.test(name) ? 'l' : /right|[._ ]?r$/i.test(name) ? 'r' : '');
const isLooseEnd = (name) => /^ik|foot|^ff|paw|hoof|toe|hand/i.test(name);

/** Сколько точек модели держит каждая кость и где их середина. */
function weigh(inner) {
  const out = new Map();
  const add = (bone, w, p) => {
    let e = out.get(bone);
    if (!e) out.set(bone, e = { w: 0, mid: new THREE.Vector3() });
    e.w += w;
    e.mid.addScaledVector(p, w);
  };
  const v = new THREE.Vector3();
  inner.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 3000));
    if (!o.isSkinnedMesh) {
      let bone = o.parent;
      while (bone && !bone.isBone) bone = bone.parent;
      if (bone) for (let i = 0; i < pos.count; i += step * 8) add(bone, 1, v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
      return;
    }
    const { skinIndex, skinWeight } = o.geometry.attributes;
    for (let i = 0; i < pos.count; i += step) {
      o.getVertexPosition(i, v).applyMatrix4(o.matrixWorld);
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (w > 0.05) add(o.skeleton.bones[skinIndex.getComponent(i, k)], w, v);
      }
    }
  });
  return out;
}

/** Разбирает скелет: какие кости болтаются (links) и какие лапы висят отдельно от ноги (ends). */
function dissect(inner) {
  inner.updateWorldMatrix(true, true);
  const weights = weigh(inner);
  const heavy = (o) => { let s = 0; o.traverse((x) => { const e = weights.get(x); if (e) s += e.w; }); return s > 0; };
  const links = [];
  const loose = [];
  const walk = (o, up) => {
    let here = up;
    if (o.isBone && kindOf(o.name) && heavy(o)) {
      here = { bone: o, up, kids: [], rule: KINDS[kindOf(o.name)], kind: kindOf(o.name), tip: new THREE.Vector3(), at: new THREE.Vector3(), speed: new THREE.Vector3(), pose: new THREE.Quaternion() };
      if (up) up.kids.push(here);
      links.push(here);
    } else if (o.isBone && !up && isLooseEnd(o.name) && weights.has(o)) loose.push(o);
    for (const c of o.children) walk(c, here);
  };
  walk(inner, null);

  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  // У некоторых зверей ступни не прикреплены к ногам, их ведёт анимация. Находим, к какой ноге они относятся.
  const ends = [];
  for (const bone of loose) {
    p.setFromMatrixPosition(bone.matrixWorld);
    let best = null;
    let far = Infinity;
    for (const l of links) {
      if (l.kids.length || (l.kind !== 'leg' && l.kind !== 'arm') || sideOf(l.bone.name) !== sideOf(bone.name)) continue;
      const d = q.setFromMatrixPosition(l.bone.matrixWorld).distanceTo(p);
      if (d < far) { far = d; best = l; }
    }
    if (best && far < 0.6) { best.end = best.end || bone; ends.push({ bone, link: best, rel: new THREE.Matrix4(), pos: new THREE.Vector3(), quat: new THREE.Quaternion() }); }
  }

  // Чем больше суставов в лапе или шее, тем меньше гнётся каждый.
  const below = (l) => 1 + Math.max(0, ...l.kids.filter((k) => k.kind === l.kind).map(below));
  for (const l of links) {
    let n = below(l);
    for (let u = l.up; u && u.kind === l.kind; u = u.up) n++;
    l.limit = l.rule.limit / Math.sqrt(n);
  }

  for (const l of links) {
    q.setFromMatrixPosition(l.bone.matrixWorld);
    if (l.end) p.setFromMatrixPosition(l.end.matrixWorld);
    else if (l.kids.length === 1) p.setFromMatrixPosition(l.kids[0].bone.matrixWorld);
    else {
      const own = { w: 0, mid: new THREE.Vector3() };
      const gather = (o) => {
        const e = weights.get(o);
        if (e) { own.w += e.w; own.mid.add(e.mid); }
        for (const c of o.children) if (!l.kids.some((k) => k.bone === c)) gather(c);
      };
      gather(l.bone);
      if (own.w) p.copy(own.mid).divideScalar(own.w).sub(q).multiplyScalar(1.7).add(q); else p.copy(q);
    }
    if (p.distanceTo(q) < 0.03) p.copy(q).y += 0.12;
    l.tip.copy(l.bone.worldToLocal(p.clone()));
  }
  return { links, ends };
}

const LOOSE = new Set(['drag', 'fly', 'flop']); // в этих состояниях болтается полностью, как бы медленно ни двигался
const smooth = (v, a, b) => { const k = Math.max(0, Math.min(1, (v - a) / (b - a))); return k * k * (3 - 2 * k); };
const soft = (v, max) => max * Math.tanh(v / max);

export class Ragdoll {
  /** @param actor из loadActor @param {THREE.Group} body группа вокруг всего персонажа: её наклоняет пружина */
  constructor(actor, body) {
    this.body = body;
    body.rotation.set(0, 0, 0); // прошлый персонаж мог остаться наклонённым
    body.position.set(0, 0, 0);
    const { links, ends } = actor.flat ? { links: [], ends: [] } : dissect(actor.inner);
    this.links = links;
    this.ends = ends;
    this.half = Math.min(0.38, Math.max(0.16, actor.ratio * 0.36)); // толщина лёжа
    this.target = new THREE.Vector2(); // насколько окошко уехало с начала времён
    this.world = new THREE.Vector3(); // то же самое, но сглаженное
    this.speed = new THREE.Vector2();
    this.jerk = new THREE.Vector2(); // ускорение
    this.weight = 0; // 0: обычная анимация, 1: полностью тряпичный
    this.angle = 0;
    this.spin = 0;
    this.pin = new THREE.Vector2(0, 0.72); // за что держим
    this.lying = 0; // 0: висит на точке, 1: лежит на полу
    this.side = 1; // в какую сторону падает
    this.squash = 0;
    this.squashSpeed = 0;
    this.crouch = 0;
    this.act = 'idle';
    this.moved = false;
    this.rest = 0;
  }

  /** Нужно ли сейчас рисовать каждый кадр. */
  get awake() { return this.weight > 0.01 || Math.abs(this.squash) > 0.004 || Math.abs(this.squashSpeed) > 0.05; }

  /** Окошко персонажа сдвинулось на экране. */
  shift(dx, dy) {
    this.target.x += dx;
    this.target.y += dy;
    this.rest = 0;
  }

  /** За что схватили: точка относительно ног, в долях роста. */
  grab(x, y) { this.hook = { x: Math.max(-0.28, Math.min(0.28, x)), y: Math.max(0.6, Math.min(0.92, y)) }; }

  /** Ударился: о пол (floor), край экрана (wall) или верх (top). Скорость удара в ростах в секунду, y вниз. */
  hit(kind, vx, vy) {
    if (this.act === 'flop') {
      // Уже лежит и катится: от удара подбрасывает, но на ноги не поднимает и на другой бок не переворачивает.
      const up = kind === 'wall' ? Math.min(4, Math.abs(vx) * 0.5) : Math.min(3.5, Math.abs(vy) * 0.3);
      if (Math.abs(this.angle) > 1.1) this.spin -= Math.sign(this.angle) * up; // несколько ударов подряд его не поднимут
      if (kind !== 'wall') this.squashSpeed -= Math.min(4, Math.abs(vy) * 0.25);
      return;
    }
    if (kind === 'wall') { this.spin += soft(vx * 0.9, 9); return; }
    this.squashSpeed -= Math.min(5.5, Math.abs(vy) * 0.32) * (kind === 'top' ? 0.5 : 1);
    if (Math.abs(vx) > 0.4) this.side = vx > 0 ? -1 : 1;
    else if (Math.abs(this.angle) > 0.06) this.side = Math.sign(this.angle);
    this.spin += this.side * Math.min(5, Math.abs(vx) * 0.55);
  }

  /** Толчок пружины роста: минус сжимает, плюс вытягивает. */
  kick(v) { this.squashSpeed += v; }

  setAct(act) {
    if (act === this.act) return;
    this.crouch = act === 'crouch' ? -0.15 : 0;
    if (this.act === 'crouch' && act === 'jump') this.kick(3.2);
    if (act === 'drag' || act === 'pulled') this.hook = this.hook && act === 'drag' ? this.hook : { x: 0, y: 0.72 };
    if (act === 'flop' && Math.abs(this.angle) < 0.03) this.angle = 0.03 * this.side;
    this.act = act;
  }

  /** Возвращает костям позу из анимации. Нужно вызвать перед следующим шагом анимации. */
  restore() {
    if (!this.moved) return;
    this.moved = false;
    for (const l of this.links) l.bone.quaternion.copy(l.pose);
    for (const e of this.ends) { e.bone.position.copy(e.pos); e.bone.quaternion.copy(e.quat); }
  }

  /** Стоит ли что-то считать: окошко неподвижно и тело успокоилось. */
  get still() {
    return !this.weight && !LOOSE.has(this.act) && !this.crouch && Math.abs(this.angle) < 0.002 && Math.abs(this.squash) < 0.002
      && Math.abs(this.squashSpeed) < 0.02 && this.speed.lengthSq() < 1e-4 && Math.hypot(this.target.x - this.world.x, this.target.y - this.world.y) < 1e-3;
  }

  step(dt, size) {
    if (this.still) return;
    const n = Math.max(1, Math.min(12, Math.round(dt / STEP)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.glide(h);
      this.sway(h);
      this.pose(size);
      if (this.weight) this.limbs(h, size, i === n - 1);
    }
    if (!this.weight) for (const l of this.links) l.awake = false;
  }

  /** Плавно догоняет окошко и оценивает скорость и ускорение без дрожи. */
  glide(h) {
    const ax = FOLLOW * FOLLOW * (this.target.x - this.world.x) - 2 * FOLLOW * this.speed.x;
    const ay = FOLLOW * FOLLOW * (this.target.y - this.world.y) - 2 * FOLLOW * this.speed.y;
    this.speed.x += ax * h;
    this.speed.y += ay * h;
    this.world.x += this.speed.x * h;
    this.world.y += this.speed.y * h;
    const k = 1 - Math.exp(-h * 18);
    this.jerk.x += (ax - this.jerk.x) * k;
    this.jerk.y += (ay - this.jerk.y) * k;

    const loose = LOOSE.has(this.act);
    const energy = this.speed.length() + this.jerk.length() * 0.035;
    const want = loose ? 1 : smooth(energy, 0.7, 4.2);
    this.weight += (want - this.weight) * (1 - Math.exp(-h * (want > this.weight ? 16 : 4.2)));
    if (!loose && want === 0 && this.weight < 0.006) this.weight = 0;
  }

  /** Наклон туловища и пружина роста. */
  sway(h) {
    const hook = this.hook || { x: 0, y: 0.72 };
    const k = 1 - Math.exp(-h * 11);
    this.pin.x += (hook.x - this.pin.x) * k;
    this.pin.y += (hook.y - this.pin.y) * k;
    const flop = this.act === 'flop';
    this.lying += ((flop ? 1 : 0) - this.lying) * (1 - Math.exp(-h * (flop ? 13 : 5)));

    if (flop) {
      this.spin += this.side * 24 * Math.sin(Math.min(Math.PI / 2, Math.abs(this.angle) + 0.3)) * h;
      this.spin *= Math.exp(-h * 0.8);
      this.angle += this.spin * h;
      if (Math.abs(this.angle) > 1.45 && Math.sign(this.angle) === Math.sign(this.spin)) { this.angle = Math.sign(this.angle) * 1.45; this.spin *= -0.24; }
    } else {
      // Ноги отстают от движения: едем вправо, тело наклоняется так, что голова впереди, а ноги тянутся следом.
      let lean = 0;
      if (LOOSE.has(this.act) || this.weight > 0) lean = -soft(this.speed.x * 0.15 + this.jerk.x * 0.014, 1.05) * (LOOSE.has(this.act) ? 1 : this.weight);
      if (this.act === 'drag') lean += Math.atan2(this.pin.x, Math.max(0.2, this.pin.y - CENTER)) * 0.7; // держат за бок: перевешивает
      const up = this.act === 'drag' || this.act === 'pulled' || this.act === 'fly';
      const stiff = up ? 62 : 74;
      this.spin += (stiff * (lean - this.angle) - (up ? 8.6 : 12.5) * this.spin) * h;
      this.angle += this.spin * h;
    }

    const stretch = this.crouch + (LOOSE.has(this.act) && !flop ? Math.max(-0.05, Math.min(0.08, Math.abs(this.speed.y) * 0.012)) : 0);
    this.squashSpeed += (430 * (stretch - this.squash) - 19 * this.squashSpeed) * h;
    this.squash = Math.max(-0.32, Math.min(0.24, this.squash + this.squashSpeed * h));
  }

  /** Ставит туловище: висит на точке, за которую держат, или лежит на полу. */
  pose(size) {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    const x = -this.pin.x;
    const y = CENTER - this.pin.y;
    const hangX = this.pin.x + x * c - y * s;
    const hangY = this.pin.y + x * s + y * c;
    const floorY = CENTER * Math.abs(c) + this.half * Math.abs(s);
    // Стоящий на ногах качается от пола, а не от груди: иначе ноги скользят.
    const legs = 1 - Math.min(1, this.weight * 1.4);
    const standX = -CENTER * s;
    const standY = CENTER * c;
    const airX = hangX + (standX - hangX) * legs;
    const airY = hangY + (standY - hangY) * legs;
    const mx = airX * (1 - this.lying);
    const my = airY + (floorY - airY) * this.lying;
    this.body.rotation.z = this.angle;
    this.body.position.set((mx + CENTER * s) * size, (my - CENTER * c) * size, 0);
  }

  /** Руки, ноги, голова и всё остальное, что болтается. last: последний мелкий шаг кадра, пора повернуть кости. */
  limbs(h, size, last) {
    this.restore();
    this.body.updateWorldMatrix(true, true);
    for (const e of this.ends) e.rel.copy(e.link.bone.matrixWorld).invert().multiply(e.bone.matrixWorld);
    const air = Math.exp(-AIR * h);
    const root2 = Math.sqrt(size);
    // В свободном падении веса почти нет: руки и ноги разлетаются.
    const fall = GRAVITY * root2 * h * (this.act === 'fly' ? 0.12 : 1);
    const middle = this.world.x + this.body.position.x;
    const sink = this.speed.y;
    for (const l of this.links) {
      const { bone, rule, at, speed } = l;
      l.pose.copy(bone.quaternion);
      bone.updateWorldMatrix(true, false);
      joint.setFromMatrixPosition(bone.matrixWorld);
      aim.copy(l.tip).applyMatrix4(bone.matrixWorld).sub(joint);
      const len = aim.length() || 1e-4;
      aim.divideScalar(len);
      const root = root3.copy(joint).add(this.world);
      if (!l.awake) { l.awake = true; at.copy(root).addScaledVector(aim, len); l.root = (l.root || new THREE.Vector3()).copy(root); speed.set(this.speed.x, this.speed.y, 0); }

      const calm = 1 - Math.exp(-rule.damp * h);
      speed.multiplyScalar(air);
      speed.x += ((root.x - l.root.x) / h - speed.x) * calm;
      speed.y += ((root.y - l.root.y) / h - speed.y) * calm;
      speed.z += ((root.z - l.root.z) / h - speed.z) * (1 - Math.exp(-9 * h));
      l.root.copy(root);
      if (sink < -0.8 && (l.kind === 'arm' || l.kind === 'leg')) speed.x += Math.sign(root.x - middle) * Math.min(16, -3.2 * sink) * h * (l.kind === 'arm' ? 1 : 0.4);
      speed.y -= fall;
      goal.copy(root).addScaledVector(aim, len).sub(at);
      speed.addScaledVector(goal, Math.min((rule.stiff * root2 * h) / len, 0.4 / h));

      was.copy(at);
      at.addScaledVector(speed, h);
      if (this.lying > 0.3) at.y = Math.max(at.y, this.world.y + 0.05 * size);
      dir.copy(at).sub(root);
      if (dir.lengthSq() < 1e-10) dir.copy(aim); else dir.normalize();
      // Чем ближе сустав к своему пределу, тем туже гнётся. Жёсткого упора нет, поэтому нет и рывка.
      const bend = Math.acos(Math.max(-1, Math.min(1, dir.dot(aim))));
      const eased = bend / (1 + (bend / l.limit) ** 4) ** 0.25;
      if (bend - eased > 1e-4) {
        axis.crossVectors(aim, dir);
        if (axis.lengthSq() < 1e-8) axis.set(0, 0, 1); else axis.normalize();
        dir.copy(aim).applyAxisAngle(axis, eased);
      }
      at.copy(root).addScaledVector(dir, len);
      speed.copy(at).sub(was).divideScalar(h).clampLength(0, TOP_SPEED);

      turn.setFromUnitVectors(aim, dir);
      if (this.weight < 1) turn.slerp(same, 1 - this.weight);
      bone.matrixWorld.decompose(junk, whole, junk2);
      bone.parent.matrixWorld.decompose(junk, above, junk2);
      bone.quaternion.copy(above.invert().multiply(turn.multiply(whole)));
      bone.updateWorldMatrix(false, false);
    }
    this.moved = true;
    for (const e of this.ends) {
      e.pos.copy(e.bone.position);
      e.quat.copy(e.bone.quaternion);
      if (!last) continue;
      mat.copy(e.bone.parent.matrixWorld).invert().multiply(e.link.bone.matrixWorld).multiply(e.rel);
      mat.decompose(e.bone.position, e.bone.quaternion, junk);
      e.bone.updateWorldMatrix(false, false);
    }
  }
}

const joint = new THREE.Vector3();
const aim = new THREE.Vector3();
const root3 = new THREE.Vector3();
const goal = new THREE.Vector3();
const was = new THREE.Vector3();
const dir = new THREE.Vector3();
const axis = new THREE.Vector3();
const junk = new THREE.Vector3();
const junk2 = new THREE.Vector3();
const turn = new THREE.Quaternion();
const whole = new THREE.Quaternion();
const above = new THREE.Quaternion();
const same = new THREE.Quaternion();
const mat = new THREE.Matrix4();
