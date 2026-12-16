# Desktop Display Sync Verification

Date: 2026-10-10
Phone entry: `http://100.64.0.1:8787/`

## Delivered

- Use Herdr's current title and display_agent, preserving short_model and vhr_task through an explicit token allowlist.
- Render desktop row order, conditional hiding, per-segment colors and bold/dim. Retain the configured divider.
- Refresh desktop styles on demand using a throttled file stat and last-valid-config fallback. Re-render cached remote snapshots without extra SSH for style changes.
- Show separate local/cloud connection states and explicit offline cached labels.
- Recognize current Codex and OMP footers, including Azure Codex without Context fields and narrow OMP without right-hand TPS metrics.
- Keep original ANSI footer colors and a fixed footer in visible and history modes.

## Verification

- 90 selected regression tests passed, including local commands, native submit, authentication, uploads, cloud write rejection and the new display/footer cases.
- `node probe/desktop-sync-cdp.mjs`: 50 synthetic local/cloud entries passed at 320, 393 and 1280px. No card overlap or horizontal overflow; cloud outage leaves local connected.
- `node probe/desktop-sync-cdp.mjs --live-read-only`: 19 current cards passed at all three widths, with no row-value/color mismatch or browser errors.
- Real local Codex/OMP and Azure Codex/OMP each showed an ANSI footer fixed at the bottom; current footers remained available in history mode.
- Local controls returned after leaving cloud panes. Browser refresh retained login.
- `node probe/login-live-check.mjs --restart`: persisted signing key unchanged, pre-restart cookie accepted, 183-day TTL, deployed asset hashes matched, Herdr ping true, pipe errors zero.
- Only the panel service was restarted. No live agent input, model change, Plan command, image upload, focus change or global input was performed.
- One interrupted task-owned browser context was disposed after checking its exact target; new probes dispose their own contexts on disconnect.
- Resource sample before the final narrow-footer deployment: 5.02 seconds, 0.00% CPU-core time increment, 63.3 MB working set. This is a point-in-time sample, not a load benchmark.

## Boundaries

- Azure remains read-only. Cloud sends, model/Plan changes and uploads were not enabled.
- Native desktop pixels are adapted to mobile; configured text/row styling and terminal ANSI are preserved, not a full desktop screenshot mirror.
- Browser device emulation was verified; direct physical-phone/Safari testing remains unverified.
- Impeccable's detector ran in degraded regex mode because optional parser modules were unavailable. Its existing design-token advisories are not a complete accessibility audit. Layout and colors were checked in the browser and fixture screenshots instead.
