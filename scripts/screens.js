// npm run screens -- <outDir> [part ...]
// Opens the real app in demo mode and saves screenshots of every view, one process per
// part (see snapshot.js), all at the same time. Fails if a part fails or the page logs an error.
const { spawn } = require('node:child_process');
const path = require('node:path');
const electron = require('electron');

const PARTS = ['scan', 'live', 'checks', 'more-checks', 'map', 'coding'];
const [dir, ...named] = process.argv.slice(2);
if (!dir) {
  console.error('Usage: npm run screens -- <outDir> [part ...]');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

for (const part of named.length ? named : PARTS) {
  const started = Date.now();
  const child = spawn(electron, [path.join(__dirname, 'snapshot.js'), path.resolve(dir, part), part], { env, stdio: 'inherit' });
  child.on('exit', (code) => {
    console.log(`${part}: ${code === 0 ? 'ok' : 'FAILED'} (${Math.round((Date.now() - started) / 1000)} s)`);
    if (code !== 0) process.exitCode = 1;
  });
}
