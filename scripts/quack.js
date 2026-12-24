'use strict';
// Делает звук «кря-кря» в assets/quack.wav: жужжащий голос с хрипотцой, пропущенный через «клюв» (три резонанса).
const fs = require('node:fs');
const path = require('node:path');

const RATE = 44100;
let seed = 7;
const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; }; // каждый раз один и тот же файл
const mix = (a, b, t) => a + (b - a) * t;
const curve = (points, t) => { let i = 1; while (i < points.length - 1 && t > points[i][0]) i++; const [a, x] = points[i - 1]; const [b, y] = points[i]; return mix(x, y, Math.min(1, Math.max(0, (t - a) / (b - a)))); };

/** Резонанс, у которого можно менять частоту на ходу. */
function resonator() {
  let a = 0; let b = 0;
  return (x, freq, width) => {
    const r = Math.exp((-Math.PI * width) / RATE);
    const y = (1 - r) * x + 2 * r * Math.cos((2 * Math.PI * freq) / RATE) * a - r * r * b;
    b = a; a = y;
    return y;
  };
}

function quack(sec, tone, loud) {
  const n = Math.round(sec * RATE);
  const out = new Float64Array(n);
  const beak = [resonator(), resonator(), resonator()];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const pitch = tone * curve([[0, 0.8], [0.22, 1.12], [0.55, 1], [1, 0.68]], t);
    phase += pitch / RATE;
    let voice = 0;
    for (let k = 1; k * pitch < 9000; k++) voice += Math.sin(2 * Math.PI * k * phase) / k ** 0.55;
    voice *= 1 + 0.45 * Math.sin(Math.PI * phase) + 0.12 * noise(); // хрипотца: каждый второй толчок слабее
    const click = i < 0.009 * RATE ? noise() * 5 : 0; // «к»
    const x = voice + click + noise() * 0.25;
    const y = beak[0](x, curve([[0, 650], [0.3, 1050], [1, 720]], t), 200) * 0.8
      + beak[1](x, curve([[0, 1500], [0.3, 2050], [1, 1450]], t), 260) * 2.6
      + beak[2](x, 3300, 480) * 2.2;
    out[i] = Math.tanh(y * 0.45) * loud * curve([[0, 0], [0.05, 1], [0.5, 0.85], [0.8, 0.4], [1, 0]], t);
  }
  return out;
}

const parts = [[0, quack(0.21, 330, 1)], [0.27, quack(0.25, 300, 0.85)]];
const all = new Float64Array(Math.round(0.56 * RATE));
for (const [at, sound] of parts) sound.forEach((v, i) => { all[Math.round(at * RATE) + i] += v; });
const top = all.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const wav = Buffer.alloc(44 + all.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + all.length * 2, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(all.length * 2, 40);
all.forEach((v, i) => wav.writeInt16LE(Math.round((v / top) * 0.4 * 32767), 44 + i * 2)); // негромко: звук должен быть небольшим
fs.writeFileSync(path.join(__dirname, '../assets/quack.wav'), wav);
