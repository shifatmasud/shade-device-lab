#!/usr/bin/env node
// shade-device-lab: load and play a web page or game the way it would run on one of Shifat's devices,
// as closely as a cloud browser can, and score it on load, CPU, GPU work, memory and smoothness.
// Run `node scripts/profile.mjs --help` for options.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  frameStats, longTaskStats, topScripts, busyPct, procCores, slopePerMin, timelineWindow,
  summarizeCpuProfile, check, r1, r2, shortUrl,
} from './lib/analyze.mjs';
import { renderReport } from './lib/report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MB = 1024 * 1024;

export const NETWORKS = {
  off: null,
  wifi: { down: 20, up: 10, rtt: 40 },
  '4g': { down: 9, up: 1.5, rtt: 170 },
  '3g': { down: 1.6, up: 0.75, rtt: 300 },
};

const HELP = `Usage: node scripts/profile.mjs --url <url> [options]

  --device <phone|desktop|file.json>  Device profile (default: phone)
  --actions <file.json>               Steps to play (keys, taps, drags, waits, marks)
  --hold <seconds>                    Steady play time after the actions (default: 20)
  --network <profile|off|wifi|4g|3g|DOWN,UP,RTT>  Network speed (Mbps,Mbps,ms). Default: the profile's
  --cpu <auto|off|N>                  CPU slowdown. auto = from calibration, else the profile's fallback
  --heap-cap-mb <N>                   Cap the JavaScript heap (V8 old space) to find out-of-memory crashes
  --cpu-profile                       Record a JavaScript CPU profile during the steady phase
  --trace                             Save a Chrome trace (open in DevTools > Performance)
  --screenshots                       Save a screenshot after each mark
  --no-shim                           Do not spoof the device's WebGL renderer and limits
  --out <dir>                         Output folder (default: results/<device>-<time>)
  --timeout <seconds>                 Page load timeout (default: 180)
  --headed                            Show the browser window
  --chrome <path>                     Use this Chrome or Chromium binary
`;

