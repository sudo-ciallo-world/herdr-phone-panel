// Native browser scrolling stays in charge until the terminal reaches an edge.
export function scrollDirection({ dx, dy, top, height, total }) {
  if (Math.abs(dy) < 12 || Math.abs(dy) < Math.abs(dx) * 1.25) return null;
  if (dy < 0 && top <= 2) return 'up';
  if (dy > 0 && total - top - height <= 2) return 'down';
  return null;
}

const BOX_BORDER = /^\s*[┌┬┐├┼┤└┴┘╭╮╰╯╔╦╗╠╬╣╚╩╝╞╡╪╧╤╟╢][─━═┄┅┈┉┌┬┐├┼┤└┴┘╭╮╰╯╔╦╗╠╬╣╚╩╝╞╡╪╧╤╟╢\s]{3,}$/;
const BOX_ROW = /^\s*[│┃║].*[│┃║]\s*$/;
const PIPE_ROW = /^\s*\|.+\|\s*$/;

// Identify terminal table rows (Unicode box-drawing tables and Markdown pipe
// tables) while excluding plain composer dividers and single-bar blockquotes.
export function isAnsiTableLine(plainLine) {
  if (!plainLine) return false;
  return BOX_BORDER.test(plainLine) || BOX_ROW.test(plainLine) || PIPE_ROW.test(plainLine);
}

