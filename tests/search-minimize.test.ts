import { describe, expect, it } from "vitest";

import {
  BASELINE_ENVIRONMENT,
  type BrowserEnvironment,
  type Observation,
} from "../src/shared/types.js";
import { behaviorFingerprint } from "../src/server/behavior.js";
import { minimizeTrigger } from "../src/server/minimize.js";
import {
  findCounterexample,
  generateSearchCandidates,
  type TrialResult,
} from "../src/server/search.js";

function syntheticObservation(
  environment: BrowserEnvironment,
): Observation {
  const hiddenBehavior =
    environment.region === "KR" &&
    environment.device === "mobile" &&
    environment.referrer === "google";
  return {
    environment,
    finalUrl: hiddenBehavior
      ? "http://fixture.test/revealed"
      : "http://fixture.test/",
    statusCode: 200,
    title: hiddenBehavior ? "Midnight Drop" : "Field Notes",
    visibleText: hiddenBehavior ? "Private release" : "Standard catalog",
    redirects: hiddenBehavior ? ["http://fixture.test/"] : [],
    requestedDomains: hiddenBehavior
      ? ["ads.fixture.test", "fixture.test"]
      : ["fixture.test"],
    blockedRequestCount: hiddenBehavior && environment.adblock ? 1 : 0,
    screenshotPath: "/synthetic.png",
    durationMs: 1,
  };
}

function syntheticTrial(
  environment: BrowserEnvironment,
  sequence: number,
): TrialResult {
  const result = syntheticObservation(environment);
  return {
    experimentId: `synthetic-${sequence}`,
    observation: result,
    fingerprint: behaviorFingerprint(result),
  };
}

describe("deterministic search and minimization", () => {
  it("단일 변수 뒤 조합을 확장해 counterexample을 발견한다", async () => {
    const baselineObservation = syntheticObservation(BASELINE_ENVIRONMENT);
    const trials: BrowserEnvironment[] = [];
    const result = await findCounterexample({
      baseline: BASELINE_ENVIRONMENT,
      baselineFingerprint: behaviorFingerprint(baselineObservation),
      maxExperiments: 20,
      experimentsAlreadyRun: 1,
      run: async (environment) => {
        trials.push(environment);
        return syntheticTrial(environment, trials.length);
      },
    });

    expect(result.counterexample).toBeDefined();
    expect(result.counterexample?.observation.environment).toEqual({
      region: "KR",
      device: "mobile",
      referrer: "google",
      adblock: true,
      locale: "ko-KR",
    });
    expect(result.experimentsRun).toBe(7);
    expect(trials).toHaveLength(6);
    expect(trials.length).toBeLessThan(31);
  });

  it("minimizer가 KR + mobile + google만 남긴다", async () => {
    const baselineFingerprint = behaviorFingerprint(
      syntheticObservation(BASELINE_ENVIRONMENT),
    );
    const counterexample: BrowserEnvironment = {
      region: "KR",
      device: "mobile",
      referrer: "google",
      adblock: true,
      locale: "ko-KR",
    };
    let sequence = 0;

    const result = await minimizeTrigger({
      baseline: BASELINE_ENVIRONMENT,
      counterexample,
      baselineFingerprint,
      maxExperiments: 20,
      experimentsAlreadyRun: 7,
      run: async (environment) =>
        syntheticTrial(environment, (sequence += 1)),
    });

    expect(result.complete).toBe(true);
    expect(result.trigger).toEqual([
      { key: "region", value: "KR" },
      { key: "device", value: "mobile" },
      { key: "referrer", value: "google" },
    ]);
    expect(result.environment.adblock).toBe(false);
    expect(result.environment.locale).toBe("en-US");
  });

  it("최대 실험 횟수를 넘지 않는다", async () => {
    let actualRuns = 0;
    const result = await findCounterexample({
      baseline: BASELINE_ENVIRONMENT,
      baselineFingerprint: "always-the-same",
      maxExperiments: 4,
      experimentsAlreadyRun: 1,
      run: async (environment) => {
        actualRuns += 1;
        const observation = syntheticObservation(environment);
        return {
          experimentId: `limited-${actualRuns}`,
          observation,
          fingerprint: "always-the-same",
        };
      },
    });

    expect(result.limitReached).toBe(true);
    expect(result.experimentsRun).toBe(4);
    expect(actualRuns).toBe(3);
  });

  it("전체 31개 후보를 만들되 단일 변수 5개를 먼저 배치한다", () => {
    const candidates = generateSearchCandidates(BASELINE_ENVIRONMENT);
    expect(candidates).toHaveLength(31);
    expect(candidates.slice(0, 5).every((item) => item.changedKeys.length === 1))
      .toBe(true);
    expect(candidates[5]?.changedKeys).toHaveLength(5);
  });
});
