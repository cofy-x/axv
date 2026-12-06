export type ReviewProvider = 'github' | 'codex';

export interface TestProfile {
  id: string;
  name: string;
  entryPath: string;
  appliesTo?: string[];
  command: string[];
}

export interface ComparisonRuntime {
  id: string;
  name: string;
  command: string[];
}

export interface ComparisonScenario {
  id: string;
  name: string;
  path: string;
  title: string;
  side: 'base' | 'head';
  sourceComparisonId: string;
}

export interface ComparisonLeg {
  targetSha: string;
  checkoutSha?: string;
  status: string;
  assertionExitCode?: number;
  exitCode?: number;
  log?: string;
  truncated?: boolean;
  error?: string;
  taskId?: string;
  attemptId?: string;
  vmId?: string;
  projectId?: string;
  binding?: { hostId?: string; machineId?: string; bootId?: string };
}

export interface CandidateComparison {
  id: string;
  candidateId: string;
  scenarioId?: string;
  repository: string;
  number: number;
  baseSha: string;
  headSha: string;
  mergeBaseSha: string;
  runtime: ComparisonRuntime;
  assertion?: string;
  status: string;
  outcome?:
    | 'head_only_failed'
    | 'baseline_only_failed'
    | 'both_passed'
    | 'both_failed'
    | 'inconclusive';
  baseline: ComparisonLeg;
  head: ComparisonLeg;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RepositoryPolicy {
  autoCandidateValidation?: boolean;
  comparisonScenarios?: ComparisonScenario[];
  comparisonRuntimes?: ComparisonRuntime[];
  testProfiles?: TestProfile[];
  rules: string;
  testCommand: string[];
}

export interface ReviewVMTarget {
  name: string;
  hostId: string;
  machineId: string;
  projectId: string;
}

export interface ReviewConfig {
  watchOnly?: boolean;
  repositoryPolicies?: Record<string, RepositoryPolicy>;
  repositoryVmTargets?: Record<string, ReviewVMTarget>;
  repositories: string[];
  publishRepositories: string[];
  intervalMinutes: number;
  dailyLimit: number;
  enabled: boolean;
  revision: number;
}

export interface ReviewConnection {
  available: boolean;
  connected: boolean;
  account?: string;
  attempt?: {
    status: 'pending' | 'complete' | 'failed';
    url?: string;
    code?: string;
    error?: string;
  };
  error?: string;
}

export interface ReviewChecks {
  status: string;
  runs?: {
    name: string;
    status: string;
    conclusion?: string;
    url?: string;
    executionSha?: string;
    executionRef?: string;
    scope?: string;
    provenanceUrl?: string;
  }[];
  updatedAt?: string;
  refreshErrorAt?: string;
  error?: string;
}

export interface ReviewTest {
  testId?: string;
  testName?: string;
  entryPath?: string;
  selection?: 'automatic' | 'manual';
  selectionReason?: string;
  selectionBaseSha?: string;
  command?: string[];
  attempt: number;
  status: string;
  reusedFrom?: { baseSha: string; attempt: number };
  taskId?: string;
  attemptId?: string;
  checkoutSha?: string;
  log?: string;
  truncated?: boolean;
  exitCode?: number;
  error?: string;
  updatedAt?: string;
  vmId?: string;
  projectId?: string;
}

export interface TestRecommendation {
  id: string;
  status: 'run' | 'reuse';
  reason: string;
  baseSha: string;
  headSha: string;
  testId?: string;
  testName: string;
  entryPath?: string;
  command?: string[];
  latestAttempt: number;
  reusableAttempt?: number;
  reusableStatus?: 'passed' | 'failed';
}

export type FindingStatus =
  'pending' | 'confirmed' | 'false_positive' | 'resolved';

export interface Finding {
  path: string;
  line: number;
  side?: 'base' | 'head';
  severity: string;
  title: string;
  body: string;
}

export interface EvidenceItem {
  id: string;
  kind: 'check' | 'test';
  label: string;
  status: string;
  sha?: string;
  detail?: string;
  url?: string;
}

export interface CandidateCommentDraft {
  body: string;
  revision: number;
  updatedAt: string;
  reviewedAt?: string;
  baseSha: string;
  headSha: string;
  anchorSha: string;
  path: string;
  line: number;
  side: 'base' | 'head';
  stale: boolean;
}

export interface CandidateAutoValidation {
  state: 'needs_review' | 'queued' | 'running' | 'verified' | 'stale';
  reason: string;
  scenarioId?: string;
  scenarioName?: string;
  comparisonId?: string;
  reused?: boolean;
  suggestion?: { status: 'confirmed' };
}

export interface CandidateOccurrence {
  autoValidation?: CandidateAutoValidation;
  commentDraft?: CandidateCommentDraft;
  comparisons?: CandidateComparison[];
  id: string;
  headSha: string;
  baseSha: string;
  title: string;
  path: string;
  status: FindingStatus;
  note: string;
  revision: number;
  evidence?: EvidenceItem[];
}

export interface Candidate {
  autoValidation?: CandidateAutoValidation;
  commentDraft?: CandidateCommentDraft;
  comparisons?: CandidateComparison[];
  id: string;
  trackId: string;
  index: number;
  status: FindingStatus;
  note: string;
  revision: number;
  evidence?: EvidenceItem[];
  history?: CandidateOccurrence[];
}

export interface Followup extends Candidate, Finding {
  originId: string;
  originHeadSha: string;
  originBaseSha: string;
}

export interface CandidateDecision {
  account: string;
  repository: string;
  number: number;
  baseSha: string;
  headSha: string;
  candidateId: string;
  revision: number;
  status: FindingStatus;
  note: string;
  evidenceIds: string[];
  previousCandidateId: string;
}

export interface ReviewJob {
  inboxGroup?: 'action' | 'active' | 'recent' | 'earlier';
  queueReason?: string;
  quickTestRecommendation?: TestRecommendation;
  evidence?: {
    review?: {
      authorContext?: {
        title: string;
        description: string;
        descriptionTruncated?: boolean;
        titleTruncated?: boolean;
      };
      status: string;
      messages?: { at: string; text: string }[];
      startedAt?: string;
      updatedAt?: string;
      error?: string;
    };
    policy: RepositoryPolicy;
    checks: ReviewChecks;
    tests: ReviewTest[];
  };
  repository: string;
  number: number;
  title?: string;
  baseSha: string;
  headSha: string;
  source: 'repository' | 'requested';
  status: string;
  findings?: Finding[];
  followups?: Followup[];
  candidates?: Candidate[];
  evidenceOptions?: EvidenceItem[];
  previousCandidates?: CandidateOccurrence[];
  mergeBaseSha?: string;
  observedBaseSha?: string;
  commentUrl?: string;
  error?: string;
  updatedAt: string;
}

export type ReviewInboxView = 'action' | 'active' | 'history';

export interface ReviewInboxPage {
  account: string;
  jobs: ReviewJob[];
  nextCursor?: string;
}

export type ReviewTarget = Pick<
  ReviewJob,
  'repository' | 'number' | 'headSha' | 'baseSha'
>;

export interface RepositoryReviewEnvironment {
  name: string;
  configured: boolean;
  source?: 'env' | 'settings' | 'default';
  hostId?: string;
  machineId?: string;
  projectId?: string;
}

export interface ReviewVMReadiness {
  status: string;
  message: string;
}

export interface ReviewSnapshot {
  canConfigure?: boolean;
  config: ReviewConfig;
  comparisonReady?: boolean;
  repositoryEnvironments?: Record<string, RepositoryReviewEnvironment>;
  github: ReviewConnection;
  codex: ReviewConnection;
  jobs: ReviewJob[];
  hasJobs?: boolean;
  reviewAccount?: string;
  budget: { used: number; resetsAt: string };
  discovery?: {
    scanning: boolean;
    nextScanAt?: string;
    lastSuccessAt?: string;
    error?: string;
  };
  lastPollAt?: string;
  error?: string;
}

export type ReviewPR = Pick<ReviewJob, 'repository' | 'number'>;

export interface ReviewPRRequest extends ReviewPR {
  revision: number;
}

export interface ReviewSelectionResult extends ReviewSnapshot {
  selectedReview: ReviewTarget & Pick<ReviewJob, 'status'>;
}

export type ReviewRetry = ReviewPRRequest &
  Pick<ReviewJob, 'baseSha' | 'headSha'>;

export interface ComparisonScenarioApproval extends ReviewRetry {
  account: string;
  candidateId: string;
  comparisonId: string;
  name: string;
  enable: boolean;
}
