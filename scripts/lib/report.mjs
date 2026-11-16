// Markdown report for one run.
const fmt = (v) => (v === null || v === undefined ? '-' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(v));

export function renderReport(r) {
  const L = [];
  const e = r.emulation;
  L.push(`# Device run: ${r.device.name}`);
  L.push('');
  L.push(`- **Page:** ${r.url}`);
  L.push(`- **When:** ${r.when}`);
  L.push(`- **Screen:** ${e.viewport.width} x ${e.viewport.height} CSS px at pixel ratio ${e.dpr}${e.isMobile ? ', mobile, touch' : ''}`);
  L.push(`- **CPU:** ${e.cpuRate}x slower (${e.cpuMode}). Checked under load: ${fmt(e.effectiveCpuRate)}x.`);
  L.push(`- **Network:** ${e.network.name}${e.network.down ? ` (${e.network.down} Mbps down, ${e.network.up} Mbps up, ${e.network.rtt} ms)` : ''}, cold cache`);
  L.push(`- **GPU:** real renderer was "${r.gpu.realRenderer || 'unknown'}"${r.gpu.softwareGpu ? ' (software, so frame times are rough)' : ''}. The page was told: "${r.gpu.spoofedRenderer || 'not spoofed'}".`);
  if (e.heapCapMb) L.push(`- **Heap cap:** ${e.heapCapMb} MB`);
  L.push('');

  const counts = { pass: 0, fail: 0, 'n/a': 0 };
  for (const c of r.checks) counts[c.result]++;
  L.push(`## Scorecard: ${counts.pass} pass, ${counts.fail} fail, ${counts['n/a']} not measured`);
  L.push('');
  L.push('Confidence says how much a number from this cloud browser holds on the real device. High = counted work, the same on any device. Low = timing on different hardware.');
  L.push('');
  L.push('| Area | Check | Value | Target | Result | Confidence |');
  L.push('|---|---|---|---|---|---|');
  for (const c of r.checks) L.push(`| ${c.area} | ${c.label} | ${fmt(c.value)} ${c.unit} | ${c.op} ${fmt(c.target)} | ${c.result.toUpperCase()} | ${c.confidence} |`);
  L.push('');

  L.push('## Phases');
  L.push('');
  L.push('| Phase | Seconds | Avg FPS | p50 ms | p95 ms | p99 ms | Hitches | Long tasks | Main thread busy | Draws p95 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const p of r.phases) {
    const f = p.frames;
    L.push(`| ${p.name} | ${fmt(p.seconds)} | ${fmt(f && f.avgFps)} | ${fmt(f && f.frameMs.p50)} | ${fmt(f && f.frameMs.p95)} | ${fmt(f && f.frameMs.p99)} | ${fmt(f && f.hitches)} | ${fmt(p.longTasks.count)} | ${p.mainThreadBusyPct == null ? '-' : fmt(p.mainThreadBusyPct) + '%'} | ${fmt(f && f.drawsPerFrame && f.drawsPerFrame.p95)} |`);
  }
  L.push('');
  if (r.drift) {
    L.push(`Steady play, first third vs last third: p50 ${fmt(r.drift.firstThirdP50Ms)} -> ${fmt(r.drift.lastThirdP50Ms)} ms, p95 ${fmt(r.drift.firstThirdP95Ms)} -> ${fmt(r.drift.lastThirdP95Ms)} ms. Heap growth ${fmt(r.drift.heapGrowthMbPerMin)} MB/min, GPU estimate growth ${fmt(r.drift.gpuGrowthMbPerMin)} MB/min.`);
    L.push('');
  }

  const ld = r.load;
  L.push('## Load');
  L.push('');
  L.push(`- ${fmt(ld.transferMb)} MB in ${fmt(ld.requests)} requests (${fmt(ld.failedRequests)} failed). Last byte at ${fmt(ld.lastByteMs)} ms.`);
  L.push(`- First byte ${fmt(ld.ttfbMs)} ms, first paint ${fmt(ld.fcpMs)} ms, load event ${fmt(ld.loadEventMs)} ms, first WebGL draw ${fmt(ld.firstDrawMs)} ms, steady frames from ${fmt(ld.timeToSmoothMs)} ms.`);
  L.push(`- By type: ${Object.entries(ld.byTypeMb).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v} MB`).join(', ') || '-'}`);
  if (ld.error) L.push(`- Load problem: ${ld.error}`);
  L.push('');
  if (ld.largest.length) {
    L.push('Largest files:');
    L.push('');
    for (const f of ld.largest) L.push(`- ${f.file} (${f.type}): ${f.mb} MB`);
    L.push('');
  }

  const g = r.gpu;
  L.push('## GPU work (counted)');
  L.push('');
  L.push(`- Draw calls per frame: p50 ${fmt(g.drawsPerFrame && g.drawsPerFrame.p50)}, p95 ${fmt(g.drawsPerFrame && g.drawsPerFrame.p95)}, max ${fmt(g.drawsPerFrame && g.drawsPerFrame.max)}`);
  L.push(`- Triangles per frame: p50 ${fmt(g.trisPerFrame && g.trisPerFrame.p50)}, p95 ${fmt(g.trisPerFrame && g.trisPerFrame.p95)}, max ${fmt(g.trisPerFrame && g.trisPerFrame.max)}`);
  L.push(`- Canvas pixels: ${fmt(g.canvasPixelsMax)}. Shader programs: ${fmt(g.programs)} (${fmt(g.linkCount)} links, ${fmt(g.shaderLinkMs)} ms blocked, compile ${fmt(g.shaderCompileMs)} ms).`);
  L.push(`- Textures: ${fmt(g.textures)}, largest ${fmt(g.largestTexturePx)} px, over the device limit: ${fmt(g.oversizeTextures)}.`);
  L.push(`- Software GPU load on the cloud machine during play: ${fmt(g.gpuProcessCoresPlay)} CPU cores (only useful to compare runs).`);
  L.push('');

  const m = r.memory;
  L.push('## Memory');
  L.push('');
  L.push(`- JavaScript heap peak ${fmt(m.jsHeapPeakMb)} MB, GPU estimate peak ${fmt(m.gpuEstPeakMb)} MB, together ${fmt(m.combinedPeakMb)} MB.`);
  if (m.endGpu) L.push(`- GPU estimate at the end: textures ${fmt(m.endGpu.texMb)} MB, buffers ${fmt(m.endGpu.bufMb)} MB, renderbuffers ${fmt(m.endGpu.rbMb)} MB.`);
  L.push(`- Cloud process memory (not the device): renderer ${fmt(m.hostRendererRssPeakMb)} MB, GPU process ${fmt(m.hostGpuProcessRssPeakMb)} MB.`);
  L.push('');

  if (r.play.topScripts.length) {
    L.push('## Scripts in slow frames during play');
    L.push('');
    for (const s of r.play.topScripts) L.push(`- ${s.script}: ${s.ms} ms over ${s.count} slow frames (longest ${s.longestMs} ms)`);
    L.push('');
  }
  if (r.cpuProfile) {
    L.push(`## CPU profile, steady phase (${fmt(r.cpuProfile.totalMs)} ms sampled)`);
    L.push('');
    for (const t of r.cpuProfile.top) L.push(`- ${t.fn}: ${t.selfMs} ms (${t.pct}%)`);
    L.push('');
  }
  if (r.errors.length) {
    L.push('## Errors');
    L.push('');
    for (const x of r.errors.slice(0, 30)) L.push(`- ${x}`);
    L.push('');
  }
  L.push('## What this run cannot tell you');
  L.push('');
  L.push('- It does not run on the real GPU. WebGL ran on SwiftShader, a software renderer on the cloud CPU. GPU limits, the renderer name and the screen are copied. GPU speed, drivers and heat are not.');
  L.push('- CPU slowdown makes the whole page slower by one factor. It does not copy the device\'s cores, caches or how the phone slows down when it gets hot.');
  L.push('- Memory numbers are what the page uses. The cloud machine does not run out of RAM like a device with 1 GB free, and Android may kill the tab sooner. Use --heap-cap-mb to find heap crashes.');
  L.push('- Battery drain, power and device temperature are not measured.');
  L.push('- To confirm, run the same page on the real device (Chrome remote debugging, or the FPS meter) and compare.');
  L.push('');
  return L.join('\n');
}
