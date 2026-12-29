/**
 * URL query-param helper (PLAN.md §9, §12).
 *
 * Supported params:
 *   ?debug=1      show the FPS / frame / crosshair / outcome diagnostics overlay (M0, extended in M3/M6)
 *   ?seed=n       deterministic RNG for the random crosshair start + drift phases (M3, systems/rng.ts)
 *   ?zone=shank   force the sampled final crosshair position to a fixture point (M3, systems/impact-model.ts)
 *   ?arc=1        force the M4.5 arc debug view on for this session (M6; same pattern as ?debug=1 —
 *                 absent ⇒ the config default `camera.arcPreview.enabled`, which is false since M6)
 *
 * Parsed once at boot in main.ts (M3/M4 consume the first three; `config.debug.seed` /
 * `config.debug.forceZone` are the config-side mirrors when a param is absent).
 * M4: a forced zone also makes every verified outcome deterministic — the
 * launch noise ([8], [9]) comes from the same seeded stream.
 */

export interface UrlParams {
  /** `?debug=1` or `?debug=true` → true; absent or anything else → false. */
  readonly debug: boolean;
  /** `?seed=n` as a safe integer, or undefined when absent / not a valid integer. */
  readonly seed: number | undefined;
  /** `?zone=hook` as a trimmed, lower-cased non-empty string, or undefined. */
  readonly zone: string | undefined;
  /** `?arc=1` or `?arc=true` → true (arc debug view on); absent or anything else → false (use the config default). */
  readonly arc: boolean;
}

/**
 * Parses a `location.search` string (e.g. `"?debug=1&seed=42"`).
 * Pure and side-effect free; pass `window.location.search` or a literal in tests.
 */
export function parseUrlParams(search: string = window.location.search): UrlParams {
  const query = new URLSearchParams(search);

  const debugRaw = query.get('debug');
  const debug = debugRaw === '1' || debugRaw === 'true';

  let seed: number | undefined;
  const seedRaw = query.get('seed');
  if (seedRaw !== null) {
    const trimmed = seedRaw.trim();
    if (trimmed !== '') {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed)) {
        seed = parsed;
      }
    }
  }

  let zone: string | undefined;
  const zoneRaw = query.get('zone');
  if (zoneRaw !== null) {
    const trimmed = zoneRaw.trim().toLowerCase();
    if (trimmed !== '') {
      zone = trimmed;
    }
  }

  // M6: `?arc=1` forces the arc debug view on for the session (same parsing as ?debug=1).
  const arcRaw = query.get('arc');
  const arc = arcRaw === '1' || arcRaw === 'true';

  return { debug, seed, zone, arc };
}
