/**
 * Shared test loader.
 *
 * The sources follow the tsc/Bundler convention of importing with `.js`
 * extensions, but Node's built-in TypeScript support loads `.ts` files
 * directly and never rewrites a `.js` specifier to `.ts`. Without this hook
 * every test file would have to carry its own copy of the shim.
 *
 * This module is registered through `node --import ./scripts/test-loader.mjs`
 * (see the `test` script in package.json), so it applies to the whole module
 * graph, not just the file that imports it.
 */
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) {
      try {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      } catch {
        // No `.ts` sibling: fall back to the original specifier so a real
        // `.js` file (or a bare package) still resolves normally.
        return nextResolve(specifier, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
