#!/usr/bin/env node
// Runs the profiler on tests/stress.html (a known workload) and checks that the counts come out right.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'results', 'selftest');
fs.rmSync(out, { recursive: true, force: true });
const url = 'file://' + path.join(ROOT, 'tests', 'stress.html') + '?draws=200&block=150&leak=1&dpr=1';
execFileSync('node', [path.join(ROOT, 'scripts', 'profile.mjs'), '--url', url, '--device', 'phone', '--network', 'off', '--cpu', '2', '--hold', '12', '--cpu-profile', '--out', out], { stdio: 'inherit' });
const r = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
const tests = [
  ['draw calls per frame = 200', r.gpu.drawsPerFrame && r.gpu.drawsPerFrame.p50 === 200],
  ['triangles per frame = 400', r.gpu.trisPerFrame && r.gpu.trisPerFrame.p50 === 400],
  ['texture estimate >= 4 MB', r.memory.gpuEstPeakMb >= 4],
  ['8192 px texture flagged over the 4096 limit', r.gpu.oversizeTextures === 1],
  ['canvas pixels = viewport at DPR 1', r.gpu.canvasPixelsMax === 412 * 800],
  ['150 ms blocks seen as long tasks', r.play.longTasks.longestMs >= 150],
  ['1 shader program', r.gpu.programs === 1],
  ['renderer spoofed and real renderer recorded', !!r.gpu.realRenderer && !!r.gpu.spoofedRenderer],
  ['heap grows with ?leak=1', r.memory.heapGrowthMbPerMin > 5],
  ['CPU slowdown applied (about 2x)', r.emulation.effectiveCpuRate > 1.5 && r.emulation.effectiveCpuRate < 3],
  ['CPU profile summarized', !!(r.cpuProfile && r.cpuProfile.top.length)],
  ['frames recorded in steady phase', !!(r.phases.find((p) => p.name === 'steady') || {}).frames],
];
let bad = 0;
for (const [name, ok] of tests) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) bad++; }
console.log(`\n${tests.length - bad}/${tests.length} self-test checks passed`);
process.exit(bad ? 1 : 0);
