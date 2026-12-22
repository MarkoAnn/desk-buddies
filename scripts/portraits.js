'use strict';
// Рисует портреты всех готовых персонажей в assets/thumbs, а также иконки программы.
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const root = path.join(__dirname, '..');
const roster = require('../src/main/roster');
const tmp = path.resolve(process.argv[2]);
app.setPath('userData', path.join(tmp, 'portraits-profile'));
app.whenReady().then(async () => {
  buildSync({ stdin: { contents: "import {portrait} from './src/pet/actor.js'; window.portrait=portrait;", resolveDir: root }, bundle: true, format: 'iife', outfile: path.join(tmp, 'portrait.js') });
  fs.writeFileSync(path.join(tmp, 'portrait.html'), '<!doctype html><meta charset="utf-8"><script src="portrait.js"></script>');
  const win = new BrowserWindow({ show: false });
  await win.loadFile(path.join(tmp, 'portrait.html'));
  fs.mkdirSync(path.join(root, 'assets/thumbs'), { recursive: true });
  const report = {};
  for (const { id } of roster) {
    const b64 = fs.readFileSync(path.join(root, 'assets/models', `${id}.glb`)).toString('base64');
    const r = await win.webContents.executeJavaScript(`(async()=>{const s=atob(${JSON.stringify(b64)});const a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return portrait(a.buffer,'glb',220)})()`);
    const png = nativeImage.createFromDataURL(r.url);
    fs.writeFileSync(path.join(root, 'assets/thumbs', `${id}.png`), png.toPNG());
    report[id] = r.clips;
  }
  const cat = path.join(root, 'assets/thumbs/Cat.png');
  const big = await win.webContents.executeJavaScript(`(async()=>{const i=new Image();i.src='data:image/png;base64,${fs.readFileSync(cat).toString('base64')}';await i.decode();
    const draw=(s,z)=>{const c=document.createElement('canvas');c.width=c.height=s;const g=c.getContext('2d');g.imageSmoothingQuality='high';if(s>64){g.fillStyle='#e4edd3';g.beginPath();g.roundRect(0,0,s,s,s*.22);g.fill();}const k=s*z;g.drawImage(i,(s-k)/2,(s-k)/2,k,k);return c.toDataURL()};return [draw(256,1.02),draw(32,1.35)]})()`);
  fs.writeFileSync(path.join(root, 'assets/icon.png'), nativeImage.createFromDataURL(big[0]).toPNG());
  fs.writeFileSync(path.join(root, 'assets/tray.png'), nativeImage.createFromDataURL(big[1]).toPNG());
  fs.writeFileSync(path.join(tmp, 'clips.json'), JSON.stringify(report, null, 1));
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
