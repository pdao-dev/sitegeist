import { createHash } from "node:crypto";

import type { Observation } from "../shared/types.js";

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

export function isDifferentBehavior(
  baseline: Observation,
  candidate: Observation,
): boolean {
  return behaviorFingerprint(baseline) !== behaviorFingerprint(candidate);
}
