'use strict';
// Код дружбы и шифрование. Посредник в интернете видит только случайный адрес комнаты и зашифрованные байты.
const crypto = require('node:crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // без похожих друг на друга букв I, L, O, U
const CODE_LEN = 20; // 100 бит случайности

function createCode() {
  const bytes = crypto.randomBytes(CODE_LEN);
  let s = '';
  for (const b of bytes) s += ALPHABET[b & 31];
  return formatCode(s);
}

function formatCode(s) {
  return s.match(/.{1,5}/g).join('-');
}

/** Приводит введённый код к одному виду. Возвращает null, если это не код. */
function normalizeCode(input) {
  const s = String(input || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
  if (s.length !== CODE_LEN || [...s].some((ch) => !ALPHABET.includes(ch))) return null;
  return formatCode(s);
}

function deriveRoom(code) {
  const raw = Buffer.from(code.replace(/-/g, ''), 'utf8');
  const part = (info, len) => Buffer.from(crypto.hkdfSync('sha256', raw, 'desk-buddies-v1', info, len));
  return { topic: part('topic', 16).toString('hex'), key: part('key', 32) };
}

function seal(key, data) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

/** Возвращает расшифрованные данные или null, если сообщение чужое или повреждено. */
function open(key, packet) {
  if (!packet || packet.length < 28) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, packet.subarray(0, 12));
    d.setAuthTag(packet.subarray(12, 28));
    return Buffer.concat([d.update(packet.subarray(28)), d.final()]);
  } catch {
    return null;
  }
}

module.exports = { createCode, normalizeCode, deriveRoom, seal, open };
