import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import { createCameraRig } from './systems/camera';
import { createInput } from './systems/input';
import { createPerfGuard } from './systems/perf-guard';
import { keyGesture, pointerGesture, routeGesture, type GestureEvent } from './systems/gesture-guard';
import { createCrosshair } from './systems/crosshair';
import { createUiOverlay } from './systems/ui';
import { createRng, randomSeed } from './systems/rng';
import { resolveZoneFixture, type ZoneFixture } from './systems/impact-model';
import { createBallSim, inBunker } from './systems/ballistics';
import { createTrailBuffer } from './systems/trail';
import { createHoleOut } from './systems/hole-out';
import { createReadyState } from './states/ready';
import { createSwingState } from './states/swing';
import { createImpactState } from './states/impact';
import { createFlightState } from './states/flight';
import { createRollState } from './states/roll';
import { createResultState } from './states/result';
import { createFlyBackState } from './states/flyback';
import type { GameContext, GameState } from './states/game-state';
import { createStage } from './view/scene';
import './styles/base.css';
import './styles/vignette.css';
import './styles/ui.css';
import './styles/debug.css';

/**
 * Entry point.
 *   M0: scaffold — antialiased renderer on a fullscreen black canvas, delta-clamped
 *       render loop, `?debug=1` readout.
 *   M1: tee stage — striped field fading into black fog, dimpled toon ball on a tee
 *       with a blob shadow, CSS vignette, config-driven framing.
 *   M2: aiming sandbox — target rings, clamped crosshair with fixed-substep steering
 *       dynamics, arrows/WASD + relative-drag input, key indicator / touch hint.
 *   M3: swing minigame — READY → SWING, crosshair classification at timeout, shot
 *       label, seeded `?seed=` / forced `?zone=` test harness.
 *   M4: ball flight & outcome — READY → SWING → FLIGHT → ROLL → RESULT → READY
 *       (states/flight.ts, roll.ts, result.ts; MISS skips FLIGHT/ROLL). Launch
 *       solver + fixed-substep flight/roll simulation in systems/ballistics.ts;
 *       trail ribbon (systems/trail.ts + view/trail.ts); blob shadow tracks the
 *       ball and fades with height; damped top-right distance + latched apex
 *       counters (systems/counters.ts). Camera stays static (M6); IMPACT club
 *       sweep (M5) and FLY-BACK (M6) remain stubs; RESULT auto-expires over
 *       `anim.resultHoldSeconds` (any-input skip is M7). R (hidden) aborts any
 *       active state straight to READY with a clean reset.
 *   M4.5: arc-preview framing (was temporary; kept as the optional arc debug view) —
 *       at FLIGHT enter the camera keeps the tee position and eases once to the
 *       framing that fits the closed-form flight arc (systems/arc-preview.ts +
 *       camera.ts createCameraRig); READY cuts instantly back to the tee framing;
 *       MISS never re-aims; SWING is untouched. Debug overlay gains live CAM
 *       fov / az / el and the crosshair readout is labelled AIM. Also M4.5: the
 *       four-arm reticle is replaced by the round glowing impact marker
 *       (view/marker.ts, no tilt — setAim takes x/y only) and the sweet-spot
 *       ring is no longer drawn (view/rings.ts).
 *   M5: club & impact animation — READY → SWING → IMPACT → FLIGHT → ROLL →
 *       RESULT → READY (MISS: IMPACT → RESULT). states/impact.ts runs the
 *       `anim.clubSwingMs` sweep-in after expiry; view/club.ts is the chunky
 *       toon club (face centre at the root origin, hosel + fading shaft stub on
 *       the lower-left) that enters from below the tee framing and lands its
 *       face centre exactly on the marker's final position at contact. At
 *       contact: the target rings flash `ui.labelColors[label]` (setFlash hook,
 *       decaying over `anim.impactFlashMs`), the shot label pops (`anim.labelPopMs`),
 *       and FLIGHT.enter launches the ball (DIST starts counting at contact;
 *       the arc-preview camera ease still starts at FLIGHT enter — IMPACT stays
 *       on the tee framing). The club's follow-through + fade continue into
 *       early FLIGHT / RESULT via advanceClubSwing. MISS passes the club over
 *       the ball with no flash and no launch. R aborts IMPACT to a clean READY.
 *   M6: drone camera — the complete PLAN §4 loop, no stubs left:
 *       READY → SWING → IMPACT → FLIGHT → ROLL → RESULT → FLY-BACK → READY.
 *       Default flight camera is the drone chase (states/flight.ts arms it at
 *       FLIGHT enter): tee framing held for camera.follow.delaySeconds, then a
 *       damped chase behind/above the ball through FLIGHT / ROLL / RESULT, with
 *       FOV easing 34° → 55° and the fog blending tee (0.65/2.9 m) → flight
 *       (scene.fog.flightNearM/flightFarM). RESULT expiry → FLY-BACK
 *       (states/flyback.ts): position/lookAt/FOV/fog ease back to the exact tee
 *       framing over camera.flyBack.seconds (inOutCubic), the resting ball is
 *       re-teed once it leaves the frame, UI resets, then READY. Ball mesh +
 *       blob shadow scale up to honour scene.ball.minApparentPx. The M4.5 arc
 *       debug view is KEPT as an optional mode: `camera.arcPreview.enabled`
 *       (now false by default) or `?arc=1` — fixed tee position, eased re-aim
 *       at FLIGHT enter, tee fog, M4.5 instant cut at READY; the drone chase
 *       does not run. R aborts any state straight to READY (instant tee cut).
 *       Debug HUD gains camera distance, fog and ball-scale readouts.
 *   M7: flow, polish & perf pass - it's a game:
 *       - RESULT any-input skip: any fresh keydown / primary pointerdown ends the
 *         RESULT hold early (states/result.ts). Flying shots still play FLY-BACK;
 *         MISS (whiff) skips FLY-BACK entirely and goes straight to READY.
 *       - Double-trigger guard (systems/gesture-guard.ts): raw keydown/pointerdown
 *         events are classified (fresh vs auto-repeat, primary button, paused) and
 *         delivered to the active state EXACTLY ONCE - a gesture that skips RESULT
 *         can never also start the next swing; a held key's auto-repeat never
 *         starts anything; a skipping pointerdown may latch as the drag pointer
 *         but never queues a start.
 *       - Render constants promoted to config.render (pixelRatioCap 1.5,
 *         maxDeltaSeconds 0.05, debugSampleSeconds 0.5 - same values, were
 *         MAX_PIXEL_RATIO / MAX_DELTA_SECONDS / DEBUG_SAMPLE_SECONDS here) plus the
 *         PLAN §12 one-shot FPS auto-fallback (systems/perf-guard.ts): once play has
 *         begun, a full fallbackWindowSeconds window averaging below fallbackMinFps
 *         drops the pixel ratio to fallbackPixelRatio for the session.
 *       - Pause on blur/hide verified across every state (fly-back / chase clocks
 *         freeze and resume on the same curve; the partial FPS window is discarded)
 *         and hardened: paused is derived from BOTH window focus and document
 *         visibility, so a stray focus event on a hidden tab can no longer un-pause
 *         the game (it only runs when focused AND visible).
 *       - Debug HUD gains a PXR readout (live renderer pixel ratio, 'fb' after the
 *         fallback fired).
 *   M9.6: fairway bunkers — the flow-layer BUNKER flourish pops once when the sim ball
 *       comes to rest inside a configured sand oval (`inBunker(sim.x, sim.z)` — the sim
 *       itself owns the sand friction + landing plug, systems/ballistics.ts). Trail
 *       hardening: `stage.setTrailHead(...)` attaches the live-ball virtual head ONLY
 *       while the sim is flying/rolling (never in READY / SWING / FLY-BACK / hole-out
 *       drop). The `?debug=1` handle also exposes `sim` + `crosshair` for pixel probes.
 */

