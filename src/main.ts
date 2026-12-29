import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import { createCamera } from './systems/camera';
import { createInput } from './systems/input';
import { createCrosshair } from './systems/crosshair';
import { createUiOverlay } from './systems/ui';
import { createRng, randomSeed } from './systems/rng';
import { resolveZoneFixture, type ZoneFixture } from './systems/impact-model';
import { createReadyState } from './states/ready';
import { createSwingState, type SwingState } from './states/swing';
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
 *   M3: swing minigame — READY → SWING → outcome hold → READY (states/ready.ts,
 *       states/swing.ts). Any key/tap starts; the crosshair spawns in the random
 *       start annulus, drifts under layered-sine noise and is steered for
 *       `swing.timerSeconds`; the expiry-tick position is classified
 *       (systems/impact-model.ts) into a colour-coded shot label with would-be
 *       carry/apex; R aborts to READY; hide/blur restarts the swing on refocus;
 *       `?seed=` / `?zone=` drive the deterministic test harness.
 *   IMPACT/FLIGHT/ROLL/RESULT/FLY-BACK remain stubs (M4–M6); the M3 outcome hold
 *   is a phase inside states/swing.ts, not a separate state.
 */

// Render-loop constants — NOT gameplay tunables (those live in config.ts).
/** Longest delta a single frame may advance simulation time, seconds. */
const MAX_DELTA_SECONDS = 0.05;
/** PLAN.md §12 perf budget: device pixel ratio is capped to protect integrated GPUs. */
const MAX_PIXEL_RATIO = 1.5;
/** The debug overlay recomputes FPS / frame time / crosshair telemetry over windows of this length, seconds. */
const DEBUG_SAMPLE_SECONDS = 0.5;
/** Clear colour — pure black (PLAN.md §3). */
const CLEAR_COLOR = 0x000000;
/** Floor for viewport dimensions so aspect maths can never divide by zero. */
const MIN_VIEWPORT_PX = 1;
/** Crosshair debug readout precision: < 0.005 rounds to zero so "-0.00" never shows. */
const DEBUG_ZERO_EPSILON = 0.005;

interface DebugReadout {
  readonly fps: HTMLElement;
  readonly frameMs: HTMLElement;
  readonly calls: HTMLElement;
  readonly triangles: HTMLElement;
  readonly crosshair: HTMLElement;
  readonly radius: HTMLElement;
  readonly start: HTMLElement;
  readonly state: HTMLElement;
  readonly timer: HTMLElement;
  readonly zone: HTMLElement;
  readonly label: HTMLElement;
  readonly carry: HTMLElement;
  readonly apex: HTMLElement;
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

function boot(): void {
  const canvas = requireElement<HTMLCanvasElement>('game-canvas');
  const urlParams = parseUrlParams();
  const showDebugOverlay = config.debug.overlay || urlParams.debug;

  // --- Test harness params (PLAN §9 / §12) ---------------------------------
  // `?seed=` → config.debug.seed → random. One RNG stream per session drives every
  // swing's random start + drift phases in a fixed draw order (states/swing.ts),
  // so the same URL seed always reproduces the same swings after a reload.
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

  // --- Scene & camera (M1 stage + M2 aiming rig, framed from config.camera.initial) ---
  const stage = createStage();
  const camera = createCamera(1);
  const ballCentreY = stage.ball.teeCentreY;

  // --- Logic systems: input (steering) → crosshair sim → UI overlay ---
  const input = createInput();
  const crosshair = createCrosshair();
  const ui = createUiOverlay();
  /** Reused every frame so the hot path never allocates. */
  const steer = { x: 0, y: 0 };

  // --- State machine (M3: READY ⇄ SWING [timer → outcome hold]) --------------
  // `swing` is a one-way dependency of `ready` (READY.onGesture starts SWING);
  // SWING holds a direct reference back to READY. Assigned once, before use.
  let swing!: SwingState;
  const ctx: GameContext = {
    input,
    crosshair,
    ui,
    rng,
    steer,
    forcedZone,
    setReticleVisible: (visible: boolean): void => {
      stage.crosshair.mesh.visible = visible;
    },
    outcome: null,
    startX: 0,
    startY: 0,
  };
  const ready = createReadyState(ctx, () => swing);
  swing = createSwingState(ctx, ready);

  let current: GameState = ready;
  const transition = (next: GameState | null): void => {
    if (next === null || next === current) return;
    current.exit();
    current = next;
    current.enter();
  };
  ready.enter(); // initial UI: READY prompt, reticle hidden, steering rig hidden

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
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  resize();

  // --- Debug overlay (?debug=1 or config.debug.overlay) -------------------
  let debugReadout: DebugReadout | null = null;
  if (showDebugOverlay) {
    requireElement<HTMLElement>('debug-overlay').hidden = false;
    document.body.classList.add('debug-on'); // ui.css slides the key indicator clear of the overlay
    debugReadout = {
      fps: requireElement<HTMLElement>('debug-fps'),
      frameMs: requireElement<HTMLElement>('debug-frame-ms'),
      calls: requireElement<HTMLElement>('debug-calls'),
      triangles: requireElement<HTMLElement>('debug-tris'),
      crosshair: requireElement<HTMLElement>('debug-ch'),
      radius: requireElement<HTMLElement>('debug-r'),
      start: requireElement<HTMLElement>('debug-start'),
      state: requireElement<HTMLElement>('debug-state'),
      timer: requireElement<HTMLElement>('debug-timer'),
      zone: requireElement<HTMLElement>('debug-zone'),
      label: requireElement<HTMLElement>('debug-label'),
      carry: requireElement<HTMLElement>('debug-carry'),
      apex: requireElement<HTMLElement>('debug-apex'),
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
  // an outcome hold resumes its remaining time.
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
  // Allocation-free hot path: numbers only, plus the timer-bar transform writes
  // and debug textContent writes at most twice per second while the overlay is on.
  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    if (paused) return; // hidden / blurred: freeze simulation and rendering

    const dt = frameSeconds > MAX_DELTA_SECONDS ? MAX_DELTA_SECONDS : frameSeconds;

    // 1. State logic (READY waits; SWING samples input / steps the crosshair /
    //    runs the hold; may transition).
    transition(current.update(dt));

    // 2. Sync the 3D aiming rig from the crosshair logic state.
    stage.setAim(crosshair.x, crosshair.y, crosshair.tiltRadians);

    // 3. M2's steering feedback + M3's timer bar exist only while the timer runs;
    //    in READY / outcome hold the indicator is cleared (and CSS hides it).
    const steering = current === swing && swing.isSteering();
    if (steering) {
      ui.setSteering(steer.x, steer.y);
      ui.updateTimerBar(
        crosshair.timerFraction,
        crosshair.remainingSeconds <= config.swing.timerPulseSeconds,
      );
    } else {
      ui.setSteering(0, 0);
    }

    stage.update(dt, camera);
    renderer.render(stage.scene, camera);

    // 4. Timer bar anchor: projected from the ball's world position once the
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

        const phaseName = current === ready ? 'READY' : swing.isSteering() ? 'SWING' : 'HOLD';
        debugReadout.state.textContent = phaseName;
        debugReadout.timer.textContent = current === swing ? `${crosshair.remainingSeconds.toFixed(2)}s` : '--';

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
