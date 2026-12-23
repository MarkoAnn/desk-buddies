'use strict';
// Поиск пустых мест на экране. Чистая логика без Windows и Electron, чтобы её можно было тестировать.
// Вход: уменьшенная чёрно-белая картинка экрана и список окон (сверху вниз). Всё в физических пикселях.

const CELL = 4; // пикселей уменьшенной картинки на клетку
const DESKTOP = -1;
const BLOCKED = -2;

function integral(src, cols, rows) {
  const out = new Int32Array((cols + 1) * (rows + 1));
  for (let r = 0; r < rows; r++) {
    let line = 0;
    for (let c = 0; c < cols; c++) {
      line += src[r * cols + c];
      out[(r + 1) * (cols + 1) + c + 1] = out[r * (cols + 1) + c + 1] + line;
    }
  }
  return out;
}

function sum(int, cols, c0, r0, c1, r1) {
  // сумма по клеткам [c0, c1) x [r0, r1)
  if (c1 <= c0 || r1 <= r0) return 0;
  const w = cols + 1;
  return int[r1 * w + c1] - int[r0 * w + c1] - int[r1 * w + c0] + int[r0 * w + c0];
}

/**
 * @param {{lum:Uint8Array, sw:number, sh:number, shrink:number, origin:{x:number,y:number},
 *          windows:{hwnd:number,left:number,top:number,right:number,bottom:number}[],
 *          work:{left:number,top:number,right:number,bottom:number},
 *          before?:object, age?:number}} input before: прошлая карта этого же экрана, age: сколько мс ей было,
 *          memory: Map, где между снимками хранится память о движении в каждом окне
 */
function buildGrid({ lum, sw, sh, shrink, origin, windows, work, before = null, age = 0, memory = null, now = Date.now() }) {
  const cols = Math.floor(sw / CELL);
  const rows = Math.floor(sh / CELL);
  const px = CELL * shrink;
  const zone = new Int16Array(cols * rows);
  const busy = new Uint8Array(cols * rows);
  let deskCells = 0;
  let deskBusy = 0;

  for (let r = 0; r < rows; r++) {
    const cy = origin.y + (r + 0.5) * px;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cx = origin.x + (c + 0.5) * px;
      if (cx < work.left || cx >= work.right || cy < work.top || cy >= work.bottom) {
        zone[i] = BLOCKED;
        busy[i] = 1;
        continue;
      }
      let z = DESKTOP;
      for (let w = 0; w < windows.length; w++) {
        const b = windows[w];
        if (cx >= b.left && cx < b.right && cy >= b.top && cy < b.bottom) { z = w; break; }
      }
      zone[i] = z;
      let lo = 255;
      let hi = 0;
      const y0 = r * CELL;
      const x0 = c * CELL;
      for (let y = y0; y < y0 + CELL; y++) {
        for (let x = x0; x < x0 + CELL; x++) {
          const v = lum[y * sw + x];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const b = hi - lo > 9 ? 1 : 0;
      busy[i] = b;
      if (z === DESKTOP) { deskCells++; deskBusy += b; }
    }
  }

  // Фото на обоях даёт сплошную «занятость». Тогда считаем рабочий стол свободным,
  // кроме левой полосы, где обычно лежат ярлыки.
  if (deskCells && deskBusy / deskCells > 0.35) {
    const iconCols = Math.ceil(120 / px);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (zone[i] === DESKTOP) busy[i] = c < iconCols ? 1 : 0;
      }
    }
  }

  const edgeRight = new Uint8Array(cols * rows);
  const edgeDown = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c + 1 < cols && zone[i] !== zone[i + 1]) edgeRight[i] = 1;
      if (r + 1 < rows && zone[i] !== zone[i + cols]) edgeDown[i] = 1;
    }
  }

  const { near, shake, moving, restless } = shakeOf({ cols, rows, zone, windows, lum, sw }, before, memory, now);
  const heat = heatOf({ cols, rows, zone, busy, windows }, before, age);
  for (let i = 0; i < heat.length; i++) if (shake[i] > heat[i]) heat[i] = shake[i];

  return {
    cols, rows, px, origin, zone, busy, windows, work, lum, sw, sh, shrink, heat, near,
    iHeat: integral(heat, cols, rows),
    iNear: integral(near, cols, rows),
    iShake: integral(shake, cols, rows),
    at: now,
    moving, // прямо сейчас где-то движется
    restless, // недавно двигалось: память об этом ещё остывает
    iBusy: integral(busy, cols, rows),
    iRight: integral(edgeRight, cols, rows),
    iDown: integral(edgeDown, cols, rows),
  };
}

