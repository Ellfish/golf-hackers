# Golf Hackers — Build Plan

**Version:** 0.2 · **Date:** 2026-12-29 · **Status:** Planning complete (5 design decisions locked, see §14; execution routing agreed, see §11) — ready to start M0.

A cartoon 3D golf shot simulator for the browser. One input starts the swing, then you herd a drifting crosshair as close to the sweet spot as you can before the timer dies. Where the crosshair sits when time runs out decides whether you stripe it, top it, chunk it, slice it, hook it or shank it — then a drone camera chases the ball downrange.

---

## 1. Guiding principles

- **Every milestone ships something runnable.** The plan below is ordered so each step produces a page you can open, play with, and judge.
- **Smoothness over fidelity.** Flat cartoon look, tiny GPU budget, 60fps floor on integrated graphics.
- **Everything gameplay-defining is config.** Club distances, zone sizes, timer, drift, camera, animation feel — one typed file, no magic numbers buried in code.
- **Physics follows real strike-location research where it's fun** (toe hooks, heel slices, thin shots stay low, fat shots pop up) and is configurable where it isn't. Sources: `docs/research.md`.

## 2. Tech stack & repo

| Layer | Choice | Why |
|---|---|---|
| Rendering | Three.js (WebGL2) on an HTML5 canvas | Per brief; mature; comfortably fast on integrated GPUs |
| Language | TypeScript (strict) | Typed config, safe refactors |
| Build / dev server | Vite | Instant HMR, zero config, tiny output |
| Package manager | npm (Node 24 present on this machine) | No extra tooling to learn |
| UI overlays | HTML/CSS layered over the canvas (counters, labels, timer bar, key indicator) | Crisp text at zero GPU cost, responsive for free |
| Game flow | Plain finite state machine | Small game; no framework needed |
| Testing | Manual checklists per milestone + seeded determinism; pure-TS unit tests for the impact model (it's a math module — cheap to test) | Keeps the loop light |

Repo: `main` branch, origin `https://github.com/Ellfish/golf-hackers`, trunk-based; a commit (or a few) per milestone, message prefix `M0:` … `M8:`.

Folder layout (lands with M0):

```
src/
  main.ts            entry: canvas, loop, state machine wiring
  config.ts          ALL tunables (typed, with defaults + inline docs)
  states/            ready.ts, swing.ts, impact.ts, flight.ts, roll.ts, result.ts, flyback.ts
  systems/           input.ts, crosshair.ts, impact-model.ts, ballistics.ts, trail.ts, camera.ts, ui.ts, rng.ts
  view/              scene.ts, ball.ts, club.ts, ground.ts, rings.ts
  styles/            ui.css, vignette.css
```

## 3. Art direction — "Normal Golf Game" vibe

Flat-shaded, low-poly cartoon: bold simple shapes, no realistic textures, whimsical and clean. Since M9 the field is a real golf hole in a shallow valley — a wandering tree-lined fairway with fringe and rough, fog dissolving into a soft sky-blue with distant clouds (the original black void was superseded by the user's sky direction). White dimpled ball, chunky simplified club head with a shaft stub that fades out halfway up. UI: chunky rounded sans-serif, generous spacing, colour-coded shot labels. Static subtle vignette (CSS overlay, deep-blue tint since M9). **No** depth-of-field, dynamic exposure, or shadow maps — a soft dark blob under the ball sells height instead.

**"The Hole" (user art direction; BUILT as M9, 2026-12-30):** the sky-blue horizon with distant clouds, the tree-lined fairway in its shallow valley, fringe and rough, wandering contours with realistic wide stripes, and the green with cup + flag at the perfect resting point — all landed. Tuning dials: `docs/CONFIG.md` (M9 keys). Full spec history: §10 "The Hole".

## 4. Game loop — finite states

```
READY ──any key/tap──▶ SWING ──timer expires──▶ IMPACT ──▶ FLIGHT ──▶ ROLL ──▶ RESULT ──▶ FLY-BACK ──▶ READY
```

- **READY** — ball teed at origin, camera at initial framing, device-adaptive prompt: **"TAP TO SWING"** on touch/mobile devices, **"PRESS ANY KEY TO SWING"** otherwise (same coarse-pointer detection as the M2 touch hint). Any keydown or pointerdown starts the swing on every device.
- **SWING** — timer bar drains (`swing.timerSeconds`); crosshair spawns at a random position and drifts; player herds it. **Hidden P key (decided — was open item #7):** pressing P takes the shot immediately at the current crosshair position. Desktop keyboards only, no mobile equivalent, never shown in any UI (a source-code-documented secret, like R). The full timer still runs unless P is pressed. (P, not S — S was rejected because it steers down in WASD.)
- **IMPACT** — club face sweeps in (`anim.clubSwingMs`), outcome computed from the crosshair position sampled at expiry, rings flash the outcome colour, label pops. Whiff (MISS) plays the club passing over the ball.
- **FLIGHT** — ball integrates the solved trajectory + lateral curve; trail follows; drone camera chases after `follow.delaySeconds`; counters count up (apex latches at its maximum, never animates back down).
- **ROLL** — ground friction decelerates the ball; distance counter keeps counting; good/perfect shots roll longer.
- **RESULT** — label + final numbers hold ~2.2s; any input skips. (The skip gesture needs a release-before-start or brief-blackout guard so one keypress can't both skip *and* start the next swing — M3's auto-expire outcome hold avoids this by construction; the guard lands with M4/M7.)
- **FLY-BACK** — camera animates back to the tee framing (decision #4); ball re-teed at origin (decision #2); UI resets.
- Tab blur/hide pauses everything; a swing in progress restarts on refocus.

## 5. The swing minigame

**The ball IS the target.** A thin ring around the ball marks the target edge; the good zone is the ball's own silhouette (decision #6, faint optional halo). **The sweet spot is deliberately NOT drawn** (user decision, post-M4.5): the perfect zone is invisible to the player — landing inside `zones.perfectRadiusPct` still scores PERFECT, discoverable by reward only. All diegetic (world-space, billboarded), sizes in config as % of ring radius. The aiming marker is a round, glowing impact pointer (§8), not a reticle.

**Ring size (M1 finding):** at the current framing the teed ball spans ~12% of viewport height; a target-ring radius up to ~2.75× the ball radius keeps the whole target in the middle third on desktop and inside the width on a 390 px portrait phone. M2 adds that radius multiple as a config key. Default `radiusMultiple` 2.75, and with `goodRadiusPct` 36.4 (decision #6) the ball's own silhouette IS the good zone — M2 either draws a faint confirmation halo just beyond the silhouette, or lets the ball edge speak for itself.

**Crosshair dynamics** — fixed 120Hz substeps (deterministic under frame jitter):

```
a   = inputForce · inputDir + drift(t)        // radii/s²
v  += a · dt;  v *= exp(−damping · dt)        // damped, frame-rate independent
p  += v · dt;  p  = clampToUnitCircle(p)      // crosshair stays inside the target
```

- **Input:** arrows + WASD (combined; diagonal normalised). Touch = relative drag (decision #3): finger delta maps to `inputDir`, works in any grip, nothing occludes the ball.
- **Drift:** layered sine noise per axis (3 sines, random phases per shot, `driftFrequency`), scaled by `driftStrength` — smooth wander that occasionally insists. No frame-to-frame jitter.
- **Random start:** uniform angle, radius in `[startRadiusMinPct, startRadiusMaxPct]` (40–80% default) — never dead centre, never on a rim.
- **Timer bar:** centred under the ball's screen position; drains full→empty; pulses in the last ~0.5s (config).
- **Only the final position matters** — crosshair speed is irrelevant to the outcome.
- **Inelastic rim (M2, approved in review):** at the outer ring the outward radial velocity component is removed — reversing off the rim responds immediately instead of fighting stored momentum. Holding outward still parks the crosshair there (rim camping stays allowed, #16).
- **Drag semantics (M2, approved in review):** finger speed maps to steering force — full at `input.dragFullForcePxPerSec` (900 px/s), one-pole smoothed; slow drags creep gently. Binary any-movement = full force is the one-dial alternative if live review prefers it.

## 6. Impact model — crosshair → shot (researched)

**Geometry.** The crosshair's offset from centre = where the club's sweet spot ends up relative to the ball. The contact point on the face is the mirror image:

- crosshair **up** ⇒ struck **low** on the face (thin → eventually top); crosshair **down** ⇒ struck **high** on the face (dead-high → eventually chunk)
- crosshair **left** ⇒ struck toward the **toe**; crosshair **right** ⇒ struck toward the **heel** (hosel at the far right rim = shank)
- Right-handed golfer, camera behind the ball, downrange = −Z.

Normalise the crosshair to `p = (x, y)`, `|p| ≤ 1` in ring-radius units; `r = |p|`.

### 6.1 Zones (defaults — all % of ring radius, one decimal, all in config)

| Zone | Trigger (default) | Label |
|---|---|---|
| Sweet spot | `r ≤ 8.0%` | PERFECT |
| Good ring | `r ≤ 36.4%` — the ball's own silhouette (decision #6) | GOOD |
| Top band | `y > 70.0%` | TOP |
| Miss band | `y > 92.0%` | MISS (whiff, 0 m) |
| Chunk band | `y < −85.0%` | CHUNK |
| Slice band (heel) | `x > 62.0%` | SLICE |
| Shank band (hosel) | `x > 88.0%` | SHANK |
| Hook band (toe) | `x < −62.0%` | HOOK |

Precedence (safety net — the bands are mutually exclusive by geometry): `MISS > SHANK > TOP > CHUNK > HOOK > SLICE > GOOD > PERFECT`. Outside the good ring with no band: label by **dominant flaw** (`|y| > |x|` ⇒ TOP if `y > 0` else CHUNK; otherwise HOOK if `x < 0` else SLICE). Every possible position gets exactly one label.

### 6.2 Shot parameters by outcome

Defaults for the 7-Iron (carry 160 m / apex 30 m); every number configurable; within a zone, severity interpolates smoothly (smoothstep) from the zone edge toward its extreme.

| Outcome | Carry | Apex | Roll | Start direction | In-flight curve |
|---|---|---|---|---|---|
| PERFECT | 100% | 100% | long | 0° | none |
| GOOD | 84→100% | 88→100% | medium | ~0° | none |
| Thin (`y>0`, no band) | 55→85% ↓ | 45→75% ↓ | LONG (runs out) | 0° | none |
| TOP band | 12→35% | 2→8% | dominant | ±3° | mild |
| MISS band | 0 | 0 | — | — | — |
| High-face (`y<0`, no band) | 55→85% ↓ | 100→115% ↑ | short | 0° | none |
| CHUNK band | 5→18% | band edge 10→35% steep pop-up → bottom rim ~2% dribble | none (sticks) | ±3° | mild |
| Heel (`x>0`, no band) | 65→85% ↓ | 85→95% | medium | 0→−8° (starts LEFT) | right, growing |
| SLICE band | 45→65% | 75→90% | short | −5→−10° (LEFT) | right, strong |
| SHANK band | 8→20% | 5→15% | tiny | +25→+35° (hard RIGHT) | right, mild |
| Toe (`x<0`, no band) | 70→88% ↓ | 90→100% | medium | 0→+8° (starts RIGHT) | left, growing |
| HOOK band | 50→70% | 80→95% | short | +5→+10° (RIGHT) | left, strong |

**Why these directions** (decision #1 — research-accurate; full sources in `docs/research.md`):

- **Toe** strikes twist the face open: ball **starts slightly RIGHT**, gear-effect spin **curves it LEFT** into a hook (Adam Young, Tutelman, USGTF: "toe strikes with a square clubface and path result in a hook the majority of times").
- **Heel** strikes close the face: **starts slightly LEFT**, **curves RIGHT** into a slice. Pure hosel contact = **SHANK**: hard right, low, very little distance.
- **High-face** contact effectively adds loft: launches **HIGHER** with less spin but shorter (irons). This answers the brief's open question for the "lower (bottom) of centre" case: **height goes up, distance comes down.**
- **Low-face / leading-edge** contact launches **LOWER** — thin shots stay low and run. Extreme: the rim bands (TOP / MISS / CHUNK) per the brief.
- **Chunk** (ground first): turf strips speed — steep pop-up landing well short; near-total chunks barely get airborne (severity-based shape, decision #5).

**Severity domains (locked pre-M3 in `config.ts`'s `outcomes` block):** severity 0→1 smoothsteps within each region — **good** runs sweet-spot edge → good-ring edge; **graded regions** (thin / high-face / heel / toe) run good ring → band entry; **bands** (top / chunk / slice / shank / hook) run band entry → the next band's precedence cutoff — **top** ends at the miss threshold, **slice** at the shank threshold, while chunk/shank/hook run to the geometric rim — so each band's `[worst]` value is actually reachable (M3 review ruling); **perfect** and **miss** are flat. Band boundaries are deliberate cliffs — a ground-first chunk is a qualitatively different strike, not merely a worse high-face one. Roll classes: long / medium / short / tiny / none (`outcomes.rollFrictionScale`).

### 6.3 From table to trajectory

Carry `C` and apex `A` (metres) come from the club config scaled by the table. The launch vector is solved from a vacuum parabola with **pinned carry** (M4 review ruling) — deterministic and honours the config numbers exactly: the touchdown distance equals `C` even with the lateral curve applied (real-golf carry semantics — carry is the tee-to-landing distance, drift included; the unpinned version landed curved shots ~5% long):

```
v_y = √(2·g·A)                                // vertical launch from the apex
T   = (v_y + √(v_y² + 2·g·h_tee)) / g         // flight time (h_tee = tee clearance)
v_h = √(max(0, C² − (½·a·T²)²)) / T           // horizontal speed pinned to carry C
θ = atan2(v_y, v_h);  v₀ = √(v_y² + v_h²)
```

- **Start direction** = bulge offset (degrees, from the table) rotated about Y.
- **In-flight curve** = constant lateral acceleration `a = curveAccelPerRadius · severity` (sign from the table), capped.
- **Noise:** non-perfect shots get ±`mistakeNoisePct` (2%) on carry/apex so repeats aren't identical; PERFECT keeps deterministic carry/apex. **Angle scatter (user decision, post-M7):** every flying shot **outside the true centre** (`zones.trueCentrePct`, ~1% of ring radius) draws a seeded random start-direction offset — uniform in ±`physics.angleScatterMaxDeg` (3.0°), scaled linearly by distance from centre (zero at the true centre, max at the rim). Only the very middle of the sweet spot goes dead straight; good shots wander naturally (~±1° at the good-ring edge ≈ ±2.6 m at 150 m); mishit start directions get human scatter on top of their table values. Dead-centre shots draw nothing (fully deterministic); MISS never flies.
- *Known simplification:* a vacuum parabola at 160 m / 30 m launches at ~37° (real 7-irons launch ~16° but ride spin-lift). It reads fine as a cartoon arc; if playtesting says "too loopy", add light drag+lift and keep the config numbers as fit targets.
- *Calibration:* tour 7-iron ≈ 161 m carry / ~30 m apex — our defaults sit just under "tour perfect".

**Roll.** On landing, roll speed = horizontal landing speed; deceleration = per-outcome friction (good/perfect lowest, chunk effectively infinite). Low running shots land shallow ⇒ naturally long roll; steep pop-ups stop fast. **Distance counter = carry + roll**, frozen when the ball stops.

## 7. Camera

Everything in config (§9). Defaults are first guesses — this is the block the brief expects to refine by eye.

- **Initial framing (refined in M1):** `pos (0, 0.25, 0.55)`, `lookAt (0, 0.0475, 0)` (the teed ball's centre), `fov 34°`, `near 0.05 m` — a long-lens look ~0.6 m behind/above the ball, ball centre-frame with the field sweeping away behind. The original first guess (5.2 m back, 52°) rendered the 43 mm ball ~8 px tall; the refined framing puts ball + M2 rings across the middle third.
- **Drone follow (M6, default flight camera):** after `follow.delaySeconds` (0.45 s — "let the ball start flying before the camera moves"), chase target = ball + `offset (0, 3.5, 10)` (behind/above). Position and lookAt smoothed with frame-rate-independent damped lerp: `x += (target − x) · (1 − e^(−k·dt))`, `posStiffness 3.0`, `lookStiffness 4.5`. FOV eases from the tee 34° to `flightFov` 55°, and the tee↔flight fog blend (`scene.fog.flightNearM/farM`, 30/190 m) shares the position stiffness. The ball gets a minimum apparent size (`scene.ball.minApparentPx`, 9 px) at range. Pure rig math in `systems/camera-math.ts`; 21 rig unit tests.
- **Fly-back** (decision #4; M6 `states/flyback.ts`): after RESULT, animate position, lookAt, FOV **and fog** back to the exact tee framing over `flyBack.seconds` (1.5 s), eased in-out cubic, landing bit-exactly — a graceful walk back to the tee. The resting ball is re-teed once it leaves the frame; R cuts home instantly from anywhere.
- **Vignette:** CSS radial-gradient overlay, strength 0.35, static. No DoF, no exposure adaptation.
- **Arc debug view (M4.5; kept as an option by user decision):** off by default — enable with `camera.arcPreview.enabled: true` or `?arc=1`. On flight launch the fixed tee camera eases once (`camera.arcPreview.transitionMs`, 250 ms) to a framing that fits the whole predicted arc — closed-form trajectory samples, tangent-plane fit checked against the viewport aspect, FOV clamped to `[fovMinDeg, fovMaxDeg]` (34–60°). On portrait viewports the boosted worst-end slices/hooks clamp at 60° and crop only the earliest climb — raise `fovMaxDeg` to ~67 if that ever bothers you. Tee fog throughout, instant cut back to the tee framing at READY, MISS never re-aims, SWING untouched — the white-trail-on-black-void look for judging angles and arcs while tuning. **The M6 drone follow is the default flight camera; the two modes are mutually exclusive.**

## 8. UI elements

| Element | Behaviour |
|---|---|
| Ball + target rings | Diegetic world-space quads around the ball: edge ring + optional good-zone halo; **sweet-spot ring not drawn** (hidden zone, §5); flash the outcome colour at impact (M5) |
| Impact marker | Round glowing orb (warm orange default, white-hot core) at the aim point — reads as "place of impact", not a reticle; subtle breathing pulse; speed never affects outcome (M4.5 redesign — the M2 four-arm reticle and its velocity tilt were removed; red was tried and rejected as too intense) |
| Club (M5) | Face + fading shaft stub sweeping in from the bottom of the screen at swing expiry; the **face centre meets the marker's final position** — the impact-model geometry made visible (marker up ⇒ club centre high ⇒ thin; bottom rim ⇒ ground-first chunk); whiff passes over the ball entirely |
| Timer bar | Centred under the ball; drains full→empty; pulses near zero |
| Arrow-key indicator | Top-left cluster; pressed keys light up; on touch, replaced by a small "drag to steer" hint |
| Distance counter | Top-right, LARGE; counts up during flight + roll (damped); whole metres |
| Apex counter | Top-right, smaller, directly under distance; counts up and **latches at max** |
| Shot label | Big colour-coded word (PERFECT / GOOD / TOP / CHUNK / SLICE / HOOK / SHANK / MISS), pops in at impact, stays through flight |
| Trail | Line strip of the last ~96 ball positions, fading tail |
| Result | Label + final numbers hold ~2.2 s; any input skips |

Layout adapts to any viewport (portrait/landscape, safe-area insets for notches). Overlays are HTML/CSS so they reflow for free.

## 9. Configuration — one typed file: `src/config.ts`

```ts
export interface ClubConfig {
  id: string;  name: string;        // e.g. '7i', '7 Iron'
  maxCarryM: number;               // perfect-shot carry, metres (160)
  maxApexM: number;                // perfect-shot apex, metres  (30)
  rollFriction: number;            // m/s² deceleration while rolling
}

export interface ZonesConfig {     // all % of target-ring radius, 1 decimal
  perfectRadiusPct: number;        // 8.0   – brief item 3
  goodRadiusPct: number;           // 36.4  – brief item 4; = ball silhouette at radiusMultiple 2.75 (decision #6)
  topBandPct: number;              // 70.0
  missBandPct: number;             // 92.0  – brief item 2 (miss margin)
  chunkBandPct: number;            // 85.0  – brief item 2 (chunk margin)
  sliceBandPct: number;            // 62.0
  shankBandPct: number;            // 88.0  – brief item 2 (shank margin)
  hookBandPct: number;             // 62.0
}

export interface SwingConfig {
  timerSeconds: number;            // 3.5   – brief item 5
  inputForce: number;              // radii/s²
  driftStrength: number;           // radii/s²
  driftFrequency: number;          // Hz of layered sine noise
  damping: number;                 // per-second velocity damping
  startRadiusMinPct: number;       // 40.0  – random start annulus
  startRadiusMaxPct: number;       // 80.0
}

export interface CameraConfig {    // brief item 6
  initial: { pos: Vec3; lookAt: Vec3; fov: number };
  follow:  { delaySeconds: number; offset: Vec3; posStiffness: number; lookStiffness: number; flightFov: number };
  flyBack: { seconds: number; easing: 'inOutCubic' };
  vignette: { strength: number };
}

export interface AnimConfig {      // brief item 7
  clubSwingMs: number;             // 220  – club face sweeps in
  impactFlashMs: number;           // 120
  labelPopMs: number;              // 250
  counterLerp: number;             // 8    – per-second counter smoothing
  resultHoldSeconds: number;       // 2.2
  trail: { points: number; fadeSeconds: number };  // 96, 1.2
}

export interface PhysicsConfig {
  gravity: number;                 // 9.81
  curveAccelPerRadius: number;     // lateral accel per unit severity (m/s²)
  mistakeNoisePct: number;         // 2 – variance on non-perfect shots
}

export interface GameConfig {
  clubs: ClubConfig[];             // starts with one entry: 7 Iron
  activeClubId: string;
  zones: ZonesConfig;  swing: SwingConfig;  camera: CameraConfig;
  anim: AnimConfig;     physics: PhysicsConfig;
  debug: { overlay: boolean; seed?: number; forceZone?: string };
}
```

Brief's seven configurables → `clubs[].maxCarryM / maxApexM` (1), `zones.*BandPct / missBandPct` (2), `zones.perfectRadiusPct` (3), `zones.goodRadiusPct` (4), `swing.timerSeconds` (5), `camera.*` (6), `anim.*` (7). Plus URL overrides: `?debug=1` (FPS, crosshair x/y, zone, computed shot), `?seed=n` (deterministic drift + start), `?zone=shank` (force a final crosshair position — the test harness).

The live schema has grown past this sketch: M1 added a `scene` block (fog, light/toon, ground, ball, tee, shadow) and `camera.nearM/farM`. Treat `src/config.ts` as the authoritative schema; this section is the map of intent.

## 10. Milestones

Each milestone ends runnable, committed, and testable.

### M0 — Scaffold & render loop
**Goal:** the app boots.
Vite + TS + Three.js; fullscreen black canvas; viewport/resize handling; clamped delta-time loop; `?debug=1` FPS overlay.
**Run & test:** `npm run dev` → black fullscreen canvas holding 60fps; resize/orientation clean.

### M1 — Tee scene & framing
**Goal:** the stage.
Ground plane (canvas-generated stripe texture, fog to black), dimpled white ball (generated dimple texture), toon lighting, blob shadow, vignette overlay, camera framing driven entirely by config.
**Run & test:** framed tee view; edit camera numbers in `config.ts`, see the change on save.

### M2 — Aiming sandbox
**Goal:** the interface, without the game.
Target rings around the ball (edge ring at `radiusMultiple` 2.75; good zone = the ball's silhouette per decision #6, faint halo optional; sweet-spot ring), crosshair, arrow keys + WASD + relative-drag touch input, on-screen key indicator, crosshair clamped to the circle.
**Run & test:** steer the crosshair everywhere, smoothly; keys light up; touch drag works on a phone.

### M3 — Swing minigame
**Goal:** the core loop is playable.
Any key/tap starts the swing; timer bar drains; random crosshair start; drift active; herding works; timeout samples the position and classifies the outcome; label + debug readout (normalised x/y, zone, would-be carry/apex). R restarts — hidden: functional but never advertised in the UI (a testing convenience only).
**Run & test:** play repeatedly; with `?debug=1&zone=shank` (etc.) force and verify every classification.

### M4 — Ball flight & outcome
**Goal:** the payoff.
Impact model implemented (zones → carry/apex/dir/curve/roll + noise), launch solver, flight integration, trail, landing + roll with per-outcome friction, top-right counters (distance counts up through flight and roll; apex counts up and latches), label persists. Camera still static.
**Phase 1 prerequisite (done pre-M3):** the §6.2 outcome tables are locked in `config.ts` as the `outcomes` block (severity domains in §6.2) — M4 consumes them and must not invent table numbers in code.
**Run & test:** seeded shots from every zone produce visibly distinct shapes (hook curls left, slice right, top runs low, chunk pops and dies, shank rockets right, whiff nothing); counters behave.

### M5 — Club & impact animation
**Goal:** the strike moment.
Club head (face + shaft stub fading halfway) sweeps in from the bottom of screen over `clubSwingMs`; impact flash; rings flash the outcome colour; whiff animation for MISS (club passes over the ball, ball stays).
**Run & test:** the strike reads clearly and feels snappy; timing tweakable in config.

### M6 — Drone camera
**Goal:** the ride.
After `follow.delaySeconds`, damped chase (configurable stiffness/offset/FOV); after the result hold, animated fly-back to the tee framing.
**Fog note (M1 finding):** M1's fog (`scene.fog.nearM/farM` = 0.65/2.9 m) is tuned to the close tee framing. The drone view will need its own, much larger fog distances (or a dynamic fog fade during follow/fly-back) — otherwise the whole field renders black once the camera is more than ~3 m from the ball.
**Ball visibility (M4 finding):** from the tee framing the frustum tops out 3.2° below horizontal — an airborne ball leaves the top of the frame within ~1 frame of launch and is sub-pixel at 160 m. The drone follow is what makes flight watchable; if the ball still reads too small at range, give it a minimum apparent size (screen-space scale by distance). The M4.5 arc-preview framing stays as an optional debug view — `?arc=1` or `camera.arcPreview.enabled` (default **off**, tee fog, mutually exclusive with the chase) — while the drone follow becomes the default flight camera.
**Run & test:** the full shot experience end-to-end; follow has pleasing lag; zero jitter; all camera params in config.

### M7 — Flow, polish & perf pass
**Goal:** it's a game.
Full loop (RESULT → fly-back → READY, any-key skip — the skip shortens the RESULT hold; the fly-back itself still plays for flying shots), label/counter animations, mobile portrait + landscape layout with safe areas, pause on blur, perf pass (pixel-ratio cap, draw-call audit, allocation-free hot loop), README quick start + controls, config documentation.
**MISS skips the stationary FLY-BACK** (Phase 1 ruling, post-M6): a whiff never left the tee — on skip or expiry it goes straight from RESULT to READY, no empty 1.5 s wait.
**Run & test:** complete loop on the target laptop **and** a phone; sustained 60fps; `npm run build` produces a working `dist/`.

### M7.5 — Angle scatter (small patch, Phase 2; spec in §6.3)
**Goal:** good shots don't all go dead straight. Seeded random start-direction scatter: zero at the true centre (`zones.trueCentrePct` ~1% of ring radius), linear to ±`physics.angleScatterMaxDeg` (3.0°) at the rim; one extra RNG draw ([10]) for every flying shot outside the true centre; dead-centre = fully deterministic; carry/apex noise rules unchanged. The perfect fixture `(0,0)` stays scatter-free, so the existing fixture sweep must stay green under the zero-scatter test RNG.
**Run & test:** same seed twice → identical lines; two seeds → visibly different lines; `?arc=1` shows the spread.

### Backlog (post-M7, in rough priority order)

**M8 — art lift (Phase 3):** a presentation-only pass over everything M0–M7 built; see §11. The numbered items below are feature backlog, green-lit individually.

1. Club selection — driver / wedge / putter (the config is already a table)
2. Hazards — water + out-of-bounds remain (fairway bunkers are BUILT, M9.6: two sand ovals catching ~97–100% of full slices/hooks, plugging landings and stopping roll within ~2 m, with a BUNKER flourish)
3. Green/hole scoring (strokes, par, scorecard) — the art direction, the green/hole/flag visuals and hole-out detection are BUILT (M9); the scoring system is what remains
4. Sound
5. Left-handed mirror, difficulty ramp (drift speed per shot), shot history

### The Hole — user art direction (2026-12-29; BUILT as M9, 2026-12-30)

- **A real hole, not a floating field:** hitting down a **tree-lined fairway corridor** — forest on both sides — that opens to a **putting green with the hole and flag in the middle**; trees behind the green as well.
- **Grass zones, three deep:** **fairway** → **fringe** (visibly higher grass, but not punishing rough) ringing it → **rough** everywhere else. Natural gameplay tie-in for later: per-surface roll friction (the rough should kill rollout).
- **Fairway shape:** natural contour variation — edges wander, no perfect straight lines or rectangles.
- **Striping:** much wider, realistic mower stripes relative to the ball — real fairway stripes are metres wide. Interim change landed with the post-M7 Phase 1 review (user, 2026-12-29): `scene.ground.stripeWidthM` **0.12 → 3.0**; wandering stripe direction and contour-following stripes come with the full hole build.
- **Terrain:** subtle slopes and undulations overall, sitting in the bottom of a **shallow valley** whose sides slope more steeply toward the distance on both sides.
- **Sky:** fog dissolves to **sky blue** — a soft sky — instead of black, with **subtle white clouds in the distance**. (The CSS vignette may want a deep-blue tint once the sky lands; keep it subtle.)

**Engineering notes (Phase 1):**
- **Terrain vs physics — DECIDED (user, 2026-12-29):** keep the playable corridor near-flat; the flight/roll sim **ignores the ground contours entirely** — landing and roll stay on the flat plane, no heightfield, no overcomplicated roll physics. The valley rises outside the corridor, visuals only.
- **Green placement (built, M9):** the green + cup sit at the perfect-shot resting point (184.90 m, lateral 0) so a dead-centre PERFECT holes out. The flag reads in both flight camera modes — the tee framing geometrically never shows the ground past ~7 m (M4 finding), so "reads from the tee" was unachievable by design.
- **Trees must stay cheap:** instanced low-poly, fog-culled — the §12 budget still applies (integrated GPUs).
- **Routing (§11):** heightfield + terrain-aware landing/roll + green/hole scoring logic are **Phase 2** work; trees, sky, clouds, stripes, fringe/rough and green visuals are **Phase 3**. Likely a dedicated milestone after M8.

**M9 — The Hole (green-lit 2026-12-30; sized by Phase 1):** built as **one Phase 3 session** — the heavy half is visuals, and the only mechanical addition is a **bounded hole-out detection**: a circle-test on the ball's resting/rolling position in the flow layer, a drop tween into the cup and a HOLED flourish, then the normal result → fly-back → re-tee flow. No sim changes (the terrain decision already removed heightfield physics). The cup sits at the perfect-shot resting point (184.90 m, lateral 0) so a dead-straight perfect strike can hole out; cup placement is config. **Full scoring (strokes/par/scorecard) stays backlog**, green-lit separately. The corridor stays exactly flat (y = 0, the physics plane) — all terrain relief lives outside it with smooth blends, per the terrain decision above.

## 11. Execution routing (multi-model workflow)

How the work is distributed across models. Phase 1 also stays available as fallback/reviewer.

| Phase | Model | Owns |
|---|---|---|
| 1 — plan & art | `opencode-go/glm-5.3` | PLAN.md + `docs/`, architecture changes, diff review of every milestone, debugging escalations, and the tricky math (§6 impact model, launch solver, crosshair dynamics) if Phase 2 stalls |
| 2 — core build | `opencode-go/deepseek-v4.1-flash` | **M0–M7**, one milestone per session: all gameplay numbers come from `config.ts` (no magic numbers in code), no new dependencies beyond the M0 scaffold (Vite + TypeScript + Three.js), stop-and-ask instead of improvising |
| 3 — polish & juice | `opencode-go/glm-5.3-flash` | **M8** (the art lift, below) + the presentation side of any green-lit backlog item: ball dimple & toon shading, trail and target-ring glow (in-material), club swing snap and impact punch, landing bounce/roll juice, ground fog falloff, baked vertex-colour AO (§3), lighting balance, vignette |

**M8 — art lift** is Phase 3's milestone: a pure-presentation pass over everything M0–M7 built. No mechanics change and no `config.ts` key changes meaning — only how the existing game looks and feels on screen.

Handoff rules:

- Every executor gets **PLAN.md** as context — including §3 (art direction) and §8 (UI) for anything visual. If the art spec outgrows §3, Phase 1 spins it out into an `ART.md`; until then, §3 is the art bible. The milestone acceptance criteria (§10) and the commit history are the shared source of truth.
- **Any change to a `config.ts` value must name the key(s) and their old → new values** — in the commit message and in the report back to the user. The game is tuned by these keys, and the user needs to know exactly which dials moved.
- Phase 3 must **not** introduce a post-processing pipeline — effects stay in-material/CSS, the vignette stays a CSS overlay, and "AO" means baked vertex colour, never a screen-space pass.
- Any perf regression (budgets in §12) or cross-module bug escalates back to the Phase 1 model.
- Feel tuning — crosshair `inputForce` / `damping` / `driftStrength`, camera follow stiffness, `anim.clubSwingMs`, `anim.counterLerp` — is done by editing `config.ts` directly, not by model iteration.
- If a backlog item is green-lit (club selection, hazards, green + hole + scoring): its **gameplay logic is Phase-2 work; its presentation and juice are Phase-3 work**.

## 12. Test plan

- **Per milestone:** the "Run & test" criteria above are the acceptance bar; don't start the next milestone with them failing.
- **Determinism:** seeded RNG (`?seed=`) + forced zone (`?zone=`) make every outcome reproducible — a scripted sweep of all 8 labels runs in seconds.
- **Impact-model unit tests** (M4): pure function from `(x, y)` → shot params; assert zone boundaries, precedence, latched apex, monotone severity curves.
- **Devices:** the target integrated-graphics laptop + one phone (touch, portrait and landscape).
- **Perf budget:** 60fps floor (vsync'd), average frame < 12 ms, draw calls < 60, triangles < 100k, `pixelRatio ≤ 1.5`, zero allocations in the hot loop (pooled trail/particles). If a device dips: auto-fallback to pixelRatio 1.0 and shorter trail.
- **Manual edge sweep:** diagonal input, held key at swing start, resize mid-flight, blur mid-timer, rapid restarts, whiff, deliberate rim-camping (shank on purpose), ultra-wide and portrait viewports.

## 13. Assumptions

- Right-handed golfer; camera behind the ball; hosel on the lower-left of the clubhead from that view; a `handedness` flag can mirror everything later.
- Metres everywhere; 1 world unit = 1 m; ball at real scale (~43 mm) framed close so it reads as the target.
- One club at first — the **7 Iron** (160 m / 30 m); the config is already a club table.
- Flat, effectively infinite green (repeating texture + fog); no out-of-bounds in v1.
- English UI; no audio in v1.

## 14. Decisions log & open questions

### Decisions locked (2026-12-29)

1. **Toe/heel mapping: research-accurate.** Crosshair left (toe) starts right then hooks left; crosshair right (heel) starts left then slices right; extreme heel = shank hard right. Signs stay configurable if the feel ever needs flipping.
2. **Next shot: reset to the tee** (camera flies back, ball re-teed at origin).
3. **Touch steering: relative drag** (finger delta applies force like arrow keys).
4. **Between shots: animated fly-back** (~1.5 s eased drone move, not a cut).
5. **Chunk shape: severity-based** — mildly fat pops up steep and short; rim-level chunk is a low dribble.
6. **Good zone = the whole ball** (2026-12-29, post-M1 review): `zones.goodRadiusPct` 30.0 → **36.4** so the good ring exactly matches the ball's silhouette at `radiusMultiple` 2.75. Preserve the relation `goodRadiusPct = 100 / radiusMultiple` if the ring multiple ever changes.

### Open items (defaults chosen — veto any before/while building)

7. **Early shot — DECIDED (2026-12-29):** the hidden **P** key takes the shot immediately at the current crosshair position — desktop keyboards only, no mobile equivalent, never shown in any UI; documented in source code (same secrecy standard as R). **P, not S** — S was rejected because it steers down in WASD and would double-act. Originally "the timer always runs its full course (per the brief's wording)"; superseded by user decision.
8. **Label precedence:** bands first (MISS > SHANK > TOP > CHUNK > HOOK > SLICE), then dominant flaw outside the good ring. TOP covers the thin→top spectrum; CHUNK covers the fat→chunk spectrum (no separate "thin"/"fat" labels in v1).
9. **Boundaries:** bands use strict `>`; rings use `≤` — a point exactly on a threshold always resolves to the milder zone.
10. **Timer-end sampling:** the crosshair position is sampled on the last fixed substep at/before expiry — deterministic regardless of frame hitches.
11. **Held key at swing start** applies force immediately (no dead-time).
12. **"Any key"** means any keydown we receive (arrows included); browser-reserved keys (F5, etc.) can't be intercepted — accepted.
13. **Multi-touch:** only the first touch steers; extra touches ignored.
14. **Blur mid-swing:** pause on hide; refocus restarts that swing (timer resets).
15. **Whiff:** club still swings through, ball stays, label MISS, counters read 0.
16. **Camping the rim** to force a shank/chunk on purpose is allowed — player's choice, and funny.
17. **Counters:** distance = carry + roll (whole metres); apex latches at max (whole metres, never decreases).
18. **Degenerate solver inputs:** clamp min carry 1 m / min apex 0.2 m so dribbles and tops can't produce NaN.
19. **Difficulty:** fixed drift in v1 (config); ramping is backlog.
20. **Colour-blind support:** labels are text as well as colour, which covers the basics; a full pass is backlog.

## 15. References

- Original brief: [`PROMPT.md`](PROMPT.md) (verbatim)
- Golf strike physics research + sources: [`docs/research.md`](docs/research.md)