// Render-loop constants - NOT tunables (those live in config.ts, config.render).
/** Clear colour — the M9 sky (was pure black, the M0 void; PLAN.md §3 + §10 "The Hole"). */
const CLEAR_COLOR = config.scene.sky.color;
/** Floor for viewport dimensions so aspect maths can never divide by zero. */
const MIN_VIEWPORT_PX = 1;
/** Crosshair debug readout precision: < 0.005 rounds to zero so "-0.00" never shows. */
const DEBUG_ZERO_EPSILON = 0.005;
/** Camera aim debug readout precision: < 0.05° rounds to zero so "-0.0°" never shows. */
const DEBUG_DEG_ZERO_EPSILON = 0.05;
/** Radians → degrees for the camera aim debug readout. */
const RAD_TO_DEG = 180 / Math.PI;
/** Scratch direction vector for the camera debug readout (module-level: never allocated per frame). */
const debugCamDir = new THREE.Vector3();

interface DebugReadout {
  readonly fps: HTMLElement;
  readonly frameMs: HTMLElement;
  readonly calls: HTMLElement;
  readonly triangles: HTMLElement;
  readonly crosshair: HTMLElement;
  readonly radius: HTMLElement;
  readonly start: HTMLElement;
  readonly phase: HTMLElement;
  readonly timer: HTMLElement;
  readonly zone: HTMLElement;
  readonly label: HTMLElement;
  readonly carry: HTMLElement;
  readonly apex: HTMLElement;
  readonly scat: HTMLElement;
  readonly dist: HTMLElement;
  readonly peak: HTMLElement;
  readonly side: HTMLElement;
  readonly camFov: HTMLElement;
  readonly camDist: HTMLElement;
  readonly camAz: HTMLElement;
  readonly camEl: HTMLElement;
  readonly fog: HTMLElement;
  readonly ballScale: HTMLElement;
  readonly pxr: HTMLElement;
}

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`[golf-hackers] index.html is missing #${id}`);
  }
  return element as T;
}

