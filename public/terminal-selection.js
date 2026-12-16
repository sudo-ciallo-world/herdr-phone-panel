function selectionRoots(elements) {
  return Array.isArray(elements) ? elements : [elements];
}

export function selectedTerminalText(elements, selection) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
  return selectionRoots(elements).some(element =>
    element.contains(selection.anchorNode) && element.contains(selection.focusNode)) ? selection.toString() : '';
}

export function setSelectableText(element, text, selection = element.ownerDocument.getSelection()) {
  if (element.textContent !== text && !selectedTerminalText(element, selection)) element.textContent = text;
}

function editingText(doc) {
  return Boolean(doc.activeElement?.matches('input, textarea') || doc.activeElement?.isContentEditable);
}

export function lineRangeAtPoint(element, x, y) {
  const doc = element.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const legacy = !caret ? doc.caretRangeFromPoint?.(x, y) : null;
  const target = caret?.offsetNode ?? legacy?.startContainer;
  const offset = caret?.offset ?? legacy?.startOffset;
  if (!target || !element.contains(target)) return null;
  const before = doc.createRange();
  before.selectNodeContents(element);
  before.setEnd(target, offset);
  const position = before.toString().length, text = element.textContent;
  const start = position ? text.lastIndexOf('\n', position - 1) + 1 : 0;
  const next = text.indexOf('\n', position), end = next < 0 ? text.length : next;
  if (end <= start) return null;
  const walker = doc.createTreeWalker(element, 4);
  const range = doc.createRange();
  let node, total = 0, started = false;
  while ((node = walker.nextNode())) {
    if (!started && total + node.length > start) {
      range.setStart(node, start - total);
      started = true;
    }
    if (started && total + node.length >= end) {
      range.setEnd(node, end - total);
      return range;
    }
    total += node.length;
  }
  return null;
}

export async function copyText(text, { document: doc = document, clipboard = navigator.clipboard, current = () => true } = {}) {
  if (!current()) return false;
  try {
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch { /* Older mobile browsers may still allow a user-initiated copy command. */ }
  if (!current()) return false;
  let written = false;
  const copy = event => {
    if (!event.clipboardData || !current()) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    written = true;
  };
  doc.addEventListener('copy', copy);
  try {
    return Boolean(doc.execCommand('copy')) && written;
  } catch {
    return false;
  } finally {
    doc.removeEventListener('copy', copy);
  }
}

export function setupTerminalSelection({ element, elements = [element], tools, button, dismiss, status, owner, fallback }) {
  const doc = element.ownerDocument;
  let selected = null;
  let copying = false;
  let hold = null;
  let holdTimer = null;
  const hide = () => {
    selected = null;
    tools.hidden = true;
  };
  const refresh = () => {
    const identity = owner();
    const text = identity && !doc.hidden && !editingText(doc) ? selectedTerminalText(elements, doc.getSelection()) : '';
    if (!text) return hide();
    if (selected?.text !== text || selected.owner !== identity) {
      selected = { text, owner: identity };
      status.textContent = '已选文字';
    }
    tools.hidden = false;
  };
  const reset = () => {
    cancelHold();
    const selection = doc.getSelection();
    if (!editingText(doc) && selection && elements.some(root =>
      root.contains(selection.anchorNode) || root.contains(selection.focusNode))) selection.removeAllRanges();
    hide();
  };
  function cancelHold() {
    clearTimeout(holdTimer);
    holdTimer = null;
    hold = null;
  }
  const selectHeldLine = () => {
    if (!hold || hold.owner !== owner() || doc.hidden || editingText(doc)
        || selectedTerminalText(elements, doc.getSelection())) return;
    const range = lineRangeAtPoint(hold.root, hold.x, hold.y);
    if (!range) return;
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    refresh();
  };
  for (const root of elements) {
    root.addEventListener('touchstart', event => {
      cancelHold();
      if (event.touches.length !== 1 || !owner() || selectedTerminalText(elements, doc.getSelection())
          || event.target.closest('input, textarea, [contenteditable="true"]')) return;
      const point = event.touches[0];
      hold = { root, x: point.clientX, y: point.clientY, owner: owner(), at: Date.now() };
      holdTimer = setTimeout(selectHeldLine, 600);
    }, { passive: true });
    root.addEventListener('contextmenu', () => {
      if (hold && Date.now() - hold.at >= 400) selectHeldLine();
    }, { passive: true });
  }
  doc.addEventListener('touchmove', event => {
    if (hold && (event.touches.length !== 1
        || Math.hypot(event.touches[0].clientX - hold.x, event.touches[0].clientY - hold.y) > 12)) cancelHold();
  }, { passive: true });
  doc.addEventListener('touchend', cancelHold, { passive: true });
  doc.addEventListener('touchcancel', cancelHold, { passive: true });
  doc.addEventListener('selectionchange', refresh);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset(); });
  // A focus event is part of opening the mobile keyboard. Never alter its caret.
  doc.addEventListener('focusin', () => { if (editingText(doc)) hide(); });
  // Keep the native range alive while tapping a toolbar outside the selected text.
  for (const name of ['pointerdown', 'mousedown']) {
    tools.addEventListener(name, event => {
      if (event.target.closest('button') && selected && event.cancelable) event.preventDefault();
    });
  }
  button.addEventListener('click', async () => {
    if (copying) return;
    refresh();
    if (!selected || selected.owner !== owner()) return reset();
    const target = selected;
    copying = true;
    status.textContent = '正在复制…';
    const copied = await copyText(target.text, { current: () => selected === target && owner() === target.owner });
    copying = false;
    if (selected !== target || owner() !== target.owner) return;
    if (copied) status.textContent = '已复制';
    else {
      reset();
      fallback(target.text);
    }
  });
  dismiss.addEventListener('click', reset);
  return { refresh, reset };
}
