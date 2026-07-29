import { chromium } from "playwright";

const appUrl = process.env.SITEGEIST_APP_URL ?? "http://127.0.0.1:4173";
const screenshotPath =
  process.env.SITEGEIST_SMOKE_SCREENSHOT ?? "/tmp/sitegeist-ui-smoke.png";
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1_100 },
  });
  await page.goto(appUrl, { waitUntil: "networkidle" });
  await page.locator("#start-button").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#current-status")?.textContent === "조사 완료",
    undefined,
    { timeout: 30_000 },
  );

  const experimentTotal = await page.locator(".experiment").count();
  const failedTotal = await page.locator(".experiment.failed").count();
  const behaviorTotal = await page.locator(".behavior").count();
  const triggerText = await page.locator("#minimal-trigger").innerText();
  const progressText = await page.locator("#experiment-count").innerText();
  const screenshots = page.locator(".screenshot img");

  if (experimentTotal !== 12 || failedTotal !== 0 || behaviorTotal !== 2) {
    throw new Error(
      `예상하지 못한 UI 결과: experiments=${experimentTotal}, failed=${failedTotal}, behaviors=${behaviorTotal}`,
    );
  }
  for (const expected of ["region", "KR", "device", "mobile", "referrer", "google"]) {
    if (!triggerText.includes(expected)) {
      throw new Error(`minimal trigger UI에 ${expected} 값이 없습니다.`);
    }
  }
  if (progressText !== "12 / 32 EXPERIMENTS") {
    throw new Error(`예상하지 못한 실험 진행률: ${progressText}`);
  }
  if ((await screenshots.count()) !== 2) {
    throw new Error("baseline/counterexample 스크린샷 두 장이 표시되지 않았습니다.");
  }
  await screenshots.last().waitFor({ state: "visible" });
  const imagesLoaded = await screenshots.evaluateAll((images) =>
    images.every(
      (image) =>
        image instanceof HTMLImageElement &&
        image.complete &&
        image.naturalWidth > 0,
    ),
  );
  if (!imagesLoaded) {
    throw new Error("비교 스크린샷 이미지가 완전히 로드되지 않았습니다.");
  }

  await page.screenshot({ path: screenshotPath, fullPage: true });
  console.log("UI smoke: passed");
  console.log(`Experiments: ${experimentTotal}/32`);
  console.log(`Behaviors: ${behaviorTotal}`);
  console.log("Minimal trigger: region=KR, device=mobile, referrer=google");
  console.log(`Screenshot: ${screenshotPath}`);
} finally {
  await browser.close();
}
