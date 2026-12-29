import * as THREE from 'three';
import { config, type ShotLabel } from '../config';

/**
 * HTML overlay UI (PLAN.md §8).
 *   M2: top-left arrow-key indicator (WASD and pointer drags light the same
 *       arrows) and the "drag to steer" hint on touch / coarse-pointer devices.
 *   M3: device-adaptive READY prompt, timer bar (anchored under the target ring
 *       by projecting the ball's world position to the screen) and the big
 *       colour-coded shot label with a would-be numbers line. Counters and the
 *       result screen arrive with M4/M7.
 *
 * Visibility is driven by one attribute, `#ui-layer[data-state="ready|swing|hold"]`:
 *   ready → prompt only (indicator + bar hidden);
 *   swing → indicator/hint + timer bar (prompt hidden);
 *   hold  → shot label only.
 *
 * Hot-path discipline: `setSteering`, `updateTimerBar` and `placeTimerBar` do
 * no DOM reads and no layout-triggering writes — only `transform` on
 * compositor-friendly elements and class toggles on change. The anchor position
 * is only written when the projection moves by more than half a pixel, so the
 * steady-state per-frame writes are two transforms (anchored by cached numbers).
 */

export type UiState = 'ready' | 'swing' | 'hold';

export interface UiOverlay {
  /** Lights the arrow glyphs from the live steering vector (x right, y up, |v| ≤ 1). */
  setSteering(x: number, y: number): void;
  /** Switches which overlay group is visible (see module comment). */
  setState(state: UiState): void;
  /**
   * Sets the timer bar fill: `fraction` 1 = full … 0 = empty, and toggles the
   * low-time pulse. Allocation-light (one transform string + class toggle on
   * change); call every frame of SWING.
   */
  updateTimerBar(fraction: number, pulsing: boolean): void;
  /**
   * Places the timer bar centred just below the target ring by projecting the
   * ball centre and the ring's bottom edge from world space to CSS pixels.
   * Call after the camera matrices are current (after render). Allocation-free
   * apart from the anchor transform string, and only when the anchor moved > ½ px.
   */
  placeTimerBar(
    camera: THREE.Camera,
    ballCentreY: number,
    viewportWidth: number,
    viewportHeight: number,
  ): void;
  /** Shows the big shot label in `color` with the would-be numbers line under it. */
  showOutcome(label: ShotLabel, color: string, detail: string): void;
  /** Hides the shot label (READY / next swing start). */
  hideOutcome(): void;
}

type Direction = 'up' | 'down' | 'left' | 'right';

/** Steering magnitude at which an arrow counts as lit. Presentation constant (not a gameplay tunable). */
const ACTIVE_THRESHOLD = 0.2;

/** Chunky solid arrow on a 24×24 viewBox, pointing up; rotated per direction. */
const ARROW_PATH = 'M12 3.2 19.6 12h-4.7v8.8H9.1V12H4.4z';
/** Clockwise SVG rotation (degrees) from "up" to each direction. */
const DIRECTION_ROTATION_DEG: Readonly<Record<Direction, number>> = {
  up: 0,
  right: 90,
  down: 180,
  left: 270,
};
const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right'];

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Anchor movement smaller than this (CSS px) is not written to the DOM. */
const ANCHOR_EPSILON_PX = 0.05;

/** Scratch vector for timer-bar projection (module-level: never allocated per frame). */
const projected = new THREE.Vector3();

