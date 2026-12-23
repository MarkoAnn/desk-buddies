'use strict';
// Твёрдые блоки на экране: абзацы, картинки, видео, кнопки, значки, отдельные строки. О них ударяется брошенный персонаж.
// Что именно нарисовано, программа не знает: видит только, где пусто, а где что-то есть, и собирает соседнее в целые блоки.
// Чистая логика без Windows.
const { integral, sum } = require('./space');

const FINE = 2; // точек уменьшенного снимка на клетку: край блока нужен точнее, чем свободное место
const JOIN = 1; // клеток: строки и слова ближе этого срастаются в один блок
const THIN = 3; // клеток: всё, что тоньше, к большим блокам не относим, а разбираем отдельно как мелочь
const SMALL = 48 * 48; // площадь в точках экрана: с такой начинаются большие блоки
const CRUMB = 3; // клеток: пылинки мельче этого пропускаем
const ALLEY = 96; // точек: пустой промежуток не короче этого сверху вниз разделяет соседние блоки, даже если он узкий
const STREET = 200; // то же самое слева направо; он должен быть и повыше, чем промежуток между строками
const HOLE = 16000; // площадь в точках: дырки внутри блока (светлое пятно на картинке) меньше этой заделываем
const TINT = 40; // однотонное пятно, которое настолько темнее или светлее фона окна, тоже блок: кнопка, тёмная сцена в видео

/** Расширяет (grow) или сужает занятое на n клеток во все стороны. */
function spread(src, cols, rows, n, grow) {
  const int = integral(src, cols, rows);
  const out = new Uint8Array(src.length);
  for (let r = 0; r < rows; r++) {
    const r0 = Math.max(0, r - n);
    const r1 = Math.min(rows, r + n + 1);
    for (let c = 0; c < cols; c++) {
      const c0 = Math.max(0, c - n);
      const c1 = Math.min(cols, c + n + 1);
      const s = sum(int, cols, c0, r0, c1, r1);
      out[r * cols + c] = grow ? (s > 0 ? 1 : 0) : (s === (c1 - c0) * (r1 - r0) ? 1 : 0);
    }
  }
  return out;
}

/** Оставляет только то, что шире и выше THIN клеток: квадратик THIN x THIN должен помещаться целиком. */
function open(src, cols, rows) {
  const int = integral(src, cols, rows);
  const out = new Uint8Array(src.length);
  for (let r = 0; r + THIN <= rows; r++) {
    for (let c = 0; c + THIN <= cols; c++) {
      if (sum(int, cols, c, r, c + THIN, r + THIN) < THIN * THIN) continue;
      for (let y = r; y < r + THIN; y++) for (let x = c; x < c + THIN; x++) out[y * cols + x] = 1;
    }
  }
  return out;
}

/** Длинные ровные промежутки: между видео и списком рядом, между шапкой и страницей. blank: клетки, где совсем пусто. */
function gutters(blank, cols, rows, px) {
  const out = new Uint8Array(blank.length);
  const long = Math.ceil(ALLEY / px);
  const wide = Math.ceil(STREET / px);
  for (let c = 0; c < cols; c++) {
    for (let r = 0, from = 0; r <= rows; r++) {
      if (r < rows && blank[r * cols + c]) continue;
      if (r - from >= long) for (let y = from; y < r; y++) out[y * cols + c] = 1;
      from = r + 1;
    }
  }
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0, from = 0; c <= cols; c++) {
      if (c < cols && blank[r * cols + c] && blank[(r + 1) * cols + c]) continue;
      if (c - from >= wide) { out.fill(1, r * cols + from, r * cols + c); out.fill(1, (r + 1) * cols + from, (r + 1) * cols + c); }
      from = c + 1;
    }
  }
  return out;
}

/**
 * Просветы у края картинок и видео, даже шириной в одну точку снимка: под видео перед названием, между картинками в списке.
 * Картинка: сплошь занятое место рядом с просветом. У текста между строками тоже просветы, но сплошным он не бывает.
 * ground: точки снимка, где виден фон окна. Возвращает клетки, через которые проходит просвет.
 */
