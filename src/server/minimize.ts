import {
  ENVIRONMENT_KEYS,
  type BrowserEnvironment,
  type TriggerCondition,
} from "../shared/types.js";
import type { TrialResult } from "./search.js";

export type MinimizationDecision = {
  key: keyof BrowserEnvironment;
  removed: boolean;
  experimentId?: string;
  reason: string;
};

export type MinimizationResult = {
  environment: BrowserEnvironment;
  trigger: TriggerCondition[];
  experimentsRun: number;
  complete: boolean;
};

export async function minimizeTrigger(options: {
  baseline: BrowserEnvironment;
  counterexample: BrowserEnvironment;
  baselineFingerprint: string;
  maxExperiments: number;
  experimentsAlreadyRun: number;
  run: (
    environment: BrowserEnvironment,
    reason: string,
  ) => Promise<TrialResult>;
  onDecision?: (decision: MinimizationDecision) => void;
}): Promise<MinimizationResult> {
  let current = { ...options.counterexample };
  let experimentsRun = options.experimentsAlreadyRun;
  let complete = true;

  for (const key of ENVIRONMENT_KEYS) {
    if (current[key] === options.baseline[key]) {
      continue;
    }
    if (experimentsRun >= options.maxExperiments) {
      complete = false;
      break;
    }

    const trial = {
      ...current,
      [key]: options.baseline[key],
    };
    const reason = `조건 제거 시도: ${key}을(를) baseline 값 ${String(options.baseline[key])}(으)로 복원`;
    const result = await options.run(trial, reason);
    experimentsRun += 1;

    const differenceSurvives =
      !result.observation.error &&
      result.fingerprint !== options.baselineFingerprint;
    if (differenceSurvives) {
      current = trial;
      options.onDecision?.({
        key,
        removed: true,
        experimentId: result.experimentId,
        reason: `${key} 없이도 다른 behavior가 유지되어 trigger에서 제거`,
      });
    } else {
      options.onDecision?.({
        key,
        removed: false,
        experimentId: result.experimentId,
        reason: result.observation.error
          ? `${key} 제거 실험이 실패해 필요한 조건으로 보수적으로 유지`
          : `${key}을 제거하면 baseline behavior로 돌아가므로 필요한 조건으로 유지`,
      });
    }
  }

  const trigger = ENVIRONMENT_KEYS.flatMap((key) =>
    current[key] === options.baseline[key]
      ? []
      : [{ key, value: current[key] } satisfies TriggerCondition],
  );

  return { environment: current, trigger, experimentsRun, complete };
}
