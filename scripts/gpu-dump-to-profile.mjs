#!/usr/bin/env node
// Turn a chrome://gpu (or edge://gpu) text export into a clean device profile.
// Keeps only what the profiler needs. Drops IDs, LUIDs, display IDs, command lines and logs.
//
//   node scripts/gpu-dump-to-profile.mjs <about-gpu.txt> --id phone2 --name "My phone" [--free-ram-mb 1024] [--out profiles/phone2.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseGpuDump(text) {
  const field = (name) => { const m = new RegExp(`^${name.replace(/[.()]/g, '\\$&')}[ \\t]*:[ \\t]*(.*)$`, 'm').exec(text); return m ? m[1].trim() : null; };
  const has = (w) => new RegExp(`^\\*?\\s*${w}\\s*$`, 'm').test(text) || text.includes(`Applied Workarounds: ${w}`);
  const os = field('Operating system') || '';
  const isAndroid = /android/i.test(os);
  const display = /Display\[[^\]]*\]\s+bounds=\[\d+,\d+ (\d+)x(\d+)\],\s+workarea=\[\d+,\d+ (\d+)x(\d+)\],\s+scale=([\d.]+)/.exec(text);
  const texLimits = [...text.matchAll(/webgl_or_caps_max_texture_size_limit_(\d+)/g)].map((m) => Number(m[1]));
  const msaa4 = has('max_msaa_sample_count_4');
  const maxMsaa = Number(field('Max. MSAA samples')) || null;
  const ram = field('Total Physical Memory (Gb)');
  const cores = field('Hardware Concurrency');
  const refresh = field('Refresh Rate in Hz');
  // WebGPU: first real (non-CPU) adapter and its status line
  const webgpu = [];
  for (const m of text.matchAll(/^<(Integrated GPU|Discrete GPU|Unknown GPU)>\s+(\S+) backend - ([^\n]*)\n-+\n\n\[WebGPU Status\]\n-+\n\*\s+([^\n]*)/gm)) {
    webgpu.push({ backend: m[2], compatibilityMode: /Compatibility Mode/.test(m[3]), status: m[4].replace(/\s*\|\s*$/, '').trim() });
  }
  const chrome = field('Chrome version') || '';
  return {
    os: os.replace(/\s*\(kernel32[^)]*\)/, ''),
    isAndroid,
    browser: chrome.startsWith('Edg/') ? `Edge ${chrome.slice(4).split('.')[0]}` : `Chrome ${chrome.split('/')[1]?.split('.')[0] || '?'}`,
    browserMajor: Number((chrome.split('/')[1] || '').split('.')[0]) || null,
    model: field('Machine model name') || null,
    glRenderer: field('GL_RENDERER'),
    glVendor: field('GL_VENDOR'),
    glVersion: field('GL_VERSION'),
    angleBackend: field('Display type'),
    maxMsaaReported: maxMsaa,
    maxSamples: msaa4 ? Math.min(4, maxMsaa || 4) : maxMsaa,
    maxTextureSize: texLimits.length ? Math.min(...texLimits) : null,
    workarounds: {
      programDiskCacheDisabled: has('disable_program_disk_cache'),
      timestampQueriesDisabled: has('disable_timestamp_queries'),
      webglTimerQueryEnabled: has('enable_webgl_timer_query_extensions'),
      msaaIsSlow: has('msaa_is_slow'),
    },
    webgpu,
    display: display ? { cssWidth: +display[1], cssHeight: +display[2], workWidth: +display[3], workHeight: +display[4], dpr: +display[5] } : null,
    refreshHz: refresh ? Number(refresh) : null,
    totalRamGb: ram ? Number(ram) : null,
    logicalCores: cores ? Number(cores) : null,
  };
}

