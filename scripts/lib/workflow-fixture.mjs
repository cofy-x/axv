// Serialized into the isolated Codex fixture. The real adapter and engine
// receive structured completion evidence without a provider login.
export async function workflowFixture(
  args,
  { randomUUID, readFile, writeFile, readThread, saveThread },
) {
  const pathAfter = (flag) => args[args.indexOf(flag) + 1];
  const schema = JSON.parse(
    await readFile(pathAfter('--output-schema'), 'utf8'),
  );
  const thread = args.includes('resume')
    ? await readThread(pathAfter('resume'))
    : { id: randomUUID(), cwd: process.cwd() };
  if (thread.cwd !== process.cwd()) throw new Error('Wrong project.');
  const event = (type, fields = {}) =>
    console.log(JSON.stringify({ type, ...fields }));
  event('thread.started', { thread_id: thread.id });
  event('turn.started');
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const stages = [
    'select',
    'work',
    'verify',
    'review',
    'retrospective',
    'handoff',
  ];
  const names = [
    'Select objective',
    'Produce changes',
    'Verify outcomes',
    'Review independently',
    'Review engineering',
    'Prepare handoff',
  ];
  const edit = {
    name: 'Refined stage',
    prompt: 'Check the public interface against an existing example.',
    criteria: 'Preserve existing behavior.',
    inputs: [],
    outputs: [],
  };
  let result;
  if (schema.properties.prompts) {
    result = {
      name: 'Example guide',
      goal: 'Add useful examples while protecting the original.',
      prompts: {
        select: 'Read README.md and choose one missing example.',
        work: 'Add one example to workflow-example.txt.',
        verify: 'Compare workflow-example.txt with README.md.',
        review: 'Review each example as a first-time reader.',
        retrospective: 'Identify recurring gaps in example coverage.',
        improve: 'Consolidate the example policy in AGENTS.md.',
        recheck: 'Check the policy against all existing examples.',
        commit: 'Summarize the verified example and policy changes.',
        next: 'Choose the next missing example and explain why.',
        handoff: 'Give the next agent specific files and acceptance checks.',
      },
    };
  } else if (schema.properties.nodes) {
    result = {
      name: 'Incremental improvements',
      description: 'Protect the public interface with independent validation.',
      objective: 'Improve this project.',
      scope: 'Preserve compatibility.',
      limits: {
        iterations: 1,
        seconds: 600,
        failures: 3,
        consecutive: 2,
        rework: 1,
      },
      nodes: stages.map((kind, i) => ({
        ...edit,
        id: kind,
        kind,
        name: names[i],
        prompt: names[i] + ' against the project requirements.',
        tools: [],
        context:
          kind === 'verify'
            ? 'verification'
            : ['review', 'retrospective'].includes(kind)
              ? 'independent'
              : 'fresh',
        approval: false,
        timeout: 60,
        retries: 0,
        reworkTo: ['review', 'verify'].includes(kind) ? 'work' : '',
      })),
    };
  } else if (schema.properties.outcome) {
    const [, iteration, kind] =
      prompt.match(/iteration (\d+) · (\w+) \(/) ?? [];
    const second = iteration === '2';
    const example = 'workflow-example.txt';
    const original = 'Compatible example\n';
    const firstRule = 'Preserve the first example.\n';
    const next =
      'Keep the first line in workflow-example.txt and append a second example. Validate both lines against README.md.';
    result = {
      outcome: 'pass',
      summary: 'Checked the selected interface.',
      objective: 'Check compatibility',
      rationale: 'Keep existing examples usable.',
      artifacts: [],
      findings: [],
      next: 'Check the next example.',
      proposal: null,
    };
    if (kind === 'work') {
      if (second && !prompt.includes(next)) throw new Error('Missing handoff.');
      const content = second
        ? (await readFile(example, 'utf8')) + 'Additional example\n'
        : original;
      await writeFile(example, content, { mode: 0o600 });
      result.artifacts = [example];
      result.summary = second
        ? 'Added another example.'
        : 'Added the first example.';
      thread.change = result.summary;
    } else if (kind === 'verify' || kind === 'review') {
      const expected = second ? original + 'Additional example\n' : original;
      if ((await readFile(example, 'utf8')) !== expected) {
        throw new Error('Example verification failed.');
      }
      result.summary = second
        ? 'Both examples match the guide.'
        : 'The original example matches the guide.';
    } else if (kind === 'retrospective') {
      result.findings = [
        {
          severity: 'P1',
          output: 'AGENTS.md',
          evidence: 'Each new example should preserve earlier examples.',
          action: 'Document one shared rule for example compatibility.',
          uncertainty: 'none',
        },
      ];
    } else if (kind === 'improve') {
      if (second && (await readFile('AGENTS.md', 'utf8')) !== firstRule)
        throw new Error('Missing earlier guidance.');
      const rule = second
        ? 'Preserve all previous examples, one per line.\n'
        : firstRule;
      await writeFile('AGENTS.md', rule, { mode: 0o600 });
      result.artifacts = ['AGENTS.md'];
      result.summary = 'Updated the shared example rule in AGENTS.md.';
    } else if (kind === 'commit') {
      result.summary = second
        ? 'Add another compatible example'
        : 'Add the first compatible example';
    } else if (kind === 'next') {
      result.objective = second
        ? 'Explain the example format'
        : 'Show a second example';
      result.rationale = second
        ? 'Readers need a format reference.'
        : 'Readers have only one example.';
    } else if (kind === 'handoff' && thread.change) {
      result.summary = thread.change;
      result.next = second
        ? 'Document the format in README.md and check both examples.'
        : next;
    }
    if (!args.includes('--ephemeral')) await saveThread(thread);
    await new Promise((resolve) => setTimeout(resolve, 600));
  } else result = edit;
  await writeFile(pathAfter('--output-last-message'), JSON.stringify(result), {
    mode: 0o600,
  });
  event('turn.completed', {
    usage: { input_tokens: 123, output_tokens: 32 },
  });
  return;
}