const KICK = 45; // насколько портит место движение, которое длится; 100 это предел, от 50 место беспокойное
const ONCE = 12; // а разовая перемена (открылась страница, пришло сообщение) портит чуть-чуть и беспокойным место не делает
const FORGET = 240000; // за столько мс память о движении слабеет вдвое
const AROUND = 4; // клеток: просветы между строками листающегося списка тоже считаются движущимися

/**
 * Где содержимое движется: листают список, бежит текст, идёт видео. Сравниваем два снимка подряд.
 * near: движется прямо сейчас (0 или 1). shake: как часто двигалось в последние минуты, 0..100. Помним отдельно для каждого
 * окна: переключились туда и обратно, а персонаж всё ещё знает, где там список, а где спокойное поле.
 */
function shakeOf(g, before, memory, t) {
  const { cols, rows, zone, windows, lum, sw } = g;
  const near = new Uint8Array(cols * rows);
  const shake = new Uint8Array(cols * rows);
  const old = before && before.cols === cols && before.rows === rows && before.sw === sw ? before : null;
  const place = (w) => (w ? `${w.left},${w.top},${w.right},${w.bottom}` : '');
  const mark = (list, z) => (z >= 0 ? `${list[z].hwnd}:${place(list[z])}` : String(z));
  if (old) {
    const now = new Map();
    const was = new Map();
    const raw = new Uint8Array(cols * rows);
    const count = new Map(); // сколько клеток у окна и сколько из них изменилось
    let any = false;
    for (let i = 0; i < raw.length; i++) {
      const a = zone[i];
      const b = old.zone[i];
      if (a === BLOCKED) continue;
      if (!now.has(a)) now.set(a, mark(windows, a));
      if (!was.has(b)) was.set(b, mark(old.windows, b));
      if (now.get(a) !== was.get(b)) continue; // здесь теперь другое окно или оно переехало: это не движение внутри
      const x0 = (i % cols) * CELL;
      const y0 = ((i / cols) | 0) * CELL;
      let diff = 0;
      for (let y = y0; y < y0 + CELL; y++) for (let x = x0; x < x0 + CELL; x++) if (Math.abs(lum[y * sw + x] - old.lum[y * sw + x]) > 18) diff++;
      if (!count.has(a)) count.set(a, [0, 0]);
      const n = count.get(a);
      n[0]++;
      if (diff > 1) { raw[i] = 1; n[1]++; any = true; }
    }
    // Разом сменилось почти всё окно: открыли другую вкладку или страницу. Это не прокрутка, если только не повторится сразу же.
    for (const [z, [all, changed]] of count) {
      if (changed < all * 0.7) continue;
      const key = z >= 0 ? windows[z].hwnd : 0;
      const last = memory && memory.get(`page:${key}`);
      if (memory) memory.set(`page:${key}`, t);
      if (!last || t - last > 3000) for (let i = 0; i < raw.length; i++) if (zone[i] === z) raw[i] = 0;
    }
    if (any) {
      const int = integral(raw, cols, rows);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (sum(int, cols, Math.max(0, c - AROUND), Math.max(0, r - AROUND), Math.min(cols, c + AROUND + 1), Math.min(rows, r + AROUND + 1)) > 0) near[r * cols + c] = 1;
        }
      }
    }
  }
  const done = () => ({ near, shake, moving: near.includes(1), restless: shake.some((v) => v > 4) });
  const lasting = old && old.near && t - old.at < 3500 ? old.near : null; // двигалось и на прошлом снимке
  if (!memory) { for (let i = 0; i < near.length; i++) shake[i] = near[i] * KICK; return done(); }
  const maps = new Map();
  for (let i = 0; i < near.length; i++) {
    const z = zone[i];
    if (z === BLOCKED) continue;
    let m = maps.get(z);
    if (!m) {
      const key = z >= 0 ? windows[z].hwnd : 0;
      const spot = place(windows[z]);
      m = memory.get(key);
      if (!m || m.spot !== spot || m.data.length !== near.length) m = { spot, at: t, data: new Float32Array(near.length) };
      const keep = 0.5 ** ((t - m.at) / FORGET);
      if (keep < 1) for (let k = 0; k < m.data.length; k++) m.data[k] *= keep;
      m.at = t;
      memory.delete(key);
      memory.set(key, m);
      maps.set(z, m);
    }
    if (near[i]) m.data[i] = lasting && lasting[i] ? Math.min(100, m.data[i] + KICK) : Math.max(m.data[i], Math.min(40, m.data[i] + ONCE));
    shake[i] = m.data[i];
  }
  while (memory.size > 60) memory.delete(memory.keys().next().value);
  return done();
}

