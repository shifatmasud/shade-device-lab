// Turns raw probe + CDP data into phase stats and target checks.

export function stats(arr) {
  if (!arr || !arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
  return { n: arr.length, mean: r1(mean), p50: r1(q(0.5)), p90: r1(q(0.9)), p95: r1(q(0.95)), p99: r1(q(0.99)), max: r1(s[s.length - 1]), sd: r1(sd) };
}
export const r1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
export const r2 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 100) / 100);

export function shortUrl(u) {
  if (!u) return '';
  try { const x = new URL(u); return (x.pathname.split('/').pop() || x.pathname || x.host).slice(0, 80); } catch { return String(u).slice(0, 80); }
}

// Frame stats for frames whose timestamps fall in [a, b).
export function frameStats(frames, a, b, budgetMs, hitchMs = 100) {
  const fr = frames.filter((f) => f[0] >= a && f[0] < b);
  if (fr.length < 3) return null;
  const deltas = [];
  for (let i = 1; i < fr.length; i++) deltas.push(fr[i][0] - fr[i - 1][0]);
  const total = deltas.reduce((x, y) => x + y, 0);
  let jit = 0;
  for (let i = 1; i < deltas.length; i++) jit += Math.abs(deltas[i] - deltas[i - 1]);
  const hitches = deltas.filter((d) => d > hitchMs).length;
  const draws = fr.slice(1).map((f) => f[1]);
  const tris = fr.slice(1).map((f) => f[2]);
  return {
    frames: fr.length,
    seconds: r1(total / 1000),
    avgFps: r1(deltas.length / (total / 1000)),
    frameMs: stats(deltas),
    overBudgetPct: r1((100 * deltas.filter((d) => d > budgetMs).length) / deltas.length),
    hitches,
    hitchesPerMin: r1(hitches / (total / 60000)),
    jitterMs: r1(deltas.length > 1 ? jit / (deltas.length - 1) : 0),
    longestFrameMs: r1(Math.max(...deltas)),
    drawsPerFrame: stats(draws),
    trisPerFrame: stats(tris),
    canvasPixelsMax: Math.max(...fr.map((f) => f[3])),
  };
}

export function longTaskStats(longTasks, a, b) {
  const lt = longTasks.filter(([t]) => t >= a && t < b);
  const minutes = Math.max((b - a) / 60000, 1e-6);
  const tbt = lt.reduce((s, [, d]) => s + Math.max(0, d - 50), 0);
  return {
    count: lt.length,
    perMin: r1(lt.length / minutes),
    longestMs: r1(lt.length ? Math.max(...lt.map(([, d]) => d)) : 0),
    totalMs: r1(lt.reduce((s, [, d]) => s + d, 0)),
    blockingMs: r1(tbt),
    blockingMsPerMin: r1(tbt / minutes),
  };
}

export function topScripts(loaf, a, b, n = 10) {
  const agg = new Map();
  for (const f of loaf) {
    if (f.t < a || f.t >= b) continue;
    for (const s of f.scripts) {
      const key = `${s.fn || s.inv || '(anonymous)'} @ ${shortUrl(s.src)}`;
      const v = agg.get(key) || { script: key, ms: 0, count: 0, longestMs: 0 };
      v.ms += s.d; v.count++; v.longestMs = Math.max(v.longestMs, s.d);
      agg.set(key, v);
    }
  }
  return [...agg.values()].sort((x, y) => y.ms - x.ms).slice(0, n).map((v) => ({ ...v, ms: r1(v.ms), longestMs: r1(v.longestMs) }));
}

// Timeline rows: { t (ms since navigation), jsHeapMb, taskDur (s), gpuEstMb, rss: {...}, cpu: {...} }
export function timelineWindow(tl, a, b) { return tl.filter((x) => x.t >= a && x.t < b); }

export function busyPct(tl, a, b) {
  const w = timelineWindow(tl, a, b);
  if (w.length < 2) return null;
  const first = w[0], last = w[w.length - 1];
  const dt = (last.t - first.t) / 1000;
  if (dt <= 0 || first.taskDur == null) return null;
  return r1((100 * (last.taskDur - first.taskDur)) / dt);
}

export function procCores(tl, a, b, type) {
  const w = timelineWindow(tl, a, b).filter((x) => x.cpu && x.cpu[type] != null);
  if (w.length < 2) return null;
  const first = w[0], last = w[w.length - 1];
  const dt = (last.t - first.t) / 1000;
  return dt > 0 ? r2((last.cpu[type] - first.cpu[type]) / dt) : null;
}

export function slopePerMin(points) {
  // least squares slope of y over t (ms) -> units per minute
  if (points.length < 3) return null;
  const n = points.length;
  const mt = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  let num = 0, den = 0;
  for (const [t, y] of points) { num += (t - mt) * (y - my); den += (t - mt) ** 2; }
  return den ? r2((num / den) * 60000) : null;
}

export function summarizeCpuProfile(p, top = 15) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dts = p.timeDeltas || [];
  for (let i = 0; i < p.samples.length; i++) {
    const dt = (dts[i + 1] ?? dts[i] ?? 0) / 1000;
    self.set(p.samples[i], (self.get(p.samples[i]) || 0) + dt);
  }
  const agg = new Map();
  let total = 0;
  for (const [id, ms] of self) {
    const cf = byId.get(id).callFrame;
    const key = `${cf.functionName || '(anonymous)'} ${shortUrl(cf.url)}${cf.url ? ':' + (cf.lineNumber + 1) : ''}`.trim();
    agg.set(key, (agg.get(key) || 0) + ms);
    total += ms;
  }
  return {
    totalMs: r1(total),
    top: [...agg].sort((a, b) => b[1] - a[1]).slice(0, top).map(([fn, ms]) => ({ fn, selfMs: r1(ms), pct: r1((100 * ms) / total) })),
  };
}

export function check(area, id, label, value, target, op, unit, confidence, why) {
  let result = 'n/a';
  if (value !== null && value !== undefined && target !== null && target !== undefined) {
    result = (op === '>=' ? value >= target : value <= target) ? 'pass' : 'fail';
  }
  return { area, id, label, value, target, op, unit, result, confidence, why };
}
