#!/usr/bin/env node
// Save a result from the device check page (docs/index.html) into a device profile.
//   node scripts/calibrate-apply.mjs <phone|desktop|file.json> '<pasted JSON>'   (or a path to a .json file)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [device, input] = process.argv.slice(2);
if (!device || !input) { console.log("Usage: node scripts/calibrate-apply.mjs <phone|desktop|file.json> '<JSON from the device check page>'"); process.exit(1); }
const file = device.endsWith('.json') ? path.resolve(device) : path.join(ROOT, 'profiles', `${device}.json`);
const prof = JSON.parse(fs.readFileSync(file, 'utf8'));
const cal = JSON.parse(fs.existsSync(input) ? fs.readFileSync(input, 'utf8') : input);
if (!cal.benchMs) throw new Error('No benchMs in that result. Run the device check page again.');

prof.calibration = { benchMs: cal.benchMs, benchRuns: cal.benchRuns || null, measuredAt: cal.measuredAt || new Date().toISOString() };
if (cal.viewport && cal.viewport.width) {
  prof.emulation.viewport = { width: cal.viewport.width, height: cal.viewport.height };
  prof.emulation.viewportIsEstimate = false;
  if (prof.targets && prof.targets.gpu && prof.targets.gpu.maxCanvasPixelsFollowsViewport !== false) {
    prof.targets.gpu.maxCanvasPixels = cal.viewport.width * cal.viewport.height;
  }
}
if (cal.screen) prof.emulation.screen = cal.screen;
if (cal.dpr) prof.emulation.dpr = cal.dpr;
if (cal.hardwareConcurrency) { prof.emulation.navigator.hardwareConcurrency = cal.hardwareConcurrency; prof.hardware.cpu.logicalCores = cal.hardwareConcurrency; }
if (cal.deviceMemory) prof.emulation.navigator.deviceMemory = cal.deviceMemory;
if (cal.webgl && cal.webgl.maxTextureSize) prof.emulation.webglShim.maxTextureSize = cal.webgl.maxTextureSize;
// GPU micro-benchmark from the same page. estimate.mjs uses it instead of the spec-based guess.
if (cal.gpuBench && cal.gpuBench.coefficients) {
  prof.gpuCalibration = { source: 'measured on the real device (docs/gpubench.js)', renderer: cal.gpuBench.renderer || null, measuredAt: cal.gpuBench.measuredAt || cal.measuredAt || null, coefficients: cal.gpuBench.coefficients };
  delete prof.fpsAnchor; // an old anchor was fitted to the old GPU numbers
} else if (cal.gpuBench && cal.gpuBench.error) console.warn(`GPU test failed on the device: ${cal.gpuBench.error}`);
fs.writeFileSync(file, JSON.stringify(prof, null, 2) + '\n');
console.log(`Saved to ${file}: device benchmark ${cal.benchMs} ms, viewport ${prof.emulation.viewport.width}x${prof.emulation.viewport.height}, cores ${prof.emulation.navigator.hardwareConcurrency ?? 'unknown'}, GPU test ${prof.gpuCalibration ? 'saved' : 'not in this result'}`);
