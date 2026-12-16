// Probe: what does pane.read return in ansi mode, and how noisy is it?
import { loadConfig } from '../src/config.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';

const pipe = new HerdrPipe({ pipePath: loadConfig().herdrPipe, timeoutMs: 8000 });
const paneId = process.argv[2];
const text = await (async () => {
  const r = await pipe.call('pane.read', {
    pane_id: paneId,
    source: 'recent',
    lines: 40,
    format: 'ansi',
    strip_ansi: false,
  });
  return (r.read ?? r).text;
})();
console.log('length', text.length);
const sgr = text.match(/\u001b\[[0-9;]*m/g) ?? [];
console.log('SGR sequences:', sgr.length);
const others = text.match(/\u001b\[[0-9;?]*[A-Za-z]/g) ?? [];
const nonSgr = others.filter((s) => !s.endsWith('m'));
console.log('other CSI sequences:', nonSgr.length, JSON.stringify([...new Set(nonSgr)].slice(0, 10)));
const osc = text.match(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g) ?? [];
console.log('OSC sequences:', osc.length, JSON.stringify(osc.slice(0, 3)));
console.log('unique SGR params:', JSON.stringify([...new Set(sgr)].slice(0, 40)));
console.log('--- first 600 chars, escaped ---');
console.log(JSON.stringify(text.slice(0, 600)));
console.log('--- last 400 chars, escaped ---');
console.log(JSON.stringify(text.slice(-400)));