function seams(ground, sw, sh, shrink, cols, rows) {
  const int = integral(ground, sw, sh);
  const out = new Uint8Array(cols * rows);
  const wide = Math.ceil(STREET / shrink);
  const long = Math.ceil(ALLEY / shrink);
  const full = (x0, y0, x1, y1) => x0 >= 0 && y0 >= 0 && x1 <= sw && y1 <= sh && sum(int, sw, x0, y0, x1, y1) <= 0.05 * (x1 - x0) * (y1 - y0);
  const cut = (x, y) => { const c = (x / FINE) | 0; const r = (y / FINE) | 0; if (c < cols && r < rows) out[r * cols + c] = 1; };
  // Если хоть часть просвета идёт вдоль картинки, режем по всей его длине: рядом может быть светлая надпись на кадре.
  // Соседняя с просветом строка снимка бывает смешанной, поэтому смотрим через одну.
  for (let y = 0; y < sh; y++) {
    for (let x = 0, from = 0; x <= sw; x++) {
      if (x < sw && ground[y * sw + x]) continue;
      for (let i = from; i + wide <= x; i += wide >> 2) {
        if (!full(i, y - 1 - long, i + wide, y - 1) && !full(i, y + 2, i + wide, y + 2 + long)) continue;
        for (let k = from; k < x; k++) cut(k, y);
        break;
      }
      from = x + 1;
    }
  }
  for (let x = 0; x < sw; x++) {
    for (let y = 0, from = 0; y <= sh; y++) {
      if (y < sh && ground[y * sw + x]) continue;
      for (let i = from; i + long <= y; i += long >> 2) {
        if (!full(x - 1 - long, i, x - 1, i + long) && !full(x + 2, i, x + 2 + long, i + long)) continue;
        for (let k = from; k < y; k++) cut(x, k);
        break;
      }
      from = y + 1;
    }
  }
  return out;
}

/**
 * Карта твёрдых блоков по карте экрана из space.buildGrid. Считаем, только когда бросают, и один раз на снимок.
 * @returns {{cols:number, rows:number, px:number, origin:{x:number,y:number}, cells:Uint16Array, int:Int32Array}}
 * cells: номер блока в каждой клетке, 0 пусто. int: суммы, чтобы быстро проверять большие прямоугольники.
 */
