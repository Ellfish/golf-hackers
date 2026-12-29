import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import { createCamera } from './systems/camera';
import { createStage } from './view/scene';
import './styles/base.css';
import './styles/vignette.css';
import './styles/debug.css';

/**
 * Entry point. M0 built the scaffold (antialiased renderer on a fullscreen black
 * canvas, delta-clamped render loop, `?debug=1` readout); M1 adds the tee stage
 * (PLAN.md §10): striped field fading into black fog, dimpled toon ball on a
 * tee with a blob shadow, CSS vignette, and camera framing driven entirely by
 * `config.camera.initial`. The camera is static in M1.
 */

// Render-loop constants — NOT gameplay tunables (those live in config.ts).
/** Longest delta a single frame may advance simulation time, seconds. */
const MAX_DELTA_SECONDS = 0.05;
/** PLAN.md §12 perf budget: device pixel ratio is capped to protect integrated GPUs. */
const MAX_PIXEL_RATIO = 1.5;
/** The debug overlay recomputes FPS / frame time over windows of this length, seconds. */
const DEBUG_SAMPLE_SECONDS = 0.5;
/** Clear colour — pure black (PLAN.md §3). */
const CLEAR_COLOR = 0x000000;
/** Floor for viewport dimensions so aspect maths can never divide by zero. */
const MIN_VIEWPORT_PX = 1;

interface DebugReadout {
  readonly fps: HTMLElement;
  readonly frameMs: HTMLElement;
  readonly calls: HTMLElement;
  readonly triangles: HTMLElement;
}

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`[golf-hackers] index.html is missing #${id}`);
  }
  return element as T;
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

  // --- Scene & camera (M1: tee stage, framed from config.camera.initial) ---
  const stage = createStage();
  const camera = createCamera(1);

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
    debugReadout = {
      fps: requireElement<HTMLElement>('debug-fps'),
      frameMs: requireElement<HTMLElement>('debug-frame-ms'),
      calls: requireElement<HTMLElement>('debug-calls'),
      triangles: requireElement<HTMLElement>('debug-tris'),
    };
  }
  let debugWindowSeconds = 0;
  let debugWindowFrames = 0;

  // --- Render loop --------------------------------------------------------
  // Allocation-free hot path: numbers only, plus textContent writes at most twice
  // per second while the debug overlay is on.
  let lastTimeMs = performance.now();

  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    const dt = frameSeconds > MAX_DELTA_SECONDS ? MAX_DELTA_SECONDS : frameSeconds;
    stage.update(dt);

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
