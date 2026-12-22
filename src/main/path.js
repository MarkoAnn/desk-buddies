'use strict';
// Путь персонажа: несколько отрезков, на каждом ускорение постоянно. Положение в любой момент считается по формуле,
// поэтому и программа, и поток, который двигает окошко, всегда видят одно и то же, и движение не зависит от таймеров.
// Отрезок: { t, x, y, vx, vy, ax, ay }. Время в миллисекундах по общим часам, скорость в пикселях в секунду.

const clock = () => Number(process.hrtime.bigint()) / 1e6;

const seg = (t, x, y, vx = 0, vy = 0, ax = 0, ay = 0) => ({ t, x, y, vx, vy, ax, ay });
const stay = (x, y, t = clock()) => [seg(t, x, y)];

/** Где персонаж в момент now и с какой скоростью движется. */
function at(path, now) {
  let s = path[0];
  for (const q of path) if (q.t <= now) s = q; else break;
  const dt = Math.max(0, now - s.t) / 1000;
  return {
    x: s.x + s.vx * dt + (s.ax * dt * dt) / 2,
    y: s.y + s.vy * dt + (s.ay * dt * dt) / 2,
    vx: s.vx + s.ax * dt,
    vy: s.vy + s.ay * dt,
  };
}

const endOf = (path) => path[path.length - 1].t;

/** Прогулка: плавно разогнаться, идти ровно, плавно остановиться точно в цели. */
function walk(from, to, speed, t0 = clock(), ramp = 0.24) {
  const dist = Math.abs(to.x - from.x);
  if (dist < 1) return stay(to.x, to.y, t0);
  const dir = Math.sign(to.x - from.x);
  const slope = (to.y - from.y) / dist;
  const a = speed / ramp;
  const top = Math.min(speed, Math.sqrt(dist * a));
  const t1 = top / a;
  const d1 = (top * t1) / 2;
  const t2 = Math.max(0, dist - 2 * d1) / top;
  const point = (d) => [from.x + dir * d, from.y + slope * d];
  return [
    seg(t0, from.x, from.y, 0, 0, dir * a, slope * a),
    seg(t0 + t1 * 1000, ...point(d1), dir * top, slope * top),
    seg(t0 + (t1 + t2) * 1000, ...point(dist - d1), dir * top, slope * top, -dir * a, -slope * a),
    seg(t0 + (2 * t1 + t2) * 1000, to.x, to.y),
  ];
}

/** Прыжок по дуге. Сначала короткое приседание на месте (crouch, мс). high: насколько выше обеих точек вершина дуги. */
function hop(from, to, high, sec, t0 = clock(), crouch = 130) {
  const apex = Math.min(from.y, to.y) - high;
  const g = ((Math.sqrt(2 * (from.y - apex)) + Math.sqrt(2 * (to.y - apex))) / sec) ** 2;
  const start = t0 + crouch;
  return [
    seg(t0, from.x, from.y),
    seg(start, from.x, from.y, (to.x - from.x) / sec, -Math.sqrt(2 * g * (from.y - apex)), 0, g),
    seg(start + sec * 1000, to.x, to.y),
  ];
}

module.exports = { clock, seg, stay, at, endOf, walk, hop };
