---
name: shade-device-lab
description: Use when you need to check how any web game, 3D site or web app loads and runs on Shifat's low-end phone or laptop. Runs the page in a cloud Chromium set up like the device, plays it with scripted input, scores load, CPU, GPU work, memory and smoothness against targets, and gives an FPS estimate range for the real device (always labeled as an estimate, never as measured FPS).
---

# Shade device lab

This skill lets any agent test a browser game or 3D site as if it ran on one of Shifat's two devices. You get a report with pass or fail on each target, plus raw numbers to compare before and after a change.

The goal is smooth play on weak hardware. The targets cover the whole path: download, load, first frame, play, and long play.

## The two devices

| | Phone (`phone`) | Laptop (`desktop`) |
|---|---|---|
| Device | Samsung Galaxy M02s (SM-M025F), Android 10, Chrome 155 | Windows 10 laptop, Edge 155 |
| GPU | Qualcomm Adreno 506, WebGL 2 through ANGLE on OpenGL ES | Intel UHD Graphics 600, WebGL 2 through ANGLE on Direct3D 11 |
| Screen | 412 x 915 CSS px, pixel ratio 1.75 | 1366 x 768, pixel ratio 1, 60 Hz |
| CPU | Cores not known yet | 2 logical cores |
| RAM | About 1 GB free | 3 GB total, about 1 GB free |
| Limits | Textures up to 4096 px, MSAA up to 4x, no shader disk cache | MSAA up to 4x (slow) |

Full details are in `profiles/phone.json` and `profiles/desktop.json`. They were made from the devices' GPU pages with `scripts/gpu-dump-to-profile.mjs`. The raw exports are not in this repo.

One fact matters a lot on the phone: Chrome turns off the shader disk cache on Adreno 5xx. Every visit compiles every shader again. Fewer shader programs means a faster start every time.

## What it measures

- **Smooth (steady frame times):** average FPS, p95 and p99 frame time, share of frames over budget, frame-to-frame change (jitter), hitches over 100 ms, and slowdown over steady play. Phone budget: 25 FPS floor (40 ms). Laptop: 30 FPS (33.3 ms).
- **CPU:** main thread busy %, longest task, blocking time per minute, the scripts inside slow frames, and an optional CPU profile with the top functions.
- **GPU work:** draw calls and triangles per frame, canvas pixels per frame, shader programs, time blocked on shader compile, texture count and size, textures over the device limit.
- **Memory:** JavaScript heap peak, GPU memory estimate (textures, buffers, renderbuffers), both together, and heap growth per minute (leaks).
- **Load (end to end):** total download, requests, largest files, first byte, first paint, load event, first WebGL draw, and time until frames are steady. Cold cache, on an emulated network.

## How the device is copied

- **Screen and input:** viewport, pixel ratio, mobile mode and touch, and the device's user agent.
- **CPU:** Chrome's CPU slowdown. The rate comes from a benchmark run on both the real device and the cloud browser. Until the device is calibrated, a guess is used (6x phone, 4x laptop) and the report says so.
- **Network:** `4g` for the phone (9 Mbps down, 1.5 up, 170 ms), `wifi` for the laptop (20 Mbps, 10 up, 40 ms). These are starting guesses. Pass real speeds with `--network DOWN,UP,RTT`.
- **GPU limits:** the page sees the device's WebGL renderer name, max texture size and max MSAA. Games that pick quality from these will pick what the device would get.
- **Memory:** `--heap-cap-mb` caps the JavaScript heap so out-of-memory crashes show up.

## What it cannot copy

Say this when you report results:

- **GPU speed.** The cloud has no GPU. WebGL runs on SwiftShader, a software renderer on the CPU. The cloud's own frame times and FPS say nothing about the device. Counted GPU work (draw calls, triangles, pixels, uploads, textures, programs) is exact. For a device FPS number, use the estimate below, and call it an estimate.
- **Real CPU behavior.** The slowdown is one factor for the main thread. It does not copy cores, caches, or a phone slowing down when hot.
- **Real memory pressure.** The cloud machine has lots of RAM. Android may kill the tab long before the numbers here look bad.
- **Battery, power and temperature.** Not measured.

Each check in the report has a confidence: **high** (counted work, same on any device), **medium**, or **low** (timing on different hardware). Trust high ones. Use low ones to compare runs, not as device truth. To confirm, test on the real device.

## Setup (once)

Needs Node.js 18 or newer on Linux or macOS.

```bash
git clone https://github.com/shifatmasud/shade-device-lab.git
cd shade-device-lab
bash scripts/setup.sh
npm run selftest
```

