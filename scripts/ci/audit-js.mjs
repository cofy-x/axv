import { captureCommand, dispose } from '../lib/lib.mjs';
import { initializeTestTemp } from '../lib/test-temp.mjs';

const levels = ['info', 'low', 'moderate', 'high', 'critical'];
const blockingLevels = levels.slice(1);
const record = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function blockingAdvisories({ stdout, stderr, code }) {
  const report = JSON.parse(stdout);
  const counts = report?.metadata?.vulnerabilities;
  if (
    !record(report?.advisories) ||
    !record(counts) ||
    Object.hasOwn(report, 'error')
  )
    throw new Error('pnpm did not return a complete audit report.');

  const advisories = Object.values(report.advisories);
  if (advisories.some((entry) => !levels.includes(entry?.severity)))
    throw new Error('pnpm returned an unknown advisory severity.');
  for (const level of blockingLevels) {
    if (
      counts[level] !==
      advisories.filter((entry) => entry.severity === level).length
    )
      throw new Error('pnpm audit counts do not match its advisory records.');
  }
  const blocking = advisories.filter((entry) => entry.severity !== 'info');
  if (code !== (blocking.length ? 1 : 0) || (code !== 0 && stderr.trim()))
    throw new Error('pnpm audit did not complete with a recognized result.');
  return blocking;
}

export async function assessAudit(result) {
  const blocking = blockingAdvisories(result);
  if (blocking.length)
    throw new Error('Unresolved JavaScript dependency advisories.');
}

if (import.meta.main) {
  initializeTestTemp();
  let stopping = false;
  const shutdown = async (status) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = status;
    try {
      await dispose();
    } catch (error) {
      console.error('Launcher cleanup failed:', error);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => void shutdown(130));
  process.once('SIGTERM', () => void shutdown(143));
  try {
    const [pnpm = 'pnpm', ...args] = process.argv.slice(2);
    const result = await captureCommand(
      pnpm,
      [...args, 'audit', '--audit-level=low', '--json'],
      { allowFailure: true },
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    await assessAudit(result);
    console.log('No blocking JavaScript dependency advisories.');
    await shutdown(0);
  } catch (error) {
    if (!stopping) console.error(error);
    await shutdown(1);
  }
}
