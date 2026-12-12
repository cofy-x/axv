import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

function imports(file) {
  const source = readFileSync(file, 'utf8');
  if (file.endsWith('.css')) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
    return Array.from(
      css.matchAll(
        /@import\s+(?:url\(\s*(?:['"]([^'"]+)['"]|([^\s)]+))\s*\)|['"]([^'"]+)['"])/gi,
      ),
      ([, quotedURL, url, quoted]) => ({
        spec: quotedURL ?? url ?? quoted,
        runtime: true,
      }),
    );
  }
  const result = [];

  function record(literal, runtime) {
    if (literal && ts.isStringLiteralLike(literal)) {
      result.push({ spec: literal.text, runtime });
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      record(node.moduleSpecifier, !node.importClause?.isTypeOnly);
    } else if (ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier, !node.isTypeOnly);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      record(node.argument.literal, false);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      record(node.arguments[0], true);
    }
    ts.forEachChild(node, visit);
  }

  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  return result;
}

function addEdge(edges, from, to) {
  if (!edges.has(from)) edges.set(from, new Set());
  edges.get(from).add(to);
}

function cycles(edges) {
  const visited = new Set();
  const active = new Set();
  const path = [];
  const found = [];

  function visit(node) {
    if (active.has(node)) {
      found.push([...path.slice(path.indexOf(node)), node].join(' -> '));
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    active.add(node);
    path.push(node);
    for (const target of [...(edges.get(node) ?? [])].sort()) visit(target);
    path.pop();
    active.delete(node);
  }

  for (const node of [...edges.keys()].sort()) visit(node);
  return found;
}

const dashboard = 'apps/dashboard/src/';
const nextstep = 'packages/nextstep/src/';
const lightweight = new Set([
  dashboard + 'shared/desktop/app-launchers.ts',
  dashboard + 'shared/desktop/attention.ts',
]);

export function checkBrowserDependencies(root, files, violations) {
  const config = join(root, 'tsconfig.json');
  const options = existsSync(config)
    ? ts.parseJsonConfigFileContent(
        ts.readConfigFile(config, ts.sys.readFile).config,
        ts.sys,
        root,
      ).options
    : { moduleResolution: ts.ModuleResolutionKind.Bundler };
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const local = (file) => relative(root, file).replaceAll('\\', '/');
  const sources = new Set(files.map(local));
  const domainEdges = new Map();
  const runtimeEdges = new Map();
  for (const file of files) {
    const from = local(file);
    const [layer, feature, domain] = from.slice(dashboard.length).split('/');
    for (const { spec, runtime } of imports(file)) {
      // Vite serves /src imports from the dashboard project root.
      const vitePath = spec.startsWith('/src/')
        ? join(root, 'apps/dashboard', spec.slice(1))
        : undefined;
      const resolved = ts.resolveModuleName(
        vitePath ?? spec,
        file,
        options,
        ts.sys,
        cache,
      ).resolvedModule?.resolvedFileName;
      let target = resolved ?? vitePath;
      if (!target && spec.startsWith('.'))
        target = resolve(dirname(file), spec);
      if (!target && spec.endsWith('.css')) {
        // TypeScript can ignore stylesheet exports that the browser build loads.
        try {
          target = createRequire(file).resolve(spec);
        } catch {
          // Unresolved external styles have no edge to a repository module.
        }
      }
      const to = target ? local(target) : '';
      if (runtime && sources.has(to)) addEdge(runtimeEdges, from, to);
      if (from.startsWith(nextstep)) {
        if (
          to.startsWith('apps/dashboard/') ||
          /^@cofy-x\/axv-dashboard(?:\/|$)/.test(spec)
        ) {
          violations.push(
            `${from}: packages/nextstep must not import apps/dashboard`,
          );
        }
        continue;
      }
      if (
        to.startsWith(nextstep) &&
        !/^@cofy-x\/axv-nextstep(?:\/|$)/.test(spec)
      ) {
        violations.push(
          `${from}: import Nextstep through its package exports ('${spec}')`,
        );
      }
      if (
        lightweight.has(from) &&
        (/^react(?:-dom)?(?:\/|$)/.test(spec) ||
          spec.endsWith('.tsx') ||
          to.endsWith('.tsx') ||
          spec.includes('/features/'))
      ) {
        violations.push(
          `${from}: cross-feature desktop helper must stay lightweight (disallowed import '${spec}')`,
        );
      }
      if (!to.startsWith(dashboard)) continue;
      const [targetLayer, targetFeature, targetDomain] = to
        .slice(dashboard.length)
        .split('/');
      if (
        layer === 'features' &&
        targetLayer === 'features' &&
        feature !== targetFeature
      ) {
        violations.push(
          `${from}: cross-feature import '${spec}' (${feature} -> ${targetFeature}) is disallowed; promote shared contracts to shared/`,
        );
      } else if (layer === 'features' && targetLayer === 'app') {
        violations.push(
          `${from}: feature must not import composition layer app/ ('${spec}')`,
        );
      } else if (
        layer === 'shared' &&
        (targetLayer === 'features' || targetLayer === 'app')
      ) {
        violations.push(
          `${from}: shared/ must not import ${targetLayer}/ ('${spec}')`,
        );
      } else if (
        layer === 'shared' &&
        feature === 'domains' &&
        targetLayer === 'shared' &&
        targetFeature === 'domains' &&
        domain !== targetDomain
      ) {
        addEdge(domainEdges, domain, targetDomain);
      }
    }
  }
  for (const cycle of cycles(domainEdges)) {
    violations.push(
      `${dashboard}shared/domains: circular dependency detected across shared domains: ${cycle}`,
    );
  }
  for (const cycle of cycles(runtimeEdges)) {
    violations.push(`Browser module dependency cycle: ${cycle}`);
  }
}
