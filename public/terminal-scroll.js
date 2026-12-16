// Native browser scrolling stays in charge until the terminal reaches an edge.
export function scrollDirection({ dx, dy, top, height, total }) {
  if (Math.abs(dy) < 12 || Math.abs(dy) < Math.abs(dx) * 1.25) return null;
  if (dy < 0 && top <= 2) return 'up';
  if (dy > 0 && total - top - height <= 2) return 'down';
  return null;
}

export function setupTerminalScroll({ element, capture, current, enabled, selected, navigate, changed, prefetch = () => false }) {
  let touch = null;
  let lastNavigation = 0;
  let previousTop = element.scrollTop;
  const geometry = () => ({ top: element.scrollTop, height: element.clientHeight, total: element.scrollHeight });
  const move = (direction, operation) => {
    if (!direction || !current(operation) || !enabled() || selected()
        || !prefetch(direction) && Date.now() - lastNavigation < 450) return;
    lastNavigation = Date.now();
    navigate(direction, operation);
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
    move(direction, capture());
  }, { passive: false });
  element.addEventListener('touchstart', event => {
    const point = event.touches[0];
    touch = event.touches.length === 1 && !event.target.closest('button, a') && enabled() && !selected()
      ? { x: point.clientX, y: point.clientY, at: Date.now(), operation: capture(), edge: geometry(), moved: false } : null;
  }, { passive: true });
  element.addEventListener('touchmove', event => {
    if (!touch || event.touches.length !== 1 || selected()) { touch = null; return; }
    const point = event.touches[0];
    const dx = touch.x - point.clientX, dy = touch.y - point.clientY;
    // A stationary long press belongs to the native text-selection menu.
    if (!touch.moved && Date.now() - touch.at > 400) { touch = null; return; }
    if (Math.hypot(dx, dy) > 12) touch.moved = true;
    touch.direction = Math.abs(dy) >= 40 ? scrollDirection({ dx, dy, ...touch.edge }) : null;
    if (touch.direction && event.cancelable) event.preventDefault();
  }, { passive: false });
  element.addEventListener('touchend', () => {
    const gesture = touch;
    touch = null;
    if (gesture?.direction) move(gesture.direction, gesture.operation);
  }, { passive: true });
  element.addEventListener('touchcancel', () => { touch = null; }, { passive: true });
  return { reset() { previousTop = element.scrollTop; } };
}
