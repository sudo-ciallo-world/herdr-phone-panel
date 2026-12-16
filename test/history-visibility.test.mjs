import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { historyRecordText, readSessionHistory } from '../src/history-reader.mjs';
import { answerFixture } from './answer-fixture.mjs';

const plain = record => historyRecordText(record).replace(/\x1b\[[0-9;]*m/g, '');
const claude = (role, content, flags = {}) => ({ type: role, message: { role, content }, ...flags });
const codex = (role, content, extra = {}) => ({ type: 'response_item', payload: { type: 'message', role, content, ...extra } });

test('history omits structured tool invocations and outputs across all supported agents', () => {
  const hidden = [
    ...['function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'tool_search_output', 'web_search_call']
      .map(type => ({ type: 'response_item', payload: { type, name: 'PRIVATE_TOOL', output: 'PRIVATE_OUTPUT' } })),
    claude('assistant', [{ type: 'tool_use', name: 'PRIVATE_TOOL', input: { command: 'PRIVATE_COMMAND' } }]),
    claude('user', [{ type: 'tool_result', content: [{ type: 'text', text: 'PRIVATE_OUTPUT' }] }]),
    { type: 'message', message: { role: 'toolResult', content: [{ type: 'text', text: 'PRIVATE_OUTPUT' }] } },
    { type: 'message', message: { role: 'tool', content: 'PRIVATE_OUTPUT' } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'PRIVATE_TOOL' }] } },
  ];
  for (const record of hidden) assert.equal(plain(record), '');
  assert.equal(plain(claude('assistant', [{ type: 'text', text: 'Visible reply' },
    { type: 'tool_use', name: 'PRIVATE_TOOL' }, { type: 'thinking', thinking: 'PRIVATE_REASONING' }])), 'ASSISTANT\nVisible reply\n\n');
  assert.equal(plain(claude('user', [{ type: 'tool_result', content: 'PRIVATE_OUTPUT' },
    { type: 'text', text: 'Visible prompt' }, { type: 'image', source: { data: 'PRIVATE_IMAGE' } }])), 'USER\nVisible prompt\n[image]\n\n');
});

test('history respects native metadata, compaction and transcript-only visibility', () => {
  for (const flag of ['isMeta', 'isSidechain', 'isCompactSummary', 'isVisibleInTranscriptOnly']) {
    assert.equal(plain(claude('user', 'PRIVATE_CONTEXT', { [flag]: true })), '');
  }
  assert.equal(plain({ type: 'summary', summary: 'PRIVATE_SUMMARY' }), '');
  assert.equal(plain(codex('developer', 'PRIVATE_INSTRUCTIONS')), '');
  assert.equal(plain(codex('assistant', 'PRIVATE_REASONING', { channel: 'analysis' })), '');
  assert.equal(plain({ ...codex('assistant', 'PRIVATE_COMPACTION', { phase: 'final_answer' }),
    metadata: { client_authored: false, compaction_output: true } }), '');
  assert.match(plain(codex('assistant', 'Visible user-requested summary', { phase: 'final_answer' })), /Visible user-requested summary/);
});

test('native hidden envelopes are removed without discarding genuine user text or answer body', () => {
  const text = '# AGENTS.md instructions for F:\\TEST\n\n<INSTRUCTIONS>\nPRIVATE_RULES\n</INSTRUCTIONS>\n'
    + '<environment_context>\nPRIVATE_ENV\n</environment_context>\n'
    + 'Visible question\n<system-reminder>PRIVATE_REMINDER</system-reminder>\n'
    + '<skills_instructions>\nPRIVATE_SKILL\n</skills_instructions>\nVisible tail';
  assert.equal(plain(codex('user', [{ type: 'input_text', text }])), 'USER\nVisible question\nVisible tail\n\n');
  assert.equal(plain(claude('user', '<command-name>/model</command-name><command-message>PRIVATE_COMMAND</command-message>')), '');
  assert.equal(plain(codex('assistant', [{ type: 'output_text',
    text: 'Visible answer\n<oai-mem-citation>\nPRIVATE_CITATIONS\n</oai-mem-citation>' }])), 'ASSISTANT\nVisible answer\n\n');
  assert.equal(plain(codex('assistant', 'Visible answer\n<oai-mem-citation>\nPRIVATE_PARTIAL')), 'ASSISTANT\nVisible answer\n\n');
});