/** Signed two-decimal fixed text for the debug telemetry (allocates; debug HUD only, ~2 Hz). */
function formatSigned(value: number): string {
  const safe = Math.abs(value) < DEBUG_ZERO_EPSILON ? 0 : value;
  return `${safe < 0 ? '-' : '+'}${Math.abs(safe).toFixed(2)}`;
}

/** Signed two-decimal degrees for the M7.5 angle-scatter debug telemetry (allocates; debug HUD only, ~2 Hz). */
function formatScatterDeg(value: number): string {
  const safe = Math.abs(value) < DEBUG_ZERO_EPSILON ? 0 : value;
  return `${safe < 0 ? '-' : '+'}${Math.abs(safe).toFixed(2)}°`;
}

/** Signed one-decimal degrees for the camera aim debug telemetry (allocates; debug HUD only, ~2 Hz). */
function formatSignedDeg(value: number): string {
  const safe = Math.abs(value) < DEBUG_DEG_ZERO_EPSILON ? 0 : value;
  return `${safe < 0 ? '-' : '+'}${Math.abs(safe).toFixed(1)}°`;
}

function boot(): void {
  const canvas = requireElement<HTMLCanvasElement>('game-canvas');
  const urlParams = parseUrlParams();
  const showDebugOverlay = config.debug.overlay || urlParams.debug;
  // M6: the flight camera for this session. Default = drone follow; the M4.5 arc
  // debug view is opt-in per config (`camera.arcPreview.enabled`, false since M6)
  // or per session (`?arc=1`). The two modes are mutually exclusive.
  const arcView = config.camera.arcPreview.enabled || urlParams.arc;

  // --- Test harness params (PLAN §9 / §12) ---------------------------------
  // `?seed=` → config.debug.seed → random. One RNG stream per session drives every
  // swing's random start + drift phases (states/swing.ts) and the launch noise
  // (systems/ballistics.ts) in one fixed, documented draw order, so the same URL
  // seed always reproduces the same swings after a reload.
  const seed = urlParams.seed ?? config.debug.seed;
  const rng = createRng(seed ?? randomSeed());

  // `?zone=` → config.debug.forceZone forces the sampled final position to a
  // fixture point (systems/impact-model.ts) so classification is deterministic.
  const zoneName = urlParams.zone ?? config.debug.forceZone;
  let forcedZone: ZoneFixture | null = null;
  if (zoneName !== undefined) {
    forcedZone = resolveZoneFixture(zoneName);
    if (forcedZone === null) {
      console.warn(`[golf-hackers] unknown ?zone="${zoneName}" — ignoring (known: see zoneFixtures in systems/impact-model.ts)`);
    }
  }

  // Vignette strength (PLAN.md §7): one config number -> one CSS custom property
  // that styles/vignette.css reads for the radial-gradient overlay.
  document.documentElement.style.setProperty(
    '--vignette-strength',
    String(config.camera.vignette.strength),
  );

  // --- Renderer -----------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(CLEAR_COLOR, 1);
  // M7 perf guard (PLAN §12): measures real frame time once play has begun and
  // fires ONCE when a full window averages below render.fallbackMinFps. Sticky:
  // pixelRatioFor() keeps returning the fallback ratio on every later resize.
  const perf = createPerfGuard(config.render);
  /** True once play has begun (the first SWING started): the perf guard only measures from here on. */
  let playBegun = false;

  // --- Scene & camera (M1 stage + M2 aiming rig + M4 trail, framed from config.camera.initial) ---
  // M6: the rig carries the drone follow + fly-back (default) or the M4.5 arc debug view (`arcView`).
  const trailBuffer = createTrailBuffer(config.anim.trail.points);
  const stage = createStage(trailBuffer);
  // M9 hole-out detection (PLAN §10 M9): a bounded flow-layer circle-test on the
  // ball's rolling/resting ground position — the sim itself is untouched. When it
  // catches, the ball's DISPLAY pose is tweened into the cup (a trickle + drop)
  // while ROLL → RESULT → FLY-BACK → re-tee flows on exactly as before; the
  // re-tee resets this module. Wired below (frame loop + resetBall + spin gate).
  const holeOut = createHoleOut();
  /** Display-pose scratch for the drop tween (hot path: never allocated per frame). */
  const holeOutPose = { x: 0, y: 0, z: 0 };
  /**
   * M9.6 bunker flourish (flow layer only, same bounded pattern as hole-out): a
   * one-shot latch, re-armed whenever the sim is flying/rolling. When the simulated
   * ball comes to rest on sand (pure point-in-ellipse read of the resting x/z, no
   * sim changes, no state-machine changes) the label swaps to the sand BUNKER
   * flourish and persists through RESULT → FLY-BACK until READY's hideOutcome clears it.
   */
  let bunkerShown = false;
  const cameraRig = createCameraRig(1, arcView);
  const camera = cameraRig.camera;
  const ballCentreY = stage.ball.teeCentreY;

  // --- Logic systems: input (steering) → crosshair sim → ball sim → UI overlay ---
  const input = createInput();
  const crosshair = createCrosshair();
  const sim = createBallSim();
  const ui = createUiOverlay();
  /** Reused every frame so the hot path never allocates. */
  const steer = { x: 0, y: 0 };

  // --- State machine (M5: READY → SWING → IMPACT → FLIGHT → ROLL → RESULT → READY) ---
  // Forward references are resolved lazily through thunks (assigned once at boot).
  let ready!: GameState;
  let swing!: GameState;
  let impact!: GameState;
  let flight!: GameState;
  let roll!: GameState;
  let result!: GameState;
  let flyBack!: GameState;

  const ctx: GameContext = {
    input,
    crosshair,
    ui,
    rng,
    steer,
    forcedZone,
    sim,
    trail: trailBuffer,
    shot: null,
    setAimRigVisible: (visible: boolean): void => {
      stage.setAimRigVisible(visible);
    },
    setMarkerVisible: (visible: boolean): void => {
      stage.setMarkerVisible(visible);
    },
    // M5 impact presentation: club sweep + follow-through/fade, ring flash, clean reset (READY).
    startClubSwing: (x: number, y: number): void => {
      stage.startClubSwing(x, y);
    },
    advanceClubSwing: (dt: number): void => {
      stage.advanceClubSwing(dt);
    },
    flashRings: (color: string): void => {
      stage.flashRings(color);
    },
    resetImpactFx: (): void => {
      stage.resetImpactFx();
    },
    resetBall: (): void => {
      // M9: a re-tee also clears any hole-out drop (the ball is back on the tee).
      holeOut.reset();
      stage.resetBall();
    },
    spinBall: (dt: number, vx: number, vz: number): void => {
      // M9: while the ball is dropping into the cup the roll spin is paused —
      // the drop tween owns the ball's motion (the sim underneath is untouched).
      if (holeOut.active) return;
      stage.spinBall(dt, vx, vz);
    },
    freezeTrail: (): void => {
      stage.freezeTrail();
    },
    clearTrail: (): void => {
      // Empty the pooled trail AND restore full ribbon opacity. (M6 fix: resetting
      // only the fade let the previous shot's stale buffer re-appear in READY /
      // after the FLY-BACK re-tee once fade returned to 1.)
      trailBuffer.reset();
      stage.clearTrail();
    },
    // M6 flight camera. FLIGHT enter arms the drone chase (default) and, in the
    // arc debug view only, the M4.5 eased re-aim from the solved launch plan —
    // the rig no-ops whichever call does not own this session.
    armCameraFollow: (): void => {
      cameraRig.armFollow();
    },
    previewShot: (plan): void => {
      cameraRig.previewArc(plan);
    },
    // FLY-BACK enter: starts the drone ease home. Returns false in the arc debug
    // view (no fly-back; FLY-BACK hands straight to READY, whose cut is the M4.5 cut).
    startCameraFlyBack: (): boolean => cameraRig.beginCameraFlyBack(),
    // FLY-BACK: true while the resting ball (plus its blob disc) overlaps the frustum;
    // the ball is re-teed once this reads false.
    isBallInFrame: (): boolean => cameraRig.ballInFrame,
    cutCameraToTee: (): void => {
      cameraRig.cutToTee();
    },
    outcome: null,
    startX: 0,
    startY: 0,
  };

  ready = createReadyState(ctx, () => swing);
  swing = createSwingState(ctx, { ready: () => ready, impact: () => impact });
  impact = createImpactState(ctx, { flight: () => flight, result: () => result, ready: () => ready });
  flight = createFlightState(ctx, { roll: () => roll, ready: () => ready });
  roll = createRollState(ctx, { result: () => result, ready: () => ready });
  result = createResultState(ctx, { flyBack: () => flyBack, ready: () => ready });
  flyBack = createFlyBackState(ctx, { ready: () => ready });

  let current: GameState = ready;
  const transition = (next: GameState | null): void => {
    if (next === null || next === current) return;
    current.exit();
    current = next;
    if (current === swing) playBegun = true; // the perf guard starts measuring at the first swing
    current.enter();
  };
  ready.enter(); // initial UI: READY prompt, aim rig hidden, ball re-teed, counters zeroed

  // --- Viewport / resize --------------------------------------------------
  let viewportWidth = 0;
  let viewportHeight = 0;

  const resize = (): void => {
    const width = Math.max(MIN_VIEWPORT_PX, window.innerWidth);
    const height = Math.max(MIN_VIEWPORT_PX, window.innerHeight);
    if (width === viewportWidth && height === viewportHeight) return;

    viewportWidth = width;
    viewportHeight = height;

    // Re-read DPR on every resize: moving the window to another display can change it.
    // The perf guard applies the cap (pixelRatioCap, or the sticky fallbackPixelRatio
    // once the one-shot fallback has fired).
    renderer.setPixelRatio(perf.pixelRatioFor(window.devicePixelRatio || 1));
    renderer.setSize(width, height, false); // CSS already pins the canvas to the viewport
    // M6: updates the aspect (retargets an active arc framing; the drone chase is
    // world-space so it simply keeps flying) and the viewport height used by the
    // ball minimum-apparent-size maths.
    cameraRig.setViewport(width, height);
    stage.setViewport(width, height); // trail ribbon keeps a constant CSS-pixel width
  };

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  resize();

  // --- Debug overlay (?debug=1 or config.debug.overlay) -------------------
  let debugReadout: DebugReadout | null = null;
  if (showDebugOverlay) {
    requireElement<HTMLElement>('debug-overlay').hidden = false;
    document.body.classList.add('debug-on'); // ui.css slides the steering rig / label clear of the overlay
    debugReadout = {
      fps: requireElement<HTMLElement>('debug-fps'),
      frameMs: requireElement<HTMLElement>('debug-frame-ms'),
      calls: requireElement<HTMLElement>('debug-calls'),
      triangles: requireElement<HTMLElement>('debug-tris'),
      crosshair: requireElement<HTMLElement>('debug-ch'),
      radius: requireElement<HTMLElement>('debug-r'),
      start: requireElement<HTMLElement>('debug-start'),
      phase: requireElement<HTMLElement>('debug-state'),
      timer: requireElement<HTMLElement>('debug-timer'),
      zone: requireElement<HTMLElement>('debug-zone'),
      label: requireElement<HTMLElement>('debug-label'),
      carry: requireElement<HTMLElement>('debug-carry'),
      apex: requireElement<HTMLElement>('debug-apex'),
      scat: requireElement<HTMLElement>('debug-scat'),
      dist: requireElement<HTMLElement>('debug-dist'),
      peak: requireElement<HTMLElement>('debug-peak'),
      side: requireElement<HTMLElement>('debug-x'),
      camFov: requireElement<HTMLElement>('debug-cam-fov'),
      camDist: requireElement<HTMLElement>('debug-cam-dist'),
      camAz: requireElement<HTMLElement>('debug-cam-az'),
      camEl: requireElement<HTMLElement>('debug-cam-el'),
      fog: requireElement<HTMLElement>('debug-fog'),
      ballScale: requireElement<HTMLElement>('debug-ball-scale'),
      pxr: requireElement<HTMLElement>('debug-pxr'),
    };
  }
  let debugWindowSeconds = 0;
  let debugWindowFrames = 0;

  // --- Gesture listeners (start / skip / abort) ------------------------------
  // Registered AFTER createInput(), so systems/input.ts has already seen the same
  // event for steering: gestures are never consumed. systems/gesture-guard.ts
  // classifies each raw event and filters it: paused events, key auto-repeat (a
  // held key — from the last swing, a held R, or the key that skipped RESULT) and
  // non-primary mouse buttons never reach a state. A fresh gesture is delivered to
  // the state active NOW, exactly once: when RESULT skips straight to READY (MISS)
  // or to FLY-BACK (flying), the state it lands in never sees that same gesture,
  // so one keypress / tap can never both skip and start the next swing. A
  // skipping pointerdown still latches in input.ts as the active drag pointer
  // (the start+steer pattern); latching only steers and never queues a start.
  const deliverGesture = (gesture: GestureEvent): void => {
    transition(routeGesture(gesture, paused, current, (state, kind, code) => state.onGesture(kind, code)));
  };
  window.addEventListener('keydown', (event) => {
    deliverGesture(keyGesture(event.code, event.repeat));
  });
  window.addEventListener('pointerdown', (event) => {
    deliverGesture(pointerGesture(event.pointerType, event.button));
  });

  // --- Pause on hide / blur (open item #14; hardened in M7) ------------------
  // Everything freezes while paused: frame() returns before any state, camera or
  // perf update, and lastTimeMs keeps tracking rAF timestamps so no away time is
  // ever charged to the first frame back (resync also re-anchors it for the
  // hidden-tab case where rAF stopped). If the tab/window comes back mid-timer,
  // SWING.onResume restarts that swing (same random start + drift, full timer);
  // IMPACT / FLIGHT / ROLL / RESULT / FLY-BACK resume exactly where they stopped —
  // the fly-back's state clock and the camera rig's ease clock are both frozen
  // with no time added, so the eased return continues on the same curve.
  //
  // M7 fix: pause is derived from BOTH signals (window focus AND document
  // visibility) instead of two independent set/clear flags. Before, a `focus`
  // event arriving while the document was still hidden (or a `visibilitychange`
  // → visible while the window was still blurred) cleared `paused` early; now
  // the game only runs when it is focused AND visible. Becoming visible again
  // counts as being back in front of the user (covers browsers that don't fire
  // `focus` after `visibilitychange`), while a stray `focus` on a hidden tab can
  // no longer un-pause it. A page booted in a hidden tab starts paused.
  let windowFocused = true;
  let documentVisible = !document.hidden;
  let paused = !documentVisible;
  let lastTimeMs = performance.now();

  const syncPaused = (): void => {
    const shouldPause = !windowFocused || !documentVisible;
    if (shouldPause === paused) return;
    paused = shouldPause;
    if (paused) {
      perf.suspend(); // the partial FPS window is discarded: away time never counts as slow frames
      return;
    }
    lastTimeMs = performance.now(); // don't charge the away time to the first frame back
    debugWindowSeconds = 0;
    debugWindowFrames = 0;
    current.onResume();
  };

  window.addEventListener('blur', () => {
    windowFocused = false;
    syncPaused();
  });
  window.addEventListener('focus', () => {
    windowFocused = true;
    syncPaused();
  });
  document.addEventListener('visibilitychange', () => {
    documentVisible = !document.hidden;
    if (documentVisible) windowFocused = true; // visible again = back in front of the user
    syncPaused();
  });

  // --- Render loop --------------------------------------------------------
  // Allocation-free hot path: numbers only, plus the timer-bar transform writes,
  // counter textContent writes on integer change, and debug textContent writes
  // (the camera probe every frame + the rest at most twice per second) while the
  // debug overlay is on.
  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    if (paused) return; // hidden / blurred: freeze simulation and rendering

    // M7 perf auto-fallback (PLAN §12): feed the REAL frame time once play has
    // begun. The first full window averaging below render.fallbackMinFps drops the
    // pixel ratio to render.fallbackPixelRatio — ONCE per session, never restored.
    // setPixelRatio re-sizes the drawing buffer immediately (same frame).
    if (perf.feed(frameSeconds, playBegun)) {
      renderer.setPixelRatio(perf.pixelRatioFor(window.devicePixelRatio || 1));
      console.info(
        `[golf-hackers] perf fallback: average FPS below ${config.render.fallbackMinFps} for a full ` +
          `${config.render.fallbackWindowSeconds} s window — pixel ratio locked to ${renderer.getPixelRatio()} for this session`,
      );
    }

    const dt = frameSeconds > config.render.maxDeltaSeconds ? config.render.maxDeltaSeconds : frameSeconds;

    // 1. State logic (may transition: SWING expiry → IMPACT → FLIGHT/RESULT at
    //    contact, landing → ROLL, stop → RESULT, hold elapsed → FLY-BACK, fly-back
    //    landed → READY).
    transition(current.update(dt));

    // 2. M9 hole-out detection (flow layer; the sim is untouched): a bounded
    //    circle-test on the ball's rolling/resting GROUND position. On catch the
    //    HOLED flourish pops (label system) and the trail fades out — the drop
    //    tween below takes over the ball's DISPLAY pose while ROLL → RESULT →
    //    FLY-BACK → re-tee flows on exactly as before (the re-tee resets it).
    holeOut.update(dt, sim.phase, sim.x, sim.y, sim.z);
    if (holeOut.consumeCatch()) {
      stage.freezeTrail();
      ui.showHoled();
      ui.recordHoledShot();
    }

    // 2b. M9.6 bunker flourish (flow layer only, no sim/state changes): one-shot when
    //     the simulated ball comes to rest on sand — the resting ground position
    //     (read-only sim x/z) inside any configured bunker oval. A fresh launch
    //     re-arms it; READY's hideOutcome clears the label.
    if (sim.phase === 'flight' || sim.phase === 'roll') {
      bunkerShown = false; // a new shot is under way: re-arm
    } else if (!bunkerShown && sim.phase === 'stopped' && !holeOut.active) {
      bunkerShown = true; // evaluated once per shot
      if (inBunker(sim.x, sim.z)) ui.showBunker();
    }

    // 3. Sync the 3D aiming rig from the crosshair logic state (M4.5: round impact
    //    marker positioned by x/y only — no tilt, it has no orientation).
    stage.setAim(crosshair.x, crosshair.y);

    // 4. Sync the 3D ball + blob shadow from the ball simulation — except while
    //    the M9 drop tween owns the pose (the ball trickles into the cup).
    if (holeOut.active) {
      holeOut.fillPose(holeOutPose, sim.x, sim.y, sim.z);
      stage.setBall(holeOutPose.x, holeOutPose.y, holeOutPose.z);
    } else {
      stage.setBall(sim.x, sim.y, sim.z);
    }

    // 5. M2's steering feedback + M3's timer bar exist only while the timer runs.
    const steering = current === swing;
    if (steering) {
      ui.setSteering(steer.x, steer.y);
      ui.updateTimerBar(
        crosshair.timerFraction,
        crosshair.remainingSeconds <= config.swing.timerPulseSeconds,
      );
    } else {
      ui.setSteering(0, 0);
    }

    // 6. Camera (M6): advance the rig — drone chase / fly-back / arc debug ease — with
    //    the live ball position, then push its fog blend and ball apparent scale into
    //    the stage. Allocation-free.
    cameraRig.update(dt, sim.x, sim.y, sim.z);
    stage.setFog(cameraRig.fogNear, cameraRig.fogFar);
    stage.setBallScale(cameraRig.ballScale);
    // M9.6 trail hardening: the ribbon's live-ball virtual head is attached ONLY while the
    // ball is actually flying/rolling (and not while the hole-out drop tween owns the
    // display pose) — never in READY/SWING/FLY-BACK, where the ball is at the tee.
    stage.setTrailHead(!holeOut.active && (sim.phase === 'flight' || sim.phase === 'roll'));
    stage.update(dt, camera);
    renderer.render(stage.scene, camera);

    // 7. Timer bar anchor: projected from the ball's world position once the
    //    camera matrices are current (after render). One compositor transform.
    if (steering) {
      ui.placeTimerBar(camera, ballCentreY, viewportWidth, viewportHeight);
    }

    if (debugReadout !== null) {
      // M6 camera probe, refreshed EVERY rendered frame (debug HUD only — a few short
      // strings per frame; the rest of the HUD stays at DEBUG_SAMPLE_SECONDS). Keeps the
      // drone-chase delay / convergence / fog blend / fly-back assertable frame by frame
      // from the DOM: fov in degrees; d = camera → ball distance; azimuth 0° = straight
      // downrange (−Z), + = right (+X); elevation 0° = horizontal, + = up; fog near/far;
      // ball min-apparent-size scale. Read from the live camera after render.
      camera.getWorldDirection(debugCamDir);
      const cdx = sim.x - camera.position.x;
      const cdy = sim.y - camera.position.y;
      const cdz = sim.z - camera.position.z;
      debugReadout.camFov.textContent = `${camera.fov.toFixed(1)}°`;
      debugReadout.camDist.textContent = `${Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz).toFixed(2)} m`;
      debugReadout.camAz.textContent = formatSignedDeg(Math.atan2(debugCamDir.x, -debugCamDir.z) * RAD_TO_DEG);
      debugReadout.camEl.textContent = formatSignedDeg(
        Math.asin(Math.max(-1, Math.min(1, debugCamDir.y))) * RAD_TO_DEG,
      );
      debugReadout.fog.textContent = `${cameraRig.fogNear.toFixed(2)} / ${cameraRig.fogFar.toFixed(1)} m`;
      debugReadout.ballScale.textContent = `×${cameraRig.ballScale.toFixed(2)}`;
      // M7: live renderer pixel ratio; ' fb' once the one-shot perf fallback has fired.
      debugReadout.pxr.textContent = `${renderer.getPixelRatio().toFixed(2)}${perf.fallenBack ? ' fb' : ''}`;

      debugWindowSeconds += frameSeconds;
      debugWindowFrames += 1;
      if (debugWindowSeconds >= config.render.debugSampleSeconds) {
        debugReadout.fps.textContent = (debugWindowFrames / debugWindowSeconds).toFixed(0);
        debugReadout.frameMs.textContent = ((debugWindowSeconds * 1000) / debugWindowFrames).toFixed(1);
        // renderer.info.render holds the just-rendered frame's totals (autoReset is on).
        debugReadout.calls.textContent = String(renderer.info.render.calls);
        debugReadout.triangles.textContent = String(renderer.info.render.triangles);
        debugReadout.crosshair.textContent = `${formatSigned(crosshair.x)}, ${formatSigned(crosshair.y)}`;
        debugReadout.radius.textContent = `${(crosshair.radius * 100).toFixed(1)}%`;
        debugReadout.start.textContent = `${formatSigned(ctx.startX)}, ${formatSigned(ctx.startY)}`;

        // Current phase: READY / SWING / IMPACT / FLIGHT / ROLL / RESULT / FLY-BACK.
        debugReadout.phase.textContent = current.name;
        debugReadout.timer.textContent = current === swing ? `${crosshair.remainingSeconds.toFixed(2)}s` : '--';

        // Live ball telemetry, sampled from the M4 simulation: horizontal
        // distance from the tee, latched apex above the ground, signed lateral offset.
        debugReadout.dist.textContent = `${sim.distanceM.toFixed(2)} m`;
        debugReadout.peak.textContent = `${sim.apexM.toFixed(2)} m`;
        debugReadout.side.textContent = `${sim.lateralM < 0 ? '-' : '+'}${Math.abs(sim.lateralM).toFixed(2)} m`;

        const outcome = ctx.outcome;
        if (outcome !== null) {
          debugReadout.zone.textContent = outcome.region;
          debugReadout.label.textContent = outcome.label;
          debugReadout.carry.textContent = `${Math.round(outcome.carryPct)}% (${Math.round(outcome.carryM)} m)`;
          debugReadout.apex.textContent = `${Math.round(outcome.apexPct)}% (${Math.round(outcome.apexM)} m)`;
        } else {
          debugReadout.zone.textContent = '--';
          debugReadout.label.textContent = '--';
          debugReadout.carry.textContent = '--';
          debugReadout.apex.textContent = '--';
        }
        // M7.5: signed angle-scatter offset applied to this shot's start direction (-- before a launch).
        const shot = ctx.shot;
        debugReadout.scat.textContent = shot === null ? '--' : formatScatterDeg(shot.scatterDeg);
        debugWindowSeconds = 0;
        debugWindowFrames = 0;
      }
    }
  };

  renderer.setAnimationLoop(frame);

  // ?debug=1 only: a live scene handle for probe scripts (view-graph audits, M9.6
  // pixel probes: sim/crosshair let a probe read the live launch vector and resting
  // point without scraping the 2 Hz debug HUD). Not used by the game; nothing here
  // runs without the debug overlay.
  if (showDebugOverlay) {
    (window as unknown as { __gh?: unknown }).__gh = { scene: stage.scene, renderer, camera, stage, sim, crosshair };
  }
}

boot();
