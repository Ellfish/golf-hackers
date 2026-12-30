import * as THREE from 'three';
import { config, type ShotLabel } from '../config';
import { createCounters } from './counters';

/**
 * HTML overlay UI (PLAN.md §8).
 *   M2: top-left arrow-key indicator (WASD and pointer drags light the same
 *       arrows) and the "drag to steer" hint on touch / coarse-pointer devices.
 *   M3: device-adaptive READY prompt, timer bar (anchored under the target ring
 *       by projecting the ball's world position to the screen) and the big
 *       colour-coded shot label.
 *   M4: top-right distance + apex counters (damped, whole metres, apex latched —
 *       systems/counters.ts holds the math; this module only writes textContent
 *       when the displayed integer changes). The M3 "carry N% · apex N%" sub-line
 *       under the shot label is gone: the real counters replace it. Counters are
 *       visible during FLIGHT, ROLL and RESULT and hidden (reset) in READY/SWING.
 *
 * Visibility is driven by one attribute, `#ui-layer[data-state="ready|swing|impact|flight|roll|result|flyback"]`:
 *   ready          → prompt only;
 *   swing          → indicator/hint + timer bar;
 *   impact (M5)    → nothing extra: the timer bar is gone, the counters are not
 *                    up yet; the shot label is class-driven (hidden until contact,
 *                    when it pops inside IMPACT);
 *   flight / roll  → counters; shot label stays (it is toggled by class, not state);
 *   result         → counters + shot label;
 *   flyback (M6)   → nothing: the UI has reset for the flight home (label hidden,
 *                    counters zeroed/hidden by FLY-BACK.enter), and the READY prompt
 *                    deliberately waits for READY because input is ignored mid-flight.
 *
 * M5: the shot label pops at the contact instant (states/impact.ts calls
 * `showOutcome`), and its CSS pop transition duration comes from
 * `anim.labelPopMs` through the `--label-pop-ms` custom property set here.
 *
 * M7 polish (restrained — layout, not an art pass):
 *   - the shot label is NOT hidden at FLY-BACK enter any more: it stays visible
 *     and CSS fades it out with a slight rise over the first ~0.3 s of the flight
 *     home (`#ui-layer[data-state="flyback"] .shot-label.is-visible`), and READY's
 *     `hideOutcome()` removes it for good. A MISS (RESULT → READY directly) uses
 *     the base 110 ms fade as the READY prompt fades in (CSS keyframe).
 *   - `counters.is-settled` is added once per shot, inside RESULT, when the damped
 *     distance has caught up with the frozen final value (within
 *     SETTLE_TOLERANCE_M); CSS plays a small counter-settle pulse on the big
 *     distance number. Reset with `resetCounters()`.
 *   - safe areas: every HUD element is offset from env(safe-area-inset-*) in CSS
 *     (base.css defines --safe-*). The timer bar is anchored in viewport pixels
 *     from the ball's projected ring bottom, so `placeTimerBar` clamps the anchor
 *     inside the safe area instead (insets + bar size are measured once per
 *     viewport size through an invisible env() probe — never per frame).
 *
 * Hot-path discipline: `setSteering`, `updateTimerBar` and `placeTimerBar` do
 * no DOM reads and no layout-triggering writes — only `transform` on
 * compositor-friendly elements and class toggles on change. The anchor position
 * is only written when the projection moves by more than a few hundredths of a
 * pixel. `updateCounters` writes `textContent` only when a displayed whole-metre
 * integer actually changes (at most a few dozen writes per shot) and toggles
 * `is-settled` once. The only layout reads are the timer-bar / safe-inset
 * measurements on the first SWING frame after a viewport change.
 */

