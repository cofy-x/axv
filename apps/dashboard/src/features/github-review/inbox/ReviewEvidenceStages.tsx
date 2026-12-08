import { useState } from 'react';
import { Button, Select } from '@cofy-x/axv-nextstep';
import type {
  RepositoryPolicy,
  ReviewJob,
  ReviewTest,
  TestRecommendation,
} from '../api';
import { latestTest } from '../review-evidence';
import type { ReviewStageState } from '../review-evidence';
import { Commit, Stage, Updated, statusText } from './ReviewPrimitives';

export {
  checkoutsHint,
  ComparisonOverview,
  CheckRuns,
} from './ReviewCheckRuns';

export type ConfirmTestRecommendation = (
  job: ReviewJob,
  recommendation: TestRecommendation,
) => void;

function TestCommand({
  command,
  label,
  collapsible = false,
}: {
  command?: string[];
  label: string;
  collapsible?: boolean;
}) {
  if (!command?.length) return null;
  const argumentsList = (
    <div role="group" className="github-review-command" aria-label={label}>
      {command.map((arg, index) => (
        <code key={index}>{arg}</code>
      ))}
    </div>
  );
  return collapsible ? (
    <details className="github-review-identities">
      <summary>{label}</summary>
      {argumentsList}
    </details>
  ) : (
    argumentsList
  );
}

function TestReceipt({
  test,
  headSha,
  baseSha,
  foldOutput = false,
}: {
  test: ReviewTest;
  headSha: string;
  baseSha: string;
  foldOutput?: boolean;
}) {
  const fields = [
    ['VM', test.vmId],
    ['Project', test.projectId],
    ['Task', test.taskId],
    ['Attempt ID', test.attemptId],
    ['Task exit code', test.exitCode?.toString()],
  ].filter(([, value]) => value);
  const output = test.log && (
    <pre
      className="github-review-log"
      tabIndex={0}
      aria-label={`Test output for attempt ${test.attempt}`}
    >
      {test.log}
    </pre>
  );
  return (
    <>
      {test.selection && (
        <div className="github-review-selection">
          <strong>{test.testName || 'Test selection'}</strong>
          <span className="github-review-detail">
            {test.selection === 'manual'
              ? 'Selected for this PR'
              : 'Automatic selection'}
            {test.entryPath && (
              <>
                {' '}
                · <code>{test.entryPath}</code>
              </>
            )}
          </span>
          {test.selectionReason && <p>{test.selectionReason}</p>}
        </div>
      )}
      <div className="github-review-meta">
        <span>
          {test.checkoutSha ? (
            <>
              Checkout <Commit sha={test.checkoutSha} /> ·{' '}
              {test.checkoutSha === headSha ? 'PR head' : 'unexpected commit'}
            </>
          ) : (
            <>
              Target <Commit sha={headSha} /> · PR head
            </>
          )}
        </span>
        {!test.checkoutSha && test.taskId && <span>Checkout unconfirmed</span>}
        {test.selectionBaseSha === baseSha && (
          <span>
            Selection base <Commit sha={baseSha} />
          </span>
        )}
      </div>
      {test.selectionBaseSha && test.selectionBaseSha !== baseSha && (
        <p className="github-review-warning">
          Selected against <Commit sha={test.selectionBaseSha} />. Current
          review base <Commit sha={baseSha} />.
        </p>
      )}
      {test.reusedFrom && (
        <p className="github-review-detail">
          Reused test attempt {test.reusedFrom.attempt} from base{' '}
          <Commit sha={test.reusedFrom.baseSha} />.
        </p>
      )}
      {test.error && <p className="github-review-problem">{test.error}</p>}
      {test.status === 'failed' && test.exitCode !== undefined && (
        <p className="github-review-detail">
          Test exited with code {test.exitCode}.
        </p>
      )}
      {output &&
        (foldOutput ? (
          <details className="github-review-identities">
            <summary>Test output for attempt {test.attempt}</summary>
            {output}
          </details>
        ) : (
          output
        ))}
      {test.truncated && (
        <p className="github-review-detail">
          Showing partial output from this VM task.
        </p>
      )}
      {(fields.length > 0 || test.updatedAt) && (
        <details className="github-review-identities">
          <summary>Execution receipt</summary>
          <dl>
            {fields.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <code>{value}</code>
                </dd>
              </div>
            ))}
            {test.updatedAt && (
              <div>
                <dt>Updated</dt>
                <dd>
                  <Updated time={test.updatedAt} />
                </dd>
              </div>
            )}
          </dl>
        </details>
      )}
    </>
  );
}

const finishedTests = [
  'passed',
  'failed',
  'error',
  'canceled',
  'not_applicable',
];

function RecommendedQuickTest({
  recommendation,
  disabled,
  onRun,
}: {
  recommendation: TestRecommendation;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <section
      className="github-review-recommendation"
      aria-label="Recommended quick test"
    >
      <div className="github-review-row">
        <strong>{recommendation.testName}</strong>
        <Button primary disabled={disabled} onClick={onRun}>
          Run recommended test
        </Button>
      </div>
      <p>{recommendation.reason}</p>
      <div className="github-review-meta">
        <span>
          Run on PR head <Commit sha={recommendation.headSha} />
        </span>
        <span>
          Base <Commit sha={recommendation.baseSha} />
        </span>
      </div>
      <TestCommand
        command={recommendation.command}
        label="Recommended test command"
        collapsible
      />
    </section>
  );
}

