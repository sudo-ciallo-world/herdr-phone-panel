import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedTerminalText, copyText, setSelectableText, setupTerminalSelection } from '../public/terminal-selection.js';

test('copy accepts a single character, a single line, whitespace and multiline selections unchanged', () => {
  const node = {}, element = { contains: value => value === node };
  for (const text of ['字', 'one line', '  indented  ', 'a\nb', ' ']) {
    assert.equal(selectedTerminalText(element, { isCollapsed: false, rangeCount: 1,
      anchorNode: node, focusNode: node, toString: () => text }), text);
  }
  assert.equal(selectedTerminalText(element, null), '');
  assert.equal(selectedTerminalText(element, { isCollapsed: true }), '');
  assert.equal(selectedTerminalText(element, { isCollapsed: false, rangeCount: 0 }), '');
  for (const ends of [[node, {}], [{}, node], [{}, {}]]) {
    assert.equal(selectedTerminalText(element, { isCollapsed: false, rangeCount: 1,
      anchorNode: ends[0], focusNode: ends[1], toString: () => 'other Agent or UI' }), '');
  }
});

test('modern clipboard copies exact text and never touches the legacy document on success', async () => {
  const writes = [];
  assert.equal(await copyText('  字\nline  ', { document: null, clipboard: {
    writeText: async text => writes.push(text),
  } }), true);
  assert.deepEqual(writes, ['  字\nline  ']);
});

function legacyDocument({ result = true, throws = false, emits = true } = {}) {
  const events = [];
  const doc = new EventTarget();
  const dispatchCopy = () => {
    const event = new Event('copy', { cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: {
      setData: (type, text) => events.push({ type, text }),
    } });
    doc.dispatchEvent(event);
  };
  doc.execCommand = command => {
    events.push(command);
    if (throws) throw new Error('denied');
    if (emits) dispatchCopy();
    return result;
  };
  doc.createElement = doc.getSelection = () => assert.fail('copy must not change focus, selection or the DOM');
  return { doc, events, dispatchCopy };
}

test('clipboard rejection uses the existing copy event without moving focus or touching the native caret', async () => {
  const { doc, events, dispatchCopy } = legacyDocument();
  const copied = await copyText('single line', { document: doc, clipboard: {
    writeText: async () => { throw new Error('NotAllowedError'); },
  } });
  assert.equal(copied, true);
  assert.deepEqual(events, ['copy', { type: 'text/plain', text: 'single line' }]);
  dispatchCopy();
  assert.equal(events.length, 2, 'temporary copy listener was removed');
});

test('unsupported or denied copy does not claim success or leave a copy handler installed', async () => {
  for (const options of [{ result: false }, { throws: true }, { emits: false }]) {
    const { doc, events, dispatchCopy } = legacyDocument(options);
    assert.equal(await copyText('字', { document: doc, clipboard: null }), false);
    const count = events.length;
    dispatchCopy();
    assert.equal(events.length, count);
  }
});

test('status labels and connection text are selectable without copying unrelated UI', () => {
  const body = {}, status = {}, outside = {};
  const roots = [{ contains: node => node === body }, { contains: node => node === status }];
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: status, focusNode: status,
    toString: () => 'model · context 83%' };
  assert.equal(selectedTerminalText(roots, selection), 'model · context 83%');
  assert.equal(selectedTerminalText(roots, { ...selection, focusNode: outside }), '');
  assert.equal(selectedTerminalText(roots, { ...selection, anchorNode: body }), '');
});

test('status polling preserves an unchanged text node and does not rewrite a selected status label', () => {
  const node = {};
  let value = 'connected', writes = 0;
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node, toString: () => value };
  const element = { contains: target => target === node, ownerDocument: { getSelection: () => selection },
    get textContent() { return value; }, set textContent(text) { value = text; writes++; } };
  setSelectableText(element, 'connected');
  assert.equal(writes, 0);
  setSelectableText(element, 'working');
  assert.equal(value, 'connected');
  assert.equal(writes, 0);
  selection.isCollapsed = true;
  setSelectableText(element, 'working');
  assert.equal(value, 'working');
  assert.equal(writes, 1);
});

test('input focus and reset while editing never remove the browser selection or native caret', () => {
  const doc = new EventTarget(), node = {};
  let removals = 0;
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node,
    toString: () => 'status', removeAllRanges: () => { removals++; } };
  doc.getSelection = () => selection;
  doc.activeElement = { matches: () => false };
  const element = new EventTarget();
  element.ownerDocument = doc;
  element.contains = target => target === node;
  const tools = new EventTarget();
  const controller = setupTerminalSelection({ element, tools, button: new EventTarget(), dismiss: new EventTarget(),
    status: {}, owner: () => 'same-Agent', fallback: () => assert.fail('no copy requested') });
  controller.refresh();
  assert.equal(tools.hidden, false);
  doc.activeElement = { matches: () => true };
  doc.dispatchEvent(new Event('focusin'));
  assert.equal(tools.hidden, true);
  controller.refresh();
  controller.reset();
  assert.equal(removals, 0, 'selection retained by Safari during focus must not be cleared');
  doc.activeElement = { matches: () => false };
  controller.refresh();
  doc.dispatchEvent(new Event('focusin'));
  assert.equal(tools.hidden, false, 'body focus during native long press must not dismiss the copy toolbar');
});

test('a rejected pending clipboard request cannot copy stale text via fallback after changing Agent', async () => {
  let reject, current = true;
  const pending = copyText('old Agent', { document: null, current: () => current,
    clipboard: { writeText: () => new Promise((_, fail) => { reject = fail; }) } });
  current = false;
  reject(new Error('denied'));
  assert.equal(await pending, false);
});
