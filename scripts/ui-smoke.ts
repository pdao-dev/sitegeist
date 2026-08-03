import { chromium } from "playwright";

const appUrl = process.env.SITEGEIST_APP_URL ?? "http://127.0.0.1:4173";
const screenshotPath =
  process.env.SITEGEIST_SMOKE_SCREENSHOT ?? "/tmp/sitegeist-ui-smoke.png";
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 1_100 },
  });
  await page.goto(appUrl, { waitUntil: "networkidle" });

  const initialLayout = await page.evaluate(() => {
    const heading = document.querySelector("#command-title");
    const form = document.querySelector("#investigation-form");
    if (!(heading instanceof HTMLElement) || !(form instanceof HTMLElement)) {
      throw new Error("조사 폼 레이아웃을 찾을 수 없습니다.");
    }

    const characters: { value: string; top: number }[] = [];
    for (const node of heading.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) {
        continue;
      }
      const value = node.textContent ?? "";
      for (let index = 0; index < value.length; index += 1) {
        if (value[index] === " ") {
          continue;
        }
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        characters.push({
          value: value[index] ?? "",
          top: Math.round(range.getBoundingClientRect().top),
        });
      }
    }

    const lineTops = [...new Set(characters.map(({ top }) => top))];
    const lines = lineTops.map((top) =>
      characters
        .filter((character) => character.top === top)
        .map((character) => character.value)
        .join(""),
    );
    const formBounds = form.getBoundingClientRect();

    return {
      lines,
      formRight: Math.ceil(formBounds.right),
      viewportWidth: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
    };
  });

  if (
    initialLayout.lines.join("|") !==
      "행동이달라지는|최소환경을찾습니다." ||
    initialLayout.formRight > initialLayout.viewportWidth ||
    initialLayout.pageWidth > initialLayout.viewportWidth
  ) {
    throw new Error(`예상하지 못한 초기 레이아웃: ${JSON.stringify(initialLayout)}`);
  }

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
