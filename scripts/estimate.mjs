#!/usr/bin/env node
// Estimate FPS on the real device from a cloud run. This is an ESTIMATE, not a measurement.
//
// Idea: do not scale the cloud's SwiftShader FPS by one number. Split each frame into work types,
// price each type with the device's own cost per unit, then add CPU and GPU with overlap bounds.
//   1. From the run: per-frame draw calls, triangles, upload MB (counted exactly by probe.js),
//      the GPU process CPU time per frame (SwiftShader draws on the CPU, so this is the cloud GPU time),
//      and main-thread time per frame (already slowed to the device's CPU speed).
//   2. From scripts/gpu-bench.mjs on this cloud machine: SwiftShader's cost per draw, per triangle,
//      per upload MB and per reference megapixel. What is left of the cloud GPU time after draws,
//      triangles and uploads is the game's shading work, in reference megapixels per frame.
//   3. From the device profile: the same four costs on the device. Measured by docs/gpubench.js on
//      the device (profile.gpuCalibration) if saved, else a spec-based guess (profile.gpuPrior).
//   4. Device frame time: best case max(CPU, GPU) (they run in parallel), worst case CPU + GPU.
//   5. Optional anchor: one real FPS reading from the device (scripts/anchor.mjs) corrects the rest.
//
//   node scripts/estimate.mjs --run results/<dir> [--device phone|desktop|file.json] [--rebench]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCloudGpuBench } from './gpu-bench.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r1 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

// Error bands (multipliers on the central value). Wide on purpose; see SKILL.md for why.
export const BANDS = {
  gpuMeasured: [0.6, 1.7], // device GPU test saved: the game's mix of work still differs from the test shaders
  gpuPrior: [0.33, 3], // spec-based guess only
  cpuCalibrated: [0.8, 1.25], // CPU slowdown set from the device check page
  cpuFallback: [0.5, 2], // CPU slowdown is the profile's guess
  anchored: [0.8, 1.25], // after one real FPS reading on the device, for runs close to that scene
};

function loadProfile(dev) {
  const f = dev.endsWith('.json') ? path.resolve(dev) : path.join(ROOT, 'profiles', `${dev}.json`);
  return { file: f, prof: JSON.parse(fs.readFileSync(f, 'utf8')) };
}

async function cloudBench(rebench) {
  const f = path.join(ROOT, 'results', 'host-gpubench.json');
  if (!rebench && fs.existsSync(f)) {
    const b = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (b.host === os.hostname() && b.cores === os.cpus().length) return b;
  }
  console.error('Measuring this cloud machine with the GPU micro-benchmark (about 20 s)...');
  const b = await runCloudGpuBench();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(b, null, 2));
  return b;
}

// Per-frame workload and cloud costs over the steady window (else the play window).
export function workload(run) {
  const { result, frames, timeline } = run;
  const ph = result.phases.find((p) => p.name === 'steady') || result.phases.find((p) => p.name === 'play') || result.phases[result.phases.length - 1];
  if (!ph) throw new Error('No phases in this run.');
  const off = (ph.wa != null ? ph.wa : ph.a) - ph.a; // wall clock minus page clock
  const rows = timeline.filter((r) => r.t >= ph.a + off && r.t <= ph.b + off && r.cpu && r.cpu.GPU != null && r.taskDur != null);
  if (rows.length < 3) throw new Error(`Only ${rows.length} timeline samples in the '${ph.name}' phase. Use a longer --hold.`);
  const A = rows[0], B = rows[rows.length - 1];
  const fr = frames.filter((f) => f[0] >= A.t - off && f[0] < B.t - off);
  if (fr.length < 5) throw new Error(`Only ${fr.length} frames in the window. The game may not be drawing.`);
  const hasUploads = fr.some((f) => f.length > 4);
  return {
    phase: ph.name, windowSec: r1((B.t - A.t) / 1000), frames: fr.length,
    cloudFps: r1(fr.length / ((B.t - A.t) / 1000)),
    drawsPerFrame: mean(fr.map((f) => f[1])),
    trisPerFrame: mean(fr.map((f) => f[2])),
    canvasPixels: Math.max(...fr.map((f) => f[3] || 0)),
    uploadMbPerFrame: hasUploads ? mean(fr.map((f) => f[4] || 0)) / (1024 * 1024) : 0,
    uploadsRecorded: hasUploads,
    cloudGpuMsPerFrame: ((B.cpu.GPU - A.cpu.GPU) * 1000) / fr.length,
    cloudMainMsPerFrame: ((B.taskDur - A.taskDur) * 1000) / fr.length,
  };
}

