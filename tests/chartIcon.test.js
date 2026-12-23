// The card logo file exists and is read once. Run: node tests/chartIcon.test.js
// (stubs sharp, so no install is needed)
const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const origLoad = Module._load;
Module._load = function (req, ...rest) { if (req === 'sharp') return () => ({}); return origLoad.call(this, req, ...rest); };

const { _internal } = require('../modules/chart');
assert.ok(fs.existsSync(_internal.ICON_PATH), 'logo file is where the cards look for it');
const a = _internal.iconFile();
assert.ok(Buffer.isBuffer(a) && a.slice(1, 4).toString() === 'PNG', 'logo is a PNG');
let reads = 0; const orig = fs.readFileSync; fs.readFileSync = (...x) => { reads++; return orig(...x); };
assert.strictEqual(_internal.iconFile(), a); fs.readFileSync = orig;
assert.strictEqual(reads, 0, 'read once, then reused');
console.log('  ok   logo found, read once\n1 chart icon test passed');
