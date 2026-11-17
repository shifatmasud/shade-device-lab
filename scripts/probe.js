// shade-device-lab page probe. Injected before any page script runs.
// It records frame times, long tasks, long animation frames and the page's WebGL workload
// (draw calls, triangles, canvas pixels, estimated GPU memory, shader link time).
// Config arrives as window.__SDL_CFG.
(() => {
  if (window.__sdl) return;
  const cfg = window.__SDL_CFG || {};
  const now = () => performance.now();
  const MAX_FRAMES = cfg.maxFrames || 250000;
  const MB = 1024 * 1024;

  const S = (window.__sdl = {
    frames: [], // [t, drawsInPrevFrame, trisInPrevFrame, maxCanvasPixels]
    marks: [],
    longTasks: [], // [start, duration]
    loaf: [],
    firstDrawAt: null,
    realRenderer: null,
    realVendor: null,
    gl: {
      contexts: 0, draws: 0, tris: 0, programs: 0, linkCount: 0, linkMs: 0, compileMs: 0,
      texBytes: 0, bufBytes: 0, rbBytes: 0, textures: 0, oversizeTextures: 0, largestTexture: 0,
      upBytes: 0, // bytes sent CPU -> GPU (texture and buffer uploads), for the GPU estimate
    },
    canvases: new Set(),
    mark(name) { const t = now(); S.marks.push({ name, t }); return t; },
    snapshot() {
      const g = S.gl;
      return { gpuEstMb: (g.texBytes + g.bufBytes + g.rbBytes) / MB, texMb: g.texBytes / MB, bufMb: g.bufBytes / MB, rbMb: g.rbBytes / MB, textures: g.textures };
    },
    dump() {
      const nav = performance.getEntriesByType('navigation')[0];
      const paints = {};
      for (const p of performance.getEntriesByType('paint')) paints[p.name] = p.startTime;
      return {
        frames: S.frames, marks: S.marks, longTasks: S.longTasks, loaf: S.loaf, firstDrawAt: S.firstDrawAt,
        realRenderer: S.realRenderer, realVendor: S.realVendor, gl: { ...S.gl }, snapshot: S.snapshot(),
        nav: nav ? { ttfb: nav.responseStart, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, transferSize: nav.transferSize } : null,
        paints, now: now(),
      };
    },
  });

  // ---- Frame sampler: one rAF loop, registered first, so each callback sees the previous frame's GL work.
  let prevDraws = 0, prevTris = 0, prevUp = 0;
  function loop(t) {
    const g = S.gl;
    let px = 0;
    for (const c of S.canvases) { const p = (c.width || 0) * (c.height || 0); if (p > px) px = p; }
    if (S.frames.length < MAX_FRAMES) S.frames.push([Math.round(t * 10) / 10, g.draws - prevDraws, g.tris - prevTris, px, g.upBytes - prevUp]);
    prevDraws = g.draws; prevTris = g.tris; prevUp = g.upBytes;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---- Main-thread observers
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) S.longTasks.push([e.startTime, e.duration]); })
      .observe({ type: 'longtask', buffered: true });
  } catch (e) { /* not supported */ }
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        S.loaf.push({
          t: e.startTime, d: e.duration, block: e.blockingDuration || 0,
          scripts: (e.scripts || []).map((s) => ({ src: s.sourceURL || '', fn: s.sourceFunctionName || '', inv: s.invoker || '', d: s.duration })),
        });
        if (S.loaf.length > 20000) S.loaf.shift();
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch (e) { /* not supported */ }

  // ---- Navigator overrides (only values read from the real device)
  const nav = cfg.navigator || {};
  if (nav.hardwareConcurrency) Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => nav.hardwareConcurrency, configurable: true });
  if (nav.deviceMemory) Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => nav.deviceMemory, configurable: true });

  // ---- WebGL instrumentation
  const shim = cfg.shim || null;
  const P = { MAX_TEXTURE_SIZE: 0x0d33, MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c, MAX_RENDERBUFFER_SIZE: 0x84e8, MAX_SAMPLES: 0x8d57, UNMASKED_VENDOR: 0x9245, UNMASKED_RENDERER: 0x9246 };
  const SIZED = {
    0x8058: 4, 0x8051: 3, 0x881a: 8, 0x8814: 16, 0x881b: 6, 0x8815: 12, 0x8229: 1, 0x822b: 2, 0x822d: 2, 0x822f: 4,
    0x822e: 4, 0x8230: 8, 0x81a5: 2, 0x81a6: 4, 0x88f0: 4, 0x8cac: 4, 0x8cad: 8, 0x8c43: 4, 0x8c41: 3, 0x8c3a: 4, 0x8059: 4,
    0x8d62: 2, 0x8056: 2, 0x8057: 2, 0x8d48: 1, 0x8232: 1, 0x8236: 4, 0x8d70: 16, 0x8d7c: 4, 0x8d8e: 4,
  };
  function bpp(fmt, type) {
    if (SIZED[fmt]) return SIZED[fmt];
    const f = type === 0x1406 ? 4 : type === 0x140b || type === 0x8d61 ? 2 : 1;
    switch (fmt) {
      case 0x1908: return 4 * f; // RGBA
      case 0x1907: return 3 * f; // RGB
      case 0x1909: case 0x1906: case 0x1903: return 1 * f; // LUMINANCE, ALPHA, RED
      case 0x190a: case 0x8227: return 2 * f; // LUMINANCE_ALPHA, RG
      case 0x1902: case 0x84f9: return 4; // DEPTH, DEPTH_STENCIL
      default: return 4;
    }
  }
  const CUBE_FACES = [0x8515, 0x8516, 0x8517, 0x8518, 0x8519, 0x851a];
  const texInfo = new WeakMap(); // texture -> { bytes, faces:{}, mips }
  const bufInfo = new WeakMap();
  const rbInfo = new WeakMap();
  const st = (ctx) => ctx.__sdl || (ctx.__sdl = { unit: 0x84c0, tex: {}, buf: {}, rb: null });
  function boundTex(ctx, target) {
    const t = CUBE_FACES.includes(target) ? 0x8513 : target;
    return st(ctx).tex[st(ctx).unit + ':' + t];
  }
  function setTexBytes(tex, faceKey, bytes, side) {
    if (!tex) return;
    let info = texInfo.get(tex);
    if (!info) { info = { bytes: 0, faces: {}, mips: false }; texInfo.set(tex, info); S.gl.textures++; }
    const old = info.bytes;
    info.faces[faceKey] = bytes;
    let sum = 0; for (const k in info.faces) sum += info.faces[k];
    info.bytes = info.mips ? Math.round(sum * 4 / 3) : sum;
    S.gl.texBytes += info.bytes - old;
    if (side) {
      if (side > S.gl.largestTexture) S.gl.largestTexture = side;
      if (shim && shim.maxTextureSize && side > shim.maxTextureSize) S.gl.oversizeTextures++;
    }
  }
  function trisFor(mode, count, inst) {
    const n = mode === 4 ? Math.floor(count / 3) : mode === 5 || mode === 6 ? Math.max(0, count - 2) : 0;
    return n * (inst || 1);
  }
  function onDraw(mode, count, inst) {
    const g = S.gl; g.draws++; g.tris += trisFor(mode, count, inst);
    if (S.firstDrawAt === null) S.firstDrawAt = now();
  }
  function srcSize(src) {
    if (!src) return [0, 0];
    return [src.videoWidth || src.naturalWidth || src.displayWidth || src.width || 0, src.videoHeight || src.naturalHeight || src.displayHeight || src.height || 0];
  }

  function instrument(proto) {
    if (!proto || proto.__sdlDone) return;
    proto.__sdlDone = true;
    const wrap = (name, make) => { const orig = proto[name]; if (typeof orig === 'function') proto[name] = make(orig); };
    const origGetParameter = proto.getParameter;
    proto.__sdlOrigGetParameter = origGetParameter;

    wrap('getParameter', (orig) => function (p) {
      const v = orig.call(this, p);
      if (!shim) return v;
      switch (p) {
        case P.UNMASKED_RENDERER: if (S.realRenderer === null) S.realRenderer = v; return shim.renderer || v;
        case P.UNMASKED_VENDOR: if (S.realVendor === null) S.realVendor = v; return shim.vendor || v;
        case P.MAX_TEXTURE_SIZE: case P.MAX_CUBE_MAP_TEXTURE_SIZE: case P.MAX_RENDERBUFFER_SIZE:
          return shim.maxTextureSize ? Math.min(v, shim.maxTextureSize) : v;
        case P.MAX_SAMPLES: return shim.maxSamples ? Math.min(v, shim.maxSamples) : v;
        default: return v;
      }
    });

    wrap('activeTexture', (orig) => function (u) { st(this).unit = u; return orig.call(this, u); });
    wrap('bindTexture', (orig) => function (target, tex) { st(this).tex[st(this).unit + ':' + target] = tex; return orig.apply(this, arguments); });
    wrap('texImage2D', (orig) => function (target, level, ifmt) {
      const r = orig.apply(this, arguments);
      { let uw, uh, ut; if (arguments.length === 6) { [uw, uh] = srcSize(arguments[5]); ut = arguments[4]; } else { uw = arguments[3]; uh = arguments[4]; ut = arguments[7]; }
        if (arguments.length === 6 || arguments[8] != null) S.gl.upBytes += (uw * uh * bpp(ifmt, ut)) || 0; }
      if (level === 0) {
        let w, h, fmt, type;
        if (arguments.length === 6) { [w, h] = srcSize(arguments[5]); fmt = arguments[3]; type = arguments[4]; }
        else { w = arguments[3]; h = arguments[4]; fmt = arguments[6]; type = arguments[7]; }
        const key = CUBE_FACES.includes(target) ? 'f' + target : 'f';
        setTexBytes(boundTex(this, target), key, w * h * bpp(ifmt, type), Math.max(w, h));
        void fmt;
      }
      return r;
    });
    wrap('texImage3D', (orig) => function (target, level, ifmt, w, h, d, border, fmt, type) {
      const r = orig.apply(this, arguments);
      if (arguments[9] != null) S.gl.upBytes += (w * h * d * bpp(ifmt, type)) || 0;
      if (level === 0) setTexBytes(boundTex(this, target), 'f', w * h * d * bpp(ifmt, type), Math.max(w, h));
      return r;
    });
    wrap('texStorage2D', (orig) => function (target, levels, ifmt, w, h) {
      const r = orig.apply(this, arguments);
      const faces = target === 0x8513 ? 6 : 1;
      setTexBytes(boundTex(this, target), 'f', Math.round(w * h * bpp(ifmt) * faces * (levels > 1 ? 4 / 3 : 1)), Math.max(w, h));
      return r;
    });
    wrap('texStorage3D', (orig) => function (target, levels, ifmt, w, h, d) {
      const r = orig.apply(this, arguments);
      setTexBytes(boundTex(this, target), 'f', Math.round(w * h * d * bpp(ifmt) * (levels > 1 ? 4 / 3 : 1)), Math.max(w, h));
      return r;
    });
    wrap('compressedTexImage2D', (orig) => function (target, level, ifmt, w, h) {
      const r = orig.apply(this, arguments);
      if (level === 0) {
        const data = arguments[6];
        const bytes = data && data.byteLength ? data.byteLength : w * h;
        const key = CUBE_FACES.includes(target) ? 'f' + target : 'f';
        setTexBytes(boundTex(this, target), key, bytes, Math.max(w, h));
      }
      return r;
    });
    // Per-frame uploads (texture streaming, video, dynamic buffers). Sizes are estimates from format and type.
    wrap('texSubImage2D', (orig) => function (target, level) {
      const r = orig.apply(this, arguments);
      let w, h, fmt, type;
      if (arguments.length === 7) { [w, h] = srcSize(arguments[6]); fmt = arguments[4]; type = arguments[5]; }
      else { w = arguments[4]; h = arguments[5]; fmt = arguments[6]; type = arguments[7]; }
      S.gl.upBytes += (w * h * bpp(fmt, type)) || 0;
      return r;
    });
    wrap('texSubImage3D', (orig) => function (target, level, x, y, z, w, h, d, fmt, type) {
      const r = orig.apply(this, arguments);
      S.gl.upBytes += (w * h * d * bpp(fmt, type)) || 0;
      return r;
    });
    wrap('compressedTexSubImage2D', (orig) => function () {
      const r = orig.apply(this, arguments);
      const data = arguments[8]; S.gl.upBytes += (data && data.byteLength) || 0;
      return r;
    });
    wrap('bufferSubData', (orig) => function (target, dst, data, srcOffset, length) {
      const r = orig.apply(this, arguments);
      const bpe = (data && data.BYTES_PER_ELEMENT) || 1;
      S.gl.upBytes += length ? length * bpe : data ? Math.max(0, (data.byteLength || 0) - (srcOffset || 0) * bpe) : 0;
      return r;
    });
    wrap('generateMipmap', (orig) => function (target) {
      const tex = boundTex(this, target);
      const info = tex && texInfo.get(tex);
      if (info && !info.mips) { info.mips = true; const old = info.bytes; info.bytes = Math.round(old * 4 / 3); S.gl.texBytes += info.bytes - old; }
      return orig.apply(this, arguments);
    });
    wrap('deleteTexture', (orig) => function (tex) {
      const info = tex && texInfo.get(tex);
      if (info) { S.gl.texBytes -= info.bytes; S.gl.textures--; texInfo.delete(tex); }
      return orig.apply(this, arguments);
    });

    wrap('bindBuffer', (orig) => function (target, buf) { st(this).buf[target] = buf; return orig.apply(this, arguments); });
    wrap('bufferData', (orig) => function (target, data, usage, srcOffset, length) {
      const r = orig.apply(this, arguments);
      const buf = st(this).buf[target];
      if (buf) {
        let bytes = typeof data === 'number' ? data : data ? data.byteLength || 0 : 0;
        if (length) bytes = length * (data && data.BYTES_PER_ELEMENT ? data.BYTES_PER_ELEMENT : 1);
        if (typeof data !== 'number') S.gl.upBytes += bytes;
        const old = bufInfo.get(buf) || 0;
        bufInfo.set(buf, bytes);
        S.gl.bufBytes += bytes - old;
      }
      return r;
    });
    wrap('deleteBuffer', (orig) => function (buf) {
      const old = buf ? bufInfo.get(buf) || 0 : 0;
      if (old) { S.gl.bufBytes -= old; bufInfo.delete(buf); }
      return orig.apply(this, arguments);
    });

    wrap('bindRenderbuffer', (orig) => function (target, rb) { st(this).rb = rb; return orig.apply(this, arguments); });
    const setRb = (ctx, bytes) => {
      const rb = st(ctx).rb; if (!rb) return;
      const old = rbInfo.get(rb) || 0; rbInfo.set(rb, bytes); S.gl.rbBytes += bytes - old;
    };
    wrap('renderbufferStorage', (orig) => function (target, fmt, w, h) { const r = orig.apply(this, arguments); setRb(this, w * h * bpp(fmt)); return r; });
    wrap('renderbufferStorageMultisample', (orig) => function (target, samples, fmt, w, h) { const r = orig.apply(this, arguments); setRb(this, w * h * bpp(fmt) * Math.max(1, samples)); return r; });
    wrap('deleteRenderbuffer', (orig) => function (rb) {
      const old = rb ? rbInfo.get(rb) || 0 : 0;
      if (old) { S.gl.rbBytes -= old; rbInfo.delete(rb); }
      return orig.apply(this, arguments);
    });

    wrap('drawArrays', (orig) => function (mode, first, count) { onDraw(mode, count, 1); return orig.apply(this, arguments); });
    wrap('drawElements', (orig) => function (mode, count) { onDraw(mode, count, 1); return orig.apply(this, arguments); });
    wrap('drawArraysInstanced', (orig) => function (mode, first, count, inst) { onDraw(mode, count, inst); return orig.apply(this, arguments); });
    wrap('drawElementsInstanced', (orig) => function (mode, count, type, offset, inst) { onDraw(mode, count, inst); return orig.apply(this, arguments); });
    wrap('drawRangeElements', (orig) => function (mode, start, end, count) { onDraw(mode, count, 1); return orig.apply(this, arguments); });

    wrap('createProgram', (orig) => function () { S.gl.programs++; return orig.apply(this, arguments); });
    wrap('deleteProgram', (orig) => function (p) { if (p) S.gl.programs--; return orig.apply(this, arguments); });
    wrap('compileShader', (orig) => function () { const t = now(); const r = orig.apply(this, arguments); S.gl.compileMs += now() - t; return r; });
    wrap('linkProgram', (orig) => function () { const t = now(); const r = orig.apply(this, arguments); S.gl.linkMs += now() - t; S.gl.linkCount++; return r; });
    // The first status query after a link blocks until the driver finishes compiling: count that wait too.
    wrap('getProgramParameter', (orig) => function () { const t = now(); const r = orig.apply(this, arguments); S.gl.linkMs += now() - t; return r; });
    wrap('getShaderParameter', (orig) => function () { const t = now(); const r = orig.apply(this, arguments); S.gl.compileMs += now() - t; return r; });
  }

  function instrumentExt(ext, name) {
    if (!ext || ext.__sdlDone) return ext;
    ext.__sdlDone = true;
    if (name === 'ANGLE_instanced_arrays') {
      const a = ext.drawArraysInstancedANGLE, e = ext.drawElementsInstancedANGLE;
      ext.drawArraysInstancedANGLE = function (mode, first, count, inst) { onDraw(mode, count, inst); return a.apply(this, arguments); };
      ext.drawElementsInstancedANGLE = function (mode, count, type, offset, inst) { onDraw(mode, count, inst); return e.apply(this, arguments); };
    }
    if (name === 'WEBGL_multi_draw') {
      for (const fn of ['multiDrawArraysWEBGL', 'multiDrawElementsWEBGL']) {
        const orig = ext[fn]; if (!orig) continue;
        ext[fn] = function () { const drawcount = arguments[arguments.length - 1]; for (let i = 0; i < drawcount; i++) onDraw(0, 0, 1); return orig.apply(this, arguments); };
      }
    }
    return ext;
  }

  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    instrument(C.prototype);
    const ge = C.prototype.getExtension;
    C.prototype.getExtension = function (name) { return instrumentExt(ge.call(this, name), name); };
  }

  function onContext(canvas, ctx, kind) {
    if (!ctx || !/webgl/i.test(kind) || ctx.__sdlSeen) return;
    ctx.__sdlSeen = true;
    S.gl.contexts++;
    S.canvases.add(canvas);
    try {
      const gp = Object.getPrototypeOf(ctx).__sdlOrigGetParameter;
      const ext = ctx.getExtension('WEBGL_debug_renderer_info');
      if (ext && gp) { S.realRenderer = gp.call(ctx, P.UNMASKED_RENDERER); S.realVendor = gp.call(ctx, P.UNMASKED_VENDOR); }
    } catch (e) { /* ignore */ }
  }
  for (const C of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    if (!C) continue;
    const gc = C.prototype.getContext;
    C.prototype.getContext = function (kind) { const ctx = gc.apply(this, arguments); onContext(this, ctx, String(kind)); return ctx; };
  }
})();
