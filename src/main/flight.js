'use strict';
// Полёт после броска или падения: летит туда, куда бросили, отскакивает от краёв экрана и от пола, скользит, срывается
// с уступов и останавливается только сам, от трения. Скорость нигде не пропадает: каждое замедление это удар или трение.
// Считаем весь полёт заранее, получается обычный путь из отрезков (см. path.js). Чистая логика без Windows.
const { seg } = require('./path');

const GRAVITY = 3300; // пикс/с² при масштабе Windows 100%
const STEP = 1 / 240;
const TOP_SPEED = 4200;
const BOUNCE = 0.38; // какая доля скорости остаётся после удара о пол
const SOFT = 500; // медленнее этого о пол уже не отскакивает, а ложится и скользит
const RUB = 0.06; // трение в миг удара о пол
const BRAKE = 1500; // трение при скольжении, пикс/с²
const LONGEST = 15; // с: на всякий случай
const SEGMENTS = 40; // сколько отрезков помнит поток, двигающий окошко, см. mover.js

/**
 * @param {{x:number, y:number, vx:number, vy:number, w:number, h:number, scale:number, t:number,
 *   room:(x:number,y:number)=>{left:number,right:number,top:number,bottom:number,openLeft:boolean,openRight:boolean},
 *   floor:(x:number,y:number)=>{y:number,hwnd:number,free:boolean}}} o
 * room: границы монитора, где сейчас персонаж. floor: на что он встанет, если упадёт отсюда вниз.
 * @returns {{path:object[], hits:{t:number,kind:'floor'|'wall'|'top',vx:number,vy:number}[], land:object, end:number}}
 */
function plan(o) {
  const g = GRAVITY * o.scale;
  const brake = BRAKE * o.scale;
  const cap = TOP_SPEED * o.scale;
  const speed = Math.hypot(o.vx, o.vy);
  const k = speed > cap ? cap / speed : 1;
  let vx = o.vx * k;
  let vy = o.vy * k;
  let { x, y } = o;
  let time = 0;
  let sliding = false;
  const path = [seg(o.t, x, y, vx, vy, 0, g)];
  const hits = [];
  const mark = (kind, ix, iy) => hits.push({ t: o.t + time * 1000, kind, vx: ix, vy: iy });
  const turn = () => path.push(sliding ? seg(o.t + time * 1000, x, y, vx, 0, -Math.sign(vx) * brake, 0) : seg(o.t + time * 1000, x, y, vx, vy, 0, g));
  const roomy = () => path.length < SEGMENTS - 4; // осталось мало отрезков: без новых отскоков, просто доезжаем

  while (time < LONGEST) {
    const room = o.room(x, y);
    const f = o.floor(x, y);
    if (sliding) {
      if (f.y - y > 3 && roomy()) { sliding = false; vy = 0; turn(); continue; } // пол кончился: падаем дальше с той же скоростью
      const rest = Math.abs(vx) / brake;
      if (rest <= STEP) { x += (vx * rest) / 2; time += rest; break; } // остановился сам
    }
    time += STEP;
    const px = x;
    if (sliding) {
      const a = -Math.sign(vx) * brake;
      x += vx * STEP + (a * STEP * STEP) / 2;
      vx += a * STEP;
    } else {
      x += vx * STEP;
      y += vy * STEP + (g * STEP * STEP) / 2;
      vy += g * STEP;
    }
    if ((vx < 0 && !room.openLeft && x - o.w / 2 < room.left) || (vx > 0 && !room.openRight && x + o.w / 2 > room.right)) {
      mark('wall', vx, vy);
      x = px;
      vx *= -0.55;
      turn();
    }
    if (sliding) continue;
    if (vy < 0 && y - o.h < room.top) {
      mark('top', vx, vy);
      y = room.top + o.h;
      vy *= -0.25;
      turn();
    }
    if (vy <= 0 || y < f.y) continue;
    y = f.y;
    mark('floor', vx, vy);
    vx -= Math.sign(vx) * Math.min(Math.abs(vx), RUB * (1 + BOUNCE) * vy);
    if (vy > SOFT * o.scale && roomy()) vy *= -BOUNCE; else { sliding = true; vy = 0; }
    turn();
  }
  path.push(seg(o.t + time * 1000, x, y));
  const f = o.floor(x, y);
  return { path, hits, land: { hwnd: f.hwnd, free: f.free && Math.abs(f.y - y) <= 3, x, y }, end: o.t + time * 1000 };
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

module.exports = { plan, throwSpeed, GRAVITY, SEGMENTS };
