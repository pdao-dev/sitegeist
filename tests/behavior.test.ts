import { describe, expect, it } from "vitest";

import {
  BASELINE_ENVIRONMENT,
  type Observation,
} from "../src/shared/types.js";
import {
  behaviorFingerprint,
  isDifferentBehavior,
} from "../src/server/behavior.js";

function observation(
  overrides: Partial<Observation> = {},
): Observation {
  return {
    environment: BASELINE_ENVIRONMENT,
    finalUrl: "https://example.com/catalog",
    statusCode: 200,
    title: "Catalog",
    visibleText: "Same page at 2026-07-29T12:30:00.000Z",
    redirects: [],
    requestedDomains: ["cdn.example.com", "example.com"],
    blockedRequestCount: 0,
    screenshotPath: "/one.png",
    durationMs: 120,
    ...overrides,
  };
}

describe("behavior fingerprint", () => {
  it("같은 페이지의 비의미적 차이는 같은 behavior로 판정한다", () => {
    const first = observation();
    const second = observation({
      visibleText: "  Same   page at 2026-08-01T01:02:03.000Z  ",
      requestedDomains: [
        "example.com",
        "cdn.example.com",
        "example.com",
      ],
      screenshotPath: "/two.png",
      durationMs: 1_900,
      blockedRequestCount: 8,
    });

    expect(behaviorFingerprint(first)).toBe(behaviorFingerprint(second));
    expect(isDifferentBehavior(first, second)).toBe(false);
  });

  it("redirect, 내용, domain이 다른 숨겨진 페이지는 다른 behavior로 판정한다", () => {
    const baseline = observation();
    const hidden = observation({
      finalUrl: "https://example.com/revealed",
      title: "Midnight Drop",
      visibleText: "Private release",
      redirects: ["https://example.com/catalog"],
      requestedDomains: ["example.com", "ads.example.net"],
    });

    expect(isDifferentBehavior(baseline, hidden)).toBe(true);
  });
});
