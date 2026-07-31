import { createHash } from "node:crypto";

import type {
  BehaviorDiff,
  BehaviorDiffChange,
  Observation,
} from "../shared/types.js";

export type BehaviorSignature = {
  finalUrl: string;
  statusCode: number | null;
  visibleText: string;
  redirects: string[];
  requestedDomains: string[];
};

const VOLATILE_TEXT_PATTERNS = [
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/giu,
  /\b\d{2}:\d{2}:\d{2}\b/gu,
] as const;

export function normalizeVisibleText(value: string): string {
  let normalized = value
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

  for (const pattern of VOLATILE_TEXT_PATTERNS) {
    normalized = normalized.replace(pattern, "<time>");
  }

  return normalized;
}

function normalizeUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return value.trim();
  }
}

export function behaviorSignature(
  observation: Observation,
): BehaviorSignature {
  return {
    finalUrl: normalizeUrl(observation.finalUrl),
    statusCode: observation.statusCode,
    visibleText: normalizeVisibleText(observation.visibleText),
    redirects: observation.redirects.map(normalizeUrl),
    requestedDomains: [
      ...new Set(
        observation.requestedDomains.map((domain) => domain.toLowerCase()),
      ),
    ].sort(),
  };
}

export function behaviorFingerprint(observation: Observation): string {
  return createHash("sha256")
    .update(JSON.stringify(behaviorSignature(observation)))
    .digest("hex");
}

function equalSequence(
  baseline: readonly string[],
  counterexample: readonly string[],
): boolean {
  return (
    baseline.length === counterexample.length &&
    baseline.every((value, index) => value === counterexample[index])
  );
}

export function explainBehaviorDiff(
  baseline: Observation,
  counterexample: Observation,
): BehaviorDiff {
  const baselineSignature = behaviorSignature(baseline);
  const counterexampleSignature = behaviorSignature(counterexample);
  const changes: BehaviorDiffChange[] = [];

  if (baselineSignature.finalUrl !== counterexampleSignature.finalUrl) {
    changes.push({
      kind: "value",
      field: "finalUrl",
      baseline: baselineSignature.finalUrl,
      counterexample: counterexampleSignature.finalUrl,
    });
  }

  if (baselineSignature.statusCode !== counterexampleSignature.statusCode) {
    changes.push({
      kind: "value",
      field: "statusCode",
      baseline: baselineSignature.statusCode,
      counterexample: counterexampleSignature.statusCode,
    });
  }

  if (baselineSignature.visibleText !== counterexampleSignature.visibleText) {
    changes.push({
      kind: "value",
      field: "visibleText",
      baseline: baselineSignature.visibleText,
      counterexample: counterexampleSignature.visibleText,
    });
  }

  if (
    !equalSequence(
      baselineSignature.redirects,
      counterexampleSignature.redirects,
    )
  ) {
    changes.push({
      kind: "sequence",
      field: "redirects",
      baseline: [...baselineSignature.redirects],
      counterexample: [...counterexampleSignature.redirects],
    });
  }

  const baselineDomains = new Set(baselineSignature.requestedDomains);
  const counterexampleDomains = new Set(
    counterexampleSignature.requestedDomains,
  );
  const added = counterexampleSignature.requestedDomains.filter(
    (domain) => !baselineDomains.has(domain),
  );
  const removed = baselineSignature.requestedDomains.filter(
    (domain) => !counterexampleDomains.has(domain),
  );
  if (added.length > 0 || removed.length > 0) {
    changes.push({
      kind: "set",
      field: "requestedDomains",
      added,
      removed,
    });
  }

  return { changes };
}

export function isDifferentBehavior(
  baseline: Observation,
  candidate: Observation,
): boolean {
  return behaviorFingerprint(baseline) !== behaviorFingerprint(candidate);
}
