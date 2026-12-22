'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const CHANNELS = new Set(['get', 'choose', 'name', 'size', 'ghost', 'say', 'emote', 'toggle', 'code:new', 'code:join', 'code:copy', 'code:leave', 'import', 'thumb:save', 'forget']);
contextBridge.exposeInMainWorld('app', {
  call: (ch, data) => (CHANNELS.has(ch) ? ipcRenderer.invoke(ch, data) : Promise.resolve({ error: 'нет такой команды' })),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)),
  onFocus: (fn) => ipcRenderer.on('focus', (_e, id) => fn(id)),
});
