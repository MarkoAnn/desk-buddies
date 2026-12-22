'use strict';
const { build } = require('esbuild');
const path = require('node:path');
const root = path.join(__dirname, '..');
build({
  entryPoints: { pet: path.join(root, 'src/pet/pet.js'), settings: path.join(root, 'src/settings/settings.js') },
  outdir: path.join(root, 'build'), bundle: true, minify: true, format: 'iife', target: 'chrome140', logLevel: 'info',
}).catch(() => process.exit(1));