function solids(g) {
  if (g.solid) return g.solid;
  const { lum, sw, sh } = g;
  const cols = Math.floor(sw / FINE);
  const rows = Math.floor(sh / FINE);
  const px = FINE * g.shrink;
  const coarse = g.px / px;
  let cells = new Uint8Array(cols * rows);
  const flat = new Int16Array(cols * rows).fill(-1); // яркость однотонных клеток
  const plain = new Int16Array(cols * rows).fill(-1); // то же самое, но без оглядки на соседние клетки
  const inked = new Uint8Array(cols * rows); // рисунок есть и вдоль, и поперёк: буквы, значки. У прямых линий и рамок только в одну сторону
  const zones = new Map(); // окно: сколько в нём однотонных клеток каждой яркости
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const z = g.zone[Math.min(g.rows - 1, Math.floor(r / coarse)) * g.cols + Math.min(g.cols - 1, Math.floor(c / coarse))];
      if (z === undefined || z < 0) continue; // обои и ярлыки на рабочем столе не твёрдые
      let lo = 255;
      let hi = 0;
      for (let y = r * FINE; y < Math.min(sh, r * FINE + FINE + 1); y++) {
        for (let x = c * FINE; x < Math.min(sw, c * FINE + FINE + 1); x++) {
          const v = lum[y * sw + x];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const i = (r * sw + c) * FINE;
      const top = Math.max(lum[i], lum[i + 1], lum[i + sw], lum[i + sw + 1]);
      if (top - Math.min(lum[i], lum[i + 1], lum[i + sw], lum[i + sw + 1]) <= 9) plain[r * cols + c] = top;
      if (hi - lo > 9) {
        cells[r * cols + c] = 1;
        let along = 0;
        let across = 0;
        const y1 = Math.min(sh - 1, r * FINE + FINE);
        const x1 = Math.min(sw - 1, c * FINE + FINE);
        for (let y = r * FINE; y <= y1; y++) for (let x = c * FINE; x < x1; x++) along = Math.max(along, Math.abs(lum[y * sw + x] - lum[y * sw + x + 1]));
        for (let y = r * FINE; y < y1; y++) for (let x = c * FINE; x <= x1; x++) across = Math.max(across, Math.abs(lum[y * sw + x] - lum[(y + 1) * sw + x]));
        if (along > 9 && across > 9) inked[r * cols + c] = 1;
        continue;
      }
      flat[r * cols + c] = lo;
      if (!zones.has(z)) zones.set(z, new Int32Array(32));
      zones.get(z)[lo >> 3]++;
    }
  }
  // Фон окна: самая частая яркость и любая другая, которой в окне очень много (вторая половина окна другого цвета).
  const grounds = new Map();
  for (const [z, bins] of zones) {
    const all = bins.reduce((a, b) => a + b, 0);
    const most = Math.max(...bins);
    grounds.set(z, [...bins.keys()].filter((k) => bins[k] === most || bins[k] > 0.4 * all).map((k) => k * 8 + 4));
  }
  const blank = new Uint8Array(cols * rows); // здесь виден чистый фон
  for (let i = 0; i < flat.length; i++) {
    if (plain[i] < 0) continue;
    const z = g.zone[Math.min(g.rows - 1, Math.floor(((i / cols) | 0) / coarse)) * g.cols + Math.min(g.cols - 1, Math.floor((i % cols) / coarse))];
    const base = grounds.get(z);
    if (!base) continue;
    if (base.some((v) => Math.abs(v - plain[i]) <= 12)) blank[i] = 1;
    else if (flat[i] >= 0 && base.every((v) => Math.abs(v - flat[i]) > TINT)) { cells[i] = 1; inked[i] = 1; }
  }
  cells = spread(spread(cells, cols, rows, JOIN, true), cols, rows, JOIN, false);
  const ground = new Uint8Array(sw * sh); // то же самое, что blank, но по точкам снимка
  for (let y = 0; y < sh; y++) {
    const gr = Math.min(g.rows - 1, Math.floor(y / FINE / coarse)) * g.cols;
    for (let x = 0; x < sw; x++) {
      const base = grounds.get(g.zone[gr + Math.min(g.cols - 1, Math.floor(x / FINE / coarse))]);
      if (!base) continue;
      const v = lum[y * sw + x];
      for (let k = 0; k < base.length; k++) if (Math.abs(base[k] - v) <= 12) { ground[y * sw + x] = 1; break; }
    }
  }
  const cut = gutters(blank, cols, rows, px);
  const thin = seams(ground, sw, sh, g.shrink, cols, rows);
  for (let i = 0; i < cells.length; i++) if (cut[i] || thin[i]) cells[i] = 0;
  const all = cells;
  cells = open(cells, cols, rows);

  // Собираем соседние клетки в большие блоки.
  const seen = new Uint8Array(cells.length);
  const queue = new Int32Array(cells.length);
  const out = new Uint16Array(cells.length);
  let id = 0;
  const area = [0]; // сколько клеток в каждом блоке
  const least = SMALL / (px * px);
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i] || seen[i]) continue;
    let head = 0;
    let tail = 0;
    let [l, t, r, b] = [cols, rows, 0, 0];
    seen[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const j = queue[head++];
      const x = j % cols;
      const y = (j / cols) | 0;
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      if (y > b) b = y;
      if (x > 0 && cells[j - 1] && !seen[j - 1]) { seen[j - 1] = 1; queue[tail++] = j - 1; }
      if (x + 1 < cols && cells[j + 1] && !seen[j + 1]) { seen[j + 1] = 1; queue[tail++] = j + 1; }
      if (y > 0 && cells[j - cols] && !seen[j - cols]) { seen[j - cols] = 1; queue[tail++] = j - cols; }
      if (y + 1 < rows && cells[j + cols] && !seen[j + cols]) { seen[j + cols] = 1; queue[tail++] = j + cols; }
    }
    const w = r - l + 1;
    const h = b - t + 1;
    if (w * h < least) continue;
    id = Math.min(65535, id + 1);
    area[id] = tail;
    for (let k = 0; k < tail; k++) out[queue[k]] = id;
    if (tail < 0.6 * w * h) continue;
    // Плотный блок выравниваем: пустота, которую он окружает хотя бы с трёх сторон, тоже его часть.
    // Так видео остаётся целым, даже если светлый кусок кадра сливается со страницей.
    const rows0 = new Int32Array(h).fill(cols);
    const rows1 = new Int32Array(h).fill(-1);
    const cols0 = new Int32Array(w).fill(rows);
    const cols1 = new Int32Array(w).fill(-1);
    for (let k = 0; k < tail; k++) {
      const x = queue[k] % cols;
      const y = (queue[k] / cols) | 0;
      if (x < rows0[y - t]) rows0[y - t] = x;
      if (x > rows1[y - t]) rows1[y - t] = x;
      if (y < cols0[x - l]) cols0[x - l] = y;
      if (y > cols1[x - l]) cols1[x - l] = y;
    }
    for (let y = t; y <= b; y++) {
      for (let x = l; x <= r; x++) {
        if (cells[y * cols + x]) continue;
        if ((x > rows0[y - t]) + (x < rows1[y - t]) + (y > cols0[x - l]) + (y < cols1[x - l]) >= 3) out[y * cols + x] = id;
      }
    }
  }
  // Теперь мелочь: кнопки, значки, отдельные строки и слова. Прямые линии и рамки не в счёт.
  seen.fill(0);
  for (let i = 0; i < all.length; i++) {
    if (!all[i] || out[i] || seen[i]) continue;
    let head = 0;
    let tail = 0;
    let ink = 0;
    let owner = 0; // большой блок, к которому это примыкает
    seen[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const j = queue[head++];
      const x = j % cols;
      ink += inked[j];
      for (const n of [x > 0 ? j - 1 : -1, x + 1 < cols ? j + 1 : -1, j - cols, j + cols < all.length ? j + cols : -1]) {
        if (n < 0) continue;
        if (out[n] && !seen[n]) owner = out[n]; else if (all[n] && !out[n] && !seen[n]) { seen[n] = 1; queue[tail++] = n; }
      }
    }
    if (tail < CRUMB || ink < 0.25 * tail) continue;
    if (!owner) { id = Math.min(65535, id + 1); area[id] = tail; }
    for (let k = 0; k < tail; k++) out[queue[k]] = owner || id;
  }
  // Дырка внутри одного блока (светлое пятно в видео) или просто слишком маленькая для персонажа тоже твёрдая.
  const hole = HOLE / (px * px);
  seen.fill(0);
  for (let i = 0; i < out.length; i++) {
    if (out[i] || seen[i]) continue;
    let head = 0;
    let tail = 0;
    let outside = false;
    let owner = 0; // какой блок вокруг дырки
    let alone = true; // он там один
    seen[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const j = queue[head++];
      const x = j % cols;
      const y = (j / cols) | 0;
      if (!x || !y || x === cols - 1 || y === rows - 1) outside = true;
      for (const n of [x > 0 ? j - 1 : -1, x + 1 < cols ? j + 1 : -1, j - cols, y + 1 < rows ? j + cols : -1]) {
        if (n < 0) continue;
        if (out[n]) { if (owner && owner !== out[n]) alone = false; owner = out[n]; } else if (!seen[n]) { seen[n] = 1; queue[tail++] = n; }
      }
    }
    if (!outside && (tail < hole || (alone && tail < 0.5 * area[owner]))) for (let k = 0; k < tail; k++) out[queue[k]] = owner;
  }
  // Границы каждого блока в клетках и сколько клеток он в них занимает.
  const boxes = Array.from({ length: id + 1 }, () => ({ l: cols, t: rows, r: -1, b: -1, n: 0 }));
  for (let i = 0; i < out.length; i++) {
    if (!out[i]) continue;
    const q = boxes[out[i]];
    const x = i % cols;
    const y = (i / cols) | 0;
    q.n++;
    if (x < q.l) q.l = x;
    if (x > q.r) q.r = x;
    if (y < q.t) q.t = y;
    if (y > q.b) q.b = y;
  }
  g.solid = { cols, rows, px, origin: g.origin, cells: out, boxes, int: integral(out.map((v) => (v ? 1 : 0)), cols, rows) };
  return g.solid;
}

