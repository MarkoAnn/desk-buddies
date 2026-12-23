'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (ch) => (fn) => ipcRenderer.on(ch, (_e, data) => fn(data));
contextBridge.exposeInMainWorld('pet', {
  frame: { WIDE: 1.9, TALL: 1.75, FOOT: 0.2 }, // то же самое, что FRAME в src/main/body.js
  onModel: on('model'), onState: on('state'), onSay: on('say'), onCursor: on('cursor'), onShift: on('shift'), onGrab: on('grab'), onImpact: on('impact'), onFreeze: on('freeze'), onLook: on('look'),
  ready: (d) => ipcRenderer.send('pet:ready', d),
  failed: (m) => ipcRenderer.send('pet:failed', m),
  hover: (v) => ipcRenderer.send('pet:hover', v),
  drag: (v) => ipcRenderer.send('pet:drag', v),
  wheel: () => ipcRenderer.send('pet:wheel'),
  poke: () => ipcRenderer.send('pet:poke'),
  menu: () => ipcRenderer.send('pet:menu'),
});
