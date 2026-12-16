import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { marked } from 'marked';
import { answerFixture } from './answer-fixture.mjs';
import { historyRecordText, readSessionHistory } from '../src/history-reader.mjs';
import { historyMarkdownSource } from '../public/history-markdown.js';

function answer(agent, text) {
  return agent === 'claude'
    ? { type: 'assistant', message: { role: 'assistant', content: text, stop_reason: 'end_turn' } }
    : { type: 'response_item', payload: { type: 'message', role: 'assistant', content: text, phase: 'final_answer' } };
}

for (const agent of ['claude', 'codex']) {
  test(`${agent}: paged tables keep headers in both directions without changing history text`, async t => {
    const fixture = await answerFixture();
    t.after(() => fixture.close());
    const text = '## TEST comparison\n\n| 说法 | 结论 |\n|---|---|\n'
      + Array.from({ length: 90 }, (_, n) => `| TEST row ${n} 中文 | **already fixed** |`).join('\n');
    const record = answer(agent, text);
    await fs.writeFile(fixture.files[agent], `${JSON.stringify(record)}\n`);
    const options = { home: fixture.home, env: {}, lines: 17 };
    const render = page => {
      assert.equal(page.history.records.length, 1);
      const source = historyMarkdownSource(page.text, page.history.records[0].presentation);
      assert.equal(source.role, 'assistant');
      const html = marked.parse(source.prefix + source.text);
      if (source.text.includes('| TEST row')) {
        assert.match(html, /<table>/);
        assert.match(html, /<th>说法<\/th>/);
        assert.match(html, /<strong>already fixed<\/strong>/);
      }
    };
    let cursor;
    const backward = [];
    do {
      const page = await readSessionHistory(fixture.panes[agent], { ...options, cursor });
      render(page);
      backward.unshift(page.text);
      cursor = page.history.nextCursor;
    } while (cursor);
    assert.equal(backward.join(''), historyRecordText(record));
    const forward = [];
    let page = await readSessionHistory(fixture.panes[agent], { ...options, answer: 'previous' });
    do {
      render(page);
      forward.push(page.text);
      cursor = page.history.newerCursor;
      if (cursor) page = await readSessionHistory(fixture.panes[agent], { ...options, cursor });
    } while (cursor);
    assert.equal(forward.join(''), historyRecordText(record));
  });
}

test('continued fenced code is not reinterpreted as a table or heading', async t => {
  const fixture = await answerFixture();
  t.after(() => fixture.close());
  const text = '## TEST code\n\n````markdown\n'
    + Array.from({ length: 60 }, (_, n) => `| TEST code ${n} | **literal** |`).join('\n')
    + '\n```\n## also literal\n````\n\nTEST after code';
  await fs.writeFile(fixture.files.claude, `${JSON.stringify(answer('claude', text))}\n`);
  let cursor, fenced = 0;
  do {
    const page = await readSessionHistory(fixture.panes.claude, { home: fixture.home, env: {}, cursor, lines: 13 });
    const source = historyMarkdownSource(page.text, page.history.records[0].presentation);
    if (source.prefix.startsWith('````')) {
      fenced++;
      const html = marked.parse(source.prefix + source.text);
      assert.match(html, /<pre><code/);
      assert.doesNotMatch(html, /<table>|<strong>literal/);
    }
    cursor = page.history.nextCursor;
  } while (cursor);
  assert.ok(fenced >= 3);
});

test('legacy full records stay readable and continuation labels are not duplicated', () => {
  assert.deepEqual(historyMarkdownSource('\x1b[32mASSISTANT\x1b[0m\n**TEST**\n\n'), {
    role: 'assistant', continued: false, prefix: '', text: '**TEST**\n\n',
  });
  assert.equal(historyMarkdownSource('USER\nnot a new label', {
    role: 'assistant', continued: true, prefix: '```text\n',
  }).text, 'USER\nnot a new label');
});
