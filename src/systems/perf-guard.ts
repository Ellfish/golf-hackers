/**
 * Performance auto-fallback (M7, PLAN §12 perf budget) — pure TypeScript, no DOM,
 * no Three.js, so the Node unit tests drive it directly.
 *
 * Once play has begun (the first SWING has started), the render loop feeds this
 * guard the REAL duration of every rendered frame (not the clamped simulation
 * dt, so a 100 ms hitch counts as 10 fps, not 20). Frames accumulate into
 * tumbling windows of `fallbackWindowSeconds`; when a full window's average
 * frame rate (frames ÷ window seconds) is below `fallbackMinFps`, the guard
 * fires ONCE:
 *
 *   feed(frameSeconds, playing) → true   (exactly once per guard lifetime)
 *
 * From that moment `fallenBack` is true for the rest of the session:
 *   - `pixelRatioFor(dpr)` returns min(dpr, fallbackPixelRatio) instead of
 *     min(dpr, pixelRatioCap) — 1.0 by default, ≈2.25× fewer fragments than the
 *     1.5 cap on a 1.5-DPR display;
 *   - nothing is measured any more (one-shot: the guard can never fire twice,
 *     never restore the higher ratio, and never oscillate on resize — the
 *     fallback is sticky even when the window is moved to another display);
 *   - `monitoring` is false.
 *
 * Before play begins nothing accumulates (boot shader compilation / first-frame
 * jank never counts). `suspend()` is called on blur/hide so the discarded frame
 * gap and the partial window never count toward an average. A window whose
 * average is ≥ `fallbackMinFps` simply starts over.
 */

/** The slice of `config.render` the guard reads (RenderConfig is structurally assignable). */
export interface PerfGuardOptions {
  /** Device pixel ratio cap while no fallback has fired. */
  readonly pixelRatioCap: number;
  /** A full window averaging below this FPS fires the one-shot fallback. ≤ 0 disables. */
  readonly fallbackMinFps: number;
  /** Tumbling averaging window, seconds. ≤ 0 disables. */
  readonly fallbackWindowSeconds: number;
  /** Pixel ratio applied once the fallback has fired (clamped to pixelRatioCap). */
  readonly fallbackPixelRatio: number;
}

export interface PerfGuard {
  /** True once the one-shot fallback has fired (sticky for the session). */
  readonly fallenBack: boolean;
  /** True while frames are being measured for a possible fallback (play begun, not fallen back, enabled). */
  readonly monitoring: boolean;
  /**
   * Feeds one rendered frame: its real duration in seconds and whether play has
   * begun. Returns true on the single frame the fallback fires, false otherwise.
   */
  feed(frameSeconds: number, playing: boolean): boolean;
  /** Discards the partial averaging window (blur / hide pause). */
  suspend(): void;
  /** Effective device pixel ratio for a device's `window.devicePixelRatio` (cap, or the fallback cap once fired). */
  pixelRatioFor(devicePixelRatio: number): number;
}

/** Tolerance so a window sitting exactly on `fallbackMinFps` (float accumulation) does not fire. */
const FPS_EPSILON = 1e-6;

export function createPerfGuard(options: PerfGuardOptions): PerfGuard {
  const windowLength = options.fallbackWindowSeconds > 0 ? options.fallbackWindowSeconds : 0;
  const minFps = options.fallbackMinFps > 0 ? options.fallbackMinFps : 0;
  const enabled = windowLength > 0 && minFps > 0;

  let fallenBack = false;
  let armed = false;
  let windowSeconds = 0;
  let windowFrames = 0;

  return {
    get fallenBack(): boolean {
      return fallenBack;
    },
    get monitoring(): boolean {
      return enabled && armed && !fallenBack;
    },

    feed(frameSeconds: number, playing: boolean): boolean {
      if (!enabled || fallenBack) return false;
      if (!playing) return false;
      armed = true;
      // Zero / negative / non-finite durations carry no frame-rate information.
      if (!(frameSeconds > 0) || !Number.isFinite(frameSeconds)) return false;

      windowSeconds += frameSeconds;
      windowFrames += 1;
      if (windowSeconds < windowLength) return false;

      // Full window: judge its average frame rate, then start a fresh window.
      const averageFps = windowFrames / windowSeconds;
      windowSeconds = 0;
      windowFrames = 0;
      if (averageFps < minFps - FPS_EPSILON) {
        fallenBack = true;
        return true;
      }
      return false;
    },

    suspend(): void {
      windowSeconds = 0;
      windowFrames = 0;
    },

    pixelRatioFor(devicePixelRatio: number): number {
      const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
      const cap = options.pixelRatioCap > 0 ? options.pixelRatioCap : dpr;
      // The fallback only ever LOWERS the cap: a fallbackPixelRatio above pixelRatioCap is clamped to it.
      const effectiveCap = fallenBack
        ? Math.min(cap, options.fallbackPixelRatio > 0 ? options.fallbackPixelRatio : cap)
        : cap;
      return Math.min(dpr, effectiveCap);
    },
  };
}