test('ordinary text about tools and fenced markup examples are not mistaken for hidden records', () => {
  const text = 'Keep TOOL, function_call_output and AGENTS.md in normal prose.\n'
    + '```xml\n<environment_context>\nvisible example\n</environment_context>\n'
    + '<oai-mem-citation>\nvisible citation example\n</oai-mem-citation>\n```\n'
    + '~~~markdown\n# AGENTS.md instructions for F:\\TEST\n<INSTRUCTIONS>\nvisible example\n</INSTRUCTIONS>\n~~~';
  assert.equal(plain(codex('user', text)), `USER\n${text}\n\n`);
  assert.equal(plain(codex('assistant', text)), `ASSISTANT\n${text}\n\n`);
});

test('both history directions filter hidden runs while retaining visible chronology and answer cursors', async t => {
  const fixture = await answerFixture();
  t.after(() => fixture.close());
  for (const agent of ['codex', 'claude']) {
    const records = fixture.records[agent];
    const hidden = Array.from({ length: 850 }, () => agent === 'codex'
      ? { type: 'response_item', payload: { type: 'function_call_output', output: 'PRIVATE_TOOL_OUTPUT' } }
      : claude('user', [{ type: 'tool_result', content: 'PRIVATE_TOOL_OUTPUT' }]));
    const final = agent === 'codex' ? codex('assistant', 'Visible final', { phase: 'final_answer' })
      : { ...claude('assistant', 'Visible final'), message: { role: 'assistant', stop_reason: 'end_turn', content: 'Visible final' } };
    const compacted = { ...codex('assistant', 'PRIVATE_COMPACTION', { phase: 'final_answer' }), metadata: { compaction_output: true } };
    const source = [records[0], ...hidden, final, compacted, ...hidden];
    await fs.writeFile(fixture.files[agent], source.map(r => JSON.stringify(r)).join('\n') + '\n');
    const pane = fixture.panes[agent], options = { home: fixture.home, env: {}, lines: 40 };
    let cursor, empty = 0;
    const pages = [];
    do {
      const page = await readSessionHistory(pane, { ...options, cursor });
      if (!page.text) empty++;
      assert.ok(!page.text.includes('PRIVATE_') && !page.text.includes('TOOL'));
      pages.unshift(page.text);
      cursor = page.history.nextCursor;
    } while (cursor);
    assert.ok(empty >= 2, 'bounded scans return continuation through long hidden runs');
    assert.equal(pages.join(''), historyRecordText(records[0]) + historyRecordText(final));
    let answerCursor, answer;
    do {
      answer = await readSessionHistory(pane, { ...options, cursor: answerCursor, answer: 'previous' });
      answerCursor = answer.answer.nextCursor;
    } while (!answer.answer.found && answerCursor);
    assert.equal(answer.answer.found, true);
    assert.equal(answer.text, historyRecordText(final));
    const pieces = [answer.text];
    cursor = answer.history.newerCursor;
    while (cursor) {
      const page = await readSessionHistory(pane, { ...options, cursor });
      pieces.push(page.text);
      cursor = page.history.newerCursor;
    }
    assert.equal(pieces.join(''), historyRecordText(final));
    const stat = await fs.stat(fixture.files[agent]), file = await fs.realpath(fixture.files[agent]);
    const oldKey = createHash('sha256').update(`${pane.terminal_id}|${pane.agent_session.value}|${file}|${stat.birthtimeMs}`).digest('hex').slice(0, 24);
    const oldCursor = Buffer.from(JSON.stringify({ key: oldKey, before: stat.size })).toString('base64url');
    await assert.rejects(readSessionHistory(pane, { ...options, cursor: oldCursor }), { code: 'history_changed' });
  }
});