const span = (s, left, top, right, bottom) => [
  Math.max(0, Math.floor((left - s.origin.x) / s.px)), Math.max(0, Math.floor((top - s.origin.y) / s.px)),
  Math.min(s.cols, Math.ceil((right - s.origin.x) / s.px)), Math.min(s.rows, Math.ceil((bottom - s.origin.y) / s.px)),
];

/** Есть ли блоки в прямоугольнике клеток. skip: номера блоков, которые не считаем. */
function any(s, c0, r0, c1, r1, skip) {
  if (sum(s.int, s.cols, c0, r0, c1, r1) === 0) return false;
  if (!skip || !skip.size) return true;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) { const v = s.cells[r * s.cols + c]; if (v && !skip.has(v)) return true; }
  return false;
}

/** Задевает ли прямоугольник экрана твёрдый блок. */
const touches = (s, left, top, right, bottom, skip) => any(s, ...span(s, left, top, right, bottom), skip);

/** Номера блоков, которые задевает прямоугольник. */
function under(s, left, top, right, bottom) {
  const [c0, r0, c1, r1] = span(s, left, top, right, bottom);
  const out = new Set();
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) if (s.cells[r * s.cols + c]) out.add(s.cells[r * s.cols + c]);
  return out;
}

/**
 * Большой сплошной блок (видео, картинка), внутри которого целиком лежит прямоугольник, или null.
 * least: какой ширины и высоты он должен быть, чтобы внутри было где летать.
 */
function around(s, left, top, right, bottom, leastW, leastH) {
  for (const id of under(s, left, top, right, bottom)) {
    const q = s.boxes[id];
    const box = { id, left: s.origin.x + q.l * s.px, top: s.origin.y + q.t * s.px, right: s.origin.x + (q.r + 1) * s.px, bottom: s.origin.y + (q.b + 1) * s.px };
    if (q.n < 0.75 * (q.r - q.l + 1) * (q.b - q.t + 1) || box.right - box.left < leastW || box.bottom - box.top < leastH) continue;
    if (left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom) return box;
  }
  return null;
}

/** Верх ближайшего блока под ногами: по столбцам от left до right, начиная с высоты y и ниже. null, если блоков там нет. */
function topBelow(s, left, right, y, skip) {
  const [c0, first, c1] = span(s, left, y, right, y);
  for (let r = first; r < s.rows; r++) if (any(s, c0, r, c1, r + 1, skip)) return r === first ? y : s.origin.y + r * s.px;
  return null;
}

module.exports = { solids, touches, under, around, topBelow };
