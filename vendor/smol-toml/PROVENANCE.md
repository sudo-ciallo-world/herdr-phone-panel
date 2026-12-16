# Vendored: smol-toml

- Upstream: https://github.com/squirrelchat/smol-toml
- Version: 1.8.0 (published tarball, `dist/` copied verbatim)
- License: BSD-3-Clause (see `LICENSE` in this directory)
- Why vendored: the panel needs a real TOML parser to read Herdr's `config.toml`
  (harness colours), and it must start with `node src/server.mjs` alone — no
  `npm install` step, no network access, and no build.
- Refresh: `npm pack smol-toml@<version>` and replace the `*.js` files from `dist/`.

Imported only through `src/toml.mjs`.
