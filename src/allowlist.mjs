// The complete set of Herdr socket methods this panel may ever call.
//
// Everything that could move focus, resize, or restructure the desktop layout is
// deliberately absent: pane.focus, agent.focus, tab.focus, workspace.focus,
// *.create, *.close, pane.split, pane.move, pane.resize, pane.zoom, layout.*,
// server.*, and the raw pane.send_input.
// Explicit session creation is separately validated by SessionCreator and uses
// the CLI with --no-focus; it does not broaden this general socket allowlist.
// Terminal scrolling likewise has a separate fixed scroll/PageUp capability.
export const ALLOWED_METHODS = new Set([
  'ping',
  'session.snapshot',
  'agent.get',
  'agent.read',
  'pane.list',
  'pane.get',
  'pane.process_info',
  'pane.read',
  'pane.send_text',
  'pane.send_keys',
  'events.subscribe',
]);

export class MethodNotAllowedError extends Error {
  constructor(method) {
    super(`herdr method not allowed: ${method}`);
    this.name = 'MethodNotAllowedError';
    this.code = 'method_not_allowed';
  }
}

export function assertMethodAllowed(method, extra = null) {
  if (ALLOWED_METHODS.has(method)) return;
  if (extra && extra.has(method)) return;
  throw new MethodNotAllowedError(method);
}
