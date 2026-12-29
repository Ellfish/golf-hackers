import * as THREE from 'three';
import { config } from './config';
import { parseUrlParams } from './systems/url-params';
import './styles/base.css';
import './styles/debug.css';

/**
 * M0 — Scaffold & render loop (PLAN.md §10).
 *
 * Boots an antialiased WebGL renderer on a fullscreen black canvas, keeps the
 * drawing buffer and camera aspect in sync with the viewport, and runs a
 * delta-time-clamped render loop over an empty scene. The visible result is a
 * pure black screen — `?debug=1` (or `config.debug.overlay`) proves it is alive
 * with an FPS / frame-time readout.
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

  // --- Renderer -----------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(CLEAR_COLOR, 1);

  // --- Scene & camera -----------------------------------------------------
  // Deliberately empty in M0: scene contents and camera framing arrive with M1.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(config.camera.initial.fov, 1, 0.1, 1000);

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
    };
  }
  let debugWindowSeconds = 0;
  let debugWindowFrames = 0;

  // --- Per-frame simulation tick -----------------------------------------
  /** Advances time-dependent game logic by `dt` seconds. Empty until M1. */
  const tick = (_dt: number): void => {
    // M1+: scene updates. M3+: state machine tick.
  };

  // --- Render loop --------------------------------------------------------
  // Allocation-free hot path: numbers only, plus textContent writes at most twice
  // per second while the debug overlay is on.
  let lastTimeMs = performance.now();

  const frame = (nowMs: number): void => {
    let frameSeconds = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;
    if (frameSeconds < 0) frameSeconds = 0; // rAF timestamp can precede boot's performance.now()

    const dt = frameSeconds > MAX_DELTA_SECONDS ? MAX_DELTA_SECONDS : frameSeconds;
    tick(dt);

    renderer.render(scene, camera);

    if (debugReadout !== null) {
      debugWindowSeconds += frameSeconds;
      debugWindowFrames += 1;
      if (debugWindowSeconds >= DEBUG_SAMPLE_SECONDS) {
        debugReadout.fps.textContent = (debugWindowFrames / debugWindowSeconds).toFixed(0);
        debugReadout.frameMs.textContent = ((debugWindowSeconds * 1000) / debugWindowFrames).toFixed(1);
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