export type UiState = 'ready' | 'swing' | 'impact' | 'flight' | 'roll' | 'result' | 'flyback';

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
  /** Shows the big shot label in `color` with the pop-in (M5: called at the contact instant by IMPACT); it stays visible through FLIGHT / ROLL / RESULT until `hideOutcome`. */
  showOutcome(label: ShotLabel, color: string): void;
  /**
   * M9 hole-out flourish: swaps the shot label's text to `ui.holedLabel` in the
   * gold treatment and replays a soft pop on the word (reuses the label system
   * exactly — same element, same persistence rules through RESULT → FLY-BACK).
   * Called by the flow layer when the ball drops into the cup.
   */
  showHoled(): void;
  /**
   * M9.6 bunker flourish: swaps the shot label's text to `ui.bunkerLabel` in the
   * sand treatment and replays the soft pop on the word (the same reuse of the
   * label system as HOLED — same element, same persistence rules through
   * RESULT → FLY-BACK). Called by the flow layer when the ball comes to rest in
   * a bunker.
   */
  showBunker(): void;
  /** Hides the shot label (READY / next swing start). */
  hideOutcome(): void;
  /** Increments the session's running "SHOTS" count (survives R aborts and re-tees; resets only on page reload). */
  recordShot(): void;
  /** Increments the session's running "HOLED" count (survives R aborts and re-tees; resets only on page reload). */
  recordHoledShot(): void;
  /** Zeroes the distance + apex counters and writes "0" to both (READY). */
  resetCounters(): void;
  /**
   * Advances the damped counters toward the live distance and the latched apex
   * (`dt` seconds) and writes the whole-metre numbers to the DOM only when the
   * displayed integer changes. Call every frame of FLIGHT / ROLL / RESULT.
   */
  updateCounters(targetDistanceM: number, latchedApexM: number, dt: number): void;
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

/**
 * M7 counter settle: once RESULT is showing and the damped distance is within
 * this many metres of the frozen final value, the big number gets one small
 * `is-settled` pulse (CSS). Presentation-only tolerance, not a gameplay value.
 */
const SETTLE_TOLERANCE_M = 0.1;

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
 * `ui.readyPromptTouch` ("TAP TO SWING") on touch / coarse-pointer devices,
 * `ui.readyPromptKey` ("PRESS ANY KEY TO SWING") everywhere else. Detection is
 * the same `(hover: none) and (pointer: coarse)` signal the M2 touch hint uses,
 * and it is reactive: a `change` listener swaps the text if a docked tablet
 * switches between touch and pointer modes. Deliberately nothing else — the
 * R-abort key is a hidden testing convenience (PLAN §10 M3) and must never be
 * advertised in any on-screen surface.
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

/**
 * Invisible probe whose padding is the four env(safe-area-inset-*) values, so
 * ui.ts can read the live insets in pixels for the timer-bar clamp without
 * duplicating CSS media/notch logic. Appended once; read only on viewport change.
 */
