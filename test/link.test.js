'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const crypto = require('node:crypto');
const { Aedes } = require('aedes');
const { Link, cleanProfile } = require('../src/main/link');
const { createCode } = require('../src/main/secret');

const wait = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
async function broker() {
  const a = await Aedes.createBroker({ connectTimeout: 1500 });
  const socks = new Set();
  const server = net.createServer((s) => { socks.add(s); s.on('close', () => socks.delete(s)); a.handle(s); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `mqtt://127.0.0.1:${server.address().port}`, close: () => { for (const s of socks) s.destroy(); server.close(); a.close(); } };
}
function user(brokers, files = {}) {
  const l = new Link({ brokers, readFile: (h) => files[h] || null, beatMs: 120, lostMs: 450 });
  l.log = []; l.friend = null; l.events = [];
  l.on('friend', (f) => { l.friend = f; l.log.push(f ? f.name : null); });
  l.on('event', (e) => l.events.push(e));
  return l;
}
const me = (name, extra) => ({ name, model: 'Cat', ...extra });

test('видят друг друга, уход заметен, махание приходит один раз', async () => {
  const [x, y] = [await broker(), await broker()];
  const urls = [x.url, y.url]; const code = createCode();
  const a = user(urls); const b = user(urls);
  a.start(code, me('Аня')); assert.equal(a.friend, null);
  b.start(code, me('Боря'));
  assert.ok(await wait(() => a.friend && b.friend));
  assert.equal(a.friend.name, 'Боря'); assert.equal(b.friend.name, 'Аня');
  a.sendEvent('wave'); assert.ok(await wait(() => b.events.length)); await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(b.events, ['wave']);
  b.setMe(me('Боря', { model: 'Fox' })); assert.ok(await wait(() => a.friend.model === 'Fox'));
  await b.stopAndFlush(); assert.ok(await wait(() => a.friend === null));
  a.stop(); x.close(); y.close();
});

test('внезапное выключение компьютера: друг исчезает', async () => {
  const x = await broker(); const code = createCode();
  const a = user([x.url]); const b = user([x.url]);
  a.start(code, me('Аня')); b.start(code, me('Боря'));
  assert.ok(await wait(() => a.friend));
  clearInterval(b.timer); for (const c of b.clients) { c.options.reconnectPeriod = 0; c.stream.destroy(); }
  assert.ok(await wait(() => a.friend === null, 3000));
  a.stop(); b.stop(); x.close();
});

test('один посредник упал: друг остаётся на экране', async () => {
  const [x, y] = [await broker(), await broker()]; const code = createCode();
  const a = user([x.url, y.url]); const b = user([x.url, y.url]);
  a.start(code, me('Аня')); b.start(code, me('Боря'));
  assert.ok(await wait(() => a.friend && a.peer.seen.size === 2));
  x.close(); await new Promise((r) => setTimeout(r, 900));
  assert.ok(a.friend && b.friend); assert.ok(!a.log.includes(null));
  a.stop(); b.stop(); y.close();
});

test('с другим кодом никого не видно', async () => {
  const x = await broker();
  const a = user([x.url]); const b = user([x.url]);
  a.start(createCode(), me('Аня')); b.start(createCode(), me('Боря'));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(a.friend, null); assert.equal(b.friend, null);
  a.stop(); b.stop(); x.close();
});

test('своя модель доезжает целой', async () => {
  const x = await broker(); const code = createCode();
  const data = crypto.randomBytes(1_300_000); const hash = crypto.createHash('sha256').update(data).digest('hex');
  const a = user([x.url]); const b = user([x.url], { [hash]: data });
  let got = null; a.on('file', (h, d) => { got = d; assert.equal(h, hash); });
  a.start(code, me('Аня')); b.start(code, me('Боря', { custom: { hash, type: 'glb', size: data.length } }));
  assert.ok(await wait(() => a.friend && a.friend.custom));
  a.requestFile(hash, data.length);
  assert.ok(await wait(() => got)); assert.ok(got.equals(data));
  a.stop(); b.stop(); x.close();
});

test('странные данные из сети обрезаются', () => {
  assert.deepEqual(cleanProfile({ name: 'x'.repeat(99), model: '../../secret', custom: { hash: '../a', type: 'exe' } }), { name: 'x'.repeat(24), model: '../../secret' });
});

test('пометка «кря» доходит до друга вместе с маханием и приходит один раз', async () => {
  const [x, y] = [await broker(), await broker()]; const code = createCode();
  const a = user([x.url, y.url]); const b = user([x.url, y.url]); const got = [];
  b.on('event', (name, text) => got.push([name, text]));
  a.start(code, me('Аня')); b.start(code, me('Боря'));
  assert.ok(await wait(() => a.friend && b.friend));
  a.sendEvent('wave', 'кря'); assert.ok(await wait(() => got.length)); await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(got, [['wave', 'кря']]);
  a.stop(); b.stop(); x.close(); y.close();
});
