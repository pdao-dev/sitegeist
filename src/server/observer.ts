import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
  chromium,
  type Browser,
  type Request as PlaywrightRequest,
} from "playwright";

import type {
  BrowserEnvironment,
  Observation,
} from "../shared/types.js";
import { assertSafeUrl, type UrlSafetyOptions } from "./url-safety.js";

export type ObservationRequest = {
  url: string;
  environment: BrowserEnvironment;
  screenshotFile: string;
  screenshotPublicPath: string;
};

export type BrowserObserverOptions = UrlSafetyOptions & {
  navigationTimeoutMs?: number;
};

const MOBILE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

type PausedRequest = {
  requestId: string;
  request: {
    url: string;
  };
  resourceType?: string;
};

function isAdUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.hostname.startsWith("ads.") ||
      url.pathname.endsWith("/ad-pixel.gif")
    );
  } catch {
    return false;
  }
}

function redirectChain(request: PlaywrightRequest): string[] {
  const redirects: string[] = [];
  let previous = request.redirectedFrom();
  while (previous) {
    redirects.unshift(previous.url());
    previous = previous.redirectedFrom();
  }
  return redirects;
}

export class BrowserObserver {
  private constructor(
    private readonly browser: Browser,
    private readonly options: BrowserObserverOptions,
  ) {}

  static async launch(
    options: BrowserObserverOptions = {},
  ): Promise<BrowserObserver> {
    const browser = await chromium.launch({
      headless: true,
      args: ["--disable-dev-shm-usage"],
    });
    return new BrowserObserver(browser, options);
  }

  async close(): Promise<void> {
    await this.browser.close();
  }

  async observe(input: ObservationRequest): Promise<Observation> {
    const startedAt = performance.now();
    const requestedDomains = new Set<string>();
    let blockedRequestCount = 0;
    let navigationError: string | undefined;

    await assertSafeUrl(input.url, this.options);
    await mkdir(dirname(input.screenshotFile), { recursive: true });

    const mobile = input.environment.device === "mobile";
    const context = await this.browser.newContext({
      locale: input.environment.locale,
      userAgent: mobile ? MOBILE_USER_AGENT : DESKTOP_USER_AGENT,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
      isMobile: mobile,
      hasTouch: mobile,
      extraHTTPHeaders: {
        "x-sitegeist-region": input.environment.region,
        "x-sitegeist-adblock": String(input.environment.adblock),
      },
    });
    const page = await context.newPage();

    page.on("request", (request) => {
      try {
        requestedDomains.add(new URL(request.url()).hostname.toLowerCase());
      } catch {
        // Non-HTTP browser-internal requests do not contribute a domain.
      }
    });

    const devtools = await context.newCDPSession(page);
    await devtools.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", requestStage: "Request" }],
    });
    devtools.on("Fetch.requestPaused", (rawEvent) => {
      const event = rawEvent as PausedRequest;
      void (async () => {
        if (event.resourceType === "Document") {
          try {
            await assertSafeUrl(event.request.url, this.options);
          } catch (error) {
            navigationError =
              error instanceof Error
                ? error.message
                : "안전하지 않은 redirect입니다.";
            await devtools.send("Fetch.failRequest", {
              requestId: event.requestId,
              errorReason: "BlockedByClient",
            });
            return;
          }
        }

        if (
          input.environment.adblock &&
          isAdUrl(event.request.url)
        ) {
          blockedRequestCount += 1;
          await devtools.send("Fetch.failRequest", {
            requestId: event.requestId,
            errorReason: "BlockedByClient",
          });
          return;
        }

        try {
          await devtools.send("Fetch.continueRequest", {
            requestId: event.requestId,
          });
        } catch (error) {
          navigationError =
            error instanceof Error ? error.message : "안전하지 않은 redirect입니다.";
        }
      })();
    });

    let response = null;
    try {
      const gotoOptions = {
        waitUntil: "domcontentloaded" as const,
        timeout: this.options.navigationTimeoutMs ?? 10_000,
        ...(input.environment.referrer === "google"
          ? { referer: "https://www.google.com/" }
          : {}),
      };
      response = await page.goto(input.url, gotoOptions);
      await page
        .waitForLoadState("networkidle", { timeout: 2_000 })
        .catch(() => undefined);
    } catch (error) {
      navigationError ??=
        error instanceof Error ? error.message : "페이지 탐색에 실패했습니다.";
    }

    let title = "";
    let visibleText = "";
    try {
      title = await page.title();
      visibleText = await page.locator("body").innerText({ timeout: 1_500 });
    } catch {
      // A failed navigation can legitimately leave no readable document.
    }

    try {
      await page.screenshot({
        path: input.screenshotFile,
        fullPage: true,
        animations: "disabled",
        timeout: 2_000,
      });
    } catch (error) {
      navigationError ??=
        error instanceof Error ? error.message : "스크린샷 저장에 실패했습니다.";
    }

    const observation: Observation = {
      environment: input.environment,
      finalUrl: page.url(),
      statusCode: response?.status() ?? null,
      title,
      visibleText,
      redirects: response ? redirectChain(response.request()) : [],
      requestedDomains: [...requestedDomains].sort(),
      blockedRequestCount,
      screenshotPath: input.screenshotPublicPath,
      durationMs: Math.round(performance.now() - startedAt),
      ...(navigationError ? { error: navigationError } : {}),
    };

    await context.close();
    return observation;
  }
}
