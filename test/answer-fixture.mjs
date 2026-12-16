import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function answerFixture() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-answers-'));
  const panes = {}, records = {}, files = {};
  const long = Array.from({ length: 2400 }, (_, n) => `TEST ANSWER TWO line ${n} 中文 😀`).join('\n');
  for (const agent of ['codex', 'claude']) {
    const session = randomUUID();
    const message = (role, text, options = {}) => agent === 'codex'
      ? { type: 'response_item', payload: { type: 'message', role, phase: role === 'assistant' ? 'final_answer' : undefined,
        content: [{ type: 'output_text', text }], ...options } }
      : { type: role, message: { role, id: randomUUID(), stop_reason: role === 'assistant' ? 'end_turn' : undefined,
        content: [{ type: 'text', text }], ...options } };
    const progress = text => message('assistant', text, agent === 'codex' ? { phase: 'commentary' } : { stop_reason: 'tool_use' });
    const items = [
      message('user', 'TEST question one'), message('assistant', 'TEST ANSWER ONE'),
      message('user', 'TEST question two'), progress('TEST progress, not an answer'),
      message('assistant', 'TEST hidden reasoning', agent === 'codex' ? { channel: 'analysis' }
        : { content: [{ type: 'thinking', thinking: 'TEST hidden reasoning' }] }),
      message('assistant', long),
    ];
    if (agent === 'claude') {
      const id = items.at(-1).message.id;
      items.push(message('assistant', 'TEST ANSWER TWO second block', { id }));
    }
    items.push(progress('TEST newer progress, not a completed answer'),
      agent === 'codex' ? { type: 'response_item', payload: { type: 'function_call_output', output: 'ASSISTANT\nFAKE ANSWER IN TOOL' } }
        : message('user', '', { content: [{ type: 'tool_result', content: 'ASSISTANT\nFAKE ANSWER IN TOOL' }] }));
    const directory = agent === 'claude' ? path.join(home, '.claude', 'projects', 'TEST')
      : path.join(home, '.codex', 'sessions', '2026', '11', '04');
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, agent === 'claude' ? `${session}.jsonl` : `rollout-${session}.jsonl`);
    await fs.writeFile(file, items.map(item => JSON.stringify(item)).join('\n') + '\n');
    panes[agent] = { agent, terminal_id: `TEST-${agent}`, cwd: 'TEST',
      agent_session: { agent, kind: 'id', value: session } };
    records[agent] = items;
    files[agent] = file;
  }
  return { home, panes, records, files, async close() { await fs.rm(home, { recursive: true, force: true }); } };
}
