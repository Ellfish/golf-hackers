// Zero-dependency test loader hook (M4).
//
// The game source uses bundler-style extensionless relative imports
// (`import { config } from '../config'`), which Vite resolves but Node's ESM
// resolver does not. Node 24 runs TypeScript directly (type stripping), so the
// only missing piece is resolution: this synchronous `registerHooks` hook
// appends `.ts` to extensionless relative specifiers. No packages, no build
// step — `npm test` runs the real `src/**/*.ts` modules as-is.
import { registerHooks } from 'node:module';

const HAS_EXTENSION = /\.[cm]?[jt]s$/;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !HAS_EXTENSION.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Fall through to the default resolution (e.g. an actual .js file).
      }
    }
    return nextResolve(specifier, context);
  },
});
