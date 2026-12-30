# golf-hackers

A cartoon 3D golf shot simulator for the browser. One input starts the swing; then you herd a glowing impact marker around a drifting crosshair and park it as close to the sweet spot as you can before the timer dies. Where it sits when time runs out decides whether you stripe it, top it, chunk it, slice it, hook it, shank it or whiff it completely — then a drone camera chases the ball downrange, through the bounce and roll, holds the result, and flies home to the tee for the next shot.

Built with Three.js (WebGL2) + TypeScript + Vite. Flat, low-poly cartoon look ("Normal Golf Game" vibe). Targets 60 fps on integrated graphics.

**Status:** M0–M8 are done, and **M9 — "The Hole"** (Phase 3) lands the world: the game is no longer a floating field in a void but a real golf hole — a tree-lined wandering fairway in a shallow sky-blue valley, fairway → fringe → rough with corridor-following mower stripes, an oval putting green with cup and flag at the perfect-shot resting point, distant clouds, and a bounded hole-out: roll the ball into the cup and it drops in with a gold **HOLED** flourish, then the normal result → fly-back → re-tee flow. **M9.6** adds two concave-painted **fairway bunkers** that catch slices (right) and hooks (left) — sand friction and a landing plug in the sim, a sand **BUNKER** flourish — plus a distance fade on the flag and a hardened trail head. Full scoring (strokes/par/scorecard) stays backlog, along with club selection, further hazards, sound and the difficulty ramp. The milestone ladder lives in [`PLAN.md`](PLAN.md) §10.

## Quick start

Requirements: Node 24+ and npm (built and tested with Node 24 / npm 11).

```bash
npm install
npm run dev        # Vite dev server with hot reload → http://localhost:5173/
npm run build      # type-check (tsc --noEmit) + production build → dist/
npm run preview    # serve the production build → http://localhost:4173/
npm test           # unit tests (node --test, pure TS, no browser needed)
npm run typecheck  # tsc --noEmit only
```

`dist/` is a static site with relative asset paths — host it anywhere (GitHub Pages and plain file servers work).

## Controls

| Input | When | What it does |
|---|---|---|
| Any key / tap | READY | Start the swing. The prompt reads "TAP TO SWING" on touch devices and "PRESS ANY KEY TO SWING" on keyboard/mouse devices. |
| Arrow keys / WASD | SWING | Steer the impact marker (combined; diagonals normalised). The on-screen key cluster lights up. |
| Touch / mouse drag | SWING | Relative-drag steering — drag speed maps to steering force. The same tap that starts a swing carries straight on into a drag. |
| Any key / tap | RESULT | Skip the rest of the result hold. A flying shot still flies home (FLY-BACK, ≈ 1.5 s); a whiff (MISS) goes straight to READY. One gesture never both skips and starts the next swing — a held key's auto-repeat is ignored; a fresh keydown / tap is needed to start from READY. |
| **P** *(hidden, dev/testing)* | SWING | Early shot: take the shot immediately at the marker's current position. Desktop keyboard only; never shown in the UI. |
| **R** *(hidden, dev/testing)* | any state | Abort the current shot and cut straight back to the tee (READY), skipping any remaining FLY-BACK. Never shown in the UI. |

The timer runs for `swing.timerSeconds` (3.5 s) unless P is pressed. Pausing: switching tabs / apps (hidden or blurred) freezes everything — an interrupted swing restarts with a full timer; everything else resumes exactly where it stopped.

## URL parameters

Append to the page URL:

| Param | Example | Effect |
|---|---|---|
| `?debug=1` | `/?debug=1` | Diagnostics HUD: FPS, frame ms, draw calls, triangles, live pixel ratio (`PXR`), aim x/y + r, phase, timer, zone, label, live ball distance/apex/lateral, camera fov/distance/azimuth/elevation, fog near/far, ball scale. |
| `?seed=n` | `/?seed=7` | Deterministic RNG: the same crosshair start, drift phases and launch-noise draws for the same `n`. |
| `?zone=name` | `/?zone=slice` | Force the final marker position to a fixture so the outcome is reproducible. Names: `perfect`, `good`, `thin`, `top`, `miss`, `highface`, `chunk`, `heel`, `slice`, `shank`, `toe`, `hook`. |
| `?arc=1` | `/?arc=1` | Arc debug view: instead of the drone chase, the camera stays at the tee and re-aims once to frame the whole predicted arc (white trail on the black void, tee fog, instant cut back at READY). Handy for judging angles and arcs while tuning. Off by default (`camera.arcPreview.enabled`). |

Combine them freely, e.g. `/?debug=1&seed=7&zone=perfect&arc=1`.

## Performance

- Device pixel ratio is capped at `render.pixelRatioCap` (1.5). Budget: 60 fps, average frame < 12 ms, draw calls < 60, triangles < 100k (measured at a 1.5 pixel ratio on an AMD Radeon 780M after the M9 world build: 9–16 draw calls, ≈ 28.5–32.1k triangles — the graded terrain is ~23k tris and the whole instanced forest ~5.7k — mean JS frame time 0.6–5.2 ms, 60 fps vsync-bound; transient maxima are shader-compile hitches at first contact).
- **Auto-fallback:** once play has begun, each full `render.fallbackWindowSeconds` (3 s) window of real frame time is averaged. The first window averaging below `render.fallbackMinFps` (50 fps) drops the renderer to `render.fallbackPixelRatio` (1.0) **once for the rest of the session** — it is never restored and never fires twice, even across resizes. A healthy session never triggers it.
- The hot loop is allocation-free (pooled trail, scratch vectors, DOM text written only on integer changes).

## Tuning & configuration

Everything gameplay- or look-defining lives in one typed file: [`src/config.ts`](src/config.ts) — club distances, hit zones, timer, drift, rings, marker, club animation, camera, fog, scene, physics, outcome tables, animation timing, render/perf, UI colours and text. **[`docs/CONFIG.md`](docs/CONFIG.md) is the tuning manual**: every key grouped by purpose with its units, default and effect.

## Documentation

| File | What |
|---|---|
| [`PLAN.md`](PLAN.md) | The build plan: milestones, mechanics, impact model, camera, config map, decisions log |
| [`docs/CONFIG.md`](docs/CONFIG.md) | Tuning manual for `src/config.ts`: every key, units, default, effect + URL params and hidden keys |
| [`PROMPT.md`](PROMPT.md) | The original brief, verbatim |
| [`docs/research.md`](docs/research.md) | Golf strike-location physics research + sources, mapped to game parameters |

## Project layout

```
src/
  main.ts            entry: renderer, render loop, gesture routing, pause, perf fallback, debug HUD
  config.ts          ALL tunables (typed, documented)
  states/            ready, swing, impact, flight, roll, result, flyback + game-state (FSM plumbing)
  systems/           input, gesture-guard, perf-guard, crosshair, impact-model, ballistics, trail,
                     camera, camera-math, arc-preview, counters, ui, rng, url-params, hole-out
  view/              scene, ball, club, ground (valley + turf zones), terrain (shared profile),
                      trees, sky (clouds), green (flag), marker, rings, trail, burst, dust
  styles/            base, ui, debug, vignette
tests/               node --test unit tests (impact model, ballistics, states, camera, flow/skip/guard, perf)
```

## Tests

`npm test` runs 93 unit tests straight from the TypeScript sources (Node 24 type stripping, no build step, no browser): impact model + zone fixtures, launch solver / flight / roll determinism, every state transition, club sweep geometry, camera math + rig + drone chase + fly-back, arc debug view, the RESULT skip + double-trigger guard, MISS skipping FLY-BACK, pause/resume of the fly-back and chase clocks, and the perf auto-fallback guard. (M9 adds no sim/state changes, so the suite is untouched and green.)

---

Repo: <https://github.com/Ellfish/golf-hackers>
