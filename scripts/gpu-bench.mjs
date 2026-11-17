#!/usr/bin/env node
// Runs docs/gpubench.js in the cloud browser (SwiftShader) and saves the cloud's GPU cost per unit.
// It records two clocks per test: wall time, and the CPU time the GPU process spent (SwiftShader
// renders on CPU threads, so GPU-process CPU time is its 'GPU time' and is less noisy than wall time).
// estimate.mjs uses this file to turn the game's cloud GPU time into reference units.
//   node scripts/gpu-bench.mjs [--out results/host-gpubench.json]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SWIFTSHADER_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

export async function runCloudGpuBench(opts = {}) {
  const launch = { headless: true, args: SWIFTSHADER_ARGS };
  const exe = opts.chrome || process.env.CHROME_PATH;
  if (exe) launch.executablePath = exe; else launch.channel = 'chromium';
  let browser;
  try { browser = await chromium.launch(launch); } catch (e) { if (exe) throw e; delete launch.channel; browser = await chromium.launch(launch); }
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, 'docs', 'gpubench.js'), 'utf8') });
    const info = await page.evaluate(() => { window.__b = window.sdlGpuBenchCreate(); return { renderer: window.__b.renderer, consts: window.__b.consts }; });
    const bcdp = await browser.newBrowserCDPSession();
    const gpuCpuMs = async () => {
      const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
      return 1000 * processInfo.filter((p) => p.type === 'GPU').reduce((s, p) => s + p.cpuTime, 0);
    };
    const run = async (test, n) => {
      const c0 = await gpuCpuMs();
      const wall = await page.evaluate(([t, k]) => window.__b.run(t, k), [test, n]);
      const c1 = await gpuCpuMs();
      return { wall, cpu: c1 - c0 };
    };
    const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const units = {};
    for (const test of ['ref', 'tri', 'draw', 'upload']) {
      await run(test, 1);
      let n = 1;
      while (n < 64 && (await run(test, n)).wall < 150) n *= 2;
      const w1 = [], w3 = [], c1 = [], c3 = [];
      for (let i = 0; i < 5; i++) {
        const a = await run(test, n); w1.push(a.wall); c1.push(a.cpu);
        const b = await run(test, 3 * n); w3.push(b.wall); c3.push(b.cpu);
      }
      units[test] = {
        n,
        msPerUnit: Math.max((median(w3) - median(w1)) / (2 * n), 1e-4),
        gpuCpuMsPerUnit: Math.max((median(c3) - median(c1)) / (2 * n), 1e-4),
      };
      process.stderr.write(`  ${test}: n=${n} wall ${units[test].msPerUnit.toFixed(3)} ms/unit, GPU-process CPU ${units[test].gpuCpuMsPerUnit.toFixed(3)} ms/unit\n`);
    }
    const coef = (key) => {
      const u = Object.fromEntries(Object.entries(units).map(([k, v]) => [k, { msPerUnit: v[key] }]));
      const c = info.consts, r = (x) => Math.round(x * 10000) / 10000;
      return { msPerRefMP: r(u.ref.msPerUnit / ((c.SIZE * c.SIZE) / 1e6)), msPerMTri: r((u.tri.msPerUnit / c.TRIS) * 1e6), msPerDraw: r(u.draw.msPerUnit / c.DRAWS), msPerUploadMB: r(u.upload.msPerUnit / c.UP_MB) };
    };
    return {
      sdlGpuBench: 1, where: 'cloud', host: os.hostname(), cores: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model,
      browserVersion: browser.version(), renderer: info.renderer, measuredAt: new Date().toISOString(),
      coefficients: coef('msPerUnit'), gpuProcessCpuCoefficients: coef('gpuCpuMsPerUnit'), units, consts: info.consts,
    };
  } finally { await browser.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = path.resolve(i > 0 ? process.argv[i + 1] : path.join(ROOT, 'results', 'host-gpubench.json'));
  console.error('Running the GPU micro-benchmark in the cloud browser (SwiftShader)...');
  const r = await runCloudGpuBench();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(r, null, 2));
  console.log(JSON.stringify({ renderer: r.renderer, coefficients: r.coefficients, gpuProcessCpuCoefficients: r.gpuProcessCpuCoefficients }, null, 2));
  console.error(`Saved ${out}`);
}
