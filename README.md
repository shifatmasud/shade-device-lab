# shade-device-lab

Test a web game on a weak phone or laptop without holding the device.

It opens the page in a cloud Chromium set up like the device: screen, touch, CPU slowdown, network speed and the GPU's reported limits. It plays the game with scripted keys and taps. Then it scores five areas against targets:

- **Smooth:** steady frame times, not only average FPS
- **CPU:** main thread busy time, long tasks, slow scripts
- **GPU work:** draw calls, triangles, pixels, shaders, textures
- **Memory:** JS heap, GPU memory estimate, leaks
- **Load:** download size, requests, time to first frame, time until steady

Two devices come with it: a Samsung Galaxy M02s (Adreno 506) and an Intel UHD 600 laptop with 3 GB RAM. Both have about 1 GB of free RAM.

```bash
bash scripts/setup.sh
npm run selftest
node scripts/profile.mjs --url <page> --device phone --out results/phone-run
node scripts/estimate.mjs --run results/phone-run   # estimated device FPS range
```

**Local preview:** `--url http://localhost:5173` (or a `file://` build) works when the tool runs on the same machine. Add `--network off` for local runs.

**Main limit:** the cloud has no GPU, so WebGL runs in software (SwiftShader). Counted work (draw calls, triangles, uploads, textures, downloads, heap) is exact. The cloud's own FPS says nothing about the device.

**Estimated vs measured FPS:** `scripts/estimate.mjs` gives an **estimated** FPS range for the device. It splits each frame into shading, draw calls, triangles, uploads and CPU, and prices each part with the device's costs (spec-based guesses until the device check page is run on the device). It is labeled ESTIMATE with a confidence. Only a reading on the device itself is **measured** FPS. `scripts/anchor.mjs` saves one real reading to correct later estimates. Battery, heat and real memory pressure are not measured.

Full guide for people and agents: [SKILL.md](SKILL.md). Device check page: https://shifatmasud.github.io/shade-device-lab/

MIT license.
