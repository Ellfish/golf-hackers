/**
 * URL query-param helper (PLAN.md §9, §12).
 *
 * Supported params:
 *   ?debug=1      show the FPS / frame / crosshair / outcome diagnostics overlay (M0, extended in M3)
 *   ?seed=n       deterministic RNG for the random crosshair start + drift phases (M3, systems/rng.ts)
 *   ?zone=shank   force the sampled final crosshair position to a fixture point (M3, systems/impact-model.ts)
 *
 * Parsed once at boot in main.ts (M3/M4 consume all three; `config.debug.seed` /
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

  return { debug, seed, zone };
}
