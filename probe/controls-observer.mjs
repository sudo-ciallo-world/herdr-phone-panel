// Runs only inside an owned test terminal.
process.stdin.setRawMode(true);
process.stdin.resume();
let data = Buffer.alloc(0);
console.log('PHONE-CONTROLS-READY');
process.stdin.on('data', chunk => {
  data = Buffer.concat([data, chunk]);
  console.log(`PHONE-CONTROLS-HEX:${data.toString('hex')}`);
  if (chunk.includes(3)) {
    process.stdin.setRawMode(false);
    process.exit(0);
  }
});
