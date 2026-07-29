import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BASELINE_ENVIRONMENT,
  type BrowserEnvironment,
} from "../src/shared/types.js";
import { behaviorFingerprint } from "../src/server/behavior.js";
import { createFixtureRouter } from "../src/server/fixture.js";
import { BrowserObserver } from "../src/server/observer.js";

describe("local fixture browser observation", () => {
  let server: Server;
  let observer: BrowserObserver;
  let baseUrl: string;
  let artifactDir: string;

  beforeAll(async () => {
    artifactDir = await mkdtemp(join(tmpdir(), "sitegeist-observer-"));
    const app = express();
    app.get("/unsafe-redirect", (_request, response) => {
      response.redirect(302, "http://169.254.169.254/latest/meta-data/");
    });
    app.use("/fixture", createFixtureRouter());
    server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("테스트 서버 주소를 확인하지 못했습니다.");
    }
    baseUrl = `http://127.0.0.1:${address.port}/fixture`;
    observer = await BrowserObserver.launch({
      development: true,
      navigationTimeoutMs: 8_000,
    });
  });

  afterAll(async () => {
    await observer?.close();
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

  it("숨겨진 fixture 조건을 브라우저 결과만으로 다른 behavior로 관측한다", async () => {
    const hiddenEnvironment: BrowserEnvironment = {
      ...BASELINE_ENVIRONMENT,
      region: "KR",
      device: "mobile",
      referrer: "google",
    };
    const baseline = await observer.observe({
      url: baseUrl,
      environment: BASELINE_ENVIRONMENT,
      screenshotFile: join(artifactDir, "baseline.png"),
      screenshotPublicPath: "/baseline.png",
    });
    const hidden = await observer.observe({
      url: baseUrl,
      environment: hiddenEnvironment,
      screenshotFile: join(artifactDir, "hidden.png"),
      screenshotPublicPath: "/hidden.png",
    });

    expect(baseline.error).toBeUndefined();
    expect(hidden.error).toBeUndefined();
    expect(baseline.finalUrl).toMatch(/\/fixture$/u);
    expect(hidden.finalUrl).toMatch(/\/fixture\/revealed$/u);
    expect(hidden.redirects).toContain(baseUrl);
    expect(hidden.requestedDomains).toContain("ads.localhost");
    expect(hidden.title).toBe("Midnight Drop");
    expect(behaviorFingerprint(hidden)).not.toBe(
      behaviorFingerprint(baseline),
    );
  });

  it("redirect 목적지에도 SSRF 검증을 다시 적용한다", async () => {
    const unsafeRedirectUrl = baseUrl.replace("/fixture", "/unsafe-redirect");
    const observation = await observer.observe({
      url: unsafeRedirectUrl,
      environment: BASELINE_ENVIRONMENT,
      screenshotFile: join(artifactDir, "blocked-redirect.png"),
      screenshotPublicPath: "/blocked-redirect.png",
    });

    expect(observation.error).toContain("메타데이터 엔드포인트");
    expect(observation.finalUrl).not.toContain("169.254.169.254");
  });
});