/** Спокойно ли в прямоугольнике клеток: сейчас ничего не движется и в последние минуты двигалось редко. */
function steadyBox(g, c0, r0, c1, r1) {
  const n = (c1 - c0) * (r1 - r0);
  return n > 0 && sum(g.iNear, g.cols, c0, r0, c1, r1) <= 0.1 * n && sum(g.iShake, g.cols, c0, r0, c1, r1) < 50 * n;
}

/** Спокойно ли и вокруг места s, на ширину персонажа в каждую сторону: просвет посреди списка не подойдёт. */
function steadyWide(g, s) {
  const c0 = Math.max(0, s.c - s.cw);
  const c1 = Math.min(g.cols, s.c + 2 * s.cw);
  const r0 = Math.max(0, s.r + 1 - s.ch - (s.ch >> 1));
  const r1 = Math.min(g.rows, s.r + 1 + (s.ch >> 1));
  const n = (c1 - c0) * (r1 - r0);
  return sum(g.iNear, g.cols, c0, r0, c1, r1) <= 0.04 * n && sum(g.iShake, g.cols, c0, r0, c1, r1) < 25 * n;
}

/** Движется ли содержимое под персонажем: now доля того, что движется сейчас, past как часто двигалось, 0..1. */
function stir(g, x, y, w, h) {
  const c0 = Math.max(0, Math.floor((x - w / 2 - g.origin.x) / g.px + 0.3));
  const c1 = Math.min(g.cols, Math.ceil((x + w / 2 - g.origin.x) / g.px - 0.3));
  const r0 = Math.max(0, Math.floor((y - h - g.origin.y) / g.px + 0.3));
  const r1 = Math.min(g.rows, Math.floor((y - g.origin.y + 1) / g.px));
  const n = (c1 - c0) * (r1 - r0);
  if (c1 <= c0 || r1 <= r0) return { now: 0, past: 0 };
  return { now: sum(g.iNear, g.cols, c0, r0, c1, r1) / n, past: sum(g.iShake, g.cols, c0, r0, c1, r1) / (100 * n) };
}

const COOL = 30000; // за столько мс память о занятости слабеет вдвое

/**
 * Где недавно что-то было: 100 занято сейчас, 0 давно пусто. Если в окне бежит текст, пустое место там ненадолго,
 * и персонажу лучше сесть туда, где спокойно. Память живёт, только пока в клетке то же самое окно.
 */
function heatOf(g, before, age) {
  const { cols, rows, zone, busy, windows } = g;
  const heat = new Uint8Array(cols * rows);
  const old = before && before.heat && before.cols === cols && before.rows === rows ? before : null;
  const keep = 0.5 ** (Math.max(0, age) / COOL);
  const id = (list, z) => (z >= 0 ? list[z].hwnd : z);
  for (let i = 0; i < heat.length; i++) {
    if (busy[i]) heat[i] = 100;
    else if (old && old.heat[i] && id(windows, zone[i]) === id(old.windows, old.zone[i])) heat[i] = old.heat[i] * keep;
  }
  return heat;
}

