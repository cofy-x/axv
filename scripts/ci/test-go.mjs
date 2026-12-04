import { exitAfterCleanup, go, root, spawnChild, stop } from '../lib/lib.mjs';
import { initializeTestTemp } from '../lib/test-temp.mjs';

initializeTestTemp({ isolatedCache: true });

let stopping = false;

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  await exitAfterCleanup(code);
}

process.once('SIGINT', () => void shutdown(130));
process.once('SIGTERM', () => void shutdown(143));

async function runTests(args) {
  const child = spawnChild(go, ['test', ...args], {
    cwd: root,
    stdio: 'inherit',
    ownProcessGroup: true,
  });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal && !stopping) console.error(`${go} exited with ${signal}`);
      resolve(code ?? 1);
    });
  });
  await stop(child);
  return code;
}

try {
  const args = process.argv.slice(2);
  const suites = args.length
    ? [args]
    : [
        ['./apps/server/...'],
        [
          './scripts/verify/verify-vm-pty.go',
          './scripts/verify/verify-vm-pty_test.go',
        ],
        [
          './scripts/verify/verify-vm-terminal.go',
          './scripts/verify/verify-vm-terminal_test.go',
        ],
      ];
  let code;
  for (const suite of suites) {
    code = await runTests(suite);
    if (code !== 0 || stopping) break;
  }
  if (!stopping) await shutdown(code);
} catch (error) {
  if (!stopping) console.error(error);
  await shutdown(1);
}
