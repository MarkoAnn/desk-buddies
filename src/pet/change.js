// Изменилась ли картинка. Пока персонаж просто дышит, соседние кадры часто неотличимы, и рисовать их незачем.
// Следим за самыми далёкими точками каждой кости: если ни одна не сдвинулась заметно, то и остальное стоит на месте.
import * as THREE from 'three';

const STILL = 0.2; // доля пикселя: меньше даже сглаживание краёв не показывает
const MANY = 20000; // у чужих моделей точек бывают сотни тысяч: перебираем не все

/** Точки, по которым видно любое движение модели: для каждой кости две самые далёкие от сустава, для жёстких частей края. */
function landmarks(inner) {
  const out = [];
  const v = new THREE.Vector3();
  const joint = new THREE.Vector3();
  inner.updateMatrixWorld(true);
  inner.traverseVisible((mesh) => {
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.attributes.position;
    const at = (i) => mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
    const chosen = new Set();
    const step = Math.max(1, Math.floor(pos.count / MANY));
    if (mesh.isSkinnedMesh) {
      const { skinIndex, skinWeight } = mesh.geometry.attributes;
      const groups = new Map(); // кость -> точки, которые она держит крепче других
      for (let i = 0; i < pos.count; i += step) {
        let bone = 0;
        let most = 0;
        for (let k = 0; k < 4; k++) { const w = skinWeight.getComponent(i, k); if (w > most) { most = w; bone = skinIndex.getComponent(i, k); } }
        if (!groups.has(bone)) groups.set(bone, []);
        groups.get(bone).push(i);
      }
      for (const [bone, list] of groups) {
        joint.setFromMatrixPosition(mesh.skeleton.bones[bone].matrixWorld);
        for (let n = 0; n < 2; n++) {
          let best = list[0];
          let far = -1;
          for (const i of list) { const d = at(i).distanceToSquared(joint); if (d > far) { far = d; best = i; } }
          chosen.add(best);
          joint.copy(at(best)); // вторая точка: самая далёкая от первой
        }
      }
    } else {
      const low = [Infinity, Infinity, Infinity];
      const high = [-Infinity, -Infinity, -Infinity];
      const ends = [];
      for (let i = 0; i < pos.count; i += step) {
        at(i).toArray().forEach((c, k) => {
          if (c < low[k]) { low[k] = c; ends[k] = i; }
          if (c > high[k]) { high[k] = c; ends[k + 3] = i; }
        });
      }
      for (const i of ends) if (i !== undefined) chosen.add(i);
    }
    for (const index of chosen) out.push({ mesh, index });
  });
  return out;
}

export class Change {
  constructor(actor) {
    // Меняются сами формы (моргание, рот): по костям этого не увидеть, такую модель рисуем всегда.
    this.always = false;
    actor.inner.traverse((o) => { if (o.isMesh && Object.keys(o.geometry.morphAttributes || {}).length) this.always = true; });
    this.points = this.always ? [] : landmarks(actor.inner);
    this.now = new Float32Array(this.points.length * 2);
    this.drawn = new Float32Array(this.points.length * 2).fill(NaN); // NaN: не знаем, что нарисовано
    this.fresh = false; // посчитаны ли точки для нынешней позы
  }

  /** Заметно ли отличается поза от последней нарисованной. Матрицы сцены к этому времени уже посчитаны. wide, high: пикселей в кадре. */
  seen(camera, wide, high) {
    if (this.always || !this.points.length) return true;
    camera.updateMatrixWorld();
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    let moved = false;
    this.fresh = true;
    this.points.forEach(({ mesh, index }, i) => {
      mesh.getVertexPosition(index, spot).applyMatrix4(mesh.matrixWorld).applyMatrix4(view);
      const x = (spot.x * wide) / 2;
      const y = (spot.y * high) / 2;
      this.now[i * 2] = x;
      this.now[i * 2 + 1] = y;
      if (!(Math.hypot(x - this.drawn[i * 2], y - this.drawn[i * 2 + 1]) < STILL)) moved = true;
    });
    return moved;
  }

  /** Этот кадр нарисован: дальше сравниваем с ним. */
  keep() {
    if (this.fresh) this.drawn.set(this.now); else this.drawn.fill(NaN);
    this.fresh = false;
  }
}

const view = new THREE.Matrix4();
const spot = new THREE.Vector3();
