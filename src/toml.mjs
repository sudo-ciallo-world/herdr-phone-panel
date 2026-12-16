// Single place that knows where the TOML parser lives.
// smol-toml is vendored (see vendor/smol-toml/PROVENANCE.md) so the panel keeps
// starting with a bare `node src/server.mjs` and no install step.
export { parse as parseToml } from '../vendor/smol-toml/index.js';
