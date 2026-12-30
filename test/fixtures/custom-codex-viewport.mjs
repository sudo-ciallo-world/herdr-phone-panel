// Sanitized shape of the affected w8:pCG viewport, including background SGR.
export const customFooter = '  \x1b[0m\x1b[38;2;246;226;183mGPT-6-Astra high\x1b[0m'
  + '\x1b[38;2;127;127;127m · \x1b[0m\x1b[38;2;200;169;238mFast off\x1b[0m'
  + '\x1b[38;2;127;127;127m · \x1b[0m\x1b[38;2;171;223;167mX:\\projects\\TEST\x1b[0m'
  + '\x1b[38;2;127;127;127m · \x1b[0m\x1b[38;2;200;169;238mnever\x1b[0m'
  + '\x1b[38;2;127;127;127m · \x1b[0m\x1b[38;2;148;153;174m0.162.1 · TEST-SESSION\x1b[0m';
export const customViewport = (draft = null) => [
  'TEST completed transcript',
  '\x1b[0m\x1b[2m  Worked for 46m 23s\x1b[0m',
  '',
  '\x1b[0m\x1b[48;2;41;41;41m                     \x1b[0m',
  '\x1b[0m\x1b[1m\x1b[48;2;41;41;41m›\x1b[0m\x1b[48;2;41;41;41m \x1b[0m'
    + (draft === null ? '\x1b[2m\x1b[48;2;41;41;41mAsk Codex to do anything\x1b[0m' : draft),
  '\x1b[0m\x1b[48;2;41;41;41m                     \x1b[0m',
  customFooter,
  '  \x1b[1m?\x1b[0m for shortcuts           ⚠ 5 warnings · \x1b[1mf2\x1b[0m to view',
].join('\r\n');