/** Насколько беспокойно под местом s: 0 давно пусто, 1 только что было занято. */
const heatAt = (g, s) => sum(g.iHeat, g.cols, s.c, s.r - s.ch + 1, s.c + s.cw, s.r + 1) / (100 * s.cw * s.ch);

/** Свободен ли прямоугольник клеток и лежит ли он целиком в одном окне. slack: доля занятых клеток, которую прощаем. */
function clear(g, c0, r0, c1, r1, slack = 0) {
  if (c0 < 0 || r0 < 0 || c1 > g.cols || r1 > g.rows) return false;
  if (sum(g.iBusy, g.cols, c0, r0, c1, r1) > slack * (c1 - c0) * (r1 - r0)) return false;
  if (sum(g.iRight, g.cols, c0, r0, c1 - 1, r1) > 0) return false;
  if (sum(g.iDown, g.cols, c0, r0, c1, r1 - 1) > 0) return false;
  return true;
}

function boxCells(g, w, h) {
  return { cw: Math.max(1, Math.ceil(w / g.px)), ch: Math.max(1, Math.ceil(h / g.px)) };
}

/** Точная высота «пола» под клетками: край окна, панель задач или первая строка содержимого. */
function floorY(g, c0, c1, r) {
  const mid = (c0 + c1) >> 1;
  const z = g.zone[r * g.cols + mid];
  const cellBottom = g.origin.y + (r + 1) * g.px;
  if (r + 1 >= g.rows) return { y: Math.min(cellBottom, g.work.bottom), edge: true };
  const below = g.zone[(r + 1) * g.cols + mid];
  if (below !== z) {
    let y = g.work.bottom;
    if (z >= 0) y = Math.min(y, g.windows[z].bottom);
    if (below >= 0 && g.windows[below].top > cellBottom - 2 * g.px) y = Math.min(y, g.windows[below].top);
    return { y, edge: true };
  }
  // Содержимое окна: спускаемся построчно, пока под ногами пусто.
  const x0 = c0 * CELL;
  const x1 = Math.min(c1 * CELL, g.sw);
  let row = (r + 1) * CELL;
  const end = Math.min(row + CELL, g.sh);
  let prevLo = 255;
  let prevHi = 0;
  for (let y = row - 1; y < end; y++) {
    let lo = 255;
    let hi = 0;
    for (let x = x0; x < x1; x++) {
      const v = g.lum[y * g.sw + x];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    // Сравниваем и со строкой выше: ровная серая полоса под белым полем это тоже пол.
    if (y >= row && Math.max(hi, prevHi) - Math.min(lo, prevLo) > 9) { row = y; break; }
    prevLo = lo;
    prevHi = hi;
    if (y === end - 1) row = end;
  }
  return { y: g.origin.y + row * g.shrink, edge: false };
}

/** Все места, где персонаж размера w x h может стоять. */
function findSpots(g, w, h) {
  const { cw, ch } = boxCells(g, w, h);
  const spots = [];
  for (let r = ch - 1; r < g.rows; r++) {
    for (let c = 0; c + cw <= g.cols; c++) {
      if (!clear(g, c, r - ch + 1, c + cw, r + 1)) continue;
      if (clear(g, c, r - ch + 2, c + cw, r + 2)) continue; // ниже тоже пусто, значит это не пол
      const f = floorY(g, c, c + cw, r);
      spots.push({
        x: g.origin.x + (c + cw / 2) * g.px,
        y: f.y,
        edge: f.edge,
        zone: g.zone[r * g.cols + c + (cw >> 1)],
        c, r, cw, ch,
      });
    }
  }
  return spots;
}

function overlaps(x, y, w, h, o, pad = 0) {
  return Math.abs(x - o.x) < (w + o.w) / 2 + pad && y - h < o.y + pad && y > o.y - o.h - pad;
}

/**
 * Насколько место «то же самое», что и недавние: 1 ровно там, где сидел только что, 0 далеко от всех.
 * avoid: недавние места, последнее первым. Чем давнее сидел, тем меньше это мешает.
 */
function stale(x, y, avoid, reach) {
  let worst = 0;
  avoid.forEach((a, i) => { worst = Math.max(worst, 0.78 ** i * (1 - Math.hypot(x - a.x, y - a.y) / reach)); });
  return worst;
}

/** Насколько точка посередине прямоугольника: 0 у боковых краёв, 1 в самом центре, 0.5 посередине нижнего края. */
function middle(x, y, box) {
  const u = Math.min(1, Math.abs(2 * x - box.left - box.right) / (box.right - box.left));
  const v = Math.min(1, Math.abs(2 * y - box.top - box.bottom) / (box.bottom - box.top));
  return (1 - u) * (1 - v / 2);
}

/** Насколько на виду персонаж, стоящий в (x, y): в середине экрана и окна взгляд бывает чаще всего, там он мешает. */
function centre(g, x, y, h) {
  const c = Math.max(0, Math.min(g.cols - 1, Math.floor((x - g.origin.x) / g.px)));
  const r = Math.max(0, Math.min(g.rows - 1, Math.floor((y - h / 2 - g.origin.y) / g.px)));
  const z = g.zone[r * g.cols + c];
  const whole = middle(x, y - h / 2, g.work);
  return z >= 0 ? (whole + middle(x, y - h / 2, g.windows[z])) / 2 : whole;
}

function scoreSpot(g, s, ctx, rnd) {
  let score = rnd() * 14 - 70 * heatAt(g, s) - 35 * stale(s.x, s.y, ctx.avoid, ctx.reach);
  if (ctx.close) return score - 300 * (Math.hypot(s.x - ctx.close.x, s.y - ctx.close.y) / (Math.hypot(g.cols, g.rows) * g.px));
  score -= 90 * centre(g, s.x, s.y, s.ch * g.px);
  if (s.edge) score += 16;
  const pad = Math.max(2, s.cw >> 1);
  const c0 = Math.max(0, s.c - pad);
  const c1 = Math.min(g.cols, s.c + s.cw + pad);
  const r0 = Math.max(0, s.r - s.ch + 1 - pad);
  const area = (c1 - c0) * (s.r + 1 - r0);
  score += 18 * (1 - sum(g.iBusy, g.cols, c0, r0, c1, s.r + 1) / area);
  const diag = Math.hypot(g.cols, g.rows) * g.px;
  if (ctx.from) score -= 26 * (Math.hypot(s.x - ctx.from.x, s.y - ctx.from.y) / diag);
  if (ctx.cursor && Math.hypot(s.x - ctx.cursor.x, s.y - s.ch * g.px / 2 - ctx.cursor.y) < 260) score -= 45;
  if (s.y < g.work.top + (g.work.bottom - g.work.top) * 0.3) score -= 8;
  if (ctx.prefer) score -= 60 * (Math.hypot(s.x - ctx.prefer.x, s.y - ctx.prefer.y) / diag);
  if (ctx.friend) {
    const d = Math.hypot(s.x - ctx.friend.x, s.y - ctx.friend.y);
    if (d < 420) score += 14; // вместе уютнее
  }
  return score;
}

/**
 * Лучшее место. sizes: варианты роста от большего к меньшему, ratio: ширина / рост.
 * Всегда что-то возвращает: если пусто нигде нет, берёт наименее занятый участок у нижнего края.
 * avoid: где сидел недавно. Если есть куда, сядет в другое место, пусть даже став чуть меньше.
 * close: главное, чтобы поближе к этой точке. banned: сюда нельзя, круги { x, y, r }.
 * steady: только там, где содержимое не движется; 'wide': чтобы и вокруг было спокойно.
 * only: искать только внутри этого окна. Тогда, если места нет, вернёт null. prefer: к какой точке тянуться.
 */
function chooseSpot(g, { sizes, ratio, taken = [], from, cursor, friend, prefer, only = 0, avoid = [], banned = [], close = null, steady = false, rnd = Math.random }) {
  const reach = sizes[0] * 3.5;
  let backup = null; // место есть, но беспокойное, приевшееся или посередине: вдруг поменьше ростом найдётся получше
  let backupRank = -Infinity;
  for (const h of sizes) {
    const w = h * ratio;
    let best = null;
    let bestScore = -Infinity;
    for (const s of findSpots(g, w, h)) {
      if (only && hwndOf(g, s.zone) !== only) continue;
      if (taken.some((t) => overlaps(s.x, s.y, w, h, t, 6))) continue;
      if (banned.some((b) => Math.hypot(s.x - b.x, s.y - b.y) < b.r)) continue;
      if (steady && !steadyBox(g, s.c, s.r - s.ch + 1, s.c + s.cw, s.r + 1)) continue;
      if (steady === 'wide' && !steadyWide(g, s)) continue;
      const score = scoreSpot(g, s, { from, cursor, friend, prefer, avoid, reach, close }, rnd);
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (!best) continue;
    const spot = { x: best.x, y: best.y, size: h, edge: best.edge, hwnd: hwndOf(g, best.zone), crowded: false, score: bestScore };
    if (!close && heatAt(g, best) < 0.35 && stale(best.x, best.y, avoid, reach) < 0.35 && centre(g, best.x, best.y, h) < 0.35) return spot;
    const rank = bestScore + 60 * (h / sizes[0]);
    if (rank > backupRank) { backupRank = rank; backup = spot; }
  }
  if (backup) return backup;
  if (only) return null;
  const h = sizes[sizes.length - 1];
  const w = h * ratio;
  const { cw, ch } = boxCells(g, w, h);
  let bestC = -1;
  let bestSum = Infinity;
  const bottom = Math.max(ch, Math.min(g.rows, Math.floor((g.work.bottom - g.origin.y) / g.px)));
  for (let c = g.cols - cw; c >= 0; c--) {
    const x = g.origin.x + (c + cw / 2) * g.px;
    if (x - w / 2 < g.work.left || x + w / 2 > g.work.right) continue;
    if (taken.some((t) => overlaps(x, g.work.bottom, w, h, t, 6))) continue;
    const b = sum(g.iBusy, g.cols, c, bottom - ch, c + cw, bottom);
    if (b < bestSum) { bestSum = b; bestC = c; }
  }
  const x = bestC < 0 ? g.work.right - w : g.origin.x + (bestC + cw / 2) * g.px;
  return { x, y: g.work.bottom, size: h, edge: true, hwnd: 0, crowded: true, score: 0 };
}

function hwndOf(g, zone) {
  return zone >= 0 ? g.windows[zone].hwnd : 0;
}

/** Осталось ли место под персонажем свободным. Чуть-чуть занятости прощаем, чтобы он не дёргался. */
function stillFree(g, x, y, w, h) {
  const { cw, ch } = boxCells(g, w * 0.8, h * 0.9);
  const c = Math.round((x - g.origin.x) / g.px - cw / 2);
  const r1 = Math.min(g.rows, Math.floor((y - g.origin.y + 1) / g.px)); // клетку, где начинается пол, не считаем
  const c0 = Math.max(0, Math.min(g.cols - cw, c));
  if (r1 - ch < 0) return false;
  return sum(g.iBusy, g.cols, c0, r1 - ch, c0 + cw, r1) <= 0.1 * cw * ch;
}

/** Отрезок [min, max], по которому можно гулять влево и вправо, не наступая на содержимое. */
function walkRange(g, x, y, w, h) {
  const { cw, ch } = boxCells(g, w, h);
  const r1 = Math.min(g.rows, Math.floor((y - g.origin.y + 1) / g.px));
  const start = Math.max(0, Math.min(g.cols - cw, Math.round((x - g.origin.x) / g.px - cw / 2)));
  if (r1 - ch < 0 || !clear(g, start, r1 - ch, start + cw, r1, 0.04)) return { min: x, max: x };
  const zoneAt = (c) => g.zone[(r1 - 1) * g.cols + c + (cw >> 1)];
  const z = zoneAt(start);
  let a = start;
  let b = start;
  while (a - 1 >= 0 && zoneAt(a - 1) === z && clear(g, a - 1, r1 - ch, a - 1 + cw, r1)) a--;
  while (b + 1 + cw <= g.cols && zoneAt(b + 1) === z && clear(g, b + 1, r1 - ch, b + 1 + cw, r1)) b++;
  return {
    min: Math.min(x, g.origin.x + (a + cw / 2) * g.px),
    max: Math.max(x, g.origin.x + (b + cw / 2) * g.px),
  };
}

/**
 * Пол прямо под точкой (x, y): спускаемся, пока свободно, и сквозь содержимое не проваливаемся.
 * null, если персонаж уже стоит на чём-то занятом.
 */
function floorBelow(g, x, y, w, h) {
  const { cw, ch } = boxCells(g, w, h);
  const c = Math.max(0, Math.min(g.cols - cw, Math.round((x - g.origin.x) / g.px - cw / 2)));
  let r = Math.max(ch, Math.floor((y - g.origin.y) / g.px));
  if (r > g.rows || !clear(g, c, r - ch, c + cw, r)) return null;
  while (r + 1 <= g.rows && clear(g, c, r + 1 - ch, c + cw, r + 1)) r++;
  const f = floorY(g, c, c + cw, r - 1);
  return { x: Math.max(g.work.left + w / 2, Math.min(g.work.right - w / 2, x)), y: f.y, hwnd: hwndOf(g, g.zone[(r - 1) * g.cols + c + (cw >> 1)]) };
}

/** Куда упадёт, если отпустить над точкой (x, y): пролетает мимо занятого до первого свободного места и встаёт там на пол. */
function landing(g, x, y, w, h) {
  const { cw, ch } = boxCells(g, w, h);
  const c = Math.max(0, Math.min(g.cols - cw, Math.round((x - g.origin.x) / g.px - cw / 2)));
  for (let r = Math.max(ch, Math.floor((y - g.origin.y) / g.px)); r <= g.rows; r++) {
    if (clear(g, c, r - ch, c + cw, r)) return floorBelow(g, x, g.origin.y + r * g.px, w, h);
  }
  return null;
}

/** Какую долю персонажа занимает то, что под ним: 0 чистое место, 1 сплошной текст. */
function cover(g, x, y, w, h) {
  const c0 = Math.max(0, Math.floor((x - w / 2 - g.origin.x) / g.px + 0.3));
  const c1 = Math.min(g.cols, Math.ceil((x + w / 2 - g.origin.x) / g.px - 0.3));
  const r0 = Math.max(0, Math.floor((y - h - g.origin.y) / g.px + 0.3));
  const r1 = Math.min(g.rows, Math.floor((y - g.origin.y + 1) / g.px));
  return c1 <= c0 || r1 <= r0 ? 0 : sum(g.iBusy, g.cols, c0, r0, c1, r1) / ((c1 - c0) * (r1 - r0));
}

function hwndAt(g, x, y) {
  const c = Math.floor((x - g.origin.x) / g.px);
  const r = Math.floor((y - g.origin.y) / g.px);
  return c < 0 || r < 0 || c >= g.cols || r >= g.rows ? 0 : hwndOf(g, g.zone[r * g.cols + c]);
}

/** Окно, на верхнем крае которого стоит персонаж. 0, если под ногами не крышка окна. */
function roofUnder(g, x, y) {
  const w = g.windows.find((b) => x > b.left && x < b.right && y >= b.top - 4 && y < b.bottom);
  return w && Math.abs(w.top - y) <= 4 ? w.hwnd : 0;
}

module.exports = { CELL, DESKTOP, BLOCKED, integral, sum, buildGrid, findSpots, chooseSpot, stillFree, walkRange, floorBelow, landing, cover, centre, stir, hwndAt, roofUnder, overlaps };
