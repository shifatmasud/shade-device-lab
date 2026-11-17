<!-- Example output from 2026-11-17, Shade Verse at https://shade-verse.vercel.app/ (default quality tier). An ESTIMATE from a cloud run, not measured on the device. Re-run for current numbers. -->
# FPS estimate: Shifat's phone (Samsung Galaxy M02s, Adreno 506)

**ESTIMATE, not measured on the device.** Estimated from a cloud run. Not measured on the device. Real FPS is only what the device itself shows.

- Page: https://shade-verse.vercel.app/
- Likely FPS: **8.3** (range 1.8 to 16.5, capped at 60 Hz)
- Frame time: likely 120.9 ms (range 60.4 to 564.5 ms)
- Main limit: both (CPU and GPU are close)
- Confidence: low (spec-based guesses; use for comparing builds, not as a promise)
- GPU costs from: spec-based guess (profile.gpuPrior)
- CPU speed from: fallback CPU slowdown x6 (not calibrated)

## Where the device time goes (per frame, estimated)

- CPU main thread: 120.9 ms
- GPU total: 107.6 ms
  - Shading pixels: 92.59 ms (15.96 reference megapixels, 15.81 per screen pixel)
  - Draw calls: 8.88 ms (148 per frame)
  - Triangles: 2.77 ms (462184 per frame)
  - Uploads: 3.34 ms (1.67 MB per frame)

## Measured in the cloud (inputs, exact counts)

- Window: steady phase, 68 frames over 19.1 s (cloud FPS 3.6; SwiftShader, not comparable to the device)
- Cloud GPU process time per frame: 1728.4 ms; main thread per frame: 124.5 ms
- Canvas: 1009400 pixels
- Cloud renderer: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)

## How to make it real

1. Open https://shifatmasud.github.io/shade-device-lab/ on the device, tap Run, and save the result with `node scripts/calibrate-apply.mjs <device> '<JSON>'`. This replaces the guesses with measured CPU and GPU costs.
2. Read the FPS the game shows on the device (for Shade Verse: add `?debug`) in the same scene, then run `node scripts/anchor.mjs --device <device> --estimate <this folder>/estimate.json --fps <number>`.
