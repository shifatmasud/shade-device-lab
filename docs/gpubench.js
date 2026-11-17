// shade-device-lab GPU micro-benchmark. The same code runs on the real device (docs/index.html)
// and in the cloud browser (scripts/gpu-bench.mjs). It measures four basic GPU costs:
//   ref    : ms to shade 1 million pixels with a fixed reference shader (one 'reference megapixel')
//   tri    : ms per million small triangles (vertex and triangle setup work)
//   draw   : ms per draw call (driver and browser overhead per draw)
//   upload : ms per MB uploaded with texSubImage2D (CPU to GPU copies)
// Each cost is a slope: time(n2) - time(n1) over n2 - n1, so fixed overhead drops out.
// Timing uses a 1-pixel readPixels to wait for the GPU, because timer queries are off on Adreno 5xx.
(function (root) {
  const SIZE = 1024; // offscreen target: 1024 x 1024 = 1 MP
  const TRIS = 200000; // triangles per 'tri' unit
  const DRAWS = 100; // draw calls per 'draw' unit
  const UP = 1024; // upload texture side: 1024 x 1024 RGBA8 = 4 MB
  const UP_MB = (UP * UP * 4) / (1024 * 1024);

  // Reference fragment shader: 8 rounds of vec4 math plus one texture read. About 200 FP32 ops per pixel.
  // It stands in for a simple lit material. The game's shading is measured in multiples of it.
  const REF_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec4 uK; in vec2 vUv; out vec4 o;
void main() {
  vec4 v = vec4(vUv, uK.x, 1.0) + texture(uTex, vUv * 4.0);
  for (int i = 0; i < 8; i++) { v = fract(v * v * 0.5 + v.yzwx * 0.25 + uK); }
  o = v;
}`;
  const FULL_VS = `#version 300 es
out vec2 vUv;
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
  const TRI_VS = `#version 300 es
in vec2 aPos; uniform mat4 uM; out vec2 vUv;
void main() { vec4 p = uM * vec4(aPos, 0.0, 1.0); vUv = p.xy; gl_Position = p; }`;
  const DRAW_VS = `#version 300 es
in vec2 aPos; uniform vec2 uOff; out vec2 vUv;
void main() { vUv = aPos; gl_Position = vec4(aPos * 0.004 + uOff, 0.0, 1.0); }`;
  const FLAT_FS = `#version 300 es
precision mediump float; uniform vec4 uK; in vec2 vUv; out vec4 o; void main() { o = vec4(vUv, uK.x, 1.0); }`;
  const TEX_FS = `#version 300 es
precision mediump float; uniform sampler2D uTex; in vec2 vUv; out vec4 o; void main() { o = texture(uTex, vUv); }`;

  function create() {
    const canvas = (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(16, 16) : Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL 2 is not available');
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
    const P = { ref: prog(FULL_VS, REF_FS), tri: prog(TRI_VS, FLAT_FS), draw: prog(DRAW_VS, FLAT_FS), up: prog(DRAW_VS, TEX_FS) };

    // Render target
    const target = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, SIZE, SIZE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, SIZE, SIZE);

    // Small noise texture for the reference shader
    const noise = new Uint8Array(256 * 256 * 4); for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const ntex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, ntex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    // Many tiny triangles spread over the target (each well under one pixel), so vertex work dominates.
    const tv = new Float32Array(TRIS * 6);
    for (let i = 0; i < TRIS; i++) {
      const x = ((i * 7919) % 1000) / 500 - 1, y = ((i * 104729) % 997) / 498.5 - 1, d = 0.0005;
      tv.set([x, y, x + d, y, x, y + d], i * 6);
    }
    const triVao = gl.createVertexArray(); gl.bindVertexArray(triVao);
    const triBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, triBuf); gl.bufferData(gl.ARRAY_BUFFER, tv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const oneVao = gl.createVertexArray(); gl.bindVertexArray(oneVao);
    const oneBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, oneBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const emptyVao = gl.createVertexArray();

    // Upload texture
    const utex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, utex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, UP, UP);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const upData = new Uint8Array(UP * UP * 4);

    const px = new Uint8Array(4);
    let frame = 0;
    const sync = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return px[0]; };
    const M = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

    const units = {
      ref() { gl.useProgram(P.ref); gl.bindVertexArray(emptyVao); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, ntex); gl.uniform1i(gl.getUniformLocation(P.ref, 'uTex'), 0); gl.uniform4f(gl.getUniformLocation(P.ref, 'uK'), 0.1 + (frame++ % 7) * 1e-3, 0.11, 0.12, 0.13); gl.drawArrays(gl.TRIANGLES, 0, 3); },
      tri() { gl.useProgram(P.tri); gl.bindVertexArray(triVao); M[12] = (frame++ % 5) * 1e-4; gl.uniformMatrix4fv(gl.getUniformLocation(P.tri, 'uM'), false, M); gl.uniform4f(gl.getUniformLocation(P.tri, 'uK'), 0.5, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, TRIS * 3); },
      draw() { gl.useProgram(P.draw); gl.bindVertexArray(oneVao); const lo = gl.getUniformLocation(P.draw, 'uOff'), lk = gl.getUniformLocation(P.draw, 'uK'); for (let i = 0; i < DRAWS; i++) { gl.uniform2f(lo, (i % 10) * 0.1 - 0.5, ((i / 10) | 0) * 0.1 - 0.5); gl.uniform4f(lk, i * 0.01, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); } },
      upload() { upData[(frame++ * 4099) % upData.length] ^= 255; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, utex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, UP, UP, gl.RGBA, gl.UNSIGNED_BYTE, upData); gl.useProgram(P.up); gl.bindVertexArray(oneVao); gl.uniform1i(gl.getUniformLocation(P.up, 'uTex'), 0); gl.uniform2f(gl.getUniformLocation(P.up, 'uOff'), 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); },
    };

    function run(test, n) {
      const u = units[test]; if (!u) throw new Error('Unknown test ' + test);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, SIZE, SIZE);
      sync();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) u();
      sync();
      return performance.now() - t0;
    }
    let renderer = null;
    try { const e = gl.getExtension('WEBGL_debug_renderer_info'); renderer = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch (e) { /* ignore */ }
    return { run, renderer, consts: { SIZE, TRIS, DRAWS, UP_MB } };
  }

  const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Pick n so one run takes at least minMs, then time n and 3n a few times and take the slope.
  async function slope(b, test, opts) {
    const minMs = opts.minMs || 40, reps = opts.reps || 3, maxN = opts.maxN || 64;
    b.run(test, 1); // warm up (compile, first upload)
    let n = 1;
    while (n < maxN && b.run(test, n) < minMs) { n *= 2; await wait(0); }
    const t1 = [], t3 = [];
    for (let i = 0; i < reps; i++) { t1.push(b.run(test, n)); await wait(30); t3.push(b.run(test, 3 * n)); await wait(30); }
    const s = (median(t3) - median(t1)) / (2 * n);
    return { n, t1: median(t1), t3: median(t3), msPerUnit: Math.max(s, 1e-4) };
  }

  // Coefficients from per-unit slopes.
  function coefficients(units, consts) {
    const r = (x) => Math.round(x * 10000) / 10000;
    return {
      msPerRefMP: r(units.ref.msPerUnit / ((consts.SIZE * consts.SIZE) / 1e6)),
      msPerMTri: r((units.tri.msPerUnit / consts.TRIS) * 1e6),
      msPerDraw: r(units.draw.msPerUnit / consts.DRAWS),
      msPerUploadMB: r(units.upload.msPerUnit / consts.UP_MB),
    };
  }

  async function sdlGpuBench(opts) {
    opts = opts || {};
    const b = create();
    const units = {};
    for (const t of ['ref', 'tri', 'draw', 'upload']) {
      if (opts.onStatus) opts.onStatus('GPU test: ' + t);
      units[t] = await slope(b, t, opts);
      await wait(100);
    }
    return { sdlGpuBench: 1, renderer: b.renderer, measuredAt: new Date().toISOString(), coefficients: coefficients(units, b.consts), units, consts: b.consts };
  }

  root.sdlGpuBench = sdlGpuBench;
  root.sdlGpuBenchCreate = create;
  root.sdlGpuBenchCoefficients = coefficients;
})(typeof window !== 'undefined' ? window : globalThis);
