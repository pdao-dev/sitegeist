import { randomUUID } from "node:crypto";
import { join } from "node:path";

import {
  BASELINE_ENVIRONMENT,
  type BehaviorRecord,
  type BrowserEnvironment,
  type ExperimentPhase,
  type ExperimentRecord,
  type Investigation,
  type Observation,
  type PlannerDecision,
  type RuntimeInfo,
  type SettlementReceipt,
  type TimelineEventKind,
} from "../shared/types.js";
import {
  behaviorFingerprint,
  explainBehaviorDiff,
} from "./behavior.js";
import { minimizeTrigger, type MinimizationDecision } from "./minimize.js";
import { BrowserObserver } from "./observer.js";
import {
  findCounterexample,
  type SearchCandidate,
  type TrialResult,
} from "./search.js";
import type {
  CandidatePlan,
  PlannerCandidate,
} from "./gemini-planner.js";
import {
  DEFAULT_REWARD_LAMPORTS,
  type SolanaSettlementEvidence,
  type SolanaSettlementReceipt,
} from "./solana-settlement.js";
import { assertSafeUrl } from "./url-safety.js";

type InvestigationServiceOptions = {
  artifactDir: string;
  development: boolean;
  defaultMaxExperiments?: number;
  runtime?: RuntimeInfo;
  planInteractions?: (
    candidates: readonly PlannerCandidate[],
  ) => Promise<CandidatePlan>;
  settlementEnabled?: boolean;
  settleReward?: (
    evidence: SolanaSettlementEvidence,
  ) => Promise<SolanaSettlementReceipt>;
};

function isoNow(): string {
  return new Date().toISOString();
}

function environmentLabel(environment: BrowserEnvironment): string {
  return [
    environment.region,
    environment.device,
    environment.referrer,
    environment.adblock ? "adblock:on" : "adblock:off",
    environment.locale,
  ].join(" · ");
}

