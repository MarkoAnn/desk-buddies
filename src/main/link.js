'use strict';
// Связь двух компьютеров через бесплатных посредников (публичные MQTT-серверы).
// Подключаемся сразу к двум: если один недоступен, друг всё равно виден через другой.
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const mqtt = require('mqtt');
const { deriveRoom, seal, open } = require('./secret');

const BROKERS = ['mqtts://broker.emqx.io:8883', 'mqtts://broker.hivemq.com:8883'];
const BEAT_MS = 15000;
const LOST_MS = 50000; // три пропущенных сигнала подряд: друг ушёл
const CHUNK = 48 * 1024;
const MAX_FILE = 15 * 1024 * 1024;

class Link extends EventEmitter {
  /** @param {{brokers?:string[], readFile:(hash:string)=>Buffer|null, beatMs?:number, lostMs?:number}} opts */
  constructor(opts) {
    super();
    this.brokers = opts.brokers || BROKERS;
    this.readFile = opts.readFile;
    this.beatMs = opts.beatMs || BEAT_MS;
    this.lostMs = opts.lostMs || LOST_MS;
    this.clients = [];
    this.me = null;
    this.peer = null; // { id, me, seen: Map<брокер, время> }
    this.seenIds = new Map();
    this.incoming = null;
    this.sending = new Set();
    this.online = false;
  }

  start(code, me) {
    this.stop();
    this.me = me;
    this.id = crypto.randomBytes(6).toString('hex');
    this.room = deriveRoom(code);
    const base = `desk-buddies/v1/${this.room.topic}`;
    this.base = base;
    this.clients = this.brokers.map((url, index) => {
      const client = mqtt.connect(url, {
        clientId: `s${crypto.randomBytes(8).toString('hex')}`,
        keepalive: 20,
        reconnectPeriod: 5000,
        connectTimeout: 15000,
        clean: true,
        // Посредник сам отправит это другу, если компьютер внезапно выключится.
        will: { topic: `${base}/s/${this.id}`, payload: this.pack({ t: 'bye' }), qos: 1, retain: false },
      });
      client.on('connect', () => {
        client.subscribe([`${base}/s/+`, `${base}/f/+`], { qos: 1 }, (err) => {
          if (!err) this.publish(client, 's', { t: 'hello', me: this.me });
        });
        this.reportServers();
      });
      client.on('close', () => this.reportServers());
      client.on('error', (e) => this.emit('log', `${url}: ${e.message}`));
      client.on('message', (topic, payload) => {
        try { this.receive(index, topic, payload); } catch (e) { this.emit('log', `сообщение: ${e.message}`); }
      });
      return client;
    });
    this.timer = setInterval(() => this.beat(), this.beatMs);
  }

  stop() {
    clearInterval(this.timer);
    for (const c of this.clients) {
      c.removeAllListeners('message');
      c.removeAllListeners('close');
      c.removeAllListeners('connect'); // иначе старое подключение могло бы ожить уже после смены кода
      if (c.connected) this.publish(c, 's', { t: 'bye' });
      c.end(!c.connected);
      setTimeout(() => c.end(true), 2000).unref(); // если интернет пропал прямо сейчас, не ждём ответа вечно
    }
    this.clients = [];
    this.incoming = null;
    this.seenIds.clear();
    if (this.peer) { this.peer = null; this.emit('friend', null); }
    this.reportServers();
  }

  /** Ждёт, пока «пока-пока» действительно уйдёт. Нужен при выходе из программы. */
  async stopAndFlush(ms = 1500) {
    const list = this.clients;
    this.stop();
    await Promise.race([
      Promise.all(list.map((c) => new Promise((res) => (c.connected ? c.once('close', res) : res())))),
      new Promise((res) => setTimeout(res, ms)),
    ]);
  }

  reportServers() {
    const up = this.clients.filter((c) => c.connected).length;
    this.emit('servers', { up, total: this.clients.length });
  }

  pack(obj) {
    return seal(this.room.key, Buffer.from(JSON.stringify({ ...obj, from: this.id, n: crypto.randomBytes(6).toString('hex') })));
  }

  publish(client, kind, obj, cb) {
    client.publish(`${this.base}/${kind}/${this.id}`, this.pack(obj), { qos: 1 }, cb);
  }

  broadcast(obj) {
    if (!this.room) return;
    const packet = this.pack(obj); // один и тот же номер на всех посредниках, чтобы друг отбросил дубль
    for (const c of this.clients) if (c.connected) c.publish(`${this.base}/s/${this.id}`, packet, { qos: 1 });
  }

  setMe(me) {
    this.me = me;
    this.broadcast({ t: 'state', me });
  }

  sendEvent(name, text) {
    this.broadcast({ t: 'event', name, ...(text ? { text } : {}) });
  }

  beat() {
    this.broadcast({ t: 'state', me: this.me });
    const now = Date.now();
    for (const [id, at] of this.seenIds) if (now - at > 120000) this.seenIds.delete(id);
    if (!this.peer) return;
    for (const [i, at] of this.peer.seen) if (now - at > this.lostMs) this.peer.seen.delete(i);
    this.checkPeer();
    if (this.incoming && now - this.incoming.at > 8000) this.askMissing();
  }

  checkPeer() {
    if (this.peer && this.peer.seen.size === 0) {
      this.peer = null;
      this.incoming = null;
      this.emit('friend', null);
    }
  }