export function estimate(w, cloud, prof, emu) {
  const notes = [];
  const cc = cloud.gpuProcessCpuCoefficients;
  const fixed = w.drawsPerFrame * cc.msPerDraw + (w.trisPerFrame / 1e6) * cc.msPerMTri + w.uploadMbPerFrame * cc.msPerUploadMB;
  let refMP = (w.cloudGpuMsPerFrame - fixed) / cc.msPerRefMP;
  if (refMP < 0) { notes.push('Draw calls and triangles explain all of the cloud GPU time, so shading work is set to 0. The GPU estimate is a low bound.'); refMP = 0; }
  if (!w.uploadsRecorded) notes.push('This run has no upload counts (made before upload counting). Uploads are left out.');

  const measured = !!(prof.gpuCalibration && prof.gpuCalibration.coefficients);
  const dc = measured ? prof.gpuCalibration.coefficients : prof.gpuPrior && prof.gpuPrior.coefficients;
  if (!dc) throw new Error('This device profile has no gpuCalibration and no gpuPrior. Run the device check page or add a gpuPrior.');
  const parts = {
    drawsMs: w.drawsPerFrame * dc.msPerDraw,
    trianglesMs: (w.trisPerFrame / 1e6) * dc.msPerMTri,
    shadingMs: refMP * dc.msPerRefMP,
    uploadsMs: w.uploadMbPerFrame * dc.msPerUploadMB,
  };
  const gpu = parts.drawsMs + parts.trianglesMs + parts.shadingMs + parts.uploadsMs;
  const gb = measured ? BANDS.gpuMeasured : BANDS.gpuPrior;

  // Main thread: the run already slowed the CPU by effectiveCpuRate; correct to the intended rate.
  const cpuCalibrated = emu.cpuMode === 'calibrated';
  const fix = emu.cpuRate && emu.effectiveCpuRate ? emu.cpuRate / emu.effectiveCpuRate : 1;
  const cpu = w.cloudMainMsPerFrame * fix;
  const cb = cpuCalibrated ? BANDS.cpuCalibrated : BANDS.cpuFallback;
  if (!emu.cpuRate) notes.push('CPU slowdown was off in this run, so the CPU side is the cloud CPU, not the device.');

  const refresh = (prof.hardware && prof.hardware.display && prof.hardware.display.refreshHz) || 60;
  const vsync = 1000 / refresh;
  let frame = { best: Math.max(cpu * cb[0], gpu * gb[0]), likely: Math.max(cpu, gpu), worst: cpu * cb[1] + gpu * gb[1] };
  let anchored = false;
  const an = prof.fpsAnchor;
  if (an && an.k) {
    anchored = true;
    const L = frame.likely * an.k;
    frame = { best: L * BANDS.anchored[0], likely: L, worst: L * BANDS.anchored[1] };
    notes.push(`Corrected by a real FPS reading on the device (${an.measuredFps} FPS, ${an.where || 'scene not named'}, ${an.at || ''}). Most reliable for scenes like that one.`);
  }
  const fps = (ms) => r1(Math.min(refresh, 1000 / Math.max(ms, 1e-3)));
  const ratio = gpu / Math.max(cpu, 1e-3);
  const bottleneck = ratio > 1.25 ? 'GPU' : ratio < 0.8 ? 'CPU (main thread)' : 'both (CPU and GPU are close)';
  return {
    kind: 'ESTIMATE',
    disclaimer: 'Estimated from a cloud run. Not measured on the device. Real FPS is only what the device itself shows.',
    confidence: anchored ? 'medium (anchored to one real reading)' : measured && cpuCalibrated ? 'low to medium (device tests saved, no real FPS anchor)' : 'low (spec-based guesses; use for comparing builds, not as a promise)',
    gpuCostSource: measured ? `measured on the device (${prof.gpuCalibration.measuredAt || 'date unknown'})` : 'spec-based guess (profile.gpuPrior)',
    cpuSource: cpuCalibrated ? 'calibrated CPU slowdown' : `fallback CPU slowdown x${emu.cpuRate} (not calibrated)`,
    fps: { best: fps(frame.best), likely: fps(frame.likely), worst: fps(frame.worst), capHz: refresh },
    frameMs: { best: r1(frame.best), likely: r1(frame.likely), worst: r1(frame.worst), vsyncMs: r1(vsync) },
    bottleneck,
    device: { cpuMsPerFrame: r1(cpu), gpuMsPerFrame: r1(gpu), gpuParts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r2(v)])), cpuBand: cb, gpuBand: gb },
    workload: {
      phase: w.phase, frames: w.frames, windowSec: w.windowSec, cloudFps: w.cloudFps,
      drawsPerFrame: r1(w.drawsPerFrame), trisPerFrame: Math.round(w.trisPerFrame), canvasPixels: w.canvasPixels,
      uploadMbPerFrame: r2(w.uploadMbPerFrame), shadingRefMpPerFrame: r2(refMP),
      shadingCostPerPixel: w.canvasPixels ? r2((refMP * 1e6) / w.canvasPixels) : null,
      cloudGpuMsPerFrame: r1(w.cloudGpuMsPerFrame), cloudMainMsPerFrame: r1(w.cloudMainMsPerFrame),
    },
    cloud: { renderer: cloud.renderer, host: cloud.host, coefficients: cc },
    deviceCoefficients: dc,
    notes,
  };
}