export function QuickTestStage({
  job,
  stage,
  policy,
  disabled,
  onRun,
  onConfirmRecommendation,
}: {
  job: ReviewJob;
  stage: ReviewStageState;
  policy?: RepositoryPolicy;
  disabled: boolean;
  onRun: (job: ReviewJob, attempt: number, testId?: string) => void;
  onConfirmRecommendation: ConfirmTestRecommendation;
}) {
  const [selectedId, setSelectedId] = useState('');
  const { evidence } = job;
  const test = latestTest(job);
  const original = evidence?.policy;
  const originalCommand = original?.testProfiles?.length
    ? undefined
    : original?.testCommand;
  const attemptCommand =
    test?.command ?? (test?.selection ? undefined : originalCommand);
  const profiles = policy?.testProfiles ?? [];
  const selected = profiles.find((item) => item.id === selectedId);
  const single = profiles.length ? undefined : policy?.testCommand;
  const canRun =
    !!evidence &&
    job.status !== 'stale' &&
    (!test || finishedTests.includes(test.status)) &&
    !!(profiles.length || single?.length);
  const commandChanged =
    !!test &&
    !!single?.length &&
    JSON.stringify(single) !== JSON.stringify(attemptCommand);
  const offer = job.quickTestRecommendation;
  const currentOffer =
    job.status !== 'stale' &&
    offer?.headSha === job.headSha &&
    offer.baseSha === job.baseSha &&
    offer.latestAttempt === (test?.attempt ?? 0)
      ? offer
      : undefined;
  const reusable =
    currentOffer?.status === 'reuse'
      ? evidence?.tests.find(
          (receipt) =>
            receipt.attempt === currentOffer.reusableAttempt &&
            receipt.checkoutSha === job.headSha &&
            (receipt.status === 'passed' || receipt.status === 'failed') &&
            (!currentOffer.reusableStatus ||
              currentOffer.reusableStatus === receipt.status),
        )
      : undefined;
  const proposal =
    currentOffer?.status === 'run' ? (
      <RecommendedQuickTest
        recommendation={currentOffer}
        disabled={disabled || !canRun}
        onRun={() => onConfirmRecommendation(job, currentOffer)}
      />
    ) : null;
  const options = canRun && (
    <div className="github-review-next-test">
      {profiles.length > 0 && (
        <Select
          label="Next test for this PR"
          value={selected?.id ?? ''}
          disabled={disabled}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          <option value="">Automatic selection</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </Select>
      )}
      {selected && (
        <div className="github-review-detail">
          Required entry file · <code>{selected.entryPath}</code>
        </div>
      )}
      {commandChanged && (
        <p className="github-review-detail">
          Saved command for the next attempt
        </p>
      )}
      <TestCommand
        command={selected?.command ?? (commandChanged ? single : undefined)}
        label="Saved command for the next attempt"
        collapsible={!!selected}
      />
      <Button
        disabled={disabled}
        onClick={() => onRun(job, test?.attempt ?? 0, selected?.id)}
      >
        {selected
          ? 'Run selected test'
          : profiles.length
            ? 'Run automatic selection'
            : commandChanged
              ? 'Run updated test'
              : test
                ? 'Retry test'
                : 'Run test'}
      </Button>
    </div>
  );
  return (
    <Stage
      title="Local quick test"
      stage={stage}
      hint={
        test && (
          <>
            {test.testName}
            {test.testName && test.checkoutSha && ' · '}
            {test.checkoutSha && (
              <>
                Checkout <Commit sha={test.checkoutSha} />
              </>
            )}
            {reusable && (
              <>
                {(test.testName || test.checkoutSha) && ' · '}
                {reusable.attempt === test.attempt
                  ? 'Receipt available'
                  : `Receipt available from attempt ${reusable.attempt}`}
              </>
            )}
          </>
        )
      }
    >
      {proposal}
      {test && (
        <div className="github-review-attempt-heading">
          <strong>
            Attempt {test.attempt}
            {stage.state !== test.status &&
              ` · Recorded ${statusText(test.status).toLowerCase()}`}
          </strong>
        </div>
      )}
      {test && (
        <TestReceipt
          test={test}
          headSha={job.headSha}
          baseSha={job.baseSha}
          foldOutput={
            test.status === 'passed' && stage.disposition === 'attention'
          }
        />
      )}
      <TestCommand
        command={attemptCommand}
        label="Test command"
        collapsible={!!test?.selection}
      />
      {options && (proposal || reusable) ? (
        <details className="github-review-identities">
          <summary>Other test options</summary>
          {options}
        </details>
      ) : (
        options
      )}
      {(evidence?.tests ?? [])
        .slice(0, -1)
        .reverse()
        .map((previous) => (
          <details className="github-review-previous" key={previous.attempt}>
            <summary>
              Attempt {previous.attempt} · {statusText(previous.status)}
              {previous.testName && ` · ${previous.testName}`}
              {previous.attempt === reusable?.attempt && ' · Reusable receipt'}
              {previous.selectionBaseSha &&
                previous.selectionBaseSha !== job.baseSha &&
                ' · Earlier comparison'}
            </summary>
            <TestCommand
              command={
                previous.command ??
                (previous.selection ? undefined : originalCommand)
              }
              label={`Command for attempt ${previous.attempt}`}
              collapsible={!!previous.selection}
            />
            <TestReceipt
              test={previous}
              headSha={job.headSha}
              baseSha={job.baseSha}
            />
          </details>
        ))}
    </Stage>
  );
}
