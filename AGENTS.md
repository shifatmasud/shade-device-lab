# For agents

Read `SKILL.md` first. It explains the two devices, setup, how to run a test, how to read the report, and what the test cannot copy.

Quick start:

```bash
bash scripts/setup.sh
npm run selftest
node scripts/profile.mjs --url <page> --device phone --actions examples/shade-verse-phone.json --hold 30
```

Rules:

- Do not change the game or its settings to run a test. This repo only measures.
- Do not commit raw `chrome://gpu` exports or files in `results/`.
- Report confidence with each number. Low confidence timing is for comparing runs, not device truth.
- Spell the owner's name Shifat.

Files:

- `scripts/profile.mjs`: runs and scores a page
- `scripts/probe.js`: injected into the page, counts frames, draw calls, triangles, textures, shaders, long tasks
- `scripts/lib/analyze.mjs`, `scripts/lib/report.mjs`: math and the Markdown report
- `scripts/gpu-dump-to-profile.mjs`: GPU page export to a clean profile
- `scripts/calibrate-apply.mjs`: saves a device check result into a profile
- `docs/index.html`, `docs/bench.js`: the device check page and its benchmark
- `profiles/`: device profiles with targets
- `examples/`: actions files for Shade Verse
- `tests/`: self-test page and checks
