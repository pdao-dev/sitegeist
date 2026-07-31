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
  const behaviorDiff = page.locator("#behavior-diff");
  const behaviorDiffFields = await behaviorDiff
    .locator(".behavior-diff-change")
    .evaluateAll((changes) =>
      changes.map((change) => (change as HTMLElement).dataset.field),
    );
  const diffSummary = await behaviorDiff
    .locator(".behavior-diff-count")
    .innerText();
  const fullTextDetails = behaviorDiff.locator(
    '[data-field="visibleText"] details',
  );
  const addedDomains = await behaviorDiff
    .locator('[data-field="requestedDomains"] .domain-added')
    .allTextContents();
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
  if (
    diffSummary !== "4 BEHAVIOR SIGNALS CHANGED" ||
    behaviorDiffFields.join(",") !==
      "finalUrl,visibleText,redirects,requestedDomains"
  ) {
    throw new Error(
      `예상하지 못한 behavior diff: summary=${diffSummary}, fields=${behaviorDiffFields.join(",")}`,
    );
  }
  if (
    (await fullTextDetails.count()) !== 1 ||
    !addedDomains.some((domain) => domain.includes("ads.localhost"))
  ) {
    throw new Error("behavior diff 상세 근거가 표시되지 않았습니다.");
  }
  await fullTextDetails.locator("summary").click();
  const fullTextExpanded = await fullTextDetails.evaluate(
    (details) => details instanceof HTMLDetailsElement && details.open,
  );
  const fullTextEvidence = await fullTextDetails
    .locator(".diff-values.full")
    .innerText();
  if (
    !fullTextExpanded ||
    !fullTextEvidence.includes("STANDARD CATALOG") ||
    !fullTextEvidence.includes("CAMPAIGN CATALOG")
  ) {
    throw new Error("전체 정규화 텍스트를 펼쳐 확인할 수 없습니다.");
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
