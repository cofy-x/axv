import { expect, it } from 'vitest';
import { captureCommand, go } from '../lib/lib.mjs';

it('keeps guest execution, host control and each artifact catalog on their side of the compiled dependency graph', async () => {
  // .Deps includes transitive imports. Listing these entry points together checks
  // the same build selection as the Go toolchain without traversing source text.
  const boundaries = {
    'cmd/server': /^internal\/guest(?:$|\/internal(?:\/|$))/,
    'cmd/guest': /^internal\/compute(?:\/|$)/,
    'internal/codex/runtimepkg': /^internal\/(?:compute|guest)(?:\/|$)/,
    'internal/compute/artifacts': /^internal\/codex(?:\/|$)/,
  };
  const { stdout } = await captureCommand(go, [
    'list',
    '-f',
    '{{.Module.Path}} {{.ImportPath}} {{join .Deps " "}}',
    ...Object.keys(boundaries).map((pkg) => './apps/server/' + pkg),
  ]);
  const inspected = [];
  for (const line of stdout.trim().split('\n')) {
    const [module, pkg, ...imports] = line.split(' ');
    const entry = pkg.slice(module.length + 1);
    inspected.push(entry);
    const forbidden = imports
      .filter((path) => path.startsWith(module + '/'))
      .map((path) => path.slice(module.length + 1))
      .filter((path) => boundaries[entry].test(path));
    expect(forbidden, entry).toEqual([]);
  }
  expect(inspected.sort()).toEqual(Object.keys(boundaries).sort());
}, 60_000);