function createSvg(viewBox: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function createArrowKey(direction: Direction): HTMLElement {
  const key = document.createElement('div');
  key.className = `steer-key steer-key--${direction}`;
  const svg = createSvg('0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ARROW_PATH);
  const rotation = DIRECTION_ROTATION_DEG[direction];
  if (rotation !== 0) path.setAttribute('transform', `rotate(${rotation} 12 12)`);
  svg.appendChild(path);
  key.appendChild(svg);
  return key;
}

function createTouchHint(): HTMLElement {
  const hint = document.createElement('div');
  hint.className = 'steer-hint';
  const icon = createSvg('0 0 32 24');
  const path = document.createElementNS(SVG_NS, 'path');
  // Double-headed horizontal drag arrow: left chevron, right chevron, connecting bar.
  path.setAttribute('d', 'M10 5 3 12l7 7M22 5l7 7-7 7M4 12h24');
  icon.appendChild(path);
  hint.appendChild(icon);
  hint.appendChild(document.createTextNode(config.ui.touchHint));
  return hint;
}

/**
 * Same media query styles/ui.css uses (M2) to swap the arrow cluster for the
 * "drag to steer" hint: hover-less + coarse pointer = touch device.
 */
const TOUCH_POINTER_MEDIA_QUERY = '(hover: none) and (pointer: coarse)';

/**
 * READY prompt (PLAN §4): a single pill with device-adaptive wording —
 * `ui.readyPromptTouch` ("tap to swing") on touch / coarse-pointer devices,
 * `ui.readyPromptKey` ("press any key to swing") everywhere else. Detection is
 * the same `(hover: none) and (pointer: coarse)` signal the M2 touch hint uses,
 * and it is reactive: a `change` listener swaps the text if a docked tablet
 * switches between touch and pointer modes. Deliberately nothing else — the
 * R-restart key is a hidden testing convenience (PLAN §10 M3) and must never be
 * advertised in any on-screen surface.
 *
 * The wording is presentation only: any keydown or primary pointerdown starts
 * the swing on every device (a mouse click still starts on desktop).
 */
function createReadyPrompt(): HTMLElement {
  const prompt = document.createElement('div');
  prompt.className = 'ready-prompt';

  const main = document.createElement('div');
  main.className = 'ready-prompt__main';
  prompt.appendChild(main);

  const media = window.matchMedia(TOUCH_POINTER_MEDIA_QUERY);
  const applyWording = (): void => {
    main.textContent = media.matches ? config.ui.readyPromptTouch : config.ui.readyPromptKey;
  };
  applyWording();
  media.addEventListener('change', applyWording);

  return prompt;
}

/** Builds the overlay UI inside `#ui-layer`. Call once at boot. */
export function createUiOverlay(): UiOverlay {
  const layer = document.getElementById('ui-layer');
  if (layer === null) {
    throw new Error('[golf-hackers] index.html is missing #ui-layer');
  }

  // Config colours → CSS custom properties read by styles/ui.css.
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--indicator-active-color', config.ui.indicatorActiveColor);
  rootStyle.setProperty('--timer-fill-color', config.ui.timerBar.fillColor);
  rootStyle.setProperty('--timer-pulse-color', config.ui.timerBar.pulseColor);

  // --- Steering indicator + touch hint (M2) --------------------------------
  const indicator = document.createElement('div');
  indicator.className = 'steer-indicator';
  indicator.setAttribute('aria-hidden', 'true');

  const keyElements = {} as Record<Direction, HTMLElement>;
  for (const direction of DIRECTIONS) {
    const key = createArrowKey(direction);
    keyElements[direction] = key;
    indicator.appendChild(key);
  }
  layer.appendChild(indicator);
  layer.appendChild(createTouchHint());

  // --- READY prompt (M3) ----------------------------------------------------
  layer.appendChild(createReadyPrompt());

  // --- Timer bar (M3): anchor (translated to the projected ring bottom) → bar → fill ---
  const barAnchor = document.createElement('div');
  barAnchor.className = 'timer-bar-anchor';
  const timerBar = document.createElement('div');
  timerBar.className = 'timer-bar';
  const timerFill = document.createElement('div');
  timerFill.className = 'timer-bar__fill';
  timerBar.appendChild(timerFill);
  barAnchor.appendChild(timerBar);
  layer.appendChild(barAnchor);

  // --- Shot label (M3): big colour-coded word + would-be numbers line --------
  const shotLabel = document.createElement('div');
  shotLabel.className = 'shot-label';
  const shotWord = document.createElement('div');
  shotWord.className = 'shot-label__word';
  const shotDetail = document.createElement('div');
  shotDetail.className = 'shot-label__sub';
  shotLabel.appendChild(shotWord);
  shotLabel.appendChild(shotDetail);
  layer.appendChild(shotLabel);

  const lit: Record<Direction, boolean> = { up: false, down: false, left: false, right: false };
  const setLit = (direction: Direction, on: boolean): void => {
    if (lit[direction] === on) return;
    lit[direction] = on;
    keyElements[direction].classList.toggle('is-active', on);
  };

  // Cached DOM state for the timer bar hot path.
  let lastFill = -1;
  let lastPulsing = false;
  // Large sentinels (not NaN: `Math.abs(x - NaN) > eps` is false, which would skip the first write).
  let lastAnchorX = Number.MAX_VALUE;
  let lastAnchorY = Number.MAX_VALUE;

  return {
    setSteering: (x: number, y: number): void => {
      setLit('right', x > ACTIVE_THRESHOLD);
      setLit('left', x < -ACTIVE_THRESHOLD);
      setLit('up', y > ACTIVE_THRESHOLD);
      setLit('down', y < -ACTIVE_THRESHOLD);
    },

    setState: (state: UiState): void => {
      if (layer.dataset.state === state) return;
      layer.dataset.state = state;
    },

    updateTimerBar: (fraction: number, pulsing: boolean): void => {
      const f = fraction <= 0 ? 0 : fraction >= 1 ? 1 : fraction;
      // 3 decimals = 0.1% steps, finer than a pixel on any bar width we use.
      const quantised = Math.round(f * 1000) / 1000;
      if (quantised !== lastFill) {
        lastFill = quantised;
        timerFill.style.transform = `scaleX(${quantised})`;
      }
      if (pulsing !== lastPulsing) {
        lastPulsing = pulsing;
        timerBar.classList.toggle('is-pulsing', pulsing);
      }
    },

    placeTimerBar: (
      camera: THREE.Camera,
      ballCentreY: number,
      viewportWidth: number,
      viewportHeight: number,
    ): void => {
      // Ball centre → screen px (x for centring). The target ring is billboarded
      // parallel to the camera, so the ring's bottom edge on screen is the
      // projection of the point one ring radius below the ball centre.
      projected.set(0, ballCentreY, 0).project(camera);
      const anchorX = (projected.x * 0.5 + 0.5) * viewportWidth;
      projected.set(0, ballCentreY - config.rings.radiusMultiple * config.scene.ball.radiusM, 0).project(camera);
      const anchorY = (-projected.y * 0.5 + 0.5) * viewportHeight;

      if (
        Math.abs(anchorX - lastAnchorX) > ANCHOR_EPSILON_PX ||
        Math.abs(anchorY - lastAnchorY) > ANCHOR_EPSILON_PX
      ) {
        lastAnchorX = anchorX;
        lastAnchorY = anchorY;
        barAnchor.style.transform = `translate3d(${anchorX.toFixed(2)}px, ${anchorY.toFixed(2)}px, 0)`;
      }
    },

    showOutcome: (label: ShotLabel, color: string, detail: string): void => {
      shotWord.textContent = label;
      shotWord.style.color = color;
      shotDetail.textContent = detail;
      shotLabel.classList.add('is-visible');
    },

    hideOutcome: (): void => {
      shotLabel.classList.remove('is-visible');
    },
  };
}
