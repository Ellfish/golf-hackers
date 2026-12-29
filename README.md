# golf-hackers

A cartoon 3D golf shot simulator for the browser. Press any key to start the swing, herd a drifting crosshair onto the sweet spot before the timer runs out, and watch your strike — perfect, good, top, chunk, slice, hook or shank — fly downrange with a drone camera chasing it.

Built with Three.js (WebGL) + TypeScript. Style: flat, minimal, cartoon-ish ("Normal Golf Game" vibe) on a black background. Targets 60fps on a laptop with integrated graphics.

**Status:** M0 (scaffold & render loop) complete and running — M1 (tee scene) is next. The milestone ladder lives in [`PLAN.md`](PLAN.md).

## Documentation

| File | What |
|---|---|
| [`PLAN.md`](PLAN.md) | The build plan: milestones, mechanics, impact model, camera, config, open questions |
| [`PROMPT.md`](PROMPT.md) | The original brief, verbatim |
| [`docs/research.md`](docs/research.md) | Golf strike-location physics research + sources, mapped to game parameters |

## Quick start

```bash
npm install
npm run dev      # → http://localhost:5173/ — a pure black fullscreen canvas (that's M0)
npm run build    # → type-check + production build in dist/
npm run preview  # → serve the production build
```

Append `?debug=1` to the dev URL for the FPS / frame-time overlay.

## Controls (planned)

- **Any key / tap** — start the swing (then the timer counts down)
- **Arrow keys / WASD / touch-drag** — herd the crosshair toward the centre of the target while the timer runs
- **R** — restart the swing (debug/testing)
- URL params: `?debug=1` overlay, `?seed=n` deterministic shots, `?zone=hook` force an outcome

Everything tunable — club distance/height, zone sizes, timer, camera, animation feel — lives in one typed file: `src/config.ts` (see PLAN.md §9).

---

Repo: <https://github.com/Ellfish/golf-hackers>