The self-test runs a page with a known workload and checks that the counts come out right (12 checks).

## Run it

```bash
# Phone, with your own scripted play (optional)
node scripts/profile.mjs --url <page> --device phone \
  --actions my-actions.json --hold 30 --cpu-profile

# Laptop, no script
node scripts/profile.mjs --url <page> --device desktop --hold 30
```

Local preview works too. Run the tool on the same machine as your dev server and pass its address, or a built file:
`--url http://localhost:5173`, `--url file:///path/to/dist/index.html`. Add `--network off` to skip the slow-network emulation for local runs. The self-test itself runs on a local file this way.

Output goes to `results/<device>-<time>/`:

- `report.md`: scorecard, phases, load, GPU work, memory, slow scripts, limits
- `result.json`: every number, for scripts and for comparing runs
- `timeline.json`: memory and CPU every second
- `frames.json`: every frame time with draw calls and triangles
- `cpu.cpuprofile` with `--cpu-profile`, `trace.json` with `--trace` (open both in Chrome DevTools)

Options:

| Option | What it does |
|---|---|
| `--device phone\|desktop\|file.json` | Which device |
| `--actions file.json` | Scripted input (see below) |
| `--hold N` | Seconds of steady play after the actions (default 20) |
| `--network profile\|off\|wifi\|4g\|3g\|DOWN,UP,RTT` | Network speed |
| `--cpu auto\|off\|N` | CPU slowdown |
| `--heap-cap-mb N` | Cap the JS heap |
| `--cpu-profile` | CPU profile of the steady phase |
| `--trace` | Chrome trace |
| `--screenshots` | Screenshot at each mark |
| `--no-shim` | Do not spoof GPU name and limits |

## Actions file

A JSON list of steps, run in order. A `mark` starts a new phase in the report. Put `{"mark": "play"}` where real play starts: smooth, CPU and GPU checks use the time from there to the end.

| Step | Example |
|---|---|
| wait | `{"wait": 2000}` |
| mark a phase | `{"mark": "combat"}` |
| key press | `{"press": "Space"}` |
| hold keys | `{"hold": {"keys": ["KeyW", "KeyL"], "ms": 3000}}` |
| key down / up | `{"down": "KeyW"}`, `{"up": "KeyW"}` |
| click / tap | `{"click": [x, y]}`, `{"tap": [x, y]}`. Values from 0 to 1 are fractions of the profile's viewport (`{"tap": [0.5, 0.5]}` is the center), so one script fits the real device size in `profiles/`. |
| click text | `{"clickText": "Play"}` |
| touch drag | `{"touchDrag": {"from": [0.22, 0.7], "to": [0.22, 0.61], "holdMs": 3000}}` |
| mouse drag | `{"mouseDrag": {"from": [x, y], "to": [x, y]}}` |
| wait for code | `{"waitFor": "document.querySelector('canvas')", "timeout": 60000}` |
| repeat | `{"repeat": {"times": 5, "steps": [...]}}` |

Write the actions file for the page you test. Use 0 to 1 positions so taps follow the profile's real viewport. Check a `--screenshots` run to place touch controls.

## Calibrate the real devices (makes CPU and GPU numbers much better)

1. On the phone or laptop, open https://shifatmasud.github.io/shade-device-lab/ (or `docs/index.html`).
2. Close other tabs. Tap Run. Tap Copy result.
3. Save it: `node scripts/calibrate-apply.mjs phone '<pasted JSON>'`

This saves the device's CPU benchmark, GPU test costs, real visible viewport, core count and texture limit into the profile. After that, `--cpu auto` matches the device's single-thread speed, and the report says "calibrated".

## Estimate device FPS (an estimate, not a measurement)

The cloud FPS is SwiftShader FPS. Do not scale it by one number: SwiftShader is slow at different things than a phone GPU. `scripts/estimate.mjs` splits each frame into work types and prices each one with the device's own costs.

```bash
node scripts/profile.mjs --url <page> --device phone --out results/phone-run
node scripts/estimate.mjs --run results/phone-run          # writes estimate.md and estimate.json in that folder
```

How it works:

