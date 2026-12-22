'use strict';
// Полёт после броска или падения: летит туда, куда бросили, отскакивает от краёв экрана, приземляется и немного скользит.
// Считаем весь полёт заранее, получается обычный путь из отрезков (см. path.js). Чистая логика без Windows.
const { seg } = require('./path');

const GRAVITY = 3300; // пикс/с² при масштабе Windows 100%
const STEP = 1 / 240;
const TOP_SPEED = 4200;

/**
 * @param {{x:number, y:number, vx:number, vy:number, w:number, h:number, scale:number, t:number,
 *   room:(x:number,y:number)=>{left:number,right:number,top:number,bottom:number,openLeft:boolean,openRight:boolean},
 *   floor:(x:number,y:number)=>{y:number,hwnd:number,free:boolean,min:number,max:number}}} o
 * room: границы монитора, где сейчас персонаж. floor: на что он встанет, если упадёт отсюда вниз.
 * @returns {{path:object[], hits:{t:number,kind:'floor'|'wall'|'top',vx:number,vy:number}[], land:object, end:number}}
 */
function plan(o) {
  const g = GRAVITY * o.scale;
  const cap = TOP_SPEED * o.scale;
  const speed = Math.hypot(o.vx, o.vy);
  const k = speed > cap ? cap / speed : 1;
  let vx = o.vx * k;
  let vy = o.vy * k;
  let { x, y } = o;
  let time = 0;
  let bounces = 0;
  const path = [seg(o.t, x, y, vx, vy, 0, g)];
  const hits = [];
  const mark = (kind, ix, iy) => hits.push({ t: o.t + time * 1000, kind, vx: ix, vy: iy });
  const turn = () => path.push(seg(o.t + time * 1000, x, y, vx, vy, 0, g));
  let land = null;

  while (time < 6) {
    const room = o.room(x, y);
    const f = o.floor(x, y);
    time += STEP;
    const px = x;
    x += vx * STEP;
    y += vy * STEP + (g * STEP * STEP) / 2;
    vy += g * STEP;
    if ((vx < 0 && !room.openLeft && x - o.w / 2 < room.left) || (vx > 0 && !room.openRight && x + o.w / 2 > room.right)) {
      mark('wall', vx, vy);
      x = px;
      vx *= -0.55;
      turn();
    }
    if (vy < 0 && y - o.h < room.top) {
      mark('top', vx, vy);
      y = room.top + o.h;
      vy *= -0.25;
      turn();
    }
    if (vy <= 0 || y < f.y) continue;
    y = f.y;
    mark('floor', vx, vy);
    if (vy > 1500 * o.scale && bounces < 2 && f.free) {
      bounces++;
      vy *= -0.3;
      vx *= 0.62;
      turn();
      continue;
    }
    land = f;
    break;
  }
  if (!land) { land = o.floor(x, y); y = land.y; }

  // Скользит по полу, но не дальше свободного места.
  const brake = 2300 * o.scale;
  const want = (vx * vx) / (2 * brake);
  const room = Math.max(0, vx > 0 ? land.max - x : x - land.min);
  const slide = Math.min(want, room, 420 * o.scale);
  if (slide > 4) {
    const dir = Math.sign(vx);
    const v = Math.sqrt(2 * brake * slide);
    path.push(seg(o.t + time * 1000, x, y, dir * v, 0, -dir * brake, 0));
    time += v / brake;
    x += dir * slide;
  }
  path.push(seg(o.t + time * 1000, x, y));
  return { path: tidy(path), hits, land: { ...land, x, y }, end: o.t + time * 1000 };
}

/** Поток, двигающий окошко, помнит не больше 12 отрезков: этого хватает с запасом, но на всякий случай обрезаем. */
function tidy(path) {
  return path.length <= 12 ? path : [...path.slice(0, 11), path[path.length - 1]];
}

/** Скорость руки в момент, когда отпустили: по последним долям секунды. trace: [{ t, x, y }], старые первые. */
function throwSpeed(trace, now) {
  const fresh = trace.filter((p) => now - p.t < 110);
  if (fresh.length < 3) return { vx: 0, vy: 0 };
  const mean = (f) => fresh.reduce((s, p) => s + f(p), 0) / fresh.length;
  const mt = mean((p) => p.t);
  const mx = mean((p) => p.x);
  const my = mean((p) => p.y);
  const tt = fresh.reduce((s, p) => s + (p.t - mt) ** 2, 0);
  if (tt < 1) return { vx: 0, vy: 0 };
  return {
    vx: (1000 * fresh.reduce((s, p) => s + (p.t - mt) * (p.x - mx), 0)) / tt,
    vy: (1000 * fresh.reduce((s, p) => s + (p.t - mt) * (p.y - my), 0)) / tt,
  };
}

module.exports = { plan, throwSpeed, GRAVITY };
