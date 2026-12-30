# Tuning manual — `src/config.ts`

Every tunable in Golf Hackers lives in one typed file, [`src/config.ts`](../src/config.ts). This document is the map: each block, each key, its units, its default and what it does. When the two disagree, `config.ts` (and its inline comments) is authoritative.

- **How to tune:** edit `src/config.ts` and save — the dev server hot-reloads. Use `?seed=7&zone=perfect` (see [URL params](#url-params--debug-harness)) so two runs are comparable shot-for-shot. Feel tuning (`swing.inputForce` / `damping` / `driftStrength`, `camera.follow.*`, `anim.clubSwingMs`, `anim.counterLerp`) is meant to be done by editing these numbers directly (PLAN.md §11).
- **Changing a value:** name the key and old → new value in the commit message. Units are metres, seconds, degrees, Hz or "ring-radius units" (1 = the target-ring radius = `rings.radiusMultiple × scene.ball.radiusM`, 0.059125 m with the defaults) unless stated otherwise.
- **Colours** are CSS hex strings (sRGB). **Pairs** in the outcome tables are `[at region entry, at the region's worst point]`.
- **Invariants worth keeping:** `zones.goodRadiusPct = 100 / rings.radiusMultiple` (good zone = the ball's silhouette); `scene.fog.flightFarM ≤ camera.farM`; `render.fallbackPixelRatio ≤ render.pixelRatioCap`; `swing.driftLayers.weights` summing to 1.
- **M8 (art lift) keys are marked "M8"** — new visual knobs (ball rim/gloss/normal map, ring glow, trail glow, contact burst/squash, landing juice, baked AO) plus re-tuned lighting/fog/dimple values. The plan's constraints hold: no post-processing pipeline, AO is baked texture/vertex gradients only, and every effect is in-material or CSS. See the commit message for the full old → new list.
- **M9 (The Hole) keys are marked "M9"** — the world build: sky, clouds, valley terrain, grass zones (fairway → fringe → rough), the instanced forest, the green/cup/flag and the bounded hole-out catch. Changed existing values are documented old → new inline; the stripe keys moved from `scene.ground` to `scene.turf` (same values). The plan's constraints still hold: no post-processing, AO = baked vertex colour only, the corridor is the exactly-flat physics plane.
- **M9.6 keys are marked "M9.6"** — fairway bunkers (`scene.bunkers`: two sand ovals + the sand capture dials `bunkerFrictionMultiplier` / `bunkerLandingSpeedCut`, painted concave in the ground shader), the BUNKER flourish (`ui.bunkerLabel` / `ui.bunkerColor`) and the flag distance fade (`scene.hole.flag.fadeStartM` / `fadeGoneM`). No bunker changes to PLAN.md/PROMPT.md; the trail hardening added no keys.
- Presentation-only constants that are *not* in `config.ts` (CSS animation timings, layout sizes) are listed at the end.

World axes: **+X = right, +Y = up, −Z = downrange** (camera sits behind the ball at +Z).

---

## 1. Clubs — `clubs[]`, `activeClubId`

| Key | Units | Default | What it does |
|---|---|---|---|
| `clubs[].id` | string | `'7i'` | Short id used by `activeClubId` and future club selection. |
| `clubs[].name` | string | `'7 Iron'` | Display name. |
| `clubs[].maxCarryM` | m | `160` | Perfect-shot carry (tee → landing, curve included). Scaled by the outcome's `carryPct`. |
| `clubs[].maxApexM` | m | `30` | Perfect-shot apex above the tee. Scaled by `apexPct`. |
| `clubs[].rollFriction` | m/s² | `30` | Base deceleration while rolling; scaled per outcome by `outcomes.rollFrictionScale`. See §12. |
| `activeClubId` | string | `'7i'` | Which club in the table is in play (must match a `clubs[].id`). One club in v1. |

## 2. Hit zones — `zones`

All values are **% of the target-ring radius**, one decimal (PLAN.md §6.1). Rings use `≤`, bands use strict `>` / `<` (a point exactly on a threshold resolves to the milder zone). Precedence: `MISS > SHANK > TOP > CHUNK > HOOK > SLICE`, then the good ring (`GOOD`, then `PERFECT`), then dominant flaw outside the good ring (`|y| > |x|` ⇒ TOP if y > 0 else CHUNK; otherwise HOOK if x < 0 else SLICE).

| Key | Units | Default | What it does |
|---|---|---|---|
| `perfectRadiusPct` | % ring radius | `8.0` | Sweet spot: `r ≤ 8.0%` ⇒ **PERFECT**. Deliberately not drawn (hidden zone, discoverable by reward only). |
| `trueCentrePct` | % ring radius | `1.0` | Dead-straight zone (M7.5): `r ≤ 1.0%` gets zero start-direction scatter and draws no scatter uniform — the only deterministic flying shots. Must stay below `perfectRadiusPct` (a perfect shot outside the true centre still scatters — its carry/apex stay deterministic). |
| `goodRadiusPct` | % ring radius | `36.4` | Good ring: `r ≤ 36.4%` ⇒ **GOOD**. Equals the ball silhouette at `rings.radiusMultiple = 2.75` (keep `= 100 / radiusMultiple`). |
| `topBandPct` | % ring radius | `70.0` | Thin/top band: `y > 70%` ⇒ **TOP**. |
| `missBandPct` | % ring radius | `92.0` | Whiff band: `y > 92%` ⇒ **MISS** (no flight, 0 m). |
| `chunkBandPct` | % ring radius | `85.0` | Fat/chunk band: `y < −85%` ⇒ **CHUNK**. |
| `sliceBandPct` | % ring radius | `62.0` | Heel/slice band: `x > 62%` ⇒ **SLICE**. |
| `shankBandPct` | % ring radius | `88.0` | Hosel/shank band: `x > 88%` ⇒ **SHANK**. |
| `hookBandPct` | % ring radius | `62.0` | Toe/hook band: `x < −62%` ⇒ **HOOK**. |

The crosshair's offset from centre is the mirror of where the club's sweet spot lands on the ball: marker **up** ⇒ struck low (thin → top); **down** ⇒ struck high (chunk); **left** ⇒ toe (hook); **right** ⇒ heel (slice → shank).

## 3. Target rings — `rings`

World-space, billboarded quads around the teed ball. Sizes are metres so they scale with the ball at any viewport.

| Key | Units | Default | What it does |
|---|---|---|---|
| `radiusMultiple` | × ball radius | `2.75` | Target-ring radius. 2.75 keeps the rings in the middle third on desktop and inside the width on a 390 px portrait phone. |
| `edge.widthM` | m | `0.0016` | Outer edge-ring core line width (≈ 3.6 px at 1280×800). The aiming marker is hard-clamped inside this ring. |
| `edge.color` | CSS hex | `'#ffffff'` | Edge-ring colour. |
| `edge.opacity` | 0–1 | `0.95` | Edge-ring opacity. |
| `edge.outlineM` | m | `0.0006` | Dark ink outline added on each side of the core (0 = none). |
| `edge.outlineColor` | CSS hex | `'#0b1c11'` | Outline colour (deep green-black). |
| `edge.outlineOpacity` | 0–1 | `0.32` | Outline opacity. |
| `edge.glowM` | m | `0.0035` | **M8:** soft Gaussian glow band hugging the core's outside (sigma = glowM / 2.5, ≈ 7.8 px at 1280×800; 0 = off). Tinted with the flash colour at impact like the core. |
| `edge.glowOpacity` | 0–1 | `0.3` | **M8:** peak glow opacity — keeps the ring from reading as a hard 3 px line. |
| `goodHalo.enabled` | boolean | `true` | Draw the faint confirmation halo just beyond the ball silhouette (the ball edge is the real good-zone marker). |
| `goodHalo.radiusPct` | % ring radius | `38.6` | Halo centre radius (≈ 2 pp beyond `zones.goodRadiusPct`). |
| `goodHalo.widthM` | m | `0.0018` | Visible halo thickness (Gaussian falloff, sigma = widthM / 2.5). |
| `goodHalo.color` | CSS hex | `'#ffffff'` | Halo colour. |
| `goodHalo.opacity` | 0–1 | `0.3` | Peak halo opacity — deliberately very faint. |

At impact the rings flash `ui.labelColors[label]` (see `anim.impactFlashMs`). There is no sweet-spot ring (removed in M4.5).

## 4. Swing feel — `swing`

Fixed 120 Hz substep crosshair dynamics: `a = inputForce·inputDir + drift(t)`, `v += a·dt`, `v *= exp(−damping·dt)`, `p += v·dt`, clamped to the unit circle. Only the final position matters.

| Key | Units | Default | What it does |
|---|---|---|---|
| `timerSeconds` | s | `3.5` | How long the aiming minigame lasts before the shot is taken. |
| `timerPulseSeconds` | s | `0.5` | Final seconds of the timer in which the bar pulses (and turns `ui.timerBar.pulseColor`). |
| `inputForce` | radii/s² | `2.5` | Steering acceleration from held keys / drag. With `damping 2.0` ≈ 0.7 radii of travel per second of held input. |
| `driftStrength` | radii/s² | `0.9` | Peak wander acceleration of the layered-sine drift per axis (≈ 36% of `inputForce`). |
| `driftFrequency` | Hz | `0.45` | Base frequency of the drift noise. |
| `driftLayers.freqMultipliers` | × base, 3 layers | `[1, 1.9, 3.2]` | Frequency of each sine layer relative to `driftFrequency` (0.45 / 0.855 / 1.44 Hz — incommensurate so the wander never visibly repeats). |
| `driftLayers.weights` | relative, 3 layers | `[0.55, 0.3, 0.15]` | Weight of each layer; kept summing to 1 so peak drift per axis ≈ `driftStrength`. |
| `damping` | 1/s | `2.0` | Per-second velocity damping (`v *= exp(−damping·dt)`): snappy response, settles quickly. |
| `substepHz` | Hz | `120` | Fixed simulation substep rate (deterministic under frame jitter; also the expiry sampling grid). |
| `startRadiusMinPct` | % ring radius | `40.0` | Inner radius of the random spawn annulus. |
| `startRadiusMaxPct` | % ring radius | `80.0` | Outer radius of the random spawn annulus (never dead centre, never on the rim). |

Drift acceleration per axis: `driftStrength · Σ_k weights[k] · sin(2π · driftFrequency · freqMultipliers[k] · t + phase_k)`, with one random phase per layer per axis drawn at each swing start.

## 5. Aiming marker — `marker`

The round, glowing "impact marker" (round = no orientation, so no velocity tilt) that replaces the old reticle. Sizes are metres at the tee framing.

| Key | Units | Default | What it does |
|---|---|---|---|
| `coreRadiusM` | m | `0.0016` | Radius of the white-hot core disc (≈ 3.5 px radius at 1280×800). |
| `glowRadiusM` | m | `0.0095` | Outer radius of the soft radial glow (sizes the marker quad; ≈ 21 px at 1280×800). |
| `color` | CSS hex | `'#ffb020'` | Glow colour (warm orange; red `#ff4438` was tried first and felt too intense). |
| `coreColor` | CSS hex | `'#ffffff'` | Core colour — white-hot so it reads on the ball, the field and the void. |
| `coreOpacity` | 0–1 | `1.0` | Core opacity. |
| `glowOpacity` | 0–1 | `0.95` | Glow opacity at the centre (full out to 42% of the pulsing radius, then smoothly to 0 at `glowRadiusM`). |
| `pulseHz` | Hz | `0.8` | Breathing-pulse rate (0 = steady glow); 0.8 = one gentle breath every 1.25 s. |
| `pulseAmplitude` | 0–1 | `0.15` | Pulse depth: glow radius ±15%, glow brightness ±9%, core radius ±9% (0 = no pulse). |

## 6. Club & impact animation — `club`

The chunky toon club head (octagonal beveled slab), hosel and fading shaft stub, and its sweep-in → contact → follow-through → fade choreography. Geometry is metres at world scale; target-frame offsets are ring-radius units. **Sweep duration is `anim.clubSwingMs`, ring flash is `anim.impactFlashMs`** (see §13). The club's face centre starts below the screen and arrives **exactly on the marker's final position** at contact.

### `club.head`

| Key | Units | Default | What it does |
|---|---|---|---|
| `widthM` | m | `0.072` | Face width, heel → toe (~1.7 ball diameters). |
| `heightM` | m | `0.038` | Face height, sole → top line (~0.9 ball diameters). |
| `thicknessM` | m | `0.03` | Head depth from the face plane back toward the camera (+Z). |
| `chamferPct` | % of `heightM` | `22` | Corner chamfer of the octagonal outline (chunky cut corners). |
| `bevelM` | m | `0.004` | Chamfer size on the front/back slab edges (catches the toon bands). |
| `color` | CSS hex | `'#8fa6bd'` | Main head colour (cool steel-blue). |
| `backColor` | CSS hex | `'#e6eef6'` | Raised back-pad colour — the face the camera actually sees. |
| `backWidthPct` | % of `widthM` | `60` | Back pad width. |
| `backHeightPct` | % of `heightM` | `56` | Back pad height. |
| `backDepthM` | m | `0.011` | How far the back pad stands proud of the head's back face. |
| `aoStrength` | 0–1 | `0.5` | **M8:** baked vertex-colour ambient darkening in the head's concavities (sole edge + the back-face seam where the pad sinks in; PLAN §11 — baked AO only, never a screen-space pass). 0 = off. |
| `tiltDeg` | degrees | `10` | Whole-club roll about the view axis in the square contact pose (+ = toe up). |

### `club.hosel`

| Key | Units | Default | What it does |
|---|---|---|---|
| `lengthM` | m | `0.016` | Hosel length along the shaft axis (short neck from the heel corner). |
| `radiusM` | m | `0.005` | Hosel radius at the head. |
| `color` | CSS hex | `'#6f8499'` | Hosel colour (darker steel than the head so the joint reads). |

### `club.shaft`

| Key | Units | Default | What it does |
|---|---|---|---|
| `lengthM` | m | `0.1` | Shaft stub length from the top of the hosel (~223 px along the axis at 1280×800 — a stub, not a full shaft). |
| `radiusM` | m | `0.0036` | Shaft radius. |
| `color` | CSS hex | `'#2f3a46'` | Shaft colour (dark graphite). |
| `fadeStartPct` | % of stub | `38` | Fraction of the stub (from the hosel) that stays fully opaque; vertex alpha then eases to 0 at the tip. |
| `leanLeftDeg` | degrees | `28` | Lean from vertical toward the heel side (−X): the shaft rises up-left. |
| `leanForwardDeg` | degrees | `10` | Lean from vertical toward the camera (+Z). |

### `club.sweep` (entry pose → contact, over `anim.clubSwingMs`)

| Key | Units | Default | What it does |
|---|---|---|---|
| `entryXRingRadii` | ring radii | `-0.45` | Face-centre entry X (slightly left of centre; sweeps up-right into the ball). |
| `entryYRingRadii` | ring radii | `-3.8` | Face-centre entry Y (well below the bottom of the tee framing — fully off-screen at t = 0). |
| `entryDepthM` | m | `0.1` | Entry depth toward the camera (≈ 1.2× bigger on screen), receding to the ball plane at contact. |
| `entryRollDeg` | degrees | `-26` | Entry roll offset (laid back, toe down) — decays to 0 at contact. |
| `entryYawDeg` | degrees | `-18` | Entry yaw offset (slightly open) — squares at contact. |
| `entryPitchDeg` | degrees | `10` | Entry pitch offset (slight sole-first) — squares at contact. |
| `easing` | `'inQuad' \| 'inCubic'` | `'inCubic'` | Sweep-in easing: accelerating like a real downswing, full speed at contact. **M8 changed value: `'inQuad'` → `'inCubic'`** — a sharper arrival snap (slower start, same contact instant). |

### `club.follow` (after contact, over `club.follow.ms`, decelerating)

| Key | Units | Default | What it does |
|---|---|---|---|
| `ms` | ms | `160` | Follow-through travel duration after contact. |
| `offsetXRingRadii` | ring radii | `-0.8` | Horizontal carry-through offset (−X = left). |
| `offsetYRingRadii` | ring radii | `0.9` | Vertical carry-through offset (+Y = up). |
| `awayM` | m | `0.16` | Depth away from the camera (downrange) — the "hit forwards, away" read. |
| `rollDeg` | degrees | `28` | Roll reached at the end of the follow-through (toe turns up). |
| `yawDeg` | degrees | `-22` | Yaw reached at the end (head wraps around). |
| `pitchDeg` | degrees | `8` | Pitch reached at the end. |
| `easing` | `'outQuad' \| 'outCubic'` | `'outCubic'` | Follow-through easing (fast at contact, decelerating). |

| Key | Units | Default | What it does |
|---|---|---|---|
| `fadeMs` | ms | `220` | Whole-club fade-out after contact (smoothstep alpha 1 → 0 from the contact instant; 0 = gone at contact). Gone before the 0.45 s drone delay ends. |

## 7. Steering drag input — `input`

Relative-drag pointer steering (the first active pointer steers; touch, pen and the primary mouse button all work).

| Key | Units | Default | What it does |
|---|---|---|---|
| `dragFullForcePxPerSec` | CSS px/s | `900` | Drag speed that maps to full-strength steering (input magnitude 1) — ≈ a brisk 15 px/frame swipe at 60 fps. |
| `dragSmoothing` | 1/s | `25` | One-pole smoothing rate of the drag input vector (≈ 40 ms time constant; ~0.1 s to stop). Higher = snappier. |

## 8. Camera — `camera`

Two mutually exclusive flight cameras: the **drone follow** (default) and the **arc debug view** (`camera.arcPreview` or `?arc=1`). See PLAN.md §7.

### Lens & tee framing

| Key | Units | Default | What it does |
|---|---|---|---|
| `nearM` | m | `0.05` | Near clip plane (the ball is framed ~0.59 m away). |
| `farM` | m | `300` | Far clip plane (fog hides everything long before this; keep ≥ `scene.fog.flightFarM`). |
| `initial.pos` | m `[x, y, z]` | `[0, 0.25, 0.55]` | Tee camera position (~0.59 m behind/above the ball). |
| `initial.lookAt` | m `[x, y, z]` | `[0, 0.0475, 0]` | Tee look-at = the teed ball's centre (`tee.heightM − tee.seatDepthM + ball.radiusM`). Keep it on the ball centre. |
| `initial.fov` | degrees | `34` | Tee vertical FOV (long-ish lens; ball spans ~12% of viewport height). |

### Drone follow — `camera.follow` (the default flight camera)

After `delaySeconds` the camera holds the tee framing, then chases: `target = ball + offset`, `x += (target − x)·(1 − e^(−stiffness·dt))`. FOV and the tee ↔ flight fog blend share the position stiffness; the chase runs through FLIGHT, ROLL and RESULT.

| Key | Units | Default | What it does |
|---|---|---|---|
| `delaySeconds` | s | `0.45` | How long the camera stays on the tee after contact before the chase engages. |
| `offset` | m `[x, y, z]` | `[0, 3.5, 10]` | Chase target relative to the ball (behind / above; \|offset\| ≈ 10.59 m). |
| `posStiffness` | 1/s | `3.0` | Damped-lerp stiffness for the camera position (and the FOV/fog blend). Lower = more lag. |
| `lookStiffness` | 1/s | `4.5` | Damped-lerp stiffness for the look-at target. |
| `flightFov` | degrees | `55` | FOV eased to while chasing. |

### Fly-back — `camera.flyBack`

| Key | Units | Default | What it does |
|---|---|---|---|
| `seconds` | s | `1.5` | Duration of the eased FLY-BACK return (position, look-at, FOV and fog → exact tee framing; inOutCubic; lands bit-exactly). Still plays in full when the RESULT hold is skipped; a MISS skips it entirely. |
| `easing` | `'inOutCubic'` | `'inOutCubic'` | Easing curve of the return. |

### Arc debug view — `camera.arcPreview` (optional analysis view, off by default)

Fixed tee position, one eased re-aim at FLIGHT enter to frame the whole closed-form arc; tee fog throughout; instant cut to the tee at READY; MISS never re-aims; the drone chase does not run.

| Key | Units | Default | What it does |
|---|---|---|---|
| `enabled` | boolean | `false` | Master switch (`?arc=1` forces it on for a session). false = drone follow; true = arc debug view. |
| `fovMinDeg` | degrees | `34` | Narrowest vertical FOV the arc framing may use. |
| `fovMaxDeg` | degrees | `60` | Widest vertical FOV; if the arc needs more, the aim re-centres on apex + descent + landing and crops the earliest climb. Raise to ~67 if portrait worst-end slices/hooks bother you. |
| `marginPct` | % | `12` | Headroom around the projected arc bounds (arc fills ≤ ~1/(1+margin) ≈ 89% of each frame half-size). |
| `transitionMs` | ms | `250` | Tee → arc eased pan/zoom duration at FLIGHT enter (0 = instant). |
| `easing` | `'inOutCubic'` | `'inOutCubic'` | Easing of the tee → arc transition. |
| `skipFirstSeconds` | s | `0.1` | Flight time after launch ignored when fitting the frame (the launch moment sits at an extreme close angle). |
| `sampleCount` | count | `28` | Closed-form flight samples from `skipFirstSeconds` to landing, plus the exact apex. 24–32 keeps the envelope within a few tenths of a degree. |

### Vignette — `camera.vignette`

| Key | Units | Default | What it does |
|---|---|---|---|
| `strength` | 0–1 | `0.35` | Edge darkness of the static CSS radial-gradient vignette overlay (`--vignette-strength`). Unchanged in M8/M9; the M9 refinement is the planned **deep-blue tint** (the gradient's black stops became `rgba(6, 14, 34, …)` in `styles/vignette.css`) so the edge darkening belongs to the sky instead of the old black void. |

## 9. Scene look — `scene`

### Fog — `scene.fog` (linear fog dissolving the field into the sky — M9: was black)

| Key | Units | Default | What it does |
|---|---|---|---|
| `nearM` | m | `0.5` | Tee fog: distance where the field starts dissolving (tuned to the ~0.6 m tee framing; also the arc debug view's fog for the whole shot). **M8 changed value: `0.65` → `0.5`** — the dissolve starts earlier so the near field reads as a gradient, not a step. |
| `farM` | m | `3.4` | Tee fog: distance where the field is fully dissolved. **M8 changed value: `2.9` → `3.4`** — a longer, gentler falloff. |
| `flightNearM` | m | `30` | Flight fog: fog-near while the drone chases (keep well inside `camera.farM`). |
| `flightFarM` | m | `190` | Flight fog: fog-far while the drone chases — the horizon dissolves to sky here (≤ `camera.farM`). |

**M9 colour change:** both fog sets dissolved to black `#000000` (M0–M8); both now dissolve to `scene.sky.color` (`'#a9d7f2'`), which is also `scene.background` and the renderer clear colour — the world fades seamlessly into the sky.

### Sky — `scene.sky` (M9, The Hole)

| Key | Units | Default | What it does |
|---|---|---|---|
| `color` | CSS hex | `'#a9d7f2'` | **M9 changed value (colour of the void): `#000000` → `'#a9d7f2'`.** One colour owns the horizon: the fog dissolve, `scene.background` and the renderer clear colour. Soft sky blue; the tee view's near-field dissolve becomes a soft blue haze instead of the black void. |

### Clouds — `scene.clouds` (M9: distant white billboards)

One instanced draw call; sprites ride a ring around the hole's midpoint at the far-fog distance and barely drift. `fog` is off for them (they sit beyond fog-far and must read against the sky).

| Key | Units | Default | What it does |
|---|---|---|---|
| `enabled` | boolean | `true` | Clouds on/off. |
| `count` | count | `7` | Sprite count (all in one InstancedMesh). |
| `color` | CSS hex | `'#ffffff'` | Sprite colour. |
| `opacity` | 0–1 | `0.85` | Sprite opacity. |
| `altitudeM` | m | `70` | Ring height above the valley floor. |
| `ringCentreZM` | m | `-110` | Ring centre's downrange z (the hole's midpoint). |
| `ringRadiusM` | m | `235` | Ring radius (beyond the 190 m flight fog — hence `fog: false`). |
| `radiusJitterM` | m | `25` | Per-sprite ± ring-radius jitter. |
| `sizeMinM` / `sizeMaxM` | m | `45` / `85` | Sprite width range. |
| `driftSpeedMps` | m/s | `1.2` | Tangential drift along the ring (barely drifting). |

### Toon lighting — `scene.light` (hemisphere fill + one key light, no shadow maps)

| Key | Units | Default | What it does |
|---|---|---|---|
| `toonSteps` | bands | `4` | Number of hard bands in the toon gradient map. **M8 changed value: `3` → `4`** — an extra band so the normal-mapped dimples read as curved surfaces at the ~100 px close-up. |
| `toonShadeFloor` | 0–1 | `0.42` | Brightness of the darkest band. **M8 changed value: `0.35` → `0.42`** — lifts the shadow side so the ball keeps detail on screen. |
| `hemiSkyColor` | CSS hex | `'#e6f4ff'` | Hemisphere fill from above (pale cool sky). |
| `hemiGroundColor` | CSS hex | `'#74b884'` | Hemisphere bounce from below (soft green turf). |
| `hemiIntensity` | intensity | `0.78` | Hemisphere fill intensity. **M8 changed value: `0.9` → `0.78`** — less flat fill, more directional read now that the ball carries rim light + gloss. |
| `sunColor` | CSS hex | `'#fffdf6'` | Key light colour (warm white). |
| `sunIntensity` | intensity | `2.6` | Key light intensity (with hemi 0.78, fully lit surfaces land at ≈ 1.0). |
| `sunPosition` | m `[x, y, z]` | `[1.4, 2.2, 1.5]` | Key light position relative to the ball (only the direction matters): upper right, slightly in front. |

### Ground — `scene.ground` (M9: the flat plane became the valley heightfield)

| Key | Units | Default | What it does |
|---|---|---|---|
| `sizeM` | m | `2000` | **M9 re-homed key:** the terrain footprint's side length (a graded-density heightfield reaches ±sizeM/2 in x and z; fog hides every edge long before it). Was the flat plane's side (M6: 300 → 2000). The PLAN §12 invariant "ground covers every shot" holds (tests/camera.test.ts). |
| `teeAo.radiusM` | m | `0.9` | **M8:** radius of the baked ambient-occlusion gradient disc under the tee (a soft radial darkening that grounds the near field — texture gradient, PLAN §11; never a screen-space pass). |
| `teeAo.opacity` | 0–1 | `0.16` | **M8:** peak AO disc opacity (0 = off). The landing spots out in the field keep the ball's blob shadow instead. |

**M9 removed/moved keys (old → new):** `scene.ground.stripeWidthM` 3.0 → `scene.turf.stripeWidthM` (unchanged value); `scene.ground.stripeColorA/B` → `scene.turf.fairwayColorA/B` (unchanged values); `scene.ground.stripeAngleDeg` 0 → **removed** (stripes now follow the wandering corridor line, so a fixed angle is obsolete). The flat 2-triangle plane itself is replaced by `scene.terrain` + `scene.turf`.

### Valley terrain — `scene.terrain` (M9, visuals only)

The playable corridor stays **exactly flat at y = 0** (the physics plane — PLAN §10 terrain decision); every relief term is masked to start outside the wandering fairway edge. Procedural and deterministic: seeded sines (phases from `seed`) + value noise — no Math.random anywhere.

| Key | Units | Default | What it does |
|---|---|---|---|
| `seed` | integer | `11` | Phase seed of the shared profile curves (corridor wander/edge + noise). |
| `denseStepM` | m | `3` | Dense-core grid step (the triangle budget: ~23k tris total). |
| `denseHalfXM` | m | `120` | Dense core half width about the corridor axis. |
| `denseMinZM` / `denseMaxZM` | m | `-300` / `35` | Dense core z range (downrange end / behind the tee). |
| `gradeGrowth` | × | `1.3` | Per-ring growth of the graded outer rings (reaches `scene.ground.sizeM` in ~9 rings). |
| `wallHeightM` | m | `9` | Full valley-wall height at the tee end (shallow). |
| `wallStartM` | m | `2` | The wall starts rising this far outside the wandering fairway edge. |
| `wallBlendM` | m | `70` | Distance over which the wall reaches full height (the valley's blend). |
| `steepenFromM` | m | `80` | Downrange distance where the valley sides start steepening. |
| `steepenFactor` | × | `1.2` | Wall-height multiplier far downrange (2.2 ⇒ ≈ 20 m walls behind the green). |
| `wallRunSlopeM` | m/m | `0.02` | Continued rise beyond the wall blend (keeps far walls from reading as plateaus). |
| `undulationAmpM` | m | `0.5` | Subtle relief amplitude outside the corridor. |
| `undulationScaleM` | m | `26` | Undulation noise cell scale. |
| `undulationEdgeM` | m | `3` | Undulations begin this far outside the fairway edge. |
| `undulationBlendM` | m | `14` | Blend distance of the undulation ramp. |
| `aoStrength` | 0–1 | `0.4` | **Baked vertex-colour AO** in the terrain's dips (PLAN §11 — baked only, never a screen-space pass). 0 = off. |

### Grass zones — `scene.turf` (M9: fairway → fringe → rough, procedural in the ground shader)

The fairway is the wandering corridor (centreline + edge are seeded sines shared bit-for-bit between the height builder and the shader); the fringe is a ring of visibly higher, tufted grass; the rough is everywhere else. Mower stripes run downrange and **follow the corridor's wander** (phase driven from the centre-relative coordinate, not world x).

| Key | Units | Default | What it does |
|---|---|---|---|
| `corridorHalfWidthM` | m | `27` | Playable corridor half width about the wandering centreline — the physics plane's lateral extent (±0.6 m scatter stays well inside). |
| `corridorStartM` / `corridorStartBlendM` | m | `0` / `10` | Corridor fade-in along the hole (rough behind the tee). |
| `corridorEndM` | m | `197.5` | Corridor end — a thin fairway collar behind the green so the fairway wraps right around it; fringe → rough → forest beyond (M9.2: was 191.5 closed at the green, before that 206 + a 16 m blend; `corridorEndBlendM` removed). |
| `wanderAmpM` | m | `9` | Fairway edge wander amplitude (peak centreline offset). |
| `wanderScaleAM` / `wanderScaleBM` | m | `60` / `37` | Wavelengths of the two wander sines. |
| `wanderWeightB` | 0–1 | `0.38` | Weight of wander sine B (A carries 1 − this). |
| `edgeAmpAM` / `edgeScaleAM` | m / m | `1.6` / `21` | Fine edge contour sine A. |
| `edgeAmpBM` / `edgeScaleBM` | m / m | `0.9` / `11` | Fine edge contour sine B. |
| `fringeWidthM` | m | `2.6` | Fringe ring width outside the fairway edge. |
| `fringeBlendM` / `roughBlendM` | m | `1.4` / `2.2` | Fairway→fringe and fringe→rough blend distances. |
| `stripeWidthM` | m | `3.0` | **M9 re-homed key:** `scene.ground.stripeWidthM` 3.0 (user decision, unchanged value) — one mower stripe's width; stripes run downrange following the wander. |
| `fairwayColorA` / `fairwayColorB` | CSS hex | `'#a3e4a1'` / `'#96d995'` | **M9 re-homed keys:** `scene.ground.stripeColorA/B` (same values). |
| `fringeColor` | CSS hex | `'#8cc978'` | Fringe colour — visibly higher, deeper grass. |
| `roughColor` | CSS hex | `'#6faa68'` | Rough colour — darker, less saturated. |
| `mottleScaleM` | m | `1.7` | Tuft/mottle noise cell scale. |
| `fairwayMottleStrength` | 0–1 | `0.05` | Fairway mottle (subtle). |
| `fringeTuftStrength` | 0–1 | `0.18` | Fringe tufts. |
| `roughTuftStrength` | 0–1 | `0.26` | Rough tufts (coarsest). |

### Forest — `scene.trees` (M9: instanced low-poly toon trees, 2 draw calls)

Two archetypes (blob canopy / stacked-cone conifer), one InstancedMesh each. They line both sides of the wandering corridor with density variation and clearings, plus a backdrop band behind the green; placed only inside the visible fog range (`rangeM`).

| Key | Units | Default | What it does |
|---|---|---|---|
| `enabled` | boolean | `true` | Forest on/off. |
| `seed` | integer | `7` | Placement seed (density noise + jitter; independent of `terrain.seed`). |
| `rangeM` | m | `245` | Farthest tree distance (≈ the visible fog range — farther trees would never be seen). |
| `spacingM` | m | `5.5` | Along-corridor lining spacing. |
| `densityScaleM` | m | `34` | Density-noise cell scale (broad groves and clearings). |
| `densityThreshold` | 0–1 | `0.38` | Density below this clears the spot (0 = wall-to-wall forest). |
| `edgeOffsetM` / `edgeJitterM` | m | `4` / `6` | Lining starts this far outside the fairway edge / ± depth jitter. |
| `scaleMin` / `scaleMax` | × | `0.8` / `1.35` | Per-tree scale range (× archetype base). |
| `colourJitter` | 0–0.5 | `0.18` | Per-instance colour jitter (brightness + hue nudge — rows never read as planted soldiers). |
| `backdropWidthM` / `backdropDepthM` | m | `55` / `26` | Backdrop band half width / depth behind the green (beyond green + 12 m). |
| `backdropSpacingM` / `backdropDensityThreshold` | m / – | `4.5` / `0.15` | Backdrop grid spacing / density floor — a near-solid wall of forest behind the green, much thicker than the lining (M9.1). |
| `liningDepthRows` / `liningRowSpacingM` | – / m | `7` / `6.5` | Rows of lining trees deep into the rough on each side / row spacing outward — a forest band framing the fairway (M9.3; was a single row). |
| `blobShare` | 0–1 | `0.62` | Share of the blob archetype (rest are conifers). |

### The green, the cup, the flag — `scene.hole` (M9)

The green is an oval around the cup centre, painted in the ground shader with its own fine mow pattern; the cup is a rimmed dark decal at the same centre. Cup placement defaults to the perfect-shot resting point so a dead-straight PERFECT rolls in (the M9 bounded hole-out detection; full scoring stays backlog).

| Key | Units | Default | What it does |
|---|---|---|---|
| `cupCentreM` | m `[x, z]` | `[0, -184.9]` | Cup centre — the perfect-shot resting point (160 m carry + 24.9 m roll, deterministic). |
| `greenRadiusXM` / `greenRadiusYM` | m | `13` / `9.5` | Green oval radii (lateral / downrange). |
| `greenFringeM` | m | `2.2` | Green collar blending into its surroundings. |
| `greenColor` | CSS hex | `'#b4ec96'` | Putting-green colour (lighter, finer than the fairway). |
| `greenStripeWidthM` / `greenStripeStrength` | m / 0–1 | `1.6` / `0.1` | Fine diagonal mow pattern on the green. |
| `cupRadiusM` | m | `0.3` | Cup decal radius. **HONESTY NOTE:** a real cup is 108 mm across (r = 0.054); at chase distance that is ~5 px, so the decal is cartoon-scaled ~5.6× to read. The physics catch below stays honest. The decal's readable envelope is ≈ 25 m (beyond that the flight fog start washes it out — like a real approach shot). |
| `cupRimWidthM` | m | `0.09` | Light lip ring width. |
| `cupColor` / `cupRimColor` | CSS hex | `'#26371c'` / `'#dcedc2'` | Cup interior / rim colours. |
| `catchRadiusM` | m | `0.35` | **The M9 hole-out catch:** while the ball rolls or rests, a ground position within this distance of the cup centre drops in (a flow-layer circle-test — the sim is untouched). Tuned BELOW the ±0.68 m lateral scatter of a perfect at the sweet-spot edge (those must NOT hole out) and above zero (a dead-straight PERFECT rests exactly on the cup — it MUST). Mid-ring perfects trickle in when their scatter keeps them inside the radius — a genuine achievement gradient. |
| `dropMs` | ms | `480` | Drop tween duration (trickle to the lip, then an accelerating drop). |
| `dropSinkM` | m | `0.1` | How far below the ground the ball sinks into the cup (visual only). |
| `flag.poleHeightM` / `poleRadiusM` | m | `2.4` / `0.022` | Pole height above the green / radius. |
| `flag.poleColor` | CSS hex | `'#f6f6f2'` | Pole colour (warm white). |
| `flag.clothLengthM` / `clothHeightM` | m | `0.85` / `0.55` | Flag cloth size. |
| `flag.clothColor` | CSS hex | `'#d94f45'` | Cloth colour — classic red reads on green + sky. |
| `flag.swayAmpM` / `swayHz` | m / Hz | `0.09` / `1.1` | Cloth sway amplitude at the free edge / frequency (cheap in-material vertex wave). |
| `flag.fadeStartM` / `flag.fadeGoneM` | m | `50` / `180` | **M9.6 flag distance fade (replaces the blanket `fog: false` exemption):** full colour while the camera is within `fadeStartM` of the flag, then an in-material mix toward `scene.sky.color`, fully sky-coloured at `fadeGoneM` (essentially invisible). The flag materialises as the drone approaches the green and never shouts from the tee / arc / far-chase views. `fog` stays false — the fade is its own curve, not the 0.5–3.4 m tee fog. Pixel probe: flag-red present at 40 m, 0 red pixels from ~100 m, pure sky at 180 m. |

The pole and cloth keep `fog: false` (the tee fog is a near-field dissolve), and the M9.6 distance fade replaces it: both materials mix their final colour toward the sky colour between `flag.fadeStartM` and `flag.fadeGoneM` (in the fragment shader, in linear working space, before the output colour-space conversion — so at `fadeGoneM` the output equals the sky background exactly). Note the tee framing's frustum tops out below horizontal, so the flag (and everything past ~7 m) is geometrically outside it — the tee view is ball + rings + near turf dissolving into haze; in the arc view the flag at ~185 m is fully faded.

### Fairway bunkers — `scene.bunkers` (M9.6)

Two sand ovals, one each side of the corridor, placed from measured seeded landings (7-iron, noise-neutral): the slice fixture lands at ≈ (+21.4 m, 85.4 m downrange) and rests at ≈ (+24.2 m, 90.2 m) → the RIGHT bunker sits at (+22, −90); the hook fixture lands at ≈ (−20.5 m, 101.3 m) and rests at ≈ (−23.3 m, 107.0 m) → the LEFT bunker sits at (−22, −105). Each oval is 9 m across × 16 m along. ONE config block feeds both the sim capture (`systems/ballistics.ts`) and the ground-shader paint (`view/ground.ts`) — what you see is exactly what catches the ball. The terrain mesh stays flat (painted shading only; the corridor is the physics plane).

| Key | Units | Default | What it does |
|---|---|---|---|
| `enabled` | boolean | `true` | Master switch: false = no sand capture and no sand paint (pre-M9.6 fairway behaviour). |
| `ovals[]` | `{ centreM: [x, z]; radiusXM; radiusZM }` | `[-22, -105]` and `[22, -90]`, `4.5` / `8` each | The bunker ovals (centre + lateral/downrange radii, metres). The sim tests every oval with a pure point-in-ellipse check ((x−cx)/rx)² + ((z−cz)/rz)² ≤ 1, boundary included, no RNG); the ground shader paints the first 4. |
| `sandColor` | CSS hex | `'#e6d7a3'` | Pale sand floor colour. |
| `sandRimColor` | CSS hex | `'#b49b63'` | Inner-wall shade colour — the shadowed wall band blends the sand toward this. |
| `sandDepthStrength` | 0–1 | `0.32` | **Concave read:** radial depth darkening at the centre of the dish (the floor darkens smoothly from the rim crest toward the middle). 0 = flat sand disc. |
| `sandWallShade` | 0–1 | `0.62` | **Concave read:** soft shadow band on the inner wall facing the camera / up-sun. |
| `sandLipHighlight` | 0–1 | `0.55` | **Concave read:** subtle bright lip crest on the far rim (light catching the edge). |
| `sandRimWidth` | fraction of oval radius | `0.3` | Inner wall / lip width (the outer ring of the oval that slopes up to the turf). |
| `sandEdgeBlend` | fraction of oval radius | `0.1` | Outer blend into the surrounding turf (0 = hard decal edge). |
| `sandEdgeWobble` | fraction of oval radius | `0.03` | Organic two-lobe edge wobble (outward only, so the paint always covers the physics oval); 0 = ruler-drawn ellipse. |
| `sandGrainStrength` | 0–1 | `0.07` | Sand grain / mottle strength. |
| `bunkerFrictionMultiplier` | × | `5` | **Sand roll friction:** a ball rolling inside a bunker oval decelerates at `clubs[].rollFriction × bunkerFrictionMultiplier` (the roll-class scale does not apply — sand is sand). 30 × 5 = 150 m/s² on the 7-iron: a ball rolling in at ~20 m/s stops in ≈ 1.3 m. The roll direction never changes, so the rim crossing distance is solved exactly (ellipse quadratic) and the rest of that substep runs on sand; stopping stays analytic (frame-pacing independent). |
| `bunkerLandingSpeedCut` | 0–1 | `0.25` | **Landing plug:** a ball LANDING inside a bunker oval has its horizontal landing speed multiplied by this (0.25 = three quarters of the speed is eaten by the sand; 0 = dead stop, 1 = no cut). Its roll then continues under the sand friction above, so it plugs within ≈ 0.1 m of the pitch mark. Flight (carry/apex/curve) and the RNG draw order are untouched. |

A ball that ends up resting in a bunker shows the **BUNKER** flourish (`ui.bunkerLabel` / `ui.bunkerColor`) — a flow-layer one-shot check of the resting point (the same pattern as HOLED); no state-machine or sim-outcome changes. Mild heel/toe misses (±8 m at ~130–140 m), straight shots and the green all sit clear of both ovals. In a 300-seed sweep of the 7-iron fixtures, 97% of slices and 100% of hooks came to rest in their side's bunker.

### Ball — `scene.ball` (real scale: 43 mm)

| Key | Units | Default | What it does |
|---|---|---|---|
| `radiusM` | m | `0.0215` | Ball radius (43 mm diameter). Also the unit behind `rings.radiusMultiple` and the marker/club ring-radius conversions. |
| `color` | CSS hex | `'#f8f8f2'` | Ball base colour (warm white so the lit band doesn't clip). |
| `dimpleStrength` | 0–1 | `0.1` | How dark the dimples are drawn in the colour map. **M8 changed value: `0.16` → `0.1`** — the flat grey ink recedes; dimples shade primarily through the baked normal map now. |
| `dimpleColumns` | count | `20` | Dimples around the equator. **M8 changed value: `14` → `20`** — denser bake for the ~100 px close-up. |
| `dimpleRows` | count | `11` | Dimple rows pole to pole. **M8 changed value: `8` → `11`.** |
| `dimpleNormalStrength` | × | `1.0` | **M8:** strength of the baked tangent-space dimple normal map (applied as the material's `normalScale`). Each dimple is baked as a smooth spherical depression so the key light models it instead of a flat grey dot. 0 = the M1 flat look. |
| `rimColor` | CSS hex | `'#dfeaff'` | **M8:** stylised rim-light colour (cool pale blue cartoon edge glow lifting the silhouette off the void and the green). In-material addition to the toon output — no post-processing. |
| `rimStrength` | 0–1 | `0.55` | **M8:** rim-light strength (0 = off). |
| `rimPower` | × | `2.6` | **M8:** rim falloff power (higher = a tighter edge line). |
| `glossStrength` | 0–1 | `0.5` | **M8:** stylised gloss sheen strength from the key light (0 = off). |
| `glossPower` | × | `24` | **M8:** gloss tightness (specular power). |
| `glossColor` | CSS hex | `'#ffffff'` | **M8:** gloss tint. |
| `minApparentPx` | CSS px | `9` | Minimum on-screen ball diameter: the ball mesh + blob shadow scale up (`×2.9` at the chase distance) so the ball never reads thinner than its 6 px trail. 1 at the tee; 0 disables. |

### Tee — `scene.tee`

| Key | Units | Default | What it does |
|---|---|---|---|
| `heightM` | m | `0.03` | Height of the tee rim above the ground (~1.4 ball radii). |
| `cupRadiusM` | m | `0.0135` | Outer radius of the flared cup at the rim. |
| `cupHeightM` | m | `0.009` | Height of the flared cup (top third of the tee). |
| `seatDepthM` | m | `0.004` | How deep the ball sits in the cup (teed ball centre y = `heightM − seatDepthM + ball.radiusM`; keep `camera.initial.lookAt.y` in sync). |
| `color` | CSS hex | `'#fdf3dd'` | Tee colour (warm cream). |

### Blob shadow — `scene.shadow` (soft dark blob under the ball; no shadow maps)

| Key | Units | Default | What it does |
|---|---|---|---|
| `radiusM` | m | `0.055` | Radius of the blob on the ground (~2.5 ball radii). |
| `opacity` | 0–1 | `0.42` | Peak darkness at ground level. |
| `flightFadeHeightM` | m | `14` | Height of the ball's bottom above the ground where the blob reaches its flight minimums. |
| `flightMinScale` | × | `0.3` | Blob scale at/above `flightFadeHeightM`. |
| `flightMinOpacity` | 0–1 | `0.05` | Blob opacity at/above `flightFadeHeightM`. |

## 10. Ball physics — `physics`

| Key | Units | Default | What it does |
|---|---|---|---|
| `gravity` | m/s² | `9.81` | Gravity used by the launch solver and the fixed-substep integration. |
| `curveAccelPerRadius` | m/s² per unit severity | `4.0` | Lateral in-flight acceleration at curve severity 1 (the outcome tables' `curve` pair × severity scales it; ≈ 46 m of bend at full severity on a 7-iron flight). |
| `mistakeNoisePct` | % | `2` | ± random variance on carry and apex for non-PERFECT shots (PERFECT is deterministic). |
| `angleScatterMaxDeg` | degrees | `3.0` | Maximum M7.5 start-direction scatter at the rim (`r = 1`). Signed offset uniform in ±this, scaled linearly from 0 at `zones.trueCentrePct` (≈ ±1.07° at the good-ring edge `r = 36.4%`, ≈ ±2.8 m lateral at 150 m). |
| `substepHz` | Hz | `120` | Fixed flight/roll integration substep rate (same determinism pattern as `swing.substepHz`). |
| `minCarryM` | m | `1` | Minimum solved carry — clamps degenerate outcomes (dribbles, tops) so the solver can never produce NaN. |
| `minApexM` | m | `0.2` | Minimum solved apex — same degenerate clamp. |

The launch vector is solved from a vacuum parabola with pinned carry: `v_y = √(2·g·A)`, `T = (v_y + √(v_y² + 2·g·h_tee)) / g`, `v_h = √(max(0, C² − (½·a·T²)²)) / T` — the touchdown distance equals the carry `C` even with lateral curve.

**Angle scatter (M7.5):** every flying shot outside the true centre draws one extra uniform `u` (RNG draw **[10]**, after carry/apex noise) and adds

`scatterDeg = (2u − 1) · physics.angleScatterMaxDeg · clamp01((r − r_tc) / (1 − r_tc))`

to the outcome table's `startDirDeg` (signed — either side), where `r = hypot(x, y)` is the final crosshair distance in ring-radius units and `r_tc = zones.trueCentrePct / 100`. Zero at/below the true centre (no draw), linear to ±`angleScatterMaxDeg` at the rim, applied on top of mishit table directions too; PERFECT keeps deterministic carry/apex, and MISS never flies.

## 11. Outcome tables & severity — `outcomes`

One entry per outcome region (PLAN.md §6.2). Percentages scale the active club's `maxCarryM` / `maxApexM`. Each numeric key is a pair `[entry, worst]`; severity 0 → 1 smoothsteps between the two across the region's domain:

- **good** — sweet-spot edge → good-ring edge; **graded regions** (`thin`, `highFace`, `heel`, `toe`) — good ring → band entry;
- **bands** — band entry → the next band's precedence cutoff (`top` ends at `zones.missBandPct`, `slice` at `zones.shankBandPct`; `chunk`, `shank`, `hook` run to the geometric rim);
- **perfect** and **miss** are flat.

| Key | Units | Default | What it does |
|---|---|---|---|
| `…carryPct` | % of club max carry | pair | Carry at severity 0 → 1. |
| `…apexPct` | % of club max apex | pair | Apex at severity 0 → 1. |
| `…startDirDeg` | degrees | pair | Start direction, negative = left of downrange. For `top` / `chunk` it is a magnitude cap — the sign follows x. The M7.5 angle scatter (§10) is added on top. |
| `…curve` | severity 0–1 | pair | In-flight curve magnitude at severity 0 → 1 (× `physics.curveAccelPerRadius` gives m/s²). |
| `…curveDir` | −1 / 0 / +1 | `0`, `1`, `-1` | Curve side: −1 left (toe/hook), 0 none, +1 right (heel/slice/shank). |
| `…roll` | roll class | — | `'long' \| 'medium' \| 'short' \| 'tiny' \| 'none'` — see §12. |

| Region | Label | `carryPct` | `apexPct` | `startDirDeg` | `curve` | `curveDir` | `roll` |
|---|---|---|---|---|---|---|---|
| `perfect` | PERFECT | `[100, 100]` | `[100, 100]` | `[0, 0]` | `[0, 0]` | `0` | long |
| `good` | GOOD | `[100, 84]` | `[100, 88]` | `[0, 0]` | `[0, 0]` | `0` | medium |
| `thin` | TOP | `[85, 55]` | `[75, 45]` | `[0, 0]` | `[0, 0]` | `0` | long |
| `top` | TOP | `[35, 12]` | `[8, 2]` | `[0, 3]` | `[0, 0.13]` | `0` | long |
| `miss` | MISS | `[0, 0]` | `[0, 0]` | `[0, 0]` | `[0, 0]` | `0` | none |
| `highFace` | CHUNK | `[85, 55]` | `[100, 115]` | `[0, 0]` | `[0, 0]` | `0` | short |
| `chunk` | CHUNK | `[18, 5]` | `[35, 2]` | `[0, 3]` | `[0, 0.13]` | `0` | none |
| `heel` | SLICE | `[85, 65]` | `[95, 85]` | `[0, -8]` | `[0.13, 0.53]` | `+1` | medium |
| `slice` | SLICE | `[65, 45]` | `[90, 75]` | `[-5, -10]` | `[0.6, 1]` | `+1` | short |
| `shank` | SHANK | `[20, 8]` | `[15, 5]` | `[25, 35]` | `[0.18, 0.35]` | `+1` | tiny |
| `toe` | HOOK | `[88, 70]` | `[100, 90]` | `[0, 8]` | `[0.13, 0.53]` | `-1` | medium |
| `hook` | HOOK | `[70, 50]` | `[95, 80]` | `[5, 10]` | `[0.6, 1]` | `-1` | short |

Signs (PLAN.md decision #1): heel / slice start LEFT then curve RIGHT; toe / hook mirror (start RIGHT, curve LEFT); shank rockets hard right and low; `top` runs low and mostly rolls; `chunk` pops up steep at band entry → bottom-rim dribble; `highFace` floats high and short.

## 12. Roll friction — `clubs[].rollFriction` × `outcomes.rollFrictionScale`

On landing the ball rolls with its horizontal landing speed and decelerates at `clubs[].rollFriction × outcomes.rollFrictionScale[rollClass]`. `'none'` stops dead on landing (chunk, miss). Distance counter = carry + roll.

**Bunkers (M9.6):** on the ground plane the surface switches inside the `scene.bunkers.ovals` ellipses — a ball LANDING in one has its horizontal landing speed × `scene.bunkers.bunkerLandingSpeedCut`, and a ball ROLLING inside one decelerates at `clubs[].rollFriction × scene.bunkers.bunkerFrictionMultiplier` instead of the formula above (the roll-class scale does not apply in sand). Everything else (flight, outcomes, counters, RNG draws) is untouched: a bunkered shot's distance counter simply stops sooner.

| Key | Units | Default | What it does |
|---|---|---|---|
| `outcomes.rollFrictionScale.long` | × | `0.7` | Long runners (perfect, thin, top): lowest friction, most roll. |
| `outcomes.rollFrictionScale.medium` | × | `1` | Good shots, heel, toe: base friction. |
| `outcomes.rollFrictionScale.short` | × | `1.6` | High-face, slice, hook: stops quickly. |
| `outcomes.rollFrictionScale.tiny` | × | `3` | Shank: almost no roll. |
| `clubs[].rollFriction` | m/s² | `30` | Base friction (see §1). A perfect 7-iron lands at ≈ 32 m/s ⇒ ≈ 17 m of roll at 30 × 0.7 = 21 m/s². |

## 13. Animation & timing — `anim`

| Key | Units | Default | What it does |
|---|---|---|---|
| `clubSwingMs` | ms | `220` | Club sweep-in duration at expiry → contact. The IMPACT state lasts exactly this long; the ball launches at contact. |
| `impactFlashMs` | ms | `120` | Ring flash duration: rings flash `ui.labelColors[label]` at strength 1 at contact, decaying linearly to 0, then the aim rig hides. M8: the contact burst (`anim.impactBurst`) and ball squash (`anim.impactSquash`) fire at the same instant. |
| `labelPopMs` | ms | `250` | Shot-label pop-in spring duration at contact (`--label-pop-ms`). |
| `counterLerp` | 1/s | `8` | Counter smoothing rate (damped lerp toward the live distance and latched apex). |
| `resultHoldSeconds` | s | `2.2` | RESULT hold before moving on. Any fresh keydown / primary pointerdown **skips** the rest of the hold: flying shots still play FLY-BACK, a MISS goes straight to READY. |
| `trail.points` | count | `96` | Pooled trail points (the last N ball positions). |
| `trail.fadeSeconds` | s | `1.2` | Post-stop fade-out time of the whole trail (starts when the ball stops → RESULT). |
| `trail.sampleHz` | Hz | `15` | Trail sample rate on the fixed simulation clock (8 substeps @ 120 Hz; 96 points ≈ 6.4 s = one whole flight + roll). |
| `trail.widthPx` | CSS px | `6` | Trail ribbon CORE width (the M8 glow skirt adds width outside it). |
| `trail.color` | CSS hex | `'#ffffff'` | Trail colour. |
| `trail.tailOpacity` | 0–1 | `0.5` | Alpha of the oldest trail point (the newest is drawn at alpha 1). |
| `trail.edgeSoftness` | 0–1 | `0.4` | **M8:** fraction of the core's half-width over which the ribbon feathers to 0 — a soft edge instead of the M4 hard 6 px band (0 = the old hard edge). |
| `trail.glowStrength` | 0–1 | `0.35` | **M8:** peak opacity of the glow skirt outside the core. It scales with each segment's own brightness, so the newest (hottest) segment blooms hardest and the tail stays dim. |
| `trail.inkStrength` | 0–1 | `0.45` | **M9:** dark ink edge on the sky — the outer rim of the core tints toward `inkColor`. The white ribbon was designed for the black void; on the M9 sky its raw contrast is core/sky ≈ 1.20 (measured), so the subtle darker edge restores the outlined-cartoon read. 0 = the M8 pure-white core. |
| `trail.inkColor` | CSS hex | `'#0d2b40'` | **M9:** ink-edge colour — a deep blue that reads against both sky and turf. |
| `impactBurst.ms` | ms | `150` | **M8:** contact flash burst — one pooled additive quad at the contact point (the teed ball), expanding ~35% → 100% radius while fading. 0 ms = off. |
| `impactBurst.radiusM` | m | `0.06` | **M8:** full-grown burst radius (≈ 2.8 ball radii ≈ 133 px at 1280×800). |
| `impactBurst.opacity` | 0–1 | `0.85` | **M8:** peak additive brightness of the burst. |
| `impactBurst.color` | CSS hex | `'#ffffff'` | **M8:** burst colour (white-hot). |
| `impactSquash.ms` | ms | `110` | **M8:** contact squash recovery — a brief scale tween on the ball mesh at contact (its position still follows the simulation exactly). |
| `impactSquash.squash` | 0–1 | `0.26` | **M8:** Y compression of the ball at t = 0 (recovers eased to round). |
| `impactSquash.stretch` | 0–1 | `0.12` | **M8:** X/Z stretch of the ball at t = 0. |
| `landJuice.squashMs` | ms | `130` | **M8:** touchdown squash recovery (a settle, not a snap). Presentation only — the simulation is untouched. |
| `landJuice.squash` | 0–1 | `0.22` | **M8:** Y compression at touchdown. |
| `landJuice.stretch` | 0–1 | `0.12` | **M8:** X/Z stretch at touchdown. |
| `landJuice.shadowPulse` | 0–1 | `0.5` | **M8:** blob-shadow impact pulse — extra scale above its height-scaled size at touchdown (0 = off). |
| `landJuice.shadowPulseMs` | ms | `160` | **M8:** blob-shadow pulse recovery duration. |
| `landJuice.puffCount` | count | `14` | **M8:** pooled dust puffs spawned at the touchdown point. |
| `landJuice.puffSizeM` | m | `0.09` | **M8:** puff particle diameter (world metres — ≈ 11 px per particle at the ~10.6 m chase distance; cartoon-oversized vs a 43 mm ball). |
| `landJuice.puffSeconds` | s | `0.55` | **M8:** puff lifetime (each particle jitters ±60% around it). |
| `landJuice.puffSpeedM` | m/s | `0.5` | **M8:** outward drift speed of the puff ring. |
| `landJuice.puffRiseM` | m/s | `0.35` | **M8:** upward drift speed of the puff ring. |
| `landJuice.rollKickIntervalS` | s | `0.16` | **M8:** minimum seconds between dust kicks while rolling (0 = every frame the speed allows). |
| `landJuice.rollKickMinSpeedMps` | m/s | `4` | **M8:** roll speed above which dust kicks spawn (the last metres stay clean). |
| `landJuice.rollKickPuffs` | count | `2` | **M8:** puffs per roll dust kick (extrapolated to the ball's end-of-frame pose). |
| `landJuice.color` | CSS hex | `'#e9f2d8'` | **M8:** puff colour (pale grass-dust, close to the turf family). |
| `landJuice.opacity` | 0–1 | `0.7` | **M8:** peak puff opacity. |

## 14. Render loop, pixel ratio & perf fallback — `render`

PLAN.md §12 budget: 60 fps floor, average frame < 12 ms, draw calls < 60, triangles < 100k, `pixelRatio ≤ 1.5`, zero hot-loop allocations. `pixelRatioCap`, `maxDeltaSeconds` and `debugSampleSeconds` were promoted here from `main.ts` constants in M7 (same values); the three `fallback*` keys are new in M7.

| Key | Units | Default | What it does |
|---|---|---|---|
| `pixelRatioCap` | × device DPR | `1.5` | Device pixel ratio cap: renderer pixel ratio = `min(devicePixelRatio, pixelRatioCap)`. On a 3× phone this renders at 1.5×; on a 1× desktop it stays 1.0. |
| `maxDeltaSeconds` | s | `0.05` | Longest delta a single frame may advance simulation time (clamps dt after a hitch or a delayed frame). |
| `debugSampleSeconds` | s | `0.5` | Debug overlay (`?debug=1`) FPS / frame-ms / telemetry averaging window. |
| `fallbackMinFps` | fps | `50` | Auto-fallback trigger threshold: a full window averaging below this fires the fallback. ≤ 0 disables the guard. |
| `fallbackWindowSeconds` | s | `3` | Tumbling averaging window length. Frames are measured on **real** frame time (not clamped dt), only once play has begun (first SWING); a paused/blurred/hidden gap is never counted. A healthy window simply starts over. |
| `fallbackPixelRatio` | × device DPR | `1.0` | Pixel ratio the session drops to when the fallback fires — **once** per session, never restored (sticky across resizes, no thrash). Clamped to `pixelRatioCap`. 1.0 renders at CSS pixels (≈ 2.25× fewer fragments than 1.5 at DPR ≥ 1.5). |

The fallback logs one `console.info` line naming the locked ratio; the debug HUD's `PXR` readout shows the live renderer pixel ratio and appends `fb` after it has fired.

## 15. UI — `ui`

Layout, sizes and CSS animation timings live in `src/styles/`; these are the tunables shared with the overlay code.

| Key | Units | Default | What it does |
|---|---|---|---|
| `indicatorActiveColor` | CSS hex | `'#ffd84a'` | Fill of the arrow-key caps (and the touch-hint arrows) while their direction is active. |
| `touchHint` | string | `'drag to steer'` | Hint shown instead of the arrow cluster on touch / coarse-pointer devices (`(hover: none) and (pointer: coarse)`). |
| `labelColors.PERFECT` | CSS hex | `'#ffd84a'` | Gold. Also the ring-flash colour at contact. |
| `labelColors.GOOD` | CSS hex | `'#7dff8a'` | Fresh green. |
| `labelColors.TOP` | CSS hex | `'#7dd3fc'` | Sky blue. |
| `labelColors.CHUNK` | CSS hex | `'#d2a165'` | Turf brown. |
| `labelColors.SLICE` | CSS hex | `'#ff9a3c'` | Orange. |
| `labelColors.HOOK` | CSS hex | `'#c08cff'` | Violet. |
| `labelColors.SHANK` | CSS hex | `'#ff5c7a'` | Hot red-pink. |
| `labelColors.MISS` | CSS hex | `'#c3ccd6'` | Cool grey. |
| `readyPromptTouch` | string | `'TAP TO SWING'` | READY prompt wording on touch / coarse-pointer devices (swapped live if the device mode changes). |
| `readyPromptKey` | string | `'PRESS ANY KEY TO SWING'` | READY prompt wording on mouse / keyboard devices. Never names a specific key (P and R are hidden). |
| `holedLabel` | string | `'HOLED'` | **M9:** the hole-out flourish — when the ball drops into the cup, the shot label's text swaps to this (reusing the label system exactly: same element, same persistence through RESULT → FLY-BACK). |
| `holedColor` | CSS hex | `'#ffd84a'` | **M9:** the flourish's gold treatment — the same gold family as PERFECT, with a soft pop + glow on the word (styles/ui.css `.shot-label__word.is-holed`). |
| `bunkerLabel` | string | `'BUNKER'` | **M9.6:** the bunker flourish — when the ball comes to rest in a bunker oval, the shot label's text swaps to this (the same label system as HOLED: same element, same persistence through RESULT → FLY-BACK). |
| `bunkerColor` | CSS hex | `'#e6d7a3'` | **M9.6:** the flourish's sand treatment (matching `scene.bunkers.sandColor`), with a soft pop + sand glow on the word (styles/ui.css `.shot-label__word.is-bunker`). |
| `timerBar.fillColor` | CSS hex | `'#ffffff'` | Timer-bar fill while draining normally. |
| `timerBar.pulseColor` | CSS hex | `'#ffd84a'` | Fill / glow colour while pulsing in the last `swing.timerPulseSeconds`. |

## 16. Debug & test harness — `debug`, URL params

| Key | Units | Default | What it does |
|---|---|---|---|
| `debug.overlay` | boolean | `false` | Show the diagnostics HUD (OR-ed with `?debug=1`). |
| `debug.seed` | integer | *(unset)* | Config mirror of `?seed=`; `undefined` = fresh random seed each load. |
| `debug.forceZone` | string | *(unset)* | Config mirror of `?zone=`; a zone fixture name (see below). |

### URL params

| Param | Effect |
|---|---|
| `?debug=1` (`?debug=true`) | Diagnostics HUD: FPS, frame ms, draw calls, triangles, live pixel ratio (`PXR`, `fb` after fallback), aim x/y + r + start, phase, timer, zone, label, table carry/apex, applied angle scatter (`SCAT ±deg`, M7.5), live ball distance/apex/lateral, camera fov / distance / azimuth / elevation, fog near/far, ball scale. Camera probes refresh every frame; the rest at `render.debugSampleSeconds`. |
| `?seed=n` | Deterministic RNG seed (safe integer): same random crosshair start, drift phases and launch draws (carry/apex noise + angle scatter) as the same `n` after a reload. |
| `?zone=name` | Force the final crosshair position to a fixture so the outcome is deterministic: `perfect`, `good`, `thin`, `top`, `miss`, `highface`, `chunk`, `heel`, `slice`, `shank`, `toe`, `hook`. |
| `?arc=1` (`?arc=true`) | Force the arc debug view on for the session (same as `camera.arcPreview.enabled: true`). |

### Hidden keys (never shown in any on-screen UI)

| Key | States | Effect |
|---|---|---|
| **P** | SWING | Take the shot immediately at the marker's current position (finishes on the next completed fixed substep through the normal expiry path). Desktop keyboard only. In READY it is just an any-key start (`P, P` = quick shot); ignored in IMPACT / FLIGHT / ROLL, and in RESULT it is an ordinary skip key. |
| **R** | any state | Abort straight to READY with a clean reset and an instant camera cut to the tee (from RESULT this skips FLY-BACK even for a flying shot; a held R never rolls into a new swing). In READY it is just an any-key start. |

---

## Appendix — presentation constants that live outside `config.ts`

These are CSS/DOM constants in `src/styles/` or `src/systems/ui.ts`, not tunables in `config.ts`:

| Where | Value | What |
|---|---|---|
| `styles/ui.css` `.ready-prompt` | rise-in `420ms` cubic-bezier(0.2, 0.7, 0.25, 1), exit `120ms` | READY prompt fade/rise on entering / leaving READY. |
| `styles/ui.css` `.shot-label` | pop uses `anim.labelPopMs`; exit `110ms`; fly-back fade `300ms ease-out` (rise −12 px, scale 0.94) | Label pop at contact; fade during the first 0.3 s of FLY-BACK; quick fade on READY after a MISS. |
| `styles/ui.css` `.counters.is-settled` | pulse `320ms`, peak scale `1.06` | One small pulse when the damped distance catches up inside RESULT (`SETTLE_TOLERANCE_M = 0.1 m`, `systems/ui.ts`). |
| `styles/ui.css` HUD offsets | edges 18 px (keys/hint), 16 px / 20 px (counters), 10vh / 46 px (label), 9vh (prompt) | Every element offsets from `--safe-top/right/bottom/left` (= `env(safe-area-inset-*)`, defined in `base.css`). The timer bar's anchor is clamped inside the safe rect in `systems/ui.ts`. |
| `styles/ui.css` `@media (max-width: 640px)` | label top `max(10vh, safe-top + 86px)`; with `?debug=1` compact HUD: steer/counters `safe-top + 134px`, label `safe-top + 212px` | Narrow-screen stacking (label below the counters; below the compact debug HUD). |
| `styles/debug.css` | overlay at `safe-top + 10px`, `safe-left + 10px`; compact type ≤ 640 px | Debug HUD placement (kept clear of the steering rig via the `.debug-on` rules in `ui.css`). |
| `systems/gesture-guard.ts` | — | Fresh-gesture rules: paused events, key auto-repeat and non-primary mouse buttons are ignored; one gesture is delivered to one state only. |
