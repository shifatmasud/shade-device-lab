// shade-device-lab CPU benchmark. The same code runs on the real device (docs/index.html)
// and in the cloud browser (scripts/profile.mjs). The ratio of the two times sets the CPU slowdown.
// It is single-threaded JavaScript: math, objects, sorting, typed arrays and JSON, like a game's main thread.
function sdlBench(runs) {
  runs = runs || 7;
  function once() {
    const t0 = performance.now();
    let x = 0;
    for (let i = 1; i < 2e6; i++) x += Math.sqrt(i) * Math.sin(i);
    const arr = [];
    for (let i = 0; i < 1e5; i++) arr.push({ id: i, v: (i * 7919) % 1000, s: 'n' + (i % 100) });
    arr.sort((a, b) => a.v - b.v || a.id - b.id);
    const m = new Float32Array(16 * 2e4);
    for (let k = 0; k < 3; k++) for (let i = 0; i < m.length; i += 16) for (let j = 0; j < 16; j++) m[i + j] = m[i + j] * 0.5 + j * k;
    const back = JSON.parse(JSON.stringify(arr.slice(0, 2e4)));
    const t = performance.now() - t0;
    if (x === 42 && back.length < 0 && m[0] < 0) console.log(x);
    return t;
  }
  once();
  const times = [];
  for (let i = 0; i < runs; i++) times.push(once());
  times.sort((a, b) => a - b);
  return Math.round(times[Math.floor(times.length / 2)] * 10) / 10;
}
if (typeof module !== 'undefined') module.exports = { sdlBench };
