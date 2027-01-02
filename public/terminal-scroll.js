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

export function setupTerminalScroll({ element, capture, current, enabled, selected, navigate, changed, prefetch = () => false }) {
  let touch = null;
  let lastNavigation = 0;
  let previousTop = element.scrollTop;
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
    const lines = Math.round(Math.min(24, Math.max(4, Math.abs(event.deltaY) / 25)));
    move(direction, capture(), { lines });
  }, { passive: false });
  element.addEventListener('touchstart', event => {
    const point = event.touches[0];
    touch = event.touches.length === 1 && !event.target.closest('button, a') && enabled() && !selected()
      ? { x: point.clientX, y: point.clientY, at: Date.now(), operation: capture(), edge: geometry(), moved: false, dy: 0 } : null;
  }, { passive: true });
  element.addEventListener('touchmove', event => {
    if (!touch || event.touches.length !== 1 || selected()) { touch = null; return; }
    const point = event.touches[0];
    const dx = touch.x - point.clientX, dy = touch.y - point.clientY;
    // A stationary long press belongs to the native text-selection menu.
    if (!touch.moved && Date.now() - touch.at > 400) { touch = null; return; }
    if (Math.hypot(dx, dy) > 12) touch.moved = true;
    touch.dy = dy;
    touch.direction = Math.abs(dy) >= 32 ? scrollDirection({ dx, dy, ...touch.edge }) : null;
    if (touch.direction && event.cancelable) event.preventDefault();
  }, { passive: false });
  element.addEventListener('touchend', () => {
    const gesture = touch;
    touch = null;
    if (gesture?.direction) {
      const lines = Math.round(Math.min(24, Math.max(6, Math.abs(gesture.dy) / 14)));
      move(gesture.direction, gesture.operation, { lines });
    }
  }, { passive: true });
  element.addEventListener('touchcancel', () => { touch = null; }, { passive: true });
  return { reset() { previousTop = element.scrollTop; } };
}
