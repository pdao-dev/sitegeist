import {
  ENVIRONMENT_KEYS,
  type BrowserEnvironment,
  type Observation,
} from "../shared/types.js";

export type TrialResult = {
  experimentId: string;
  observation: Observation;
  fingerprint: string;
};

export type SearchCandidate = {
  id: string;
  environment: BrowserEnvironment;
  changedKeys: readonly (keyof BrowserEnvironment)[];
  reason: string;
};

export type SearchResult = {
  counterexample?: TrialResult;
  experimentsRun: number;
  limitReached: boolean;
};

function toggleEnvironment(
  environment: BrowserEnvironment,
  key: keyof BrowserEnvironment,
): BrowserEnvironment {
  switch (key) {
    case "region":
      return {
        ...environment,
        region: environment.region === "JP" ? "KR" : "JP",
      };
    case "device":
      return {
        ...environment,
        device: environment.device === "desktop" ? "mobile" : "desktop",
      };
    case "referrer":
      return {
        ...environment,
        referrer: environment.referrer === "direct" ? "google" : "direct",
      };
    case "adblock":
      return { ...environment, adblock: !environment.adblock };
    case "locale":
      return {
        ...environment,
        locale: environment.locale === "en-US" ? "ko-KR" : "en-US",
      };
  }
}

function applyToggles(
  baseline: BrowserEnvironment,
  keys: readonly (keyof BrowserEnvironment)[],
): BrowserEnvironment {
  return keys.reduce(toggleEnvironment, baseline);
}

function combinations<T>(values: readonly T[], size: number): T[][] {
  if (size === 0) {
    return [[]];
  }
  if (values.length < size) {
    return [];
  }

  const result: T[][] = [];
  values.forEach((value, index) => {
    const tail = values.slice(index + 1);
    for (const rest of combinations(tail, size - 1)) {
      result.push([value, ...rest]);
    }
  });
  return result;
}

function candidateReason(
  keys: readonly (keyof BrowserEnvironment)[],
): string {
  if (keys.length === 1) {
    return `단일 변수 효과 확인: ${keys[0]}만 baseline에서 변경`;
  }
  if (keys.length === ENVIRONMENT_KEYS.length) {
    return "단일 변수에서 차이가 없어 상호작용 탐색: 모든 변수를 반전한 고대비 조합";
  }
  return `상호작용 탐색: ${keys.join(" + ")} 조합을 baseline에서 변경`;
}

export function generateSearchCandidates(
  baseline: BrowserEnvironment,
): SearchCandidate[] {
  const keyGroups: (keyof BrowserEnvironment)[][] = [
    ...ENVIRONMENT_KEYS.map((key) => [key]),
    [...ENVIRONMENT_KEYS],
    ...combinations(ENVIRONMENT_KEYS, 2),
    ...combinations(ENVIRONMENT_KEYS, 3),
    ...combinations(ENVIRONMENT_KEYS, 4),
  ];
  const seen = new Set<string>();

  return keyGroups.flatMap((changedKeys) => {
    const environment = applyToggles(baseline, changedKeys);
    const signature = JSON.stringify(environment);
    if (seen.has(signature)) {
      return [];
    }
    seen.add(signature);
    return [
      {
        id: `flip-${changedKeys.join("-")}`,
        environment,
        changedKeys,
        reason: candidateReason(changedKeys),
      },
    ];
  });
}

export function generateBoundedInteractionCandidates(
  baseline: BrowserEnvironment,
): SearchCandidate[] {
  return generateSearchCandidates(baseline).filter(
    ({ changedKeys }) =>
      changedKeys.length === ENVIRONMENT_KEYS.length ||
      changedKeys.length === ENVIRONMENT_KEYS.length - 1,
  );
}

export async function findCounterexample(options: {
  baseline: BrowserEnvironment;
  baselineFingerprint: string;
  maxExperiments: number;
  experimentsAlreadyRun?: number;
  run: (
    environment: BrowserEnvironment,
    reason: string,
  ) => Promise<TrialResult>;
  planInteractions?: (
    candidates: readonly SearchCandidate[],
  ) => Promise<readonly SearchCandidate[]>;
}): Promise<SearchResult> {
  let experimentsRun = options.experimentsAlreadyRun ?? 0;
  const allCandidates = generateSearchCandidates(options.baseline);
  const singleVariableCandidates = allCandidates.filter(
    ({ changedKeys }) => changedKeys.length === 1,
  );

  for (const candidate of singleVariableCandidates) {
    if (experimentsRun >= options.maxExperiments) {
      return { experimentsRun, limitReached: true };
    }

    const result = await options.run(candidate.environment, candidate.reason);
    experimentsRun += 1;
    if (
      !result.observation.error &&
      result.fingerprint !== options.baselineFingerprint
    ) {
      return {
        counterexample: result,
        experimentsRun,
        limitReached: false,
      };
    }
  }

  if (experimentsRun >= options.maxExperiments) {
    return { experimentsRun, limitReached: true };
  }

  const interactionCandidates = options.planInteractions
    ? await options.planInteractions(
        generateBoundedInteractionCandidates(options.baseline),
      )
    : allCandidates.filter(({ changedKeys }) => changedKeys.length > 1);

  for (const candidate of interactionCandidates) {
    if (experimentsRun >= options.maxExperiments) {
      return { experimentsRun, limitReached: true };
    }

    const result = await options.run(candidate.environment, candidate.reason);
    experimentsRun += 1;
    if (
      !result.observation.error &&
      result.fingerprint !== options.baselineFingerprint
    ) {
      return {
        counterexample: result,
        experimentsRun,
        limitReached: false,
      };
    }
  }

  return { experimentsRun, limitReached: false };
}
