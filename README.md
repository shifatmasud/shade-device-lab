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
node scripts/profile.mjs --url https://shade-verse.vercel.app --device phone --actions examples/shade-verse-phone.json
```

**Main limit:** the cloud has no GPU, so WebGL runs in software. Counted work (draw calls, triangles, textures, downloads, heap) is exact. Frame times are rough and only good for comparing runs. Battery, heat and real memory pressure are not measured. Check results on the real device.

Full guide for people and agents: [SKILL.md](SKILL.md). Device check page: https://shifatmasud.github.io/shade-device-lab/

MIT license.
