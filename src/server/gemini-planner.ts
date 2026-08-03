import { GoogleGenAI, ThinkingLevel } from "@google/genai";

import type { BrowserEnvironment } from "../shared/types.js";

export const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
export const MAX_GEMINI_PLANNER_CANDIDATES = 12;

export type PlannerCandidate = {
  id: string;
  environment: BrowserEnvironment;
  reason: string;
};

export type GeminiGenerateContentRequest = {
  model: string;
  contents: string;
  config: {
    thinkingConfig: {
      thinkingLevel: ThinkingLevel;
    };
    responseMimeType: "application/json";
    responseJsonSchema: {
      type: "object";
      additionalProperties: false;
      properties: {
        rankedCandidateIds: {
          type: "array";
          minItems: number;
          maxItems: number;
          items: {
            type: "string";
            enum: string[];
          };
        };
        rationale: {
          type: "string";
        };
      };
      required: ["rankedCandidateIds", "rationale"];
    };
  };
};

export type GeminiClient = {
  models: {
    generateContent: (
      request: GeminiGenerateContentRequest,
    ) => Promise<{ text?: string }>;
  };
};

export type CandidatePlanMetadata = {
  provider: "gemini" | "deterministic";
  model: string;
  usedFallback: boolean;
  fallbackReason?: "disabled" | "error";
  rationale: string;
  rankedCandidateIds: string[];
  error?: string;
};

export type CandidatePlan = {
  candidates: PlannerCandidate[];
  metadata: CandidatePlanMetadata;
};

export type VertexGeminiClientOptions = {
  project: string;
  location?: string;
};

type GeminiPlanResponse = {
  rankedCandidateIds: string[];
  rationale: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertCandidateInput(candidates: readonly PlannerCandidate[]): void {
  if (candidates.length > MAX_GEMINI_PLANNER_CANDIDATES) {
    throw new Error(
      `Gemini planner는 한 번에 최대 ${MAX_GEMINI_PLANNER_CANDIDATES}개 후보만 받습니다.`,
    );
  }

  const ids = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.id.trim().length === 0) {
      throw new Error("후보 ID는 빈 문자열일 수 없습니다.");
    }
    if (ids.has(candidate.id)) {
      throw new Error(`중복된 후보 ID입니다: ${candidate.id}`);
    }
    ids.add(candidate.id);
  }
}

function deterministicPlan(options: {
  candidates: readonly PlannerCandidate[];
  model: string;
  reason: "disabled" | "error";
  error?: string;
}): CandidatePlan {
  const candidates = [...options.candidates];
  const rankedCandidateIds = candidates.map(({ id }) => id);
  const rationale =
    options.reason === "disabled"
      ? "Gemini planner가 비활성화되어 서버의 결정적 후보 순서를 사용합니다."
      : "Gemini planner 호출이 실패해 서버의 결정적 후보 순서로 대체합니다.";
  const metadata: CandidatePlanMetadata = {
    provider: "deterministic",
    model: options.model,
    usedFallback: true,
    fallbackReason: options.reason,
    rationale,
    rankedCandidateIds,
  };

  if (options.error) {
    metadata.error = options.error;
  }

  return { candidates, metadata };
}

function plannerPrompt(candidates: readonly PlannerCandidate[]): string {
  const candidateData = candidates.map(({ id, environment, reason }) => ({
    id,
    environment,
    reason,
  }));

  return [
    "You rank a bounded set of browser experiments for a differential fuzzing investigation.",
    "Prefer combinations most likely to reveal interactions that single-variable probes missed.",
    "Use only the exact candidate IDs supplied below. Never invent or change an environment.",
    "Return a JSON object with rankedCandidateIds and one concise rationale.",
    JSON.stringify(candidateData),
  ].join("\n");
}

function generationRequest(
  candidates: readonly PlannerCandidate[],
  model: string,
): GeminiGenerateContentRequest {
  const ids = candidates.map(({ id }) => id);

  return {
    model,
    contents: plannerPrompt(candidates),
    config: {
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          rankedCandidateIds: {
            type: "array",
            minItems: 1,
            maxItems: candidates.length,
            items: {
              type: "string",
              enum: ids,
            },
          },
          rationale: {
            type: "string",
          },
        },
        required: ["rankedCandidateIds", "rationale"],
      },
    },
  };
}

