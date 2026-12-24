// Взгляд: персонаж поворачивает голову к курсору или к соседу. Движение добавляется поверх обычной анимации.
import * as THREE from 'three';
import { kindOf } from './ragdoll.js';

const MAX_TURN = 0.75;
const MAX_TILT = 0.38;

export class Gaze {
  constructor(actor) {
    this.bones = [];
    if (!actor.flat) {
      const chain = [];
      actor.inner.traverse((o) => { if (o.isBone && kindOf(o.name) === 'head') chain.push(o); });
      // У круглых голова и есть всё тело, поэтому поворачиваем только нижнюю кость и понемногу.
      const blob = chain.length > 1 && chain.every((b) => /^head/i.test(b.name));
      this.bones = (blob ? chain.slice(0, 1) : chain).map((bone) => ({ bone, pose: new THREE.Quaternion() }));
      this.power = blob ? 0.55 : 1;
    }
    this.goal = null;
    this.turn = 0;
    this.tilt = 0;
    this.turnSpeed = 0;
    this.tiltSpeed = 0;
    this.moved = false;
  }

  /** Точка, на которую смотреть, относительно ног, в ростах; y вверх. null: смотреть прямо. */
  look(p) { this.goal = p; }

  /** Как быстро сейчас поворачивается голова, радиан в секунду. */
  get pace() { return Math.abs(this.turnSpeed) + Math.abs(this.tiltSpeed); }

  restore() {
    if (!this.moved) return;
    this.moved = false;
    for (const b of this.bones) b.bone.quaternion.copy(b.pose);
  }

  /** yaw: куда повёрнуто туловище. on: можно ли сейчас вертеть головой. */
  step(dt, yaw, on) {
    if (!this.bones.length) return;
    let turn = 0;
    let tilt = 0;
    if (on && this.goal) {
      turn = Math.max(-MAX_TURN, Math.min(MAX_TURN, Math.atan2(this.goal.x, 1.1) - yaw)) * this.power;
      tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, Math.atan2(this.goal.y - 0.75, 1.6))) * this.power;
    }
    const n = Math.max(1, Math.ceil(dt / 0.01));
    for (let i = 0; i < n; i++) {
      const h = dt / n;
      this.turnSpeed += (70 * (turn - this.turn) - 15 * this.turnSpeed) * h;
      this.tiltSpeed += (70 * (tilt - this.tilt) - 15 * this.tiltSpeed) * h;
      this.turn += this.turnSpeed * h;
      this.tilt += this.tiltSpeed * h;
    }
    if (Math.abs(this.turn) + Math.abs(this.tilt) < 0.004) return;
    const share = 1 / this.bones.length;
    spin.setFromEuler(euler.set(-this.tilt * share, this.turn * share, 0, 'YXZ'));
    for (const b of this.bones) {
      b.pose.copy(b.bone.quaternion);
      b.bone.parent.updateWorldMatrix(true, false);
      b.bone.parent.matrixWorld.decompose(junk, above, junk2);
      // поворот в координатах экрана, пересчитанный в координаты кости
      b.bone.quaternion.premultiply(part.copy(above).invert().multiply(spin).multiply(above));
    }
    this.moved = true;
  }
}

const euler = new THREE.Euler();
const spin = new THREE.Quaternion();
const above = new THREE.Quaternion();
const part = new THREE.Quaternion();
const junk = new THREE.Vector3();
const junk2 = new THREE.Vector3();
