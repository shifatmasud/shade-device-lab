---
name: shade-device-lab
description: Use when you need to check how a web game or 3D site (like Shade Verse) loads and runs on Shifat's low-end phone or laptop. Runs the page in a cloud Chromium set up like the device, plays it with scripted input, and scores load, CPU, GPU work, memory and smoothness against targets.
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

- **GPU speed.** The cloud has no GPU. WebGL runs on SwiftShader, a software renderer on the CPU. Frame times are rough and marked low confidence. Counted GPU work (draw calls, triangles, pixels, textures, programs) is exact.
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
# Phone, Shade Verse, with scripted play
node scripts/profile.mjs --url https://shade-verse.vercel.app --device phone \
  --actions examples/shade-verse-phone.json --hold 30 --cpu-profile

# Laptop
node scripts/profile.mjs --url https://shade-verse.vercel.app --device desktop \
  --actions examples/shade-verse-desktop.json --hold 30
```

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
| click / tap | `{"click": [x, y]}`, `{"tap": [x, y]}` |
| click text | `{"clickText": "Play"}` |
| touch drag | `{"touchDrag": {"from": [90, 640], "to": [90, 560], "holdMs": 3000}}` |
| mouse drag | `{"mouseDrag": {"from": [x, y], "to": [x, y]}}` |
| wait for code | `{"waitFor": "document.querySelector('canvas')", "timeout": 60000}` |
| repeat | `{"repeat": {"times": 5, "steps": [...]}}` |

Shade Verse controls: W A S D move, Space jump, hold L to swing, K for melee, arrow keys turn the camera. The phone has a touch pad. The touch positions in `examples/shade-verse-phone.json` are guesses: check a `--screenshots` run and fix them.

## Calibrate the real devices (makes CPU numbers much better)

1. On the phone or laptop, open https://shifatmasud.github.io/shade-device-lab/ (or `docs/index.html`).
2. Close other tabs. Tap Run. Tap Copy result.
3. Save it: `node scripts/calibrate-apply.mjs phone '<pasted JSON>'`

This saves the device's CPU benchmark, real visible viewport, core count and texture limit into the profile. After that, `--cpu auto` matches the device's single-thread speed, and the report says "calibrated".

## Add another device

1. On the device, open `chrome://gpu` (or `edge://gpu`), tap Copy Report, save it as a text file.
2. `node scripts/gpu-dump-to-profile.mjs about-gpu.txt --id myphone --name "My phone" --free-ram-mb 1024 --out profiles/myphone.json`
3. Do not commit the raw export. It has device IDs. `.gitignore` blocks `*about-gpu*.txt`.

## Targets

Targets live in each profile under `targets`. They are starting goals, not measured device limits. Edit them for the project. The 25 FPS floor on the phone and canvas pixels at pixel ratio 1 come from Shifat's own goal for Shade Verse. The memory targets keep heap plus GPU memory under 400 MB, well under the 1 GB that is free.

## How to work with it

1. Run once to get a baseline. Keep the `result.json`.
2. Read the failed checks, high confidence first.
3. Fix one thing. Run again with the same device, actions and hold time.
4. Compare the two `result.json` files. Counted numbers should move clearly. Timing numbers can wobble by 10 to 20% between runs, so run twice before you trust a small change.
5. Run on a quiet machine. Another heavy job on the same machine slows the cloud browser and makes timings wrong.
6. When reporting, give the numbers, the confidence, and the limits above. Never say the result is what the real phone does.
