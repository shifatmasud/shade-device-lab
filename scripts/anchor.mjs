#!/usr/bin/env node
// Save one REAL FPS reading from the device, to correct future estimates.
// Read the FPS the game shows on the device (Shade Verse: add ?debug to the URL) in the same scene and
// quality tier as the cloud run, then:
//   node scripts/anchor.mjs --device phone --estimate results/<dir>/estimate.json --fps 22 [--where "city, after combat"]
// The correction k = real frame time / estimated frame time is saved in the profile as fpsAnchor.
// Saving a new device GPU test (calibrate-apply.mjs) clears the anchor, because k was fitted to the old numbers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const device = get('--device'), estFile = get('--estimate'), fps = Number(get('--fps'));
if (!device || !estFile || !(fps > 0)) { console.log('Usage: node scripts/anchor.mjs --device <phone|desktop|file.json> --estimate results/<dir>/estimate.json --fps <real FPS on the device> [--where "scene"]'); process.exit(1); }
const file = device.endsWith('.json') ? path.resolve(device) : path.join(ROOT, 'profiles', `${device}.json`);
const prof = JSON.parse(fs.readFileSync(file, 'utf8'));
const est = JSON.parse(fs.readFileSync(path.resolve(estFile), 'utf8'));
if (est.kind !== 'ESTIMATE') throw new Error('That file is not an estimate.json from scripts/estimate.mjs.');
const cap = est.fps.capHz || 60;
if (fps >= cap * 0.95) { console.log(`The device runs at the ${cap} Hz cap, so this reading only says 'fast enough'. Not saved: anchor on a heavier scene.`); process.exit(2); }
// Undo any older anchor in the estimate, so k is always relative to the un-anchored model.
const baseMs = est.frameMs.likely / ((prof.fpsAnchor && prof.fpsAnchor.k && /Corrected by a real FPS/.test((est.notes || []).join(' '))) ? prof.fpsAnchor.k : 1);
const k = Math.round(((1000 / fps) / baseMs) * 1000) / 1000;
prof.fpsAnchor = { k, measuredFps: fps, estimatedFps: Math.round((1000 / baseMs) * 10) / 10, where: get('--where') || null, url: est.url || null, run: est.run || null, at: new Date().toISOString().slice(0, 10) };
fs.writeFileSync(file, JSON.stringify(prof, null, 2) + '\n');
console.log(`Saved anchor to ${file}: real ${fps} FPS vs estimated ${prof.fpsAnchor.estimatedFps} FPS, k = ${k}.`);
if (k < 0.4 || k > 2.5) console.log('The model was far off for this device. Check that the cloud run used the same URL, quality tier and scene.');
