'use strict';
// Полёт после броска или падения: летит туда, куда бросили, отскакивает от краёв экрана и от пола, скользит, срывается
// с уступов, ударяется о блоки на экране (текст, картинки, видео) и останавливается только сам, от трения. Скорость нигде не пропадает: каждое замедление это удар или трение.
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
 *   floor:(x:number,y:number)=>{y:number,hwnd:number,free:boolean},
 *   solid?:(left:number,top:number,right:number,bottom:number,skip:Set<number>)=>boolean,
 *   around?:(left:number,top:number,right:number,bottom:number,leastW:number,leastH:number)=>object|null,
 *   under?:(left:number,top:number,right:number,bottom:number)=>Set<number>, top?:(left:number,right:number,y:number,skip:Set<number>)=>number|null}} o
 * room: границы монитора, где сейчас персонаж. floor: на что он встанет, если упадёт отсюда вниз.
 * solid: задевает ли прямоугольник твёрдый блок. under: номера этих блоков.
 * around: большое видео или картинка, над которым его отпустили. top: верх ближайшего блока под ногами. skip: какие не считать.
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
  // Ударяется не всем прямоугольником, а телом: шляпа и подошвы не в счёт.
  const half = o.w * 0.36;
  const body = (ax, ay) => [ax - half, ay - o.h * 0.86, ax + half, ay - o.h * 0.12];
  let skip = o.solid ? o.under(...body(x, y)) : null; // отпустили прямо поверх блоков: пока из них не вылетит, об них не бьётся
  // А если это большое видео или картинка, то летает внутри и бьётся о края изнутри, как в аквариуме.
  const cage = o.around ? o.around(...body(x, y), o.w * 2.5, o.h * 2.5) : null;
  if (cage) cage.bottom = Math.max(cage.bottom, y);
  let calm = !o.solid; // запутался: до конца полёта блоков больше не замечает
  let knocks = 0;
  const stuck = (ax, ay) => !calm && o.solid(...body(ax, ay), skip);
  const ground = (ax, ay) => {
    const f = cage ? { y: cage.bottom, hwnd: 0, free: false } : o.floor(ax, ay);
    const t = calm ? null : o.top(ax - half, ax + half, ay, skip);
    return t !== null && f.y - t > 12 ? { y: t, hwnd: 0, free: false } : f;
  };
  const roomy = () => path.length < SEGMENTS - 4; // осталось мало отрезков: без новых отскоков, просто доезжаем

  for (let n = 0; n < LONGEST / STEP; n++) {
    const room = o.room(x, y);
    if (!calm && skip.size) { const now = o.under(...body(x, y)); skip = new Set([...skip].filter((v) => now.has(v) || (cage && v === cage.id))); }
    const f = ground(x, y);
    if (sliding) {
      if (f.y - y > 3 && roomy()) { sliding = false; vy = 0; turn(); continue; } // пол кончился: падаем дальше с той же скоростью
      const rest = Math.abs(vx) / brake;
      if (rest <= STEP) { x += (vx * rest) / 2; time += rest; break; } // остановился сам
    }
    time += STEP;
    const px = x;
    const py = y;
    const was = [vx, vy];
    const back = () => { time -= STEP; x = px; y = py; [vx, vy] = was; }; // удар считаем за миг до края: тогда путь без рывков
    if (sliding) {
      const a = -Math.sign(vx) * brake;
      x += vx * STEP + (a * STEP * STEP) / 2;
      vx += a * STEP;
    } else {
      x += vx * STEP;
      y += vy * STEP + (g * STEP * STEP) / 2;
      vy += g * STEP;
    }
    if ((vx < 0 && !room.openLeft && x - o.w / 2 < room.left) || (vx > 0 && !room.openRight && x + o.w / 2 > room.right)
      || (cage && ((vx < 0 && x - half < cage.left) || (vx > 0 && x + half > cage.right)))) {
      back();
      mark('wall', vx, vy);
      vx *= -0.55;
      turn();
    }
    if (stuck(x, y)) {
      if (++knocks > 18 || !roomy()) calm = true; // застрял в узкой щели: дальше просто падает
      else if (!stuck(px, y)) { // сбоку
        back();
        mark('wall', vx, vy);
        vx *= -0.55;
        turn();
      } else if (!sliding && vy < 0 && !stuck(x, py)) { // снизу, головой
        back();
        mark('top', vx, vy);
        vy *= -0.25;
        turn();
      } else if (!sliding && !stuck(px, py)) { // точно в угол
        back();
        mark('wall', vx, vy);
        vx *= -0.55;
        vy *= -0.25;
        turn();
      } else calm = true;
    }
    if (sliding) continue;
    const roof = Math.max(room.top + o.h, cage ? cage.top + o.h * 0.86 : -Infinity);
    if (vy < 0 && y < roof) {
      back();
      mark('top', vx, vy);
      y = Math.max(y, room.top + o.h);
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
  const free = f.free && Math.abs(f.y - y) <= 12;
  return { path, hits, land: { hwnd: free ? f.hwnd : 0, free, x, y }, end: o.t + time * 1000 };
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
