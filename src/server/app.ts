import { resolve } from "node:path";

import express, { type Express } from "express";

import type { RuntimeInfo } from "../shared/types.js";
import { createFixtureRouter } from "./fixture.js";
import {
  createVertexGeminiClient,
  planCandidateOrder,
} from "./gemini-planner.js";
import { InvestigationService } from "./investigation.js";
import { settleSolanaReward } from "./solana-settlement.js";
import { UnsafeUrlError } from "./url-safety.js";

export type SitegeistApp = {
  app: Express;
  investigations: InvestigationService;
};

function runtimeInfo(): RuntimeInfo {
  const service = process.env.K_SERVICE;
  if (!service) {
    return { provider: "local" };
  }
  return {
    provider: "cloud-run",
    service,
    ...(process.env.K_REVISION ? { revision: process.env.K_REVISION } : {}),
    ...(process.env.SITEGEIST_CLOUD_REGION
      ? { region: process.env.SITEGEIST_CLOUD_REGION }
      : {}),
  };
}

export function createSitegeistApp(options?: {
  artifactDir?: string;
  development?: boolean;
}): SitegeistApp {
  const development =
    options?.development ?? process.env.NODE_ENV !== "production";
  const artifactDir = options?.artifactDir ?? resolve("var/artifacts");
  const runtime = runtimeInfo();
  const geminiEnabled = process.env.SITEGEIST_ENABLE_GEMINI === "true";
  const solanaEnabled = process.env.SITEGEIST_ENABLE_SOLANA === "true";
  const app = express();
  const investigations = new InvestigationService({
    artifactDir,
    development,
    defaultMaxExperiments: 20,
    runtime,
    planInteractions: (candidates) =>
      planCandidateOrder({
        candidates,
        enabled: geminiEnabled,
        ...(process.env.GEMINI_MODEL
          ? { model: process.env.GEMINI_MODEL }
          : {}),
        createClient: async () => {
          const project = process.env.GOOGLE_CLOUD_PROJECT;
          if (!project) {
            throw new Error("GOOGLE_CLOUD_PROJECT가 구성되지 않았습니다.");
          }
          return createVertexGeminiClient({
            project,
            location: process.env.GOOGLE_CLOUD_LOCATION ?? "global",
          });
        },
      }),
    settlementEnabled: solanaEnabled,
    settleReward: (evidence) => settleSolanaReward(evidence),
  });

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_request, response, next) => {
    response.set({
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    });
    next();
  });
  app.use(express.json({ limit: "16kb" }));
  app.use("/artifacts", express.static(artifactDir, { fallthrough: false }));
  app.use("/fixture", createFixtureRouter());

  app.get("/api/config", (request, response) => {
    response.json({
      fixtureUrl: `${request.protocol}://${request.get("host") ?? "localhost"}/fixture`,
      defaultMaxExperiments: 20,
      runtime,
      capabilities: {
        gemini: geminiEnabled,
        solana: solanaEnabled,
      },
    });
  });

  app.get("/api/investigations", (_request, response) => {
    response.json(investigations.list());
  });

  app.get("/api/investigations/:id", (request, response) => {
    const investigation = investigations.get(request.params.id);
    if (!investigation) {
      response.status(404).json({ error: "조사를 찾을 수 없습니다." });
      return;
    }
    response.json(investigation);
  });

  app.post("/api/investigations", async (request, response) => {
    const targetUrl =
      typeof request.body?.url === "string" ? request.body.url.trim() : "";
    if (!targetUrl) {
      response.status(400).json({ error: "조사할 URL을 입력해 주세요." });
      return;
    }

    const requestedLimit =
      typeof request.body?.maxExperiments === "number"
        ? request.body.maxExperiments
        : undefined;

    try {
      const investigation = await investigations.start(
        targetUrl,
        requestedLimit,
      );
      response.status(202).json(investigation);
    } catch (error) {
      const status = error instanceof UnsafeUrlError ? 400 : 500;
      response.status(status).json({
        error:
          error instanceof Error
            ? error.message
            : "조사를 시작하지 못했습니다.",
      });
    }
  });

  return { app, investigations };
}
