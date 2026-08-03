import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createSitegeistApp } from "../src/server/app.js";
import { InvestigationService } from "../src/server/investigation.js";
import { DEFAULT_REWARD_LAMPORTS } from "../src/server/solana-settlement.js";

describe("full fixture investigation", () => {
  let server: Server;
  let fixtureUrl: string;
  let artifactDir: string;
  let investigations: ReturnType<
    typeof createSitegeistApp
  >["investigations"];

  beforeAll(async () => {
    artifactDir = await mkdtemp(join(tmpdir(), "sitegeist-investigation-"));
    const sitegeist = createSitegeistApp({
      artifactDir,
      development: true,
    });
    investigations = sitegeist.investigations;
    sitegeist.app.get("/unsafe-redirect", (_request, response) => {
      response.redirect(302, "http://169.254.169.254/latest/meta-data/");
    });
    server = sitegeist.app.listen(0, "127.0.0.1");
    await once(server, "listening");

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("테스트 서버 주소를 확인하지 못했습니다.");
    }
    fixtureUrl = `http://127.0.0.1:${address.port}/fixture`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error) {
            rejectClose(error);
          } else {
            resolveClose();
          }
        });
      });
    }
    if (artifactDir) {
      await rm(artifactDir, { recursive: true, force: true });
    }
  });

  it("실제 브라우저 관측으로 반례를 찾고 정확한 trigger까지 최소화한다", async () => {
    const started = await investigations.start(fixtureUrl);
    const result = await investigations.waitForCompletion(started.id);

    expect(result.status).toBe("completed");
    expect(result.error).toBeUndefined();
    expect(result.limitReached).toBe(false);
    expect(result.experiments).toHaveLength(12);
    expect(result.experiments.length).toBeLessThan(result.totalCombinations);
    expect(result.behaviors).toHaveLength(2);
    expect(result.planner?.provider).toBe("deterministic");
    expect(result.settlement).toEqual({
      status: "disabled",
      cluster: "devnet",
      lamports: DEFAULT_REWARD_LAMPORTS,
    });
    expect(result.behaviorDiff?.changes.map(({ field }) => field)).toEqual([
      "finalUrl",
      "visibleText",
      "redirects",
      "requestedDomains",
    ]);
    expect(
      result.behaviorDiff?.changes.find(
        ({ field }) => field === "requestedDomains",
      ),
    ).toEqual({
      kind: "set",
      field: "requestedDomains",
      added: ["ads.localhost"],
      removed: [],
    });
    expect(result.minimalTrigger).toEqual([
      { key: "region", value: "KR" },
      { key: "device", value: "mobile" },
      { key: "referrer", value: "google" },
    ]);

    const baseline = result.experiments.find(
      ({ id }) => id === result.baselineExperimentId,
    );
    const counterexample = result.experiments.find(
      ({ id }) => id === result.counterexampleExperimentId,
    );
    expect(baseline?.status).toBe("completed");
    expect(counterexample?.status).toBe("completed");
    expect(counterexample?.environment).toMatchObject({
      region: "KR",
      device: "mobile",
      referrer: "google",
      adblock: true,
      locale: "ko-KR",
    });
    expect(counterexample?.observation?.finalUrl).toMatch(
      /\/fixture\/revealed$/u,
    );
    expect(counterexample?.observation?.requestedDomains).toContain(
      "ads.localhost",
    );

    const minimizedAdblock = result.experiments.find(
      ({ phase, environment }) =>
        phase === "minimize" && environment.adblock === false,
    );
    const minimizedLocale = result.experiments.find(
      ({ phase, environment }) =>
        phase === "minimize" && environment.locale === "en-US",
    );
    expect(minimizedAdblock?.fingerprint).toBe(counterexample?.fingerprint);
    expect(minimizedLocale?.fingerprint).toBe(counterexample?.fingerprint);
    expect(
      result.timeline.some(({ kind }) => kind === "counterexample-found"),
    ).toBe(true);
    expect(
      result.timeline.filter(({ kind }) => kind === "condition-kept"),
    ).toHaveLength(3);
    expect(
      result.timeline.filter(({ kind }) => kind === "condition-removed"),
    ).toHaveLength(2);

    const screenshots = [baseline, counterexample].map(
      (record) =>
        join(
          artifactDir,
          result.id,
          `${record?.id ?? "missing"}.png`,
        ),
    );
    for (const screenshot of screenshots) {
      expect((await stat(screenshot)).size).toBeGreaterThan(0);
    }
  });

  it("실패한 navigation도 running에 남기지 않고 독립적인 실패 실험으로 기록한다", async () => {
    const unsafeUrl = fixtureUrl.replace("/fixture", "/unsafe-redirect");
    const started = await investigations.start(unsafeUrl, 4.8);
    const result = await investigations.waitForCompletion(started.id);

    expect(result.maxExperiments).toBe(4);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("baseline 관측 실패");
    expect(result.experiments).toHaveLength(1);
    expect(result.experiments[0]).toMatchObject({
      phase: "baseline",
      status: "failed",
    });
    expect(result.experiments[0]?.error).toContain(
      "메타데이터 엔드포인트",
    );
    expect(
      result.timeline.some(({ kind }) => kind === "experiment-failed"),
    ).toBe(true);
    expect(
      result.timeline.some(({ kind }) => kind === "investigation-failed"),
    ).toBe(true);
  });

  it("실제 Gemini 결정이 없으면 활성화된 Solana 전송기도 호출하지 않는다", async () => {
    const settleReward = vi.fn(async () => ({
      status: "confirmed" as const,
      cluster: "devnet" as const,
      lamports: DEFAULT_REWARD_LAMPORTS,
      signature: "must-not-be-used",
    }));
    const gatedInvestigations = new InvestigationService({
      artifactDir,
      development: true,
      settlementEnabled: true,
      planInteractions: async (candidates) => ({
        candidates: [...candidates],
        metadata: {
          provider: "deterministic",
          model: "gemini-3.6-flash",
          usedFallback: true,
          fallbackReason: "error",
          rationale: "Vertex 호출 실패를 가정한 결정적 fallback",
          rankedCandidateIds: candidates.map(({ id }) => id),
          error: "synthetic Vertex failure",
        },
      }),
      settleReward,
    });

    const started = await gatedInvestigations.start(fixtureUrl);
    const result = await gatedInvestigations.waitForCompletion(started.id);

    expect(result.status).toBe("completed");
    expect(result.planner?.provider).toBe("deterministic");
    expect(settleReward).not.toHaveBeenCalled();
    expect(result.settlement).toMatchObject({
      status: "failed",
      error: expect.stringContaining("Gemini planner"),
    });
    expect(
      result.timeline.some(({ kind }) => kind === "settlement-failed"),
    ).toBe(true);
    expect(
      result.timeline.some(({ kind }) => kind === "settlement-submitting"),
    ).toBe(false);
  });
});
