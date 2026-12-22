// Рэгдолл: пока персонажа тащат или он падает, тело болтается по законам физики, а не по заготовленной анимации.
// Туловище качается как маятник, а руки, ноги, голова, уши, хвост и крылья висят на нём и отстают по инерции.
// Единица длины: рост персонажа обычного размера. Скорости считаем относительно экрана, а не окошка персонажа.
import * as THREE from 'three';

const GRAVITY = 14;
const AIR = 2.3; // сопротивление воздуха: из-за него всё, что болтается, вытягивается против движения
const TOP_SPEED = 13; // быстрее не разгоняем, иначе при рывке через весь экран конечности закручивает
const CENTER = 0.45; // высота центра тяжести

// limit: насколько сустав может отклониться от позы (радианы), stiff: насколько сильно тянется обратно по сравнению с GRAVITY.
const KINDS = {
  arm: { limit: 2, stiff: 2, damp: 2.5 },
  leg: { limit: 1.1, stiff: 5, damp: 3 },
  head: { limit: 0.42, stiff: 60, damp: 9 },
  ear: { limit: 0.9, stiff: 26, damp: 5 },
  tail: { limit: 0.9, stiff: 20, damp: 4 },
  wing: { limit: 0.7, stiff: 20, damp: 5 },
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

const LIVE = new Set(['pulled', 'drag', 'fall', 'flop']);

export class Ragdoll {
  /** @param actor из loadActor @param {THREE.Group} body группа вокруг всего персонажа: её наклоняет маятник */
  constructor(actor, body) {
    this.body = body;
    const { links, ends } = actor.flat ? { links: [], ends: [] } : dissect(actor.inner);
    this.links = links;
    this.ends = ends;
    this.half = Math.min(0.38, Math.max(0.16, actor.ratio * 0.36)); // толщина лёжа
    this.world = new THREE.Vector3(); // насколько окошко уехало с начала времён
    this.weight = 0; // 0: обычная анимация, 1: полностью тряпичный
    this.angle = 0;
    this.spin = 0;
    this.com = new THREE.Vector2(); // центр тяжести в координатах экрана
    this.push = new THREE.Vector2();
    this.pin = new THREE.Vector2(0, 0.72); // за что держим
    this.base = 'pin'; // pin: висит на точке, floor: лежит на полу
    this.slip = new THREE.Vector2(); // сглаживает переход между висением и лежанием
    this.act = 'idle';
    this.moved = false;
  }

  get awake() { return this.weight > 0; }

  /** Окошко персонажа сдвинулось на экране. */
  shift(dx, dy) {
    this.world.x += dx;
    this.world.y += dy;
  }

  /** За что схватили: точка относительно ног, в долях роста. */
  grab(x, y) { this.rehang(() => this.pin.set(Math.max(-0.28, Math.min(0.28, x)), Math.max(0.6, Math.min(0.92, y)))); }

  /** Меняет точку опоры без рывка: разница потом плавно сойдёт на нет. */
  rehang(change) {
    const before = this.middle(new THREE.Vector2());
    change();
    this.slip.add(before).sub(this.middle(new THREE.Vector2()));
    this.hanging = false;
  }

  setAct(act) {
    if (act === this.act) return;
    if (act === 'pulled') this.rehang(() => this.pin.set(0, 0.72));
    const next = act === 'flop' ? 'floor' : LIVE.has(act) ? 'pin' : this.base;
    if (next !== this.base) {
      this.rehang(() => { this.base = next; });
      if (next === 'floor' && Math.abs(this.angle) < 0.05) this.angle = Math.random() < 0.5 ? -0.05 : 0.05;
    }
    this.act = act;
  }

  /** Где сейчас середина туловища относительно ног, без сглаживания. */
  middle(out) {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    if (this.base === 'floor') return out.set(0, CENTER * Math.abs(c) + this.half * Math.abs(s));
    const x = -this.pin.x;
    const y = CENTER - this.pin.y;
    return out.set(this.pin.x + x * c - y * s, this.pin.y + x * s + y * c);
  }

  /** Возвращает костям позу из анимации. Нужно вызвать перед следующим шагом анимации. */
  restore() {
    if (!this.moved) return;
    this.moved = false;
    for (const l of this.links) l.bone.quaternion.copy(l.pose);
    for (const e of this.ends) { e.bone.position.copy(e.pos); e.bone.quaternion.copy(e.quat); }
  }

  step(dt, size) {
    const live = LIVE.has(this.act);
    if (!live && !this.weight) return;
    const fresh = !this.weight;
    this.weight = live ? this.weight + (1 - this.weight) * (1 - Math.exp(-dt * 26)) : this.weight * Math.exp(-dt * 5.5);
    this.swing(dt, size, live);
    if (!live && this.weight < 0.012 && Math.abs(this.angle) < 0.01 && Math.abs(this.spin) < 0.05) {
      this.weight = 0;
      this.angle = 0;
      this.spin = 0;
      this.base = 'pin';
      this.slip.set(0, 0);
    }
    this.slip.multiplyScalar(Math.exp(-dt * 14));
    const mid = this.middle(new THREE.Vector2()).add(this.slip);
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    this.body.rotation.z = this.angle;
    this.body.position.set((mid.x + CENTER * s) * size, (mid.y - CENTER * c) * size, 0);
    if (this.weight) this.limbs(dt, size, fresh);
  }

  /** Туловище. */
  swing(dt, size, live) {
    if (!live || this.base === 'floor') this.hanging = false;
    if (this.base === 'floor') {
      if (live) {
        const side = Math.sign(this.angle) || 1;
        this.spin += side * 24 * Math.sin(Math.min(Math.PI / 2, Math.abs(this.angle) + 0.3)) * dt;
        this.angle += this.spin * dt;
        if (Math.abs(this.angle) > 1.45) { this.angle = side * 1.45; this.spin *= -0.28; }
      } else this.upright(dt);
      return;
    }
    const px = this.world.x + this.pin.x * size;
    const py = this.world.y + this.pin.y * size;
    const rx = -this.pin.x;
    const ry = CENTER - this.pin.y;
    const len = Math.max(0.16, Math.hypot(rx, ry)) * size;
    const rest = Math.atan2(ry, rx);
    if (!live) { this.upright(dt); return; }
    if (!this.hanging) {
      this.hanging = true;
      this.com.set(px + Math.cos(rest + this.angle) * len, py + Math.sin(rest + this.angle) * len);
      this.push.set(0, 0);
    }
    const air = Math.exp(-AIR * dt);
    this.push.multiplyScalar(air);
    this.push.y -= GRAVITY * Math.sqrt(size) * dt;
    const bx = this.com.x;
    const by = this.com.y;
    let x = bx + this.push.x * dt - px;
    let y = by + this.push.y * dt - py;
    let angle = Math.atan2(y, x) - rest;
    angle = Math.atan2(Math.sin(angle), Math.cos(angle));
    angle -= angle * Math.min(1, 1.6 * dt); // мышцы чуть-чуть держат
    const cap = 1.2;
    if (Math.abs(angle) > cap) angle = Math.sign(angle) * cap;
    x = Math.cos(rest + angle) * len;
    y = Math.sin(rest + angle) * len;
    this.com.set(px + x, py + y);
    this.push.set((this.com.x - bx) / dt, (this.com.y - by) / dt).clampLength(0, TOP_SPEED);
    this.spin = Math.max(-14, Math.min(14, (angle - this.angle) / dt));
    this.angle = angle;
  }

  /** Встаёт на ноги, чуть покачнувшись. */
  upright(dt) {
    const steps = Math.max(1, Math.ceil(dt / 0.012));
    for (let i = 0; i < steps; i++) {
      this.spin += (-130 * this.angle - 15 * this.spin) * (dt / steps);
      this.angle += this.spin * (dt / steps);
    }
  }

  /** Руки, ноги, голова и всё остальное, что болтается. */
  limbs(dt, size, fresh) {
    this.body.updateWorldMatrix(true, true);
    for (const e of this.ends) e.rel.copy(e.link.bone.matrixWorld).invert().multiply(e.bone.matrixWorld);
    const air = Math.exp(-AIR * dt);
    // В свободном падении веса почти нет: руки и ноги разлетаются.
    const fall = GRAVITY * Math.sqrt(size) * dt * (this.act === 'fall' ? 0.1 : 1);
    const middle = this.world.x + this.body.position.x;
    for (const l of this.links) {
      const { bone, rule, at, speed } = l;
      l.pose.copy(bone.quaternion);
      bone.updateWorldMatrix(true, false);
      joint.setFromMatrixPosition(bone.matrixWorld);
      aim.copy(l.tip).applyMatrix4(bone.matrixWorld).sub(joint);
      const len = aim.length() || 1e-4;
      aim.divideScalar(len);
      const root = root3.copy(joint).add(this.world);
      if (fresh || !l.awake) { l.awake = true; at.copy(root).addScaledVector(aim, len); speed.set(0, 0, 0); l.root = (l.root || new THREE.Vector3()).copy(root); }

      const calm = Math.min(1, rule.damp * dt);
      speed.multiplyScalar(air);
      const sink = (root.y - l.root.y) / dt;
      speed.x += ((root.x - l.root.x) / dt - speed.x) * calm;
      speed.y += (sink - speed.y) * calm;
      if (sink < -1 && (l.kind === 'arm' || l.kind === 'leg')) speed.x += Math.sign(root.x - middle) * Math.min(14, -3 * sink) * dt * (l.kind === 'arm' ? 1 : 0.4);
      speed.z += ((root.z - l.root.z) / dt - speed.z) * Math.min(1, 8 * dt);
      l.root.copy(root);
      speed.y -= fall;
      const pull = Math.min((rule.stiff * Math.sqrt(size) * dt) / len, 0.5 / dt);
      goal.copy(root).addScaledVector(aim, len).sub(at);
      speed.addScaledVector(goal, pull);

      was.copy(at);
      at.addScaledVector(speed, dt);
      if (this.base === 'floor') at.y = Math.max(at.y, this.world.y + 0.05 * size);
      dir.copy(at).sub(root);
      if (dir.lengthSq() < 1e-10) dir.copy(aim); else dir.normalize();
      const bend = Math.acos(Math.max(-1, Math.min(1, dir.dot(aim))));
      if (bend > l.limit) {
        axis.crossVectors(aim, dir);
        if (axis.lengthSq() < 1e-8) axis.set(0, 0, 1); else axis.normalize();
        dir.copy(aim).applyAxisAngle(axis, l.limit);
      }
      at.copy(root).addScaledVector(dir, len);
      speed.copy(at).sub(was).divideScalar(dt).clampLength(0, TOP_SPEED);

      turn.setFromUnitVectors(aim, dir);
      if (this.weight < 1) turn.slerp(same, 1 - this.weight);
      bone.matrixWorld.decompose(junk, whole, junk2);
      bone.parent.matrixWorld.decompose(junk, above, junk2);
      bone.quaternion.copy(above.invert().multiply(turn.multiply(whole)));
      bone.updateWorldMatrix(false, false);
    }
    for (const e of this.ends) {
      e.pos.copy(e.bone.position);
      e.quat.copy(e.bone.quaternion);
      mat.copy(e.bone.parent.matrixWorld).invert().multiply(e.link.bone.matrixWorld).multiply(e.rel);
      mat.decompose(e.bone.position, e.bone.quaternion, junk);
      e.bone.updateWorldMatrix(false, false);
    }
    this.moved = true;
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
