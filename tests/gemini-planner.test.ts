import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_GEMINI_MODEL,
  planCandidateOrder,
  type GeminiClient,
  type PlannerCandidate,
} from "../src/server/gemini-planner.js";
import { BASELINE_ENVIRONMENT } from "../src/shared/types.js";

function candidates(): PlannerCandidate[] {
  return [
    {
      id: "interaction-all",
      environment: {
        region: "KR",
        device: "mobile",
        referrer: "google",
        adblock: true,
        locale: "ko-KR",
      },
      reason: "all variables changed",
    },
    {
      id: "interaction-core",
      environment: {
        ...BASELINE_ENVIRONMENT,
        region: "KR",
        device: "mobile",
        referrer: "google",
      },
      reason: "region, device, and referrer changed",
    },
    {
      id: "interaction-pair",
      environment: {
        ...BASELINE_ENVIRONMENT,
        region: "KR",
        device: "mobile",
      },
      reason: "region and device changed",
    },
  ];
}

function fakeClient(response: string): GeminiClient {
  return {
    models: {
      generateContent: vi.fn().mockResolvedValue({ text: response }),
    },
  };
}

describe("Gemini candidate planner", () => {
  it("Gemini 3.6 Flash를 낮은 thinking 비용으로 호출한다", async () => {
    const input = candidates();
    const client = fakeClient(
      JSON.stringify({
        rankedCandidateIds: ["interaction-all"],
        rationale: "Start with the broadest interaction probe.",
      }),
    );

    await planCandidateOrder({ candidates: input, enabled: true, client });

    const request = vi.mocked(client.models.generateContent).mock.calls[0]?.[0];
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-3.6-flash");
    expect(request?.model).toBe("gemini-3.6-flash");
    expect(request?.config.thinkingConfig.thinkingLevel).toBe("LOW");
    expect(request?.config).not.toHaveProperty("temperature");
  });

  it("비활성화 상태에서 외부 호출 없이 결정적 순서를 사용한다", async () => {
    const client = fakeClient("{}");
    const input = candidates();
    const result = await planCandidateOrder({
      candidates: input,
      enabled: false,
      client,
    });

    expect(client.models.generateContent).not.toHaveBeenCalled();
    expect(result.candidates).toEqual(input);
    expect(result.metadata).toMatchObject({
      provider: "deterministic",
      usedFallback: true,
      fallbackReason: "disabled",
      rankedCandidateIds: input.map(({ id }) => id),
    });
    expect(result.metadata.error).toBeUndefined();
  });

  it("Gemini가 반환한 ID만 재배치하고 누락된 후보는 원래 순서로 덧붙인다", async () => {
    const input = candidates();
    const client = fakeClient(
      JSON.stringify({
        rankedCandidateIds: ["interaction-core", "interaction-pair"],
        rationale: "The three-way interaction is the strongest probe.",
      }),
    );
    const result = await planCandidateOrder({
      candidates: input,
      enabled: true,
      model: "gemini-test-model",
      client,
    });

    expect(result.candidates.map(({ id }) => id)).toEqual([
      "interaction-core",
      "interaction-pair",
      "interaction-all",
    ]);
    expect(result.candidates[0]).toBe(input[1]);
    expect(result.metadata).toEqual({
      provider: "gemini",
      model: "gemini-test-model",
      usedFallback: false,
      rationale: "The three-way interaction is the strongest probe.",
      rankedCandidateIds: [
        "interaction-core",
        "interaction-pair",
        "interaction-all",
      ],
    });

    const generate = vi.mocked(client.models.generateContent);
    const request = generate.mock.calls[0]?.[0];
    expect(request?.config.responseMimeType).toBe("application/json");
    expect(request?.config.responseJsonSchema.properties.rankedCandidateIds.items.enum)
      .toEqual(input.map(({ id }) => id));
    expect(request?.contents).toContain("Never invent or change an environment");
    expect(request?.contents).toContain('"id":"interaction-core"');
  });

  it("발명한 ID나 중복 ID를 수용하지 않고 정확히 fallback을 표시한다", async () => {
    const input = candidates();
    const client = fakeClient(
      JSON.stringify({
        rankedCandidateIds: ["invented-by-model"],
        rationale: "Try this one.",
      }),
    );
    const result = await planCandidateOrder({
      candidates: input,
      enabled: true,
      client,
    });

    expect(result.candidates).toEqual(input);
    expect(result.metadata).toMatchObject({
      provider: "deterministic",
      usedFallback: true,
      fallbackReason: "error",
      rankedCandidateIds: input.map(({ id }) => id),
    });
    expect(result.metadata.error).toContain("허용되지 않은 후보 ID");
  });

  it("Vertex 호출 실패시 원인을 남기고 결정적 순서로 fallback한다", async () => {
    const input = candidates();
    const client: GeminiClient = {
      models: {
        generateContent: vi.fn().mockRejectedValue(new Error("Vertex unavailable")),
      },
    };
    const result = await planCandidateOrder({
      candidates: input,
      enabled: true,
      client,
    });

    expect(result.candidates).toEqual(input);
    expect(result.metadata).toMatchObject({
      provider: "deterministic",
      usedFallback: true,
      fallbackReason: "error",
      error: "Vertex unavailable",
    });
  });

  it("애매한 매핑을 막기 위해 서버 후보 ID의 중복을 거부한다", async () => {
    const input = candidates();
    input[1] = { ...input[1]!, id: input[0]!.id };

    await expect(
      planCandidateOrder({ candidates: input, enabled: false }),
    ).rejects.toThrow("중복된 후보 ID");
  });
});