export class InvestigationService {
  private readonly investigations = new Map<string, Investigation>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly options: InvestigationServiceOptions) {}

  list(): Investigation[] {
    return [...this.investigations.values()];
  }

  get(id: string): Investigation | undefined {
    return this.investigations.get(id);
  }

  async start(targetUrl: string, maxExperiments?: number): Promise<Investigation> {
    await assertSafeUrl(targetUrl, {
      development: this.options.development,
    });
    const requestedLimit =
      maxExperiments ?? this.options.defaultMaxExperiments ?? 20;
    const normalizedLimit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(64, Math.floor(requestedLimit)))
      : 20;

    const investigation: Investigation = {
      id: randomUUID(),
      targetUrl,
      status: "queued",
      createdAt: isoNow(),
      maxExperiments: normalizedLimit,
      totalCombinations: 32,
      experiments: [],
      timeline: [],
      behaviors: [],
      runtime: this.options.runtime ?? { provider: "local" },
      limitReached: false,
    };
    this.investigations.set(investigation.id, investigation);

    const run = this.run(investigation).finally(() => {
      this.running.delete(investigation.id);
    });
    this.running.set(investigation.id, run);
    return investigation;
  }

  async waitForCompletion(id: string): Promise<Investigation> {
    await this.running.get(id);
    const investigation = this.investigations.get(id);
    if (!investigation) {
      throw new Error("조사를 찾을 수 없습니다.");
    }
    return investigation;
  }

  private addEvent(
    investigation: Investigation,
    kind: TimelineEventKind,
    message: string,
    experimentId?: string,
  ): void {
    investigation.timeline.push({
      id: randomUUID(),
      at: isoNow(),
      kind,
      message,
      ...(experimentId ? { experimentId } : {}),
    });
  }

  private registerBehavior(
    investigation: Investigation,
    record: ExperimentRecord,
  ): void {
    if (!record.observation || !record.fingerprint) {
      return;
    }

    const existing = investigation.behaviors.find(
      (behavior) => behavior.fingerprint === record.fingerprint,
    );
    if (existing) {
      existing.experimentIds.push(record.id);
      return;
    }

    const observation = record.observation;
    const behavior: BehaviorRecord = {
      fingerprint: record.fingerprint,
      firstExperimentId: record.id,
      experimentIds: [record.id],
      finalUrl: observation.finalUrl,
      statusCode: observation.statusCode,
      title: observation.title,
      requestedDomains: observation.requestedDomains,
    };
    investigation.behaviors.push(behavior);
  }

  private recordMinimizationDecision(
    investigation: Investigation,
    decision: MinimizationDecision,
  ): void {
    this.addEvent(
      investigation,
      decision.removed ? "condition-removed" : "condition-kept",
      decision.reason,
      decision.experimentId,
    );
  }

  private async planInteractionCandidates(
    investigation: Investigation,
    candidates: readonly SearchCandidate[],
  ): Promise<readonly SearchCandidate[]> {
    if (!this.options.planInteractions) {
      const metadata: PlannerDecision = {
        provider: "deterministic",
        rationale: "Gemini planner가 비활성화되어 결정적 후보 순서를 사용합니다.",
        orderedCandidateIds: candidates.map(({ id }) => id),
      };
      investigation.planner = metadata;
      this.addEvent(
        investigation,
        "planner-selected",
        metadata.rationale,
      );
      return candidates;
    }

    const plan = await this.options.planInteractions(candidates);
    const metadata: PlannerDecision = {
      provider: plan.metadata.provider,
      ...(plan.metadata.provider === "gemini"
        ? { model: plan.metadata.model }
        : {}),
      rationale: plan.metadata.rationale,
      orderedCandidateIds: plan.metadata.rankedCandidateIds,
      ...(plan.metadata.error ? { error: plan.metadata.error } : {}),
    };
    investigation.planner = metadata;
    this.addEvent(
      investigation,
      "planner-selected",
      metadata.provider === "gemini"
        ? `Vertex AI ${metadata.model ?? "Gemini"}가 조합 후보 ${plan.candidates.length}개의 순서를 결정 · ${metadata.rationale}`
        : `${metadata.rationale}${metadata.error ? ` · ${metadata.error}` : ""}`,
    );

    return plan.candidates.map((candidate, index) => ({
      ...candidate,
      changedKeys:
        candidates.find(({ id }) => id === candidate.id)?.changedKeys ?? [],
      reason: `${candidate.reason} · ${
        metadata.provider === "gemini" ? "Gemini" : "결정적"
      } 우선순위 ${index + 1}`,
    }));
  }

  private async settle(
    investigation: Investigation,
    evidence: SolanaSettlementEvidence,
  ): Promise<void> {
    if (!this.options.settlementEnabled) {
      investigation.settlement = {
        status: "disabled",
        cluster: "devnet",
        lamports: DEFAULT_REWARD_LAMPORTS,
      };
      return;
    }

    if (investigation.planner?.provider !== "gemini") {
      const error =
        "실제 Gemini planner 결정이 확인되지 않아 Solana 보상을 전송하지 않습니다.";
      investigation.settlement = {
        status: "failed",
        cluster: "devnet",
        lamports: DEFAULT_REWARD_LAMPORTS,
        error,
      };
      this.addEvent(
        investigation,
        "settlement-failed",
        error,
      );
      return;
    }

    if (!this.options.settleReward) {
      const error = "Solana 보상 전송기가 구성되지 않았습니다.";
      investigation.settlement = {
        status: "failed",
        cluster: "devnet",
        lamports: DEFAULT_REWARD_LAMPORTS,
        error,
      };
      this.addEvent(investigation, "settlement-failed", error);
      return;
    }

    investigation.settlement = {
      status: "submitting",
      cluster: "devnet",
      lamports: DEFAULT_REWARD_LAMPORTS,
      ...(process.env.SOLANA_REWARD_RECIPIENT
        ? { recipient: process.env.SOLANA_REWARD_RECIPIENT }
        : {}),
    };
    this.addEvent(
      investigation,
      "settlement-submitting",
      "최소 trigger 증거를 memo에 담아 Solana Devnet 보상을 전송",
    );

    const receipt = await this.options.settleReward(evidence);
    investigation.settlement = receipt as SettlementReceipt;
    if (receipt.status === "confirmed") {
      this.addEvent(
        investigation,
        "settlement-confirmed",
        `Solana Devnet 보상 ${receipt.lamports.toLocaleString("en-US")} lamports 확정 · ${receipt.signature ?? "signature 없음"}`,
      );
    } else if (receipt.status === "failed") {
      this.addEvent(
        investigation,
        "settlement-failed",
        `Solana Devnet 보상 전송 실패 · ${receipt.error ?? "알 수 없는 오류"}`,
      );
    }
  }

  private async run(investigation: Investigation): Promise<void> {
    investigation.status = "running";
    this.addEvent(
      investigation,
      "investigation-started",
      `최대 ${investigation.maxExperiments}회 예산으로 조사를 시작`,
    );

    let observer: BrowserObserver | undefined;
    try {
      const activeObserver = await BrowserObserver.launch({
        development: this.options.development,
      });
      observer = activeObserver;

      const execute = async (
        phase: ExperimentPhase,
        environment: BrowserEnvironment,
        reason: string,
      ): Promise<TrialResult> => {
        if (investigation.experiments.length >= investigation.maxExperiments) {
          throw new Error("최대 실험 횟수에 도달했습니다.");
        }

        const sequence = investigation.experiments.length + 1;
        const id = `exp-${String(sequence).padStart(2, "0")}`;
        const screenshotPublicPath = `/artifacts/${investigation.id}/${id}.png`;
        const record: ExperimentRecord = {
          id,
          sequence,
          phase,
          reason,
          environment,
          status: "running",
          startedAt: isoNow(),
        };
        investigation.experiments.push(record);
        this.addEvent(
          investigation,
          "experiment-selected",
          reason,
          record.id,
        );
        this.addEvent(
          investigation,
          "experiment-started",
          `실험 ${sequence} 시작 · ${environmentLabel(environment)}`,
          record.id,
        );

        let observation: Observation;
        try {
          observation = await activeObserver.observe({
            url: investigation.targetUrl,
            environment,
            screenshotFile: join(
              this.options.artifactDir,
              investigation.id,
              `${id}.png`,
            ),
            screenshotPublicPath,
          });
        } catch (error) {
          observation = {
            environment,
            finalUrl: investigation.targetUrl,
            statusCode: null,
            title: "",
            visibleText: "",
            redirects: [],
            requestedDomains: [],
            blockedRequestCount: 0,
            screenshotPath: screenshotPublicPath,
            durationMs: Math.max(
              0,
              Date.now() - new Date(record.startedAt).getTime(),
            ),
            error:
              error instanceof Error
                ? error.message
                : "브라우저 관측 실행에 실패했습니다.",
          };
        }
        record.observation = observation;
        record.completedAt = isoNow();

        if (observation.error) {
          record.status = "failed";
          record.error = observation.error;
          this.addEvent(
            investigation,
            "experiment-failed",
            `실험 ${sequence} 실패: ${observation.error}`,
            record.id,
          );
        } else {
          record.status = "completed";
          record.fingerprint = behaviorFingerprint(observation);
          this.registerBehavior(investigation, record);
          this.addEvent(
            investigation,
            "experiment-completed",
            `실험 ${sequence} 완료 · behavior ${record.fingerprint.slice(0, 8)}`,
            record.id,
          );
        }

        return {
          experimentId: record.id,
          observation,
          fingerprint: record.fingerprint ?? "",
        };
      };

      const baseline = await execute(
        "baseline",
        BASELINE_ENVIRONMENT,
        "비교 기준을 만들기 위한 baseline 관측",
      );
      investigation.baselineExperimentId = baseline.experimentId;
      if (baseline.observation.error) {
        throw new Error(`baseline 관측 실패: ${baseline.observation.error}`);
      }

      const search = await findCounterexample({
        baseline: BASELINE_ENVIRONMENT,
        baselineFingerprint: baseline.fingerprint,
        maxExperiments: investigation.maxExperiments,
        experimentsAlreadyRun: investigation.experiments.length,
        run: (environment, reason) => execute("search", environment, reason),
        planInteractions: (candidates) =>
          this.planInteractionCandidates(investigation, candidates),
      });

      if (!search.counterexample) {
        investigation.limitReached = search.limitReached;
        if (search.limitReached) {
          this.addEvent(
            investigation,
            "limit-reached",
            `안전장치인 최대 ${investigation.maxExperiments}회에 도달`,
          );
        }
        investigation.status = "completed";
        investigation.completedAt = isoNow();
        this.addEvent(
          investigation,
          "investigation-completed",
          "실행한 후보에서는 baseline과 다른 behavior를 찾지 못함",
        );
        return;
      }

      investigation.counterexampleExperimentId =
        search.counterexample.experimentId;
      investigation.behaviorDiff = explainBehaviorDiff(
        baseline.observation,
        search.counterexample.observation,
      );
      this.addEvent(
        investigation,
        "counterexample-found",
        `반례 발견 · behavior ${search.counterexample.fingerprint.slice(0, 8)}`,
        search.counterexample.experimentId,
      );

      const minimization = await minimizeTrigger({
        baseline: BASELINE_ENVIRONMENT,
        counterexample: search.counterexample.observation.environment,
        baselineFingerprint: baseline.fingerprint,
        maxExperiments: investigation.maxExperiments,
        experimentsAlreadyRun: investigation.experiments.length,
        run: (environment, reason) => execute("minimize", environment, reason),
        onDecision: (decision) =>
          this.recordMinimizationDecision(investigation, decision),
      });

      if (minimization.complete) {
        investigation.minimalTrigger = minimization.trigger;
        await this.settle(investigation, {
          investigationId: investigation.id,
          counterexampleFingerprint: search.counterexample.fingerprint,
          minimalTrigger: minimization.trigger,
        });
      } else {
        investigation.limitReached = true;
        this.addEvent(
          investigation,
          "limit-reached",
          "최대 실험 횟수에 도달해 trigger 최소화를 완료하지 못함",
        );
      }

      investigation.status = "completed";
      investigation.completedAt = isoNow();
      this.addEvent(
        investigation,
        "investigation-completed",
        minimization.complete
          ? `최소 trigger 확정 · ${minimization.trigger.map(({ key, value }) => `${key}=${String(value)}`).join(", ")}`
          : "반례는 발견했지만 최소화가 완료되기 전에 실험 한도에 도달",
      );
    } catch (error) {
      investigation.status = "failed";
      investigation.completedAt = isoNow();
      investigation.error =
        error instanceof Error ? error.message : "알 수 없는 조사 오류";
      this.addEvent(
        investigation,
        "investigation-failed",
        investigation.error,
      );
    } finally {
      await observer?.close().catch(() => undefined);
    }
  }
}
