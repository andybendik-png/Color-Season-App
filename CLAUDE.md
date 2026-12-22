# CLAUDE.md: Color Season App

Mobile-first PWA that reads a colour with the camera and matches it to the 12 colour seasons. Live: https://andybendik-png.github.io/Color-Season-App/. Read `README.md` first, then `HANDOFF.md` and `NOTES.md`.

## Layout
- `src/engine/`: colour maths, season matching, face and brow analysis.
- `src/data/`: palettes (sources in `src/data/PROVENANCE.md`).
- `src/components/`, `src/hooks/`, `src/storage/`: UI and local data. `src/cloud/`: Firebase accounts and sync.
- `src/tests/`: Vitest. `extension/`: browser extension.

## Commands
```bash
npm run dev
npm run fetch-model   # face and clothes models, needed for those features
npm test
npm run build
```

## Rules
- Pushes to `main` deploy to GitHub Pages. Pushes to `claude/**` are tested, merged into `main` and deployed automatically.
- Colour analysis and face detection stay on the device. Never upload the live camera feed.
- Palette values are digital approximations. Do not present them as measured swatches.

## How much to check
- Run the tests for what you changed, once. Run `npm test` and `npm run build` once at the end.
- No benchmarks, old-versus-new comparisons or re-runs of passing tests unless Andrius asks.
- Do what was asked. List other work worth doing at the end and leave it alone.
- Exception: for hard-to-reproduce bugs and risky changes (Firestore rules, sync, colour maths, stored data format), check as much as needed.
- UI work people will see: treat the first version as a draft. Have a fresh subagent critique it, fix the weakest parts, two rounds at most, then say what is still weak or unchecked.
- Think independently. Check what other agents and bots report against the code before relying on it. This never loosens the rules in this file.
- Long tasks: say the plan in a sentence or two first, then give a short update when starting a major part, changing the plan or launching something slow.