function parseGeminiPlan(
  responseText: string | undefined,
  allowedIds: readonly string[],
): GeminiPlanResponse {
  if (!responseText) {
    throw new Error("Gemini가 빈 응답을 반환했습니다.");
  }

  const parsed: unknown = JSON.parse(responseText);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Gemini planner 응답이 JSON 객체가 아닙니다.");
  }

  const record = parsed as Record<string, unknown>;
  const rankedCandidateIds = record.rankedCandidateIds;
  const rationale = record.rationale;
  if (!Array.isArray(rankedCandidateIds) || rankedCandidateIds.length === 0) {
    throw new Error("Gemini planner 응답에 후보 순서가 없습니다.");
  }
  if (typeof rationale !== "string" || rationale.trim().length === 0) {
    throw new Error("Gemini planner 응답에 선택 근거가 없습니다.");
  }

  const allowed = new Set(allowedIds);
  const seen = new Set<string>();
  const validatedIds: string[] = [];
  for (const id of rankedCandidateIds) {
    if (typeof id !== "string" || !allowed.has(id)) {
      throw new Error(`Gemini가 허용되지 않은 후보 ID를 반환했습니다: ${String(id)}`);
    }
    if (seen.has(id)) {
      throw new Error(`Gemini가 중복된 후보 ID를 반환했습니다: ${id}`);
    }
    seen.add(id);
    validatedIds.push(id);
  }

  for (const id of allowedIds) {
    if (!seen.has(id)) {
      validatedIds.push(id);
    }
  }

  return {
    rankedCandidateIds: validatedIds,
    rationale: rationale.trim().slice(0, 320),
  };
}

export async function createVertexGeminiClient(
  options: VertexGeminiClientOptions,
): Promise<GeminiClient> {
  const client = new GoogleGenAI({
    vertexai: true,
    project: options.project,
    location: options.location ?? "global",
  });

  return {
    models: {
      generateContent: async (request) => {
        const response = await client.models.generateContent(request);
        const responseText = response.text;
        return typeof responseText === "string" ? { text: responseText } : {};
      },
    },
  };
}

export async function planCandidateOrder(options: {
  candidates: readonly PlannerCandidate[];
  enabled: boolean;
  model?: string;
  client?: GeminiClient;
  createClient?: () => Promise<GeminiClient>;
}): Promise<CandidatePlan> {
  assertCandidateInput(options.candidates);
  const model = options.model ?? DEFAULT_GEMINI_MODEL;

  if (options.candidates.length === 0) {
    return deterministicPlan({
      candidates: options.candidates,
      model,
      reason: "disabled",
    });
  }

  if (!options.enabled) {
    return deterministicPlan({
      candidates: options.candidates,
      model,
      reason: "disabled",
    });
  }

  try {
    const client = options.client ?? (await options.createClient?.());
    if (!client) {
      throw new Error("Gemini client가 구성되지 않았습니다.");
    }

    const response = await client.models.generateContent(
      generationRequest(options.candidates, model),
    );
    const parsed = parseGeminiPlan(
      response.text,
      options.candidates.map(({ id }) => id),
    );
    const byId = new Map(options.candidates.map((item) => [item.id, item]));
    const candidates = parsed.rankedCandidateIds.map((id) => {
      const candidate = byId.get(id);
      if (!candidate) {
        throw new Error(`검증된 후보를 찾을 수 없습니다: ${id}`);
      }
      return candidate;
    });

    return {
      candidates,
      metadata: {
        provider: "gemini",
        model,
        usedFallback: false,
        rationale: parsed.rationale,
        rankedCandidateIds: parsed.rankedCandidateIds,
      },
    };
  } catch (error) {
    return deterministicPlan({
      candidates: options.candidates,
      model,
      reason: "error",
      error: errorMessage(error),
    });
  }
}