export function renderEstimate(e, meta) {
  const L = [];
  L.push(`# FPS estimate: ${meta.deviceName}`);
  L.push('');
  L.push(`**ESTIMATE, not measured on the device.** ${e.disclaimer}`);
  L.push('');
  L.push(`- Page: ${meta.url}`);
  L.push(`- Likely FPS: **${e.fps.likely}** (range ${e.fps.worst} to ${e.fps.best}, capped at ${e.fps.capHz} Hz)`);
  L.push(`- Frame time: likely ${e.frameMs.likely} ms (range ${e.frameMs.best} to ${e.frameMs.worst} ms)`);
  L.push(`- Main limit: ${e.bottleneck}`);
  L.push(`- Confidence: ${e.confidence}`);
  L.push(`- GPU costs from: ${e.gpuCostSource}`);
  L.push(`- CPU speed from: ${e.cpuSource}`);
  L.push('');
  L.push('## Where the device time goes (per frame, estimated)');
  L.push('');
  L.push(`- CPU main thread: ${e.device.cpuMsPerFrame} ms`);
  L.push(`- GPU total: ${e.device.gpuMsPerFrame} ms`);
  L.push(`  - Shading pixels: ${e.device.gpuParts.shadingMs} ms (${e.workload.shadingRefMpPerFrame} reference megapixels, ${e.workload.shadingCostPerPixel} per screen pixel)`);
  L.push(`  - Draw calls: ${e.device.gpuParts.drawsMs} ms (${e.workload.drawsPerFrame} per frame)`);
  L.push(`  - Triangles: ${e.device.gpuParts.trianglesMs} ms (${e.workload.trisPerFrame} per frame)`);
  L.push(`  - Uploads: ${e.device.gpuParts.uploadsMs} ms (${e.workload.uploadMbPerFrame} MB per frame)`);
  L.push('');
  L.push('## Measured in the cloud (inputs, exact counts)');
  L.push('');
  L.push(`- Window: ${e.workload.phase} phase, ${e.workload.frames} frames over ${e.workload.windowSec} s (cloud FPS ${e.workload.cloudFps}; SwiftShader, not comparable to the device)`);
  L.push(`- Cloud GPU process time per frame: ${e.workload.cloudGpuMsPerFrame} ms; main thread per frame: ${e.workload.cloudMainMsPerFrame} ms`);
  L.push(`- Canvas: ${e.workload.canvasPixels} pixels`);
  L.push(`- Cloud renderer: ${e.cloud.renderer}`);
  if (e.notes.length) { L.push(''); L.push('## Notes'); L.push(''); for (const n of e.notes) L.push(`- ${n}`); }
  L.push('');
  L.push('## How to make it real');
  L.push('');
  L.push('1. Open https://shifatmasud.github.io/shade-device-lab/ on the device, tap Run, and save the result with `node scripts/calibrate-apply.mjs <device> \'<JSON>\'`. This replaces the guesses with measured CPU and GPU costs.');
  L.push('2. Read the FPS the game shows on the device (its own FPS overlay or DevTools) in the same scene, then run `node scripts/anchor.mjs --device <device> --estimate <this folder>/estimate.json --fps <number>`.');
  return L.join('\n') + '\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const runDir = get('--run');
  if (!runDir) { console.log('Usage: node scripts/estimate.mjs --run results/<dir> [--device phone|desktop|file.json] [--rebench]'); process.exit(1); }
  const dir = path.resolve(runDir);
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  const run = { result, frames: JSON.parse(fs.readFileSync(path.join(dir, 'frames.json'), 'utf8')).frames, timeline: JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8')) };
  const { prof } = loadProfile(get('--device') || (result.device && result.device.id) || 'phone');
  const cloud = await cloudBench(args.includes('--rebench'));
  const w = workload(run);
  const e = estimate(w, cloud, prof, result.emulation || {});
  e.url = result.url; e.deviceId = prof.id; e.run = path.relative(ROOT, dir); e.at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'estimate.json'), JSON.stringify(e, null, 2));
  fs.writeFileSync(path.join(dir, 'estimate.md'), renderEstimate(e, { deviceName: prof.name, url: result.url }));
  console.log(`ESTIMATE (not measured): likely ${e.fps.likely} FPS, range ${e.fps.worst} to ${e.fps.best}. Limit: ${e.bottleneck}. Confidence: ${e.confidence}.`);
  console.log(`  CPU ${e.device.cpuMsPerFrame} ms, GPU ${e.device.gpuMsPerFrame} ms per frame (shading ${e.device.gpuParts.shadingMs}, draws ${e.device.gpuParts.drawsMs}, triangles ${e.device.gpuParts.trianglesMs}, uploads ${e.device.gpuParts.uploadsMs})`);
  console.log(`Saved ${path.join(dir, 'estimate.md')}`);
}
