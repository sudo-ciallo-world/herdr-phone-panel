const modifiers = ['ctrl', 'alt', 'shift'];
export const digits = [...'1234567890'];
export const keyboardRows = [
  digits.slice(0, 5), digits.slice(5),
  ['esc', 'tab', 'shift+tab', 'up', 'backspace'],
  ['space', 'enter', 'left', 'down', 'right'],
  ['pageup', 'pagedown', 'home', 'end', 'submit'],
  [...modifiers.map(key => `:${key}`), 'ctrl+c', 'ctrl+o'],
  ['ctrl+t', 'ctrl+r', 'ctrl+l', 'ctrl+u'],
];

export function displayKey(key) {
  const names = { esc: 'Esc', tab: 'Tab', 'shift+tab': '⇧Tab', backspace: '⌫',
    up: '↑', down: '↓', left: '←', right: '→', space: 'Space', enter: 'Enter',
    pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End',
    ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', submit: '提交', 'remote-submit': '云端键位' };
  return names[key] ?? key.split('+').map(part => names[part] ?? part.toUpperCase()).join('+');
}

export function createStickyKeys() {
  const active = new Set();
  return {
    has: key => active.has(key),
    clear: () => active.clear(),
    toggle(key) { if (active.has(key)) active.delete(key); else active.add(key); },
    take(key) {
      const parts = key.split('+');
      const base = parts.pop();
      const prefix = modifiers.filter(mod => active.has(mod) || parts.includes(mod));
      active.clear();
      return [...prefix, base].join('+');
    },
  };
}

// Pointer taps keep the existing focus. Native click still handles touch,
// keyboard activation, assistive tech and drag-to-cancel without double dispatch.
export function bindKeyButton(button, activate) {
  button.addEventListener('pointerdown', event => event.preventDefault());
  button.addEventListener('click', activate);
}

export const KEY_QUEUE_LIMIT = 32;
export function createKeyQueue() {
  const pending = [];
  return {
    add(key, single = false) {
      if (pending.length >= KEY_QUEUE_LIMIT) return false;
      pending.push({ key, single });
      return true;
    },
    next() {
      if (!pending.length) return null;
      const first = pending.shift();
      const keys = [first.key];
      if (!first.single) {
        while (keys.length < 8 && pending.length && !pending[0].single) keys.push(pending.shift().key);
      }
      return keys;
    },
    clear() { return pending.splice(0).length; },
  };
}

// Claude can immediately save on a digit. The phone picker keeps movement and
// confirmation separate. Other menus still receive their original digit.
export function claudeModelDigit(menu, key) {
  if (menu?.kind !== 'model' || !/^[0-9]$/.test(key)) return null;
  const index = menu.options.findIndex(option => option.id === key);
  if (index < 0) return [];
  const steps = index - menu.selected;
  return Array(Math.abs(steps)).fill(steps < 0 ? 'up' : 'down');
}