function parseArgs(argv) {
  const a = { device: 'phone', hold: 20, network: 'profile', cpu: 'auto', shim: true, timeout: 180 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} needs a value`); return x; };
    switch (k) {
      case '--url': a.url = v(); break;
      case '--device': a.device = v(); break;
      case '--actions': a.actions = v(); break;
      case '--hold': a.hold = Number(v()); break;
      case '--network': a.network = v(); break;
      case '--cpu': a.cpu = v(); break;
      case '--heap-cap-mb': a.heapCapMb = Number(v()); break;
      case '--cpu-profile': a.cpuProfile = true; break;
      case '--trace': a.trace = true; break;
      case '--screenshots': a.screenshots = true; break;
      case '--no-shim': a.shim = false; break;
      case '--out': a.out = v(); break;
      case '--timeout': a.timeout = Number(v()); break;
      case '--headed': a.headed = true; break;
      case '--chrome': a.chrome = v(); break;
      case '-h': case '--help': a.help = true; break;
      default:
        if (!a.url && /^(https?|file):/.test(k)) a.url = k;
        else throw new Error(`Unknown option ${k}`);
    }
  }
  return a;
}

export function loadProfile(device) {
  const file = device.endsWith('.json') ? path.resolve(device) : path.join(ROOT, 'profiles', `${device}.json`);
  if (!fs.existsSync(file)) throw new Error(`No device profile at ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function resolveNetwork(arg, profile) {
  const name = arg === 'profile' ? profile.emulation.network || 'off' : arg;
  if (/^[\d.]+,[\d.]+,[\d.]+$/.test(name)) { const [down, up, rtt] = name.split(',').map(Number); return { name: 'custom', down, up, rtt }; }
  if (!(name in NETWORKS)) throw new Error(`Unknown network ${name}`);
  return NETWORKS[name] ? { name, ...NETWORKS[name] } : { name: 'off' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const a = parseArgs(process.argv);
  if (a.help || !a.url) { console.log(HELP); process.exit(a.help ? 0 : 1); }
  const profile = loadProfile(a.device);
  const em = profile.emulation;
  const T = profile.targets;
  const net = resolveNetwork(a.network, profile);
  const actions = a.actions ? JSON.parse(fs.readFileSync(a.actions, 'utf8')) : [];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = path.resolve(a.out || path.join('results', `${profile.id}-${stamp}`));
  fs.mkdirSync(out, { recursive: true });
  const heapCap = a.heapCapMb || em.heapCapMb || null;

  // ---- Launch. WebGL runs on SwiftShader (software) because cloud machines have no real GPU.
  const args = [
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info',
  ];
  if (heapCap) args.push(`--js-flags=--max-old-space-size=${heapCap}`);
  const launch = { headless: !a.headed, args };
  const exe = a.chrome || process.env.CHROME_PATH;
  if (exe) launch.executablePath = exe; else launch.channel = 'chromium';
  let browser;
  try { browser = await chromium.launch(launch); }
  catch (e) { if (exe) throw e; delete launch.channel; browser = await chromium.launch(launch); }

  const context = await browser.newContext({
    viewport: em.viewport, screen: em.screen || em.viewport, deviceScaleFactor: em.dpr,
    isMobile: !!em.isMobile, hasTouch: !!em.hasTouch, userAgent: em.userAgent || undefined,
  });
  const probeCfg = { shim: a.shim ? em.webglShim || null : null, navigator: em.navigator || {} };
  await context.addInitScript({ content: `window.__SDL_CFG=${JSON.stringify(probeCfg)};\n${fs.readFileSync(path.join(ROOT, 'scripts', 'probe.js'), 'utf8')}` });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 300)));
  page.on('crash', () => errors.push('PAGE CRASHED (renderer process died, often out of memory)'));
  const cdp = await context.newCDPSession(page);
  let bcdp = null;
  try { bcdp = await browser.newBrowserCDPSession(); } catch { /* optional */ }

  // ---- CPU calibration on a blank page, before any slowdown.
  const benchSrc = fs.readFileSync(path.join(ROOT, 'docs', 'bench.js'), 'utf8');
  await page.goto('about:blank');
  const hostBenchMs = await page.evaluate(`${benchSrc}\n;sdlBench(7)`);
  let cpuRate = 1, cpuMode = 'off';
  if (a.cpu === 'auto') {
    const dev = profile.calibration && profile.calibration.benchMs;
    if (dev) { cpuRate = Math.min(30, Math.max(1, dev / hostBenchMs)); cpuMode = 'calibrated'; }
    else { cpuRate = em.cpuThrottleFallback || 1; cpuMode = 'fallback (not calibrated on the real device)'; }
  } else if (a.cpu !== 'off') { cpuRate = Number(a.cpu); cpuMode = 'manual'; }
  const applyEmulation = async () => {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    if (net.down) {
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: net.rtt, downloadThroughput: (net.down * 1e6) / 8, uploadThroughput: (net.up * 1e6) / 8,
      });
    }
  };

  // ---- Network capture
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Performance.enable');
  const reqs = new Map();
  cdp.on('Network.requestWillBeSent', (e) => { if (!reqs.has(e.requestId)) reqs.set(e.requestId, { url: e.request.url, type: e.type || 'Other', start: e.timestamp, bytes: 0 }); });
  cdp.on('Network.responseReceived', (e) => { const r = reqs.get(e.requestId); if (r) { r.type = e.type || r.type; r.status = e.response.status; } });
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.end = e.timestamp; } });
  cdp.on('Network.loadingFailed', (e) => { const r = reqs.get(e.requestId); if (r) { r.failed = e.errorText; r.end = e.timestamp; } });
  await applyEmulation();
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) applyEmulation().catch(() => {}); });

  // ---- Sampler: memory, main-thread time and per-process CPU every second.
  const timeline = [];
  let tNav = Date.now();
  let sampling = true;
  const readRss = (pid) => {
    try { const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); return m ? Number(m[1]) / 1024 : null; } catch { return null; }
  };
  const sampler = (async () => {
    while (sampling) {
      const row = { t: Date.now() - tNav };
      try {
        const { metrics } = await cdp.send('Performance.getMetrics');
        const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
        row.jsHeapMb = r1(m.JSHeapUsedSize / MB); row.jsHeapTotalMb = r1(m.JSHeapTotalSize / MB);
        row.taskDur = m.TaskDuration; row.scriptDur = m.ScriptDuration; row.nodes = m.Nodes;
      } catch { /* page busy or navigating */ }
      try { const s = await page.evaluate(() => window.__sdl && window.__sdl.snapshot()); if (s) { row.gpuEstMb = r1(s.gpuEstMb); row.textures = s.textures; } } catch { /* navigating */ }
      if (bcdp) {
        try {
          const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
          row.cpu = {}; row.rss = {};
          for (const p of processInfo) {
            row.cpu[p.type] = (row.cpu[p.type] || 0) + p.cpuTime;
            const rss = readRss(p.id);
            if (rss != null) row.rss[p.type] = r1((row.rss[p.type] || 0) + rss);
          }
        } catch { /* not available */ }
      }
      timeline.push(row);
      await sleep(1000);
    }
  })();

  // ---- Marks and actions
  const marks = [];
  let shot = 0;
  const mark = async (name) => {
    let t = null;
    try { t = await page.evaluate((n) => window.__sdl.mark(n), name); } catch { /* ignore */ }
    marks.push({ name, t, wall: Date.now() - tNav });
    if (a.screenshots) { try { await page.screenshot({ path: path.join(out, `${String(++shot).padStart(2, '0')}-${name}.png`) }); } catch { /* ignore */ } }
    console.log(`[${((Date.now() - tNav) / 1000).toFixed(1)}s] ${name}`);
  };
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  // Points in an actions file can be fractions (0 to 1) of the profile's real viewport, so scripts follow profiles/*.json.
  const vp = profile.emulation.viewport;
  const P = (pt) => (pt[0] <= 1 && pt[1] <= 1 ? [Math.round(pt[0] * vp.width), Math.round(pt[1] * vp.height)] : pt);
  async function runStep(s) {
    if (s.wait) return sleep(s.wait);
    if (s.mark) return mark(s.mark);
    if (s.press) return page.keyboard.press(s.press);
    if (s.down) return page.keyboard.down(s.down);
    if (s.up) return page.keyboard.up(s.up);
    if (s.hold) { const keys = [].concat(s.hold.key || s.hold.keys); for (const k of keys) await page.keyboard.down(k); await sleep(s.hold.ms || 1000); for (const k of keys.reverse()) await page.keyboard.up(k); return; }
    if (s.click) { const [x, y] = P(s.click); return page.mouse.click(x, y); }
    if (s.clickText) return page.getByText(s.clickText, { exact: false }).first().click({ timeout: s.timeout || 15000 });
    if (s.tap) { const [x, y] = P(s.tap); return page.touchscreen.tap(x, y); }
    if (s.mouseDrag) { const d = { ...s.mouseDrag, from: P(s.mouseDrag.from), to: P(s.mouseDrag.to) }; await page.mouse.move(d.from[0], d.from[1]); await page.mouse.down(); await page.mouse.move(d.to[0], d.to[1], { steps: d.steps || 10 }); await sleep(d.holdMs || 0); return page.mouse.up(); }
    if (s.touchDrag) {
      const d = { ...s.touchDrag, from: P(s.touchDrag.from), to: P(s.touchDrag.to) }, steps = d.steps || 10;
      await touch('touchStart', d.from[0], d.from[1]);
      for (let i = 1; i <= steps; i++) { await touch('touchMove', d.from[0] + ((d.to[0] - d.from[0]) * i) / steps, d.from[1] + ((d.to[1] - d.from[1]) * i) / steps); await sleep(16); }
      await sleep(d.holdMs || 0);
      return touch('touchEnd');
    }
    if (s.waitFor) {
      const ok = await page.waitForFunction(s.waitFor, null, { timeout: s.timeout || 60000, polling: 250 }).then(() => true, () => false);
      if (!ok) console.log(`waitFor timed out: ${s.waitFor}`);
      return;
    }
    if (s.repeat) { for (let i = 0; i < (s.repeat.times || 1); i++) for (const x of s.repeat.steps) await runStep(x); return; }
    throw new Error(`Unknown action ${JSON.stringify(s)}`);
  }

  // ---- Run
  if (a.trace) await browser.startTracing(page, { path: path.join(out, 'trace.json'), screenshots: true });
  tNav = Date.now();
  timeline.length = 0;
  let loadError = null;
  try { await page.goto(a.url, { waitUntil: 'load', timeout: a.timeout * 1000 }); }
  catch (e) { loadError = String(e.message || e).split('\n')[0]; }
  await mark('loaded');
  for (const s of actions) {
    try { await runStep(s); } catch (e) { errors.push(`action ${JSON.stringify(s)} failed: ${String(e.message || e).split('\n')[0]}`); }
  }
  await mark('steady');
  if (a.cpuProfile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
  await sleep(Math.max(0, a.hold) * 1000);
  let cpuProfile = null;
  if (a.cpuProfile) { try { ({ profile: cpuProfile } = await cdp.send('Profiler.stop')); } catch (e) { errors.push(`cpu profile failed: ${e.message}`); } }
  await mark('end');
  if (a.trace) { try { await browser.stopTracing(); } catch (e) { errors.push(`trace failed: ${e.message}`); } }
  sampling = false;
  await sampler;

  let raw = null;
  try { raw = await page.evaluate(() => window.__sdl.dump()); } catch (e) { errors.push(`could not read probe data: ${e.message}`); }
  // Check what slowdown the page really got: run the same benchmark under it.
  let effectiveRate = null;
  try { const thr = await page.evaluate(`${benchSrc}\n;sdlBench(3)`); effectiveRate = r2(thr / hostBenchMs); } catch { /* page gone */ }
  const ua = await page.evaluate(() => navigator.userAgent).catch(() => null);
  await browser.close();

  if (cpuProfile) fs.writeFileSync(path.join(out, 'cpu.cpuprofile'), JSON.stringify(cpuProfile));
  const result = analyzeRun({ a, profile, net, cpuRate, cpuMode, hostBenchMs, effectiveRate, heapCap, raw, marks, timeline, reqs, errors, loadError, cpuProfile, ua });
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(out, 'timeline.json'), JSON.stringify(timeline));
  if (raw) fs.writeFileSync(path.join(out, 'frames.json'), JSON.stringify({ frames: raw.frames, marks: raw.marks, longTasks: raw.longTasks }));
  fs.writeFileSync(path.join(out, 'report.md'), renderReport(result));
  const fails = result.checks.filter((c) => c.result === 'fail');
  console.log(`\nReport: ${path.join(out, 'report.md')}`);
  console.log(`Checks: ${result.checks.filter((c) => c.result === 'pass').length} pass, ${fails.length} fail, ${result.checks.filter((c) => c.result === 'n/a').length} n/a`);
  for (const c of fails) console.log(`  FAIL ${c.area}/${c.id}: ${c.value} ${c.unit} (target ${c.op} ${c.target}) [${c.confidence}]`);
}

