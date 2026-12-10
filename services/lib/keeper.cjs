// Keeps one service running: starts it again at once whenever it ends. Used for the orders service, which is
// built to be killed at any moment.     node lib/keeper.cjs orders.cjs
const { spawn } = require('node:child_process');
const path = require('node:path');

const program = path.join(__dirname, '..', process.argv[2]);
let child = null;
let stopping = false;

function start() {
  const began = Date.now();
  child = spawn(process.execPath, ['--require', path.join(__dirname, 'telemetry.cjs'), program], { stdio: 'inherit' });
  child.on('exit', (code) => {
    if (stopping) return process.exit(0);
    console.log(`keeper: ${process.argv[2]} ended with code ${code}; starting it again`);
    setTimeout(start, Date.now() - began < 300 ? 300 : 0); // never a tight loop when it cannot start at all
  });
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill('SIGTERM');
  });
}
start();