1. **Count the work (exact).** `probe.js` counts per frame: draw calls, triangles, canvas pixels and upload bytes (texture and buffer uploads).
2. **Measure the cloud GPU time.** SwiftShader draws on CPU threads in Chrome's GPU process, so the GPU process CPU time per frame is the cloud's GPU time. It is read from Chrome's process info (`SystemInfo.getProcessInfo`).
3. **Price the cloud.** `scripts/gpu-bench.mjs` runs `docs/gpubench.js` in the cloud browser: cost per draw call, per million triangles, per uploaded MB, and per "reference megapixel" (1 million pixels of a fixed shader with about 200 math ops and one texture read). Cached in `results/host-gpubench.json` per machine.
4. **Find the shading work.** Cloud GPU time minus draws, triangles and uploads, divided by the reference megapixel cost, gives the game's shading work in reference megapixels per frame. This covers shader cost, overdraw, shadow maps and post passes together. It is a ratio, so it carries over between devices better than raw time.
5. **Price the device.** The same four costs on the device: measured by the device check page if saved (`gpuCalibration` in the profile), else a spec-based guess (`gpuPrior`). The guesses come from published specs: Adreno 506 at 57.6 to 115 GFLOPS (spec sites disagree), Intel UHD 600 with 12 EUs at up to 650 MHz (Intel ARK).
6. **CPU side.** Main-thread time per frame from the run, which is already slowed to the device's speed by Chrome's CPU throttling.
7. **Add them up.** CPU and GPU run in parallel, so the likely frame time is the larger of the two. Best case uses the low ends of both bands. Worst case adds CPU and GPU (no overlap, for example when the page waits on the GPU). FPS is capped at the screen's refresh rate.

What CPU throttling can and cannot do: it slows the page's main thread (and its workers) by one factor so JavaScript runs at about the device's speed. It does not slow the GPU process, the compositor, SwiftShader, memory bandwidth, or thermal slowdown, and it does not copy core count or caches. That is why the GPU side needs its own costs.

Error bands (multipliers on the central value):

| What is known | GPU band | CPU band | Confidence |
|---|---|---|---|
| Spec guesses only (now) | x0.33 to x3 | x0.5 to x2 | low |
| Device check page saved (CPU and GPU tests) | x0.6 to x1.7 | x0.8 to x1.25 | low to medium |
| Plus one real FPS reading (anchor) | x0.8 to x1.25 on the total | | medium, for similar scenes |

Known weak spots: heavy vertex shaders (skinning) are priced as shading work; tile-based phone GPUs pay less for overdraw and more for render-target switches than SwiftShader; the cloud CPU is shared by the throttled page and SwiftShader; drivers can cut quality or stall in ways no model sees. Shadow, post and resolution changes move the estimate in the right direction, which is what it is best for.

### Make it real

1. Run the device check page on the device (it now runs the GPU tests too) and save it with `calibrate-apply.mjs`. This fills `gpuCalibration` and the CPU calibration.
2. Read the FPS the game shows on the device, in the same scene and quality tier as the cloud run (the page's own FPS overlay or DevTools on the device). Then save it:
   `node scripts/anchor.mjs --device phone --estimate results/phone-run/estimate.json --fps 18 --where "heaviest scene"`
   This saves `fpsAnchor` in the profile. A new device GPU test clears it.

### How to report it

- Always write **"estimated FPS"** with the range, the confidence and the GPU cost source. Example: "Estimated 8 FPS on the phone (range 2 to 17, low confidence, spec-based GPU costs)."
- Only a number read on the device itself is **"measured FPS"**. Say where it came from (the page's FPS overlay, DevTools on the device).
- Never report the cloud FPS from `result.json` as device FPS.
- Use the parts (shading, draw calls, triangles, uploads, CPU) to choose what to fix first. Re-run after each fix and compare.

## Add another device

1. On the device, open `chrome://gpu` (or `edge://gpu`), tap Copy Report, save it as a text file.
2. `node scripts/gpu-dump-to-profile.mjs about-gpu.txt --id myphone --name "My phone" --free-ram-mb 1024 --out profiles/myphone.json`
3. Do not commit the raw export. It has device IDs. `.gitignore` blocks `*about-gpu*.txt`.

## Targets

Targets live in each profile under `targets`. They are starting goals, not measured device limits. Edit them for the project. The 25 FPS floor on the phone and canvas pixels at pixel ratio 1 are Shifat's own starting goals. The memory targets keep heap plus GPU memory under 400 MB, well under the 1 GB that is free.

## How to work with it

1. Run once to get a baseline. Keep the `result.json`.
2. Read the failed checks, high confidence first.
3. Fix one thing. Run again with the same device, actions and hold time.
4. Compare the two `result.json` files. Counted numbers should move clearly. Timing numbers can wobble by 10 to 20% between runs, so run twice before you trust a small change.
5. Run on a quiet machine. Another heavy job on the same machine slows the cloud browser and makes timings wrong.
6. When reporting, give the numbers, the confidence, and the limits above. Never say the result is what the real phone does. Device FPS from `estimate.mjs` is an estimate; only a reading on the device is measured.
