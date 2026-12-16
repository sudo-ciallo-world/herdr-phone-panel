import assert from 'node:assert/strict';
import test from 'node:test';
import { cardOrderRequest } from '../public/card-drag.js';

const card = { paneId: 'p1', tabId: 't1', workspaceId: 'w1' };
const row = (paneId, tabId, workspaceId = 'w1') => ({ paneId, tabId, workspaceId });

test('drag maps the visible insertion point to the complete desktop tab inventory', () => {
  const expectedOrder = ['t1', 'hidden-shell', 't2', 'separator', 't3'];
  const request = cardOrderRequest(card, [
    row('p2', 't2'), row('sep', 'separator'), row('p1', 't1'), row('p3', 't3'),
  ], expectedOrder);
  assert.deepEqual(request, { scope: 'tabs', workspaceId: 'w1', id: 't1',
    beforeId: 't3', expectedOrder });
});

test('drag supports both directions, crossing the retention separator and the end', () => {
  const separator = row('sep', 'separator');
  const order = ['t2', 'separator', 't1'];
  assert.equal(cardOrderRequest(card, [row('p1', 't1'), row('p2', 't2'), separator], order).beforeId, 't2');
  assert.equal(cardOrderRequest(card, [row('p2', 't2'), row('p1', 't1'), separator], order).beforeId, 'separator');
  assert.equal(cardOrderRequest(card, [row('p2', 't2'), separator, row('p1', 't1')],
    ['t1', 't2', 'separator']).beforeId, null);
});

test('running area cannot reorder within itself, but either retention crossing can save', () => {
  const sep = row('sep', 'separator'), other = row('p2', 't2'), item = row('p1', 't1');
  assert.equal(cardOrderRequest(card, [sep, other, item], ['separator', 't1', 't2'], sep.tabId), null);
  assert.equal(cardOrderRequest(card, [item, sep, other], ['separator', 't1', 't2'], sep.tabId).beforeId, sep.tabId);
  assert.equal(cardOrderRequest(card, [sep, item, other], ['t1', 'separator', 't2'], sep.tabId).beforeId, 't2');
});

test('other workspaces and panes in the same tab are not accidental anchors', () => {
  const request = cardOrderRequest(card, [
    row('p2', 't2'), row('p1', 't1'), row('split', 't1'), row('other', 'other-tab', 'w2'),
  ], ['t1', 't2']);
  assert.equal(request.beforeId, null);
});

test('no movement, missing source and stale source produce no write', () => {
  const rows = [row('p1', 't1'), row('p2', 't2')];
  assert.equal(cardOrderRequest(card, rows, ['t1', 't2']), null);
  assert.equal(cardOrderRequest(card, [], ['t1', 't2']), null);
  assert.equal(cardOrderRequest(card, rows, ['t2']), null);
});

test('remote drag preserves the machine scope on every ordering anchor', () => {
  const prefix = `r:${'a'.repeat(32)}:`;
  const remote = { paneId: `${prefix}p1`, tabId: `${prefix}t1`, workspaceId: `${prefix}w1`, remote: true };
  const request = cardOrderRequest(remote, [
    { paneId: remote.paneId, tabId: remote.tabId, workspaceId: remote.workspaceId },
    { paneId: `${prefix}p2`, tabId: `${prefix}t2`, workspaceId: remote.workspaceId },
  ], [`${prefix}t2`, remote.tabId]);
  assert.deepEqual(request, { scope: 'tabs', id: remote.tabId, workspaceId: remote.workspaceId,
    beforeId: `${prefix}t2`, expectedOrder: [`${prefix}t2`, remote.tabId] });
});
