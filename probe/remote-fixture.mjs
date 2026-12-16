// Isolated fake cloud inventory for mobile UI verification. No real SSH calls.
import { startTestPanel } from '../test/helpers.mjs';
import { fixtureSnapshot } from '../test/mock-herdr.mjs';

const machine = '16427ed4b26de74dae5b14e86691dd42';
const snapshot = fixtureSnapshot();
const runner = async args => {
  if (args[0] === 'machine') return JSON.stringify([{ id: machine, label: 'TEST Azure-Agent', enabled: true }]);
  if (args[2] === 'api') return JSON.stringify({ result: snapshot });
  if (args[2] !== 'pane' || args[3] !== 'read') throw new Error('write forbidden in fixture');
  return `\x1b[32mTEST CLOUD ${args[4]}\x1b[0m\n当前视口与历史输出均通过隔离的云端读取通道。\n${args[6]}\n`;
};
const panel = await startTestPanel({ label: 'cloud-ui', remoteMachineIds: [machine], remoteRunner: runner });
console.log(`TEST_PANEL_URL=${panel.base}`);
setTimeout(() => panel.stop().catch(() => { process.exitCode = 1; }), 900000);