  receive(index, topic, payload) {
    if (!topic.startsWith(this.base + '/')) return;
    const [kind, sender] = topic.slice(this.base.length + 1).split('/');
    if (sender === this.id) return;
    const plain = open(this.room.key, payload);
    if (!plain) return;
    if (kind === 'f') { this.receiveChunk(plain); return; }
    const msg = JSON.parse(plain.toString('utf8'));
    if (msg.from !== sender) return;

    if (msg.t === 'bye') {
      if (this.peer && this.peer.id === sender) { this.peer.seen.delete(index); this.checkPeer(); }
      return;
    }
    if (!this.peer) {
      this.peer = { id: sender, me: null, seen: new Map() };
    } else if (this.peer.id !== sender) {
      if (msg.t !== 'hello') return; // в комнате только двое
      this.peer = { id: sender, me: null, seen: new Map() }; // друг перезапустил программу
      this.incoming = null;
    }
    this.peer.seen.set(index, Date.now());
    if (this.seenIds.has(msg.n)) return;
    this.seenIds.set(msg.n, Date.now());

    if (msg.t === 'hello') this.broadcast({ t: 'state', me: this.me });
    if ((msg.t === 'hello' || msg.t === 'state') && msg.me) {
      const before = JSON.stringify(this.peer.me);
      this.peer.me = cleanProfile(msg.me);
      if (JSON.stringify(this.peer.me) !== before) this.emit('friend', this.peer.me);
    }
    if (msg.t === 'event' && this.peer.me) this.emit('event', String(msg.name).slice(0, 20), cleanText(msg.text));
    if (msg.t === 'need') this.sendFile(String(msg.hash), Array.isArray(msg.parts) ? msg.parts : null);
  }

  // --- Передача своих моделей ---

  requestFile(hash, size) {
    if (size > MAX_FILE || (this.incoming && this.incoming.hash === hash)) return;
    const total = Math.ceil(size / CHUNK);
    this.incoming = { hash, size, total, parts: new Array(total).fill(null), got: 0, at: Date.now() };
    this.broadcast({ t: 'need', hash });
  }

  askMissing() {
    const f = this.incoming;
    f.at = Date.now();
    const parts = [];
    for (let i = 0; i < f.total; i++) if (!f.parts[i]) parts.push(i);
    this.broadcast({ t: 'need', hash: f.hash, parts });
  }

  async sendFile(hash, parts) {
    if (!/^[0-9a-f]{64}$/.test(hash) || this.sending.has(hash)) return;
    const data = this.readFile(hash);
    if (!data || data.length > MAX_FILE) return;
    this.sending.add(hash);
    try {
      const total = Math.ceil(data.length / CHUNK);
      const list = parts ? parts.filter((i) => Number.isInteger(i) && i >= 0 && i < total) : [...Array(total).keys()];
      const id = Buffer.from(hash, 'hex');
      const { room, base } = this;
      let next = 0;
      const lane = async (client) => {
        while (next < list.length && this.room === room && client.connected) {
          const i = list[next++];
          const head = Buffer.alloc(36);
          id.copy(head, 0);
          head.writeUInt32BE(i, 32);
          const packet = seal(room.key, Buffer.concat([head, data.subarray(i * CHUNK, (i + 1) * CHUNK)]));
          await new Promise((res) => client.publish(`${base}/f/${this.id}`, packet, { qos: 1 }, res));
        }
      };
      // Шлём через всех посредников сразу: кто быстрее, тот и возьмёт больше.
      // На каждого не больше трёх кусков в пути, чтобы не перегружать бесплатный сервер.
      await Promise.all(this.clients.filter((c) => c.connected).flatMap((c) => [lane(c), lane(c), lane(c)]));
    } finally {
      this.sending.delete(hash);
    }
  }

  receiveChunk(plain) {
    const f = this.incoming;
    if (!f || plain.length < 36 || plain.subarray(0, 32).toString('hex') !== f.hash) return;
    const i = plain.readUInt32BE(32);
    if (i >= f.total || f.parts[i]) return;
    f.parts[i] = Buffer.from(plain.subarray(36));
    f.got++;
    f.at = Date.now();
    this.emit('progress', f.got / f.total);
    if (f.got < f.total) return;
    const data = Buffer.concat(f.parts);
    this.incoming = null;
    if (crypto.createHash('sha256').update(data).digest('hex') === f.hash) this.emit('file', f.hash, data);
    else this.emit('log', 'файл модели пришёл повреждённым');
  }
}

/** Короткое сообщение: одна строка, не длиннее 80 знаков. */
const cleanText = (t) => (typeof t === 'string' ? [...t.replace(/[\s\p{C}]+/gu, ' ').trim()].slice(0, 80).join('') : '');

/** Данные друга приходят по сети, поэтому берём только то, что ожидаем. */
function cleanProfile(p) {
  const out = { name: String(p.name || '').slice(0, 24), model: String(p.model || 'Cat').slice(0, 40) };
  if (p.custom && /^[0-9a-f]{64}$/.test(p.custom.hash) && (p.custom.type === 'glb' || p.custom.type === 'png')) {
    out.custom = { hash: p.custom.hash, type: p.custom.type, size: Math.max(0, Math.min(Number(p.custom.size) || 0, MAX_FILE + 1)) };
  }
  if (p.away) out.away = true;
  return out;
}

module.exports = { Link, cleanProfile, cleanText, MAX_FILE, CHUNK };
