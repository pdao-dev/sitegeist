import { resolve } from "node:path";

import express, { type Express } from "express";

import { createFixtureRouter } from "./fixture.js";
import { InvestigationService } from "./investigation.js";
import { UnsafeUrlError } from "./url-safety.js";

export type SitegeistApp = {
  app: Express;
  investigations: InvestigationService;
};

export function createSitegeistApp(options?: {
  artifactDir?: string;
  development?: boolean;
}): SitegeistApp {
  const development =
    options?.development ?? process.env.NODE_ENV !== "production";
  const artifactDir = options?.artifactDir ?? resolve("var/artifacts");
  const app = express();
  const investigations = new InvestigationService({
    artifactDir,
    development,
    defaultMaxExperiments: 20,
  });

  app.disable("x-powered-by");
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
