'use strict';
// Двое на одном экране иногда подходят друг к другу, здороваются, танцуют и сидят рядом.
const space = require('./space');

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const SCENES = [
  { act: 'wave', sec: 2.6, say: 'привет!' },
  { act: 'happy', sec: 3, say: '♥' },
  { act: 'dance', sec: 6, say: '♪' },
  { act: 'look', sec: 4 },
  { act: 'sit', sec: 12 },
];
const FREE = new Set(['idle', 'sit', 'look', 'happy', 'eat', 'dance']);

const calm = (p) => p.mode === 'rest' && FREE.has(p.act) && !p.corner && !p.crowded && !p.doubt && p.keep == null && !p.snooze && !p.leaving && p.alpha > 0.6;

/** Свободное место вплотную к host, где поместится guest. */
function beside(world, guest, host) {
  const g = host.home && !host.home.fullscreen && host.home.grid;
  if (!g) return null;
  const { size } = host;
  const w = size * guest.ratio;
  const near = Math.sign(guest.pos.x - host.pos.x) || 1;
  for (const side of [near, -near]) {
    const x = host.pos.x + side * ((host.width + w) / 2 + 8);
    if (space.stillFree(g, x, host.pos.y, w, size)) return { x, y: host.pos.y, size, crowded: false, hwnd: space.hwndAt(g, x, host.pos.y - size / 2), side };
  }
  return null;
}

class Duo {
  constructor() { this.at = Date.now() + 20000; }

  tick(world) {
    const { now } = world;
    if (world.pets.length < 2 || now < this.at) return;
    this.at = now + 12000; // если сейчас не получится, попробуем чуть позже
    const [host, guest] = Math.random() < 0.5 ? world.pets : [...world.pets].reverse();
    if (!calm(host) || !calm(guest)) return;
    const spot = beside(world, guest, host);
    if (!spot) return;
    this.at = now + rand(70, 190) * 1000;
    host.rest(now, 'idle', 9); // подождёт гостя
    guest.go(world, spot, () => {
      guest.settle(spot, world);
      const gap = Math.abs(host.pos.x - guest.pos.x) - (host.width + guest.width) / 2;
      if (host.mode !== 'rest' || gap > host.size || Math.abs(host.pos.y - guest.pos.y) > 6) return;
      host.dir = spot.side;
      guest.dir = -spot.side;
      const scene = pick(SCENES);
      for (const p of [host, guest]) {
        p.rest(world.now, scene.act, scene.sec);
        p.after = scene.act === 'sit' ? null : 'sit';
        p.moveAfter = Math.max(p.moveAfter, world.now + 45000);
      }
      if (scene.say) { guest.say(scene.say); setTimeout(() => host.say(scene.say), 700); }
    });
  }
}

module.exports = { Duo, beside, calm };