function defaultTargets(isPhone, viewport) {
  // Starting targets. Edit them. They are goals, not measured device limits.
  return {
    note: 'Starting targets. Change them to fit the project. The device has about 1 GB of free RAM, so the page should stay well under that.',
    smooth: isPhone
      ? { fpsFloor: 25, frameBudgetMs: 40, p95FrameMs: 50, p99FrameMs: 67, overBudgetPct: 10, jitterMs: 8, hitchesPerMin: 2, driftPct: 15 }
      : { fpsFloor: 30, frameBudgetMs: 33.3, p95FrameMs: 40, p99FrameMs: 50, overBudgetPct: 10, jitterMs: 6, hitchesPerMin: 2, driftPct: 15 },
    cpu: { mainThreadBusyPct: 70, longestTaskMs: 100, blockingMsPerMin: 1000 },
    gpu: isPhone
      ? { drawCallsP95: 150, trianglesP95: 250000, maxCanvasPixels: viewport.width * viewport.height, programs: 60, shaderLinkMs: 2000 }
      : { drawCallsP95: 250, trianglesP95: 500000, maxCanvasPixels: viewport.width * viewport.height, programs: 80, shaderLinkMs: 1500 },
    memory: { jsHeapPeakMb: 200, gpuEstPeakMb: 200, combinedPeakMb: 400, heapGrowthMbPerMin: 5 },
    load: isPhone
      ? { transferMb: 20, requests: 150, firstDrawMs: 20000, timeToSmoothMs: 30000 }
      : { transferMb: 20, requests: 150, firstDrawMs: 10000, timeToSmoothMs: 20000 },
  };
}

export function buildProfile(info, { id, name, freeRamMb }) {
  const phone = info.isAndroid;
  const d = info.display || (phone ? { cssWidth: 412, cssHeight: 915, dpr: 2.625 } : { cssWidth: 1366, cssHeight: 768, dpr: 1 });
  // The dump gives the screen, not the browser's visible area. These are estimates until calibrated.
  const viewport = phone
    ? { width: d.cssWidth, height: Math.round(d.cssHeight - 115) }
    : { width: d.workWidth || d.cssWidth, height: Math.round((d.workHeight || d.cssHeight) - 103) };
  const major = info.browserMajor || 130;
  const ua = phone
    ? `Mozilla/5.0 (Linux; Android ${(/Android (\d+)/.exec(info.os) || [])[1] || '10'}; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`
    : `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36${info.browser.startsWith('Edge') ? ` Edg/${major}.0.0.0` : ''}`;
  return {
    id, name,
    source: `Made from a ${info.browser} GPU page export on ${info.os}. Raw export not stored.`,
    hardware: {
      os: info.os, browser: info.browser, model: info.model,
      gpu: {
        renderer: info.glRenderer, vendor: info.glVendor, glVersion: info.glVersion, angleBackend: info.angleBackend,
        maxMsaaSamples: info.maxSamples, maxTextureSize: info.maxTextureSize, workarounds: info.workarounds, webgpu: info.webgpu,
      },
      cpu: { logicalCores: info.logicalCores },
      memory: { totalRamGb: info.totalRamGb, freeRamMb: freeRamMb ?? null },
      display: { ...d, refreshHz: info.refreshHz },
    },
    emulation: {
      viewport, viewportIsEstimate: true, screen: { width: d.cssWidth, height: d.cssHeight }, dpr: d.dpr,
      isMobile: phone, hasTouch: phone, userAgent: ua, network: phone ? '4g' : 'wifi', cpuThrottleFallback: phone ? 6 : 4, heapCapMb: null,
      webglShim: { renderer: info.glRenderer, vendor: info.glVendor, maxTextureSize: info.maxTextureSize, maxSamples: info.maxSamples },
      navigator: { hardwareConcurrency: info.logicalCores, deviceMemory: null },
    },
    calibration: { benchMs: null, measuredAt: null },
    targets: defaultTargets(phone, viewport),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const file = argv.find((x) => !x.startsWith('--') && !argv[argv.indexOf(x) - 1]?.startsWith('--'));
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  if (!file) { console.log('Usage: node scripts/gpu-dump-to-profile.mjs <about-gpu.txt> --id <id> --name <name> [--free-ram-mb N] [--out file]'); process.exit(1); }
  const info = parseGpuDump(fs.readFileSync(file, 'utf8'));
  const id = opt('--id') || (info.isAndroid ? 'phone' : 'desktop');
  const prof = buildProfile(info, { id, name: opt('--name') || id, freeRamMb: opt('--free-ram-mb') ? Number(opt('--free-ram-mb')) : null });
  const out = opt('--out');
  if (out) { fs.writeFileSync(out, JSON.stringify(prof, null, 2) + '\n'); console.log(`Wrote ${out}`); }
  else console.log(JSON.stringify(prof, null, 2));
  void ROOT;
}
