import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import { createCamera } from './systems/camera';
import { createInput } from './systems/input';
import { createCrosshair } from './systems/crosshair';
import { createUiOverlay } from './systems/ui';
import { createStage } from './view/scene';
import './styles/base.css';
import './styles/vignette.css';
import './styles/ui.css';
import './styles/debug.css';

/**
 * Entry point. M0 built the scaffold (antialiased renderer on a fullscreen black
 * canvas, delta-clamped render loop, `?debug=1` readout); M1 added the tee stage
 * (striped field fading into black fog, dimpled toon ball on a tee with a blob
 * shadow, CSS vignette, config-driven framing); M2 adds the aiming sandbox
 * (PLAN.md §10): target rings billboarded around the ball, the clamped
 * crosshair with fixed-substep steering dynamics, arrows/WASD + relative-drag
 * input, the arrow-key indicator / touch hint, and crosshair telemetry in the
 * debug overlay. No timer, drift, random start or state machine yet (M3).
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

  // --- Aiming sandbox (M2): input → crosshair dynamics → UI + billboarded views ---
  const input = createInput();
  const crosshair = createCrosshair();
  const ui = createUiOverlay();
  /** Reused every frame so the hot path never allocates. */
  const steer = { x: 0, y: 0 };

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
    };
  }
  let debugWindowSeconds = 0;
  let debugWindowFrames = 0;

  // --- Render loop --------------------------------------------------------
  // Allocation-free hot path: numbers only, plus DOM textContent writes at most
  // twice per second while the debug overlay is on.
  let lastTimeMs = performance.now();

  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    const dt = frameSeconds > MAX_DELTA_SECONDS ? MAX_DELTA_SECONDS : frameSeconds;

    // M2: sample steering → integrate the crosshair (fixed 120 Hz substeps) →
    // pose the reticle, light the indicator, billboard the aiming rig.
    input.sample(steer, dt);
    crosshair.step(steer.x, steer.y, dt);
    stage.setAim(crosshair.x, crosshair.y, crosshair.tiltRadians);
    ui.setSteering(steer.x, steer.y);
    stage.update(dt, camera);

    renderer.render(stage.scene, camera);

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
        debugWindowSeconds = 0;
        debugWindowFrames = 0;
      }
    }
  };

  // requestAnimationFrame pauses while the tab is hidden. Restart the clock on
  // return so the first frame back isn't charged the time away (the dt clamp and
  // the debug-window reset cover it regardless).
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      lastTimeMs = performance.now();
      debugWindowSeconds = 0;
      debugWindowFrames = 0;
    }
  });

  renderer.setAnimationLoop(frame);
}

boot();
