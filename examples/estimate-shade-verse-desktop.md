<!-- Example output from 2026-11-17, Shade Verse at https://shade-verse.vercel.app/ (default quality tier). An ESTIMATE from a cloud run, not measured on the device. Re-run for current numbers. -->
# FPS estimate: Shifat's laptop (Intel UHD Graphics 600, 3 GB RAM)

**ESTIMATE, not measured on the device.** Estimated from a cloud run. Not measured on the device. Real FPS is only what the device itself shows.

- Page: https://shade-verse.vercel.app/
- Likely FPS: **8.1** (range 1.7 to 17.2, capped at 60 Hz)
- Frame time: likely 123.4 ms (range 58.2 to 602.8 ms)
- Main limit: both (CPU and GPU are close)
- Confidence: low (spec-based guesses; use for comparing builds, not as a promise)
- GPU costs from: spec-based guess (profile.gpuPrior)
- CPU speed from: fallback CPU slowdown x4 (not calibrated)

## Where the device time goes (per frame, estimated)

- CPU main thread: 116.4 ms
- GPU total: 123.4 ms
  - Shading pixels: 110.2 ms (27.55 reference megapixels, 32.27 per screen pixel)
  - Draw calls: 8.12 ms (270.6 per frame)
  - Triangles: 3.09 ms (617422 per frame)
  - Uploads: 1.95 ms (2.43 MB per frame)

## Measured in the cloud (inputs, exact counts)

- Window: steady phase, 41 frames over 18.5 s (cloud FPS 2.2; SwiftShader, not comparable to the device)
- Cloud GPU process time per frame: 2852.7 ms; main thread per frame: 115.2 ms
- Canvas: 853750 pixels
- Cloud renderer: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)

## How to make it real

1. Open https://shifatmasud.github.io/shade-device-lab/ on the device, tap Run, and save the result with `node scripts/calibrate-apply.mjs <device> '<JSON>'`. This replaces the guesses with measured CPU and GPU costs.
2. Read the FPS the game shows on the device (for Shade Verse: add `?debug`) in the same scene, then run `node scripts/anchor.mjs --device <device> --estimate <this folder>/estimate.json --fps <number>`.
