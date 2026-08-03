export type BrowserEnvironment = {
  region: "KR" | "JP";
  device: "desktop" | "mobile";
  referrer: "direct" | "google";
  adblock: boolean;
  locale: "ko-KR" | "en-US";
};

export type Observation = {
  environment: BrowserEnvironment;
  finalUrl: string;
  statusCode: number | null;
  title: string;
  visibleText: string;
  redirects: string[];
  requestedDomains: string[];
  blockedRequestCount: number;
  screenshotPath: string;
  durationMs: number;
  error?: string;
};

export type BehaviorDiffChange =
  | {
      kind: "value";
      field: "finalUrl" | "visibleText";
      baseline: string;
      counterexample: string;
    }
  | {
      kind: "value";
      field: "statusCode";
      baseline: number | null;
      counterexample: number | null;
    }
  | {
      kind: "sequence";
      field: "redirects";
      baseline: string[];
      counterexample: string[];
    }
  | {
      kind: "set";
      field: "requestedDomains";
      added: string[];
      removed: string[];
    };

export type BehaviorDiff = {
  changes: BehaviorDiffChange[];
};

export type ExperimentPhase = "baseline" | "search" | "minimize";
export type ExperimentStatus = "running" | "completed" | "failed";
export type InvestigationStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed";

export type ExperimentRecord = {
  id: string;
  sequence: number;
  phase: ExperimentPhase;
  reason: string;
  environment: BrowserEnvironment;
  status: ExperimentStatus;
  startedAt: string;
  completedAt?: string;
  observation?: Observation;
  fingerprint?: string;
  error?: string;
};

export type TimelineEventKind =
  | "investigation-started"
  | "planner-selected"
  | "experiment-selected"
  | "experiment-started"
  | "experiment-completed"
  | "experiment-failed"
  | "counterexample-found"
  | "condition-kept"
  | "condition-removed"
  | "settlement-submitting"
  | "settlement-confirmed"
  | "settlement-failed"
  | "limit-reached"
  | "investigation-completed"
  | "investigation-failed";

export type TimelineEvent = {
  id: string;
  at: string;
  kind: TimelineEventKind;
  message: string;
  experimentId?: string;
};

export type BehaviorRecord = {
  fingerprint: string;
  firstExperimentId: string;
  experimentIds: string[];
  finalUrl: string;
  statusCode: number | null;
  title: string;
  requestedDomains: string[];
};

export type TriggerCondition = {
  key: keyof BrowserEnvironment;
  value: BrowserEnvironment[keyof BrowserEnvironment];
};

export type PlannerDecision = {
  provider: "gemini" | "deterministic";
  model?: string;
  rationale: string;
  orderedCandidateIds: string[];
  error?: string;
};

export type SettlementReceipt = {
  status: "disabled" | "submitting" | "confirmed" | "failed";
  cluster: "devnet";
  lamports: number;
  payer?: string;
  recipient?: string;
  memo?: string;
  signature?: string;
  explorerUrl?: string;
  error?: string;
};

export type RuntimeInfo =
  | { provider: "local" }
  | {
      provider: "cloud-run";
      service: string;
      revision?: string;
      region?: string;
    };

export type Investigation = {
  id: string;
  targetUrl: string;
  status: InvestigationStatus;
  createdAt: string;
  completedAt?: string;
  maxExperiments: number;
  totalCombinations: number;
  experiments: ExperimentRecord[];
  timeline: TimelineEvent[];
  behaviors: BehaviorRecord[];
  baselineExperimentId?: string;
  counterexampleExperimentId?: string;
  behaviorDiff?: BehaviorDiff;
  minimalTrigger?: TriggerCondition[];
  planner?: PlannerDecision;
  settlement?: SettlementReceipt;
  runtime: RuntimeInfo;
  limitReached: boolean;
  error?: string;
};

export const BASELINE_ENVIRONMENT: BrowserEnvironment = {
  region: "JP",
  device: "desktop",
  referrer: "direct",
  adblock: false,
  locale: "en-US",
};

export const ENVIRONMENT_KEYS = [
  "region",
  "device",
  "referrer",
  "adblock",
  "locale",
] as const satisfies readonly (keyof BrowserEnvironment)[];
