import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import { createCameraRig } from './systems/camera';
import { createInput } from './systems/input';
import { createCrosshair } from './systems/crosshair';
import { createUiOverlay } from './systems/ui';
import { createRng, randomSeed } from './systems/rng';
import { resolveZoneFixture, type ZoneFixture } from './systems/impact-model';
import { createBallSim } from './systems/ballistics';
import { createTrailBuffer } from './systems/trail';
import { createReadyState } from './states/ready';
import { createSwingState } from './states/swing';
import { createImpactState } from './states/impact';
import { createFlightState } from './states/flight';
import { createRollState } from './states/roll';
import { createResultState } from './states/result';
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
 *   M4.5: INTERIM arc-preview framing (temporary; M6's drone follow replaces it) —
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
 */

// Render-loop constants — NOT gameplay tunables (those live in config.ts).
/** Longest delta a single frame may advance simulation time, seconds. */
const MAX_DELTA_SECONDS = 0.05;
/** PLAN.md §12 perf budget: device pixel ratio is capped to protect integrated GPUs. */
const MAX_PIXEL_RATIO = 1.5;
/** The debug overlay recomputes FPS / frame time / telemetry over windows of this length, seconds. */
const DEBUG_SAMPLE_SECONDS = 0.5;
/** Clear colour — pure black (PLAN.md §3). */
const CLEAR_COLOR = 0x000000;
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
  readonly dist: HTMLElement;
  readonly peak: HTMLElement;
  readonly side: HTMLElement;
  readonly camFov: HTMLElement;
  readonly camAz: HTMLElement;
  readonly camEl: HTMLElement;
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

/** Signed one-decimal degrees for the camera aim debug telemetry (allocates; debug HUD only, ~2 Hz). */
function formatSignedDeg(value: number): string {
  const safe = Math.abs(value) < DEBUG_DEG_ZERO_EPSILON ? 0 : value;
  return `${safe < 0 ? '-' : '+'}${Math.abs(safe).toFixed(1)}°`;
}

function boot(): void {
  const canvas = requireElement<HTMLCanvasElement>('game-canvas');
  const urlParams = parseUrlParams();
  const showDebugOverlay = config.debug.overlay || urlParams.debug;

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

  // --- Scene & camera (M1 stage + M2 aiming rig + M4 trail, framed from config.camera.initial) ---
  // M4.5: the rig carries the interim arc-preview transition (tee framing + eased re-aim).
  const trailBuffer = createTrailBuffer(config.anim.trail.points);
  const stage = createStage(trailBuffer);
  const cameraRig = createCameraRig(1);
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
      stage.resetBall();
    },
    spinBall: (dt: number, vx: number, vz: number): void => {
      stage.spinBall(dt, vx, vz);
    },
    freezeTrail: (): void => {
      stage.freezeTrail();
    },
    clearTrail: (): void => {
      stage.clearTrail();
    },
    // M4.5 interim arc preview (M6's drone follow supersedes): FLIGHT enter arms the
    // eased re-aim from the solved launch plan; READY cuts straight back to the tee.
    previewShot: (plan): void => {
      cameraRig.previewArc(plan);
    },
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
  result = createResultState(ctx, { ready: () => ready });

  let current: GameState = ready;
  const transition = (next: GameState | null): void => {
    if (next === null || next === current) return;
    current.exit();
    current = next;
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
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false); // CSS already pins the canvas to the viewport
    // M4.5: also retargets an active arc preview so a portrait/landscape resize still fits.
    cameraRig.setAspect(width / height);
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
      dist: requireElement<HTMLElement>('debug-dist'),
      peak: requireElement<HTMLElement>('debug-peak'),
      side: requireElement<HTMLElement>('debug-x'),
      camFov: requireElement<HTMLElement>('debug-cam-fov'),
      camAz: requireElement<HTMLElement>('debug-cam-az'),
      camEl: requireElement<HTMLElement>('debug-cam-el'),
    };
  }
  let debugWindowSeconds = 0;
  let debugWindowFrames = 0;

  // --- Gesture listeners (start / abort) ------------------------------------
  // Registered AFTER createInput(), so systems/input.ts has already seen the same
  // event for steering: gestures are never consumed. Auto-repeat keydowns are not
  // fresh gestures (a key held from the last swing or a held R must not roll into
  // a new swing); the state decides what a fresh key / primary pointerdown means.
  window.addEventListener('keydown', (event) => {
    if (event.repeat || paused) return;
    transition(current.onGesture('key', event.code));
  });
  window.addEventListener('pointerdown', (event) => {
    if (paused) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return; // primary button only (matches input.ts)
    transition(current.onGesture('pointer', ''));
  });

  // --- Pause on hide / blur (open item #14) ---------------------------------
  // Everything freezes while paused. If the tab/window comes back mid-timer,
  // SWING.onResume restarts that swing (same random start + drift, full timer);
  // FLIGHT / ROLL / RESULT resume exactly where they stopped.
  let paused = false;
  let lastTimeMs = performance.now();

  const resumeFromPause = (): void => {
    if (!paused) return;
    paused = false;
    lastTimeMs = performance.now(); // don't charge the away time to the first frame back
    debugWindowSeconds = 0;
    debugWindowFrames = 0;
    current.onResume();
  };

  window.addEventListener('blur', () => {
    paused = true;
  });
  window.addEventListener('focus', resumeFromPause);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused = true;
    } else {
      resumeFromPause();
    }
  });

  // --- Render loop --------------------------------------------------------
  // Allocation-free hot path: numbers only, plus the timer-bar transform writes,
  // counter textContent writes on integer change, and debug textContent writes
  // at most twice per second while the overlay is on.
  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    if (paused) return; // hidden / blurred: freeze simulation and rendering

    const dt = frameSeconds > MAX_DELTA_SECONDS ? MAX_DELTA_SECONDS : frameSeconds;

    // 1. State logic (may transition: SWING expiry → IMPACT → FLIGHT/RESULT at
    //    contact, landing → ROLL, stop → RESULT, hold elapsed → READY).
    transition(current.update(dt));

    // 2. Sync the 3D aiming rig from the crosshair logic state (M4.5: round impact
    //    marker positioned by x/y only — no tilt, it has no orientation).
    stage.setAim(crosshair.x, crosshair.y);

    // 3. Sync the 3D ball + blob shadow from the ball simulation.
    stage.setBall(sim.x, sim.y, sim.z);

    // 4. M2's steering feedback + M3's timer bar exist only while the timer runs.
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

    // M4.5: advance the eased tee → arc camera transition (no-op unless one is running).
    cameraRig.update(dt);
    stage.update(dt, camera);
    renderer.render(stage.scene, camera);

    // 5. Timer bar anchor: projected from the ball's world position once the
    //    camera matrices are current (after render). One compositor transform.
    if (steering) {
      ui.placeTimerBar(camera, ballCentreY, viewportWidth, viewportHeight);
    }

    if (debugReadout !== null) {
      debugWindowSeconds += frameSeconds;
      debugWindowFrames += 1;
      if (debugWindowSeconds >= DEBUG_SAMPLE_SECONDS) {
        debugReadout.fps.textContent = (debugWindowFrames / debugWindowSeconds).toFixed(0);
        debugReadout.frameMs.textContent = ((debugWindowSeconds * 1000) / debugWindowFrames).toFixed(1);
        // renderer.info.render holds the just-rendered frame's totals (autoReset is on).
        debugReadout.calls.textContent = String(renderer.info.render.calls);
        debugReadout.triangles.textContent = String(renderer.info.render.triangles);
        debugReadout.crosshair.textContent = `${formatSigned(crosshair.x)}, ${formatSigned(crosshair.y)}`;
        debugReadout.radius.textContent = `${(crosshair.radius * 100).toFixed(1)}%`;
        debugReadout.start.textContent = `${formatSigned(ctx.startX)}, ${formatSigned(ctx.startY)}`;

        // Current phase: READY / SWING / IMPACT / FLIGHT / ROLL / RESULT.
        debugReadout.phase.textContent = current.name;
        debugReadout.timer.textContent = current === swing ? `${crosshair.remainingSeconds.toFixed(2)}s` : '--';

        // Live ball telemetry, sampled from the M4 simulation: horizontal
        // distance from the tee, latched apex above the ground, signed lateral offset.
        debugReadout.dist.textContent = `${sim.distanceM.toFixed(2)} m`;
        debugReadout.peak.textContent = `${sim.apexM.toFixed(2)} m`;
        debugReadout.side.textContent = `${sim.lateralM < 0 ? '-' : '+'}${Math.abs(sim.lateralM).toFixed(2)} m`;

        // Live camera lens + aim (M4.5 arc preview, assertable headlessly): fov in
        // degrees; azimuth 0° = straight downrange (−Z), + = right (+X); elevation
        // 0° = horizontal, + = up. Read from the actual camera every debug tick.
        camera.getWorldDirection(debugCamDir);
        debugReadout.camFov.textContent = `${camera.fov.toFixed(1)}°`;
        debugReadout.camAz.textContent = formatSignedDeg(Math.atan2(debugCamDir.x, -debugCamDir.z) * RAD_TO_DEG);
        debugReadout.camEl.textContent = formatSignedDeg(
          Math.asin(Math.max(-1, Math.min(1, debugCamDir.y))) * RAD_TO_DEG,
        );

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
        debugWindowSeconds = 0;
        debugWindowFrames = 0;
      }
    }
  };

  renderer.setAnimationLoop(frame);
}

boot();