function createSafeAreaProbe(): HTMLElement {
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
    'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
  document.body.appendChild(probe);
  return probe;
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
  // M5: shot-label pop duration at contact (styles/ui.css reads --label-pop-ms).
  rootStyle.setProperty('--label-pop-ms', `${Math.max(0, config.anim.labelPopMs)}ms`);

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

  // --- Shot label (M3): big colour-coded word (M4: no sub-line — real counters exist) ---
  const shotLabel = document.createElement('div');
  shotLabel.className = 'shot-label';
  const shotWord = document.createElement('div');
  shotWord.className = 'shot-label__word';
  shotLabel.appendChild(shotWord);
  layer.appendChild(shotLabel);

  // --- Counters (M4): top-right distance (LARGE) + apex (smaller, beneath) ---
  const countersEl = document.createElement('div');
  countersEl.className = 'counters';
  countersEl.setAttribute('aria-hidden', 'true');

  const distanceRow = document.createElement('div');
  distanceRow.className = 'counters__distance';
  const distanceValue = document.createElement('span');
  distanceValue.id = 'counter-distance';
  distanceValue.className = 'counters__num';
  distanceValue.textContent = '0';
  const distanceUnit = document.createElement('span');
  distanceUnit.className = 'counters__unit';
  distanceUnit.textContent = 'm';
  distanceRow.appendChild(distanceValue);
  distanceRow.appendChild(distanceUnit);

  const apexRow = document.createElement('div');
  apexRow.className = 'counters__apex';
  const apexCaption = document.createElement('span');
  apexCaption.className = 'counters__caption';
  apexCaption.textContent = 'APEX';
  const apexValue = document.createElement('span');
  apexValue.id = 'counter-apex';
  apexValue.className = 'counters__num';
  apexValue.textContent = '0';
  const apexUnit = document.createElement('span');
  apexUnit.className = 'counters__unit';
  apexUnit.textContent = 'm';
  apexRow.appendChild(apexCaption);
  apexRow.appendChild(apexValue);
  apexRow.appendChild(apexUnit);

  countersEl.appendChild(distanceRow);
  countersEl.appendChild(apexRow);
  layer.appendChild(countersEl);

  // Counter math (systems/counters.ts): damped toward the targets at anim.counterLerp, apex latched.
  const counters = createCounters(config.anim.counterLerp);

  // --- Session totals: always-visible bottom-right "SHOTS" / "HOLED" ---
  // These live for the whole page session: unlike resetCounters() (per-shot distance
  // / apex), they are never cleared by READY, FLY-BACK, re-tees or R aborts — only a
  // full tab refresh resets them.
  const sessionTotals = document.createElement('div');
  sessionTotals.className = 'session-totals';
  sessionTotals.setAttribute('aria-hidden', 'true');

  const createTotalRow = (label: string, valueId: string): { row: HTMLElement; value: HTMLElement } => {
    const row = document.createElement('div');
    row.className = 'session-totals__row';
    const caption = document.createElement('span');
    caption.className = 'session-totals__caption';
    caption.textContent = label;
    const value = document.createElement('span');
    value.id = valueId;
    value.className = 'session-totals__num';
    value.textContent = '0';
    row.appendChild(caption);
    row.appendChild(value);
    return { row, value };
  };

  const shotsTotal = createTotalRow('SHOTS', 'total-shots');
  const holedTotal = createTotalRow('HOLED', 'total-holed');
  sessionTotals.appendChild(shotsTotal.row);
  sessionTotals.appendChild(holedTotal.row);
  layer.appendChild(sessionTotals);

  let totalShots = 0;
  let totalHoled = 0;

  // --- M7 state cache + timer-bar safe-area measurements ----------------------
  // `currentState` mirrors layer.dataset.state so updateCounters can test for
  // RESULT without touching the DOM. The rest is measured at most once per
  // viewport size inside placeTimerBar (safe insets + bar geometry).
  let currentState: UiState = 'ready';
  let settled = false;
  const safeProbe = createSafeAreaProbe();
  let measuredWidth = -1;
  let measuredHeight = -1;
  let safeLeft = 0;
  let safeRight = 0;
  let safeBottom = 0;
  let timerHalfWidth = 0;
  let timerHeight = 0;
  /** Distance the bar hangs below its anchor (the 16 px translateY in ui.css, read from the computed matrix). */
  let timerDrop = 0;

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
      if (currentState === state && layer.dataset.state === state) return;
      currentState = state;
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
      let anchorX = (projected.x * 0.5 + 0.5) * viewportWidth;
      projected.set(0, ballCentreY - config.rings.radiusMultiple * config.scene.ball.radiusM, 0).project(camera);
      let anchorY = (-projected.y * 0.5 + 0.5) * viewportHeight;

      // M7 safe-area clamp: measure the insets + bar geometry once per viewport
      // size, then keep the whole bar inside the safe rectangle (the ball is
      // centre-screen, so this only ever matters on extreme aspect ratios).
      if (viewportWidth !== measuredWidth || viewportHeight !== measuredHeight) {
        measuredWidth = viewportWidth;
        measuredHeight = viewportHeight;
        const probeStyle = getComputedStyle(safeProbe);
        safeLeft = parseFloat(probeStyle.paddingLeft) || 0;
        safeRight = parseFloat(probeStyle.paddingRight) || 0;
        safeBottom = parseFloat(probeStyle.paddingBottom) || 0;
        timerHalfWidth = timerBar.offsetWidth * 0.5;
        timerHeight = timerBar.offsetHeight;
        const transform = getComputedStyle(timerBar).transform;
        timerDrop = transform !== '' && transform !== 'none' ? new DOMMatrixReadOnly(transform).f : 0;
      }
      const minX = safeLeft + timerHalfWidth;
      const maxX = viewportWidth - safeRight - timerHalfWidth;
      if (minX <= maxX) anchorX = anchorX < minX ? minX : anchorX > maxX ? maxX : anchorX;
      const maxY = viewportHeight - safeBottom - timerDrop - timerHeight;
      if (anchorY > maxY) anchorY = maxY;

      if (
        Math.abs(anchorX - lastAnchorX) > ANCHOR_EPSILON_PX ||
        Math.abs(anchorY - lastAnchorY) > ANCHOR_EPSILON_PX
      ) {
        lastAnchorX = anchorX;
        lastAnchorY = anchorY;
        barAnchor.style.transform = `translate3d(${anchorX.toFixed(2)}px, ${anchorY.toFixed(2)}px, 0)`;
      }
    },

    showOutcome: (label: ShotLabel, color: string): void => {
      shotWord.textContent = label;
      shotWord.style.color = color;
      shotWord.classList.remove('is-holed', 'is-bunker'); // a fresh shot never inherits a flourish treatment
      shotLabel.classList.add('is-visible');
    },

    showHoled: (): void => {
      shotWord.textContent = config.ui.holedLabel;
      shotWord.style.color = config.ui.holedColor;
      shotWord.classList.remove('is-bunker');
      shotWord.classList.add('is-holed'); // gold flourish pop (styles/ui.css)
      shotLabel.classList.add('is-visible');
    },

    showBunker: (): void => {
      shotWord.textContent = config.ui.bunkerLabel;
      shotWord.style.color = config.ui.bunkerColor;
      shotWord.classList.remove('is-holed');
      shotWord.classList.add('is-bunker'); // sand flourish pop (styles/ui.css)
      shotLabel.classList.add('is-visible');
    },

    hideOutcome: (): void => {
      shotLabel.classList.remove('is-visible');
      shotWord.classList.remove('is-holed', 'is-bunker');
    },

    recordShot: (): void => {
      totalShots += 1;
      shotsTotal.value.textContent = String(totalShots);
    },

    recordHoledShot: (): void => {
      totalHoled += 1;
      holedTotal.value.textContent = String(totalHoled);
    },

    resetCounters: (): void => {
      counters.reset();
      distanceValue.textContent = '0';
      apexValue.textContent = '0';
      if (settled) {
        settled = false;
        countersEl.classList.remove('is-settled');
      }
    },

    updateCounters: (targetDistanceM: number, latchedApexM: number, dt: number): void => {
      counters.update(targetDistanceM, latchedApexM, dt);
      // Write only when the displayed whole-metre integer actually changes.
      if (counters.distanceChanged) distanceValue.textContent = String(counters.distanceInt);
      if (counters.apexChanged) apexValue.textContent = String(counters.apexInt);
      // M7 settle cue: once per shot, inside RESULT, when the damped distance has
      // caught up with the frozen final value (a whiff's 0 m never pulses).
      if (
        !settled &&
        currentState === 'result' &&
        targetDistanceM > 0 &&
        Math.abs(counters.distanceM - targetDistanceM) <= SETTLE_TOLERANCE_M
      ) {
        settled = true;
        countersEl.classList.add('is-settled');
      }
    },
  };
}
