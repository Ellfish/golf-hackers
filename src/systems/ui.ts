import { config } from '../config';

/**
 * HTML overlay UI (M2): the top-left arrow-key indicator whose four glyphs
 * light up while their direction steers (WASD and pointer drags light the same
 * arrows), and the "drag to steer" hint shown instead on touch / coarse-pointer
 * devices via CSS media query (PLAN.md §8). Timer bar, counters, shot label and
 * result arrive with M3–M5.
 *
 * DOM writes happen only when a direction toggles, so `setSteering` is
 * allocation-free in the steady state (the per-frame hot path).
 */

export interface UiOverlay {
  /** Lights the arrow glyphs from the live steering vector (x right, y up, |v| ≤ 1). */
  setSteering(x: number, y: number): void;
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

/** Builds the steering indicator + touch hint inside `#ui-layer`. Call once at boot. */
export function createUiOverlay(): UiOverlay {
  const layer = document.getElementById('ui-layer');
  if (layer === null) {
    throw new Error('[golf-hackers] index.html is missing #ui-layer');
  }

  // One config colour → one CSS custom property read by styles/ui.css.
  document.documentElement.style.setProperty('--indicator-active-color', config.ui.indicatorActiveColor);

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

  const lit: Record<Direction, boolean> = { up: false, down: false, left: false, right: false };

  const setLit = (direction: Direction, on: boolean): void => {
    if (lit[direction] === on) return;
    lit[direction] = on;
    keyElements[direction].classList.toggle('is-active', on);
  };

  return {
    setSteering: (x: number, y: number): void => {
      setLit('right', x > ACTIVE_THRESHOLD);
      setLit('left', x < -ACTIVE_THRESHOLD);
      setLit('up', y > ACTIVE_THRESHOLD);
      setLit('down', y < -ACTIVE_THRESHOLD);
    },
  };
}