export function setupTerminalScroll({
  element, capture, current, enabled, selected, navigate, stream = null, changed, prefetch = () => false,
}) {
  let touch = null;
  let lastNavigation = 0;
  let previousTop = element.scrollTop;
  let momentumTimer = null;
  const LINE_PX = 18;
  const stopMomentum = () => {
    if (momentumTimer) { clearTimeout(momentumTimer); momentumTimer = null; }
  };
  const geometry = () => ({ top: element.scrollTop, height: element.clientHeight, total: element.scrollHeight });
  const move = (direction, operation, options) => {
    if (!direction || !current(operation) || !enabled() || selected()
        || !prefetch(direction) && Date.now() - lastNavigation < 220) return;
    lastNavigation = Date.now();
    if (options) navigate(direction, operation, options);
    else navigate(direction, operation);
  };
  element.addEventListener('scroll', () => {
    const frame = geometry(), previous = previousTop;
    previousTop = frame.top;
    changed();
    const threshold = Math.min(160, frame.height / 2);
    if (frame.top < previous && frame.top <= threshold && prefetch('up')) move('up', capture());
    else if (frame.top > previous && frame.total - frame.top - frame.height <= threshold && prefetch('down')) {
      move('down', capture());
    }
  }, { passive: true });
  element.addEventListener('wheel', event => {
    if (event.ctrlKey || event.shiftKey || !enabled() || selected()) return;
    const direction = scrollDirection({ dx: event.deltaX, dy: event.deltaY, ...geometry() });
    if (!direction) return;
    event.preventDefault();
    const lines = Math.round(Math.min(24, Math.max(3, Math.abs(event.deltaY) / 22)));
    if (stream) stream(direction === 'up' ? lines : -lines, capture());
    else move(direction, capture(), { lines });
  }, { passive: false });
  element.addEventListener('touchstart', event => {
    stopMomentum();
    const point = event.touches[0];
    touch = event.touches.length === 1 && !event.target.closest('button, a') && enabled() && !selected()
      ? {
        x: point.clientX, y: point.clientY, lastX: point.clientX, lastY: point.clientY,
        at: Date.now(), lastAt: Date.now(), operation: capture(), edge: geometry(),
        moved: false, dy: 0, streaming: false, carry: 0, velocity: 0,
      } : null;
  }, { passive: true });
  element.addEventListener('touchmove', event => {
    if (!touch || event.touches.length !== 1 || selected()) { touch = null; return; }
    const point = event.touches[0];
    const now = Date.now();
    const dx = touch.x - point.clientX, dy = touch.y - point.clientY;
    const stepDx = touch.lastX - point.clientX, stepDy = touch.lastY - point.clientY;
    const dt = Math.max(1, now - touch.lastAt);
    touch.lastX = point.clientX;
    touch.lastY = point.clientY;
    touch.lastAt = now;
    // A stationary long press belongs to the native text-selection menu.
    if (!touch.moved && now - touch.at > 400) { touch = null; return; }
    if (Math.hypot(dx, dy) >= 5) touch.moved = true;
    touch.dy = dy;

    if (stream) {
      if (!touch.moved) return;
      // Never hijack horizontal gestures (e.g. panning wide ANSI tables).
      if (!touch.streaming && Math.abs(dx) > Math.abs(dy) * 0.85) return;
      const frame = geometry();
      const atTop = frame.top <= 2;
      const atBottom = frame.total - frame.top - frame.height <= 2;
      const pullingUp = (stepDy < 0 || (!touch.streaming && dy < 0)) && atTop;
      const pushingDown = (stepDy > 0 || (!touch.streaming && dy > 0)) && atBottom;
      if (touch.streaming || pullingUp || pushingDown) {
        if (!touch.streaming) {
          touch.streaming = true;
          touch.carry = 0;
        }
        // Only yield back to native scrolling on an intentional reverse drag,
        // ignoring 1-3px finger jitter at the edge so iOS never rubber-bands.
        if ((atTop && stepDy > 4 && frame.total > frame.height + 4)
            || (atBottom && stepDy < -4 && frame.total > frame.height + 4)) {
          touch.streaming = false;
          touch.carry = 0;
          return;
        }
        if (event.cancelable) event.preventDefault();
        // Smooth exponential velocity tracker (positive = scrolling up into history).
        const instV = (-stepDy) / dt;
        touch.velocity = touch.velocity * 0.55 + instV * 0.45;
        touch.carry += -stepDy;
        const lines = Math.trunc(touch.carry / LINE_PX);
        if (lines !== 0 && current(touch.operation) && enabled()) {
          touch.carry -= lines * LINE_PX;
          stream(lines, touch.operation);
        }
        return;
      }
      return;
    }

    touch.direction = Math.abs(dy) >= 32 ? scrollDirection({ dx, dy, ...touch.edge }) : null;
    if (touch.direction && event.cancelable) event.preventDefault();
  }, { passive: false });
  element.addEventListener('touchend', () => {
    const gesture = touch;
    touch = null;
    if (stream) {
      if (!gesture?.streaming || !current(gesture.operation) || !enabled() || selected()) return;
      // Flush small remaining drag if any, then glide briefly with flick velocity.
      if (Math.abs(gesture.carry) >= LINE_PX * 0.55) {
        stream(gesture.carry > 0 ? 1 : -1, gesture.operation);
      }
      let velocity = gesture.velocity; // px/ms
      if (Math.abs(velocity) < 0.35) return;
      let steps = 0;
      const glide = () => {
        momentumTimer = null;
        if (steps >= 5 || Math.abs(velocity) < 0.18 || !current(gesture.operation) || !enabled() || selected()) return;
        const lines = Math.trunc((velocity * 65) / LINE_PX);
        if (lines !== 0) stream(lines, gesture.operation);
        velocity *= 0.62;
        steps += 1;
        momentumTimer = setTimeout(glide, 70);
      };
      momentumTimer = setTimeout(glide, 55);
      return;
    }
    if (gesture?.direction) {
      const lines = Math.round(Math.min(24, Math.max(6, Math.abs(gesture.dy) / 14)));
      move(gesture.direction, gesture.operation, { lines });
    }
  }, { passive: true });
  element.addEventListener('touchcancel', () => { stopMomentum(); touch = null; }, { passive: true });
  return { reset() { stopMomentum(); previousTop = element.scrollTop; } };
}