function analyzeRun(ctx) {
  const { a, profile, net, cpuRate, cpuMode, hostBenchMs, effectiveRate, heapCap, raw, marks, timeline, reqs, errors, loadError, cpuProfile, ua } = ctx;
  const T = profile.targets;
  const budget = T.smooth.frameBudgetMs;
  const frames = raw ? raw.frames : [];
  const pm = Object.fromEntries((raw ? raw.marks : []).map((m) => [m.name, m.t]));
  const wm = Object.fromEntries(marks.map((m) => [m.name, m.wall]));
  const endT = raw ? raw.now : 0;
  const firstDraw = raw ? raw.firstDrawAt : null;
  const realRenderer = raw ? raw.realRenderer : null;
  const softwareGpu = /swiftshader|llvmpipe|software/i.test(realRenderer || '') || !realRenderer;

  // Phases: load (navigation -> first mark), then one phase per mark.
  const pmarks = (raw ? raw.marks : []).filter((m) => m.t != null).sort((x, y) => x.t - y.t);
  const phases = [];
  const wallOf = (name) => wm[name];
  let prevName = 'load', prevT = 0, prevWall = 0;
  for (const m of pmarks) {
    if (m.t - prevT >= 100) phases.push({ name: prevName, a: prevT, b: m.t, wa: prevWall, wb: wallOf(m.name) ?? m.t });
    prevName = m.name; prevT = m.t; prevWall = wallOf(m.name) ?? m.t;
  }
  for (const p of phases) {
    p.seconds = r1((p.b - p.a) / 1000);
    p.frames = frameStats(frames, p.a, p.b, budget);
    p.longTasks = longTaskStats(raw ? raw.longTasks : [], p.a, p.b);
    p.mainThreadBusyPct = busyPct(timeline, p.wa, p.wb);
    p.rendererCores = procCores(timeline, p.wa, p.wb, 'renderer');
    p.gpuProcessCores = procCores(timeline, p.wa, p.wb, 'GPU');
  }
  const phase = (n) => phases.find((p) => p.name === n);

  // Play window: from the 'play' mark if the actions set one, else 2 s after the first draw.
  const playA = pm.play ?? (firstDraw != null ? firstDraw + 2000 : pm.loaded ?? 0);
  const playWallA = wm.play ?? (firstDraw != null ? firstDraw + 2000 : wm.loaded ?? 0);
  const play = {
    frames: frameStats(frames, playA, endT, budget),
    longTasks: longTaskStats(raw ? raw.longTasks : [], playA, endT),
    mainThreadBusyPct: busyPct(timeline, playWallA, Infinity),
    topScripts: topScripts(raw ? raw.loaf : [], playA, endT),
  };
  const steady = phase('steady');
  let drift = null;
  if (steady) {
    const third = (steady.b - steady.a) / 3;
    const f1 = frameStats(frames, steady.a, steady.a + third, budget), f3 = frameStats(frames, steady.b - third, steady.b, budget);
    const heapPts = timelineWindow(timeline, steady.wa, steady.wb).filter((x) => x.jsHeapMb != null).map((x) => [x.t, x.jsHeapMb]);
    const gpuPts = timelineWindow(timeline, steady.wa, steady.wb).filter((x) => x.gpuEstMb != null).map((x) => [x.t, x.gpuEstMb]);
    drift = {
      firstThirdP50Ms: f1 && f1.frameMs.p50, lastThirdP50Ms: f3 && f3.frameMs.p50,
      firstThirdP95Ms: f1 && f1.frameMs.p95, lastThirdP95Ms: f3 && f3.frameMs.p95,
      heapGrowthMbPerMin: slopePerMin(heapPts), gpuGrowthMbPerMin: slopePerMin(gpuPts),
    };
  }
  // Time until it plays smooth: first 2 s window after first draw where every frame is under 2x budget.
  let timeToSmoothMs = null;
  if (firstDraw != null) {
    const fr = frames.filter((f) => f[0] >= firstDraw);
    for (let i = 1; i < fr.length; i++) {
      let j = i, ok = true;
      while (j < fr.length && fr[j][0] - fr[i][0] < 2000) { if (fr[j][0] - fr[j - 1][0] > 2 * budget) { ok = false; break; } j++; }
      if (ok && j < fr.length) { timeToSmoothMs = r1(fr[i][0]); break; }
      if (!ok) i = j;
    }
  }

  // Load
  const list = [...reqs.values()];
  const ok = list.filter((r) => !r.failed);
  const byType = {};
  for (const r of ok) byType[r.type] = r2((byType[r.type] || 0) + r.bytes / MB);
  const starts = list.map((r) => r.start).filter(Boolean), ends = list.map((r) => r.end).filter(Boolean);
  const load = {
    requests: list.length,
    failedRequests: list.filter((r) => r.failed).length,
    transferMb: r2(ok.reduce((s, r) => s + r.bytes, 0) / MB),
    byTypeMb: byType,
    largest: ok.sort((x, y) => y.bytes - x.bytes).slice(0, 10).map((r) => ({ file: shortUrl(r.url), type: r.type, mb: r2(r.bytes / MB) })),
    lastByteMs: starts.length && ends.length ? r1((Math.max(...ends) - Math.min(...starts)) * 1000) : null,
    ttfbMs: raw && raw.nav ? r1(raw.nav.ttfb) : null,
    fcpMs: raw && raw.paints ? r1(raw.paints['first-contentful-paint']) : null,
    domContentLoadedMs: raw && raw.nav ? r1(raw.nav.dcl) : null,
    loadEventMs: raw && raw.nav ? r1(raw.nav.load) : null,
    firstDrawMs: r1(firstDraw),
    timeToSmoothMs,
    loadPhaseLongTasks: phase('load') ? phase('load').longTasks : null,
    error: loadError,
  };

  // Memory and GPU work
  const peak = (k) => { const v = timeline.map((x) => x[k]).filter((x) => x != null); return v.length ? r1(Math.max(...v)) : null; };
  const combined = timeline.filter((x) => x.jsHeapMb != null).map((x) => x.jsHeapMb + (x.gpuEstMb || 0));
  const rssPeak = (type) => { const v = timeline.map((x) => x.rss && x.rss[type]).filter((x) => x != null); return v.length ? r1(Math.max(...v)) : null; };
  const memory = {
    jsHeapPeakMb: peak('jsHeapMb'), gpuEstPeakMb: peak('gpuEstMb'), combinedPeakMb: combined.length ? r1(Math.max(...combined)) : null,
    heapGrowthMbPerMin: drift ? drift.heapGrowthMbPerMin : null, gpuGrowthMbPerMin: drift ? drift.gpuGrowthMbPerMin : null,
    hostRendererRssPeakMb: rssPeak('renderer'), hostGpuProcessRssPeakMb: rssPeak('GPU'), heapCapMb: heapCap,
    endGpu: raw ? raw.snapshot : null,
  };
  const g = raw ? raw.gl : {};
  const gpu = {
    realRenderer, softwareGpu, spoofedRenderer: a.shim && profile.emulation.webglShim ? profile.emulation.webglShim.renderer : null,
    contexts: g.contexts, programs: g.programs, shaderLinkMs: r1(g.linkMs), shaderCompileMs: r1(g.compileMs), linkCount: g.linkCount,
    textures: g.textures, largestTexturePx: g.largestTexture, oversizeTextures: g.oversizeTextures,
    drawsPerFrame: play.frames ? play.frames.drawsPerFrame : null, trisPerFrame: play.frames ? play.frames.trisPerFrame : null,
    canvasPixelsMax: play.frames ? play.frames.canvasPixelsMax : null,
    gpuProcessCoresPlay: procCores(timeline, playWallA, Infinity, 'GPU'),
  };

  // ---- Checks. Confidence says how far a number from this cloud browser can be trusted for the real device.
  const timingConf = softwareGpu ? 'low' : 'medium';
  const timingWhy = softwareGpu ? 'Frame times include software GPU rendering on the cloud CPU, not the real GPU.' : 'Real GPU differs from the device GPU.';
  const cpuConf = cpuMode === 'calibrated' ? 'medium' : 'low';
  const cpuWhy = cpuMode === 'calibrated' ? 'CPU slowed to match the device benchmark; one thread only.' : 'CPU slowdown is a guess until the device is calibrated.';
  const exact = 'Counted from what the page asks for. The same on any device.';
  const pf = play.frames || {};
  const c = [];
  c.push(check('smooth', 'avgFps', 'Average FPS during play', pf.avgFps ?? null, T.smooth.fpsFloor, '>=', 'fps', timingConf, timingWhy));
  c.push(check('smooth', 'p95FrameMs', '95% of frames faster than', pf.frameMs ? pf.frameMs.p95 : null, T.smooth.p95FrameMs, '<=', 'ms', timingConf, timingWhy));
  c.push(check('smooth', 'p99FrameMs', '99% of frames faster than', pf.frameMs ? pf.frameMs.p99 : null, T.smooth.p99FrameMs, '<=', 'ms', timingConf, timingWhy));
  c.push(check('smooth', 'overBudgetPct', `Frames slower than ${budget} ms`, pf.overBudgetPct ?? null, T.smooth.overBudgetPct, '<=', '%', timingConf, timingWhy));
  c.push(check('smooth', 'jitterMs', 'Frame-to-frame change (steadiness)', pf.jitterMs ?? null, T.smooth.jitterMs, '<=', 'ms', timingConf, timingWhy));
  c.push(check('smooth', 'hitchesPerMin', 'Hitches over 100 ms per minute', pf.hitchesPerMin ?? null, T.smooth.hitchesPerMin, '<=', '/min', timingConf, timingWhy));
  if (drift && T.smooth.driftPct != null && drift.firstThirdP50Ms && drift.lastThirdP50Ms) {
    c.push(check('smooth', 'driftPct', 'Slowdown from start to end of steady play', r1((100 * (drift.lastThirdP50Ms - drift.firstThirdP50Ms)) / drift.firstThirdP50Ms), T.smooth.driftPct, '<=', '%', timingConf, timingWhy));
  }
  c.push(check('cpu', 'mainThreadBusyPct', 'Main thread busy during play', play.mainThreadBusyPct, T.cpu.mainThreadBusyPct, '<=', '%', cpuConf, cpuWhy));
  c.push(check('cpu', 'longestTaskMs', 'Longest main-thread task during play', play.longTasks.longestMs, T.cpu.longestTaskMs, '<=', 'ms', cpuConf, cpuWhy));
  c.push(check('cpu', 'blockingMsPerMin', 'Blocking time per minute during play', play.longTasks.blockingMsPerMin, T.cpu.blockingMsPerMin, '<=', 'ms/min', cpuConf, cpuWhy));
  c.push(check('gpu', 'drawsP95', 'Draw calls per frame (95th pct)', gpu.drawsPerFrame ? gpu.drawsPerFrame.p95 : null, T.gpu.drawCallsP95, '<=', 'draws', 'high', exact));
  c.push(check('gpu', 'trisP95', 'Triangles per frame (95th pct)', gpu.trisPerFrame ? gpu.trisPerFrame.p95 : null, T.gpu.trianglesP95, '<=', 'tris', 'high', exact));
  c.push(check('gpu', 'canvasPixels', 'Canvas pixels drawn each frame', gpu.canvasPixelsMax, T.gpu.maxCanvasPixels, '<=', 'px', 'high', 'Pixel count is exact for this viewport and pixel ratio.'));
  c.push(check('gpu', 'programs', 'Shader programs alive', gpu.programs ?? null, T.gpu.programs, '<=', 'programs', 'high', exact));
  c.push(check('gpu', 'shaderLinkMs', 'Time blocked on shader compile and link', gpu.shaderLinkMs, T.gpu.shaderLinkMs, '<=', 'ms', 'low', 'Measured with the software GPU. Real drivers differ, but more programs always cost more.'));
  c.push(check('gpu', 'oversizeTextures', 'Textures larger than the device limit', gpu.oversizeTextures ?? null, 0, '<=', 'textures', 'high', 'The device cannot load these.'));
  c.push(check('memory', 'jsHeapPeakMb', 'JavaScript heap peak', memory.jsHeapPeakMb, T.memory.jsHeapPeakMb, '<=', 'MB', 'high', 'Heap use is close to the same on any Chrome.'));
  c.push(check('memory', 'gpuEstPeakMb', 'GPU memory estimate peak', memory.gpuEstPeakMb, T.memory.gpuEstPeakMb, '<=', 'MB', 'medium', 'Estimated from texture, buffer and renderbuffer sizes. Drivers add overhead.'));
  c.push(check('memory', 'combinedPeakMb', 'Heap plus GPU estimate peak', memory.combinedPeakMb, T.memory.combinedPeakMb, '<=', 'MB', 'medium', 'Both share the same 1 GB of free RAM on the device.'));
  c.push(check('memory', 'heapGrowthMbPerMin', 'Heap growth during steady play', memory.heapGrowthMbPerMin, T.memory.heapGrowthMbPerMin, '<=', 'MB/min', 'high', 'Steady growth means a leak or no cleanup.'));
  c.push(check('load', 'transferMb', 'Downloaded on a cold load', load.transferMb, T.load.transferMb, '<=', 'MB', 'high', exact));
  c.push(check('load', 'requests', 'Requests on a cold load', load.requests, T.load.requests, '<=', 'requests', 'high', exact));
  c.push(check('load', 'firstDrawMs', 'Time to first WebGL draw', load.firstDrawMs, T.load.firstDrawMs, '<=', 'ms', 'low', `Depends on the emulated network (${net.name}) and CPU.`));
  c.push(check('load', 'timeToSmoothMs', 'Time until frames are steady', load.timeToSmoothMs, T.load.timeToSmoothMs, '<=', 'ms', 'low', timingWhy));

  return {
    tool: 'shade-device-lab',
    version: 1,
    url: a.url,
    when: new Date().toISOString(),
    device: { id: profile.id, name: profile.name },
    emulation: {
      viewport: profile.emulation.viewport, dpr: profile.emulation.dpr, isMobile: !!profile.emulation.isMobile, userAgent: ua,
      network: net, cpuRate: r2(cpuRate), cpuMode, hostBenchMs, effectiveCpuRate: effectiveRate, webglShim: !!(a.shim && profile.emulation.webglShim), heapCapMb: heapCap,
    },
    load, play, drift, gpu, memory,
    phases: phases.map(({ wa, wb, ...p }) => p),
    cpuProfile: cpuProfile ? summarizeCpuProfile(cpuProfile) : null,
    checks: c,
    errors,
  };
}

main().catch((e) => { console.error(e); process.exit(1); });
