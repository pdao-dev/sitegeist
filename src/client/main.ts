import "./styles.css";

import type {
  BehaviorDiffChange,
  BrowserEnvironment,
  ExperimentRecord,
  Investigation,
  InvestigationStatus,
  RuntimeInfo,
  TimelineEvent,
} from "../shared/types.js";

const form = required<HTMLFormElement>("#investigation-form");
const urlInput = required<HTMLInputElement>("#target-url");
const startButton = required<HTMLButtonElement>("#start-button");
const formError = required<HTMLElement>("#form-error");
const currentStatus = required<HTMLElement>("#current-status");
const statusDot = required<HTMLElement>(".status-dot");
const experimentCount = required<HTMLElement>("#experiment-count");
const behaviorCount = required<HTMLElement>("#behavior-count");
const progressValue = required<HTMLElement>("#progress-value");
const timeline = required<HTMLElement>("#timeline");
const decisionLog = required<HTMLElement>("#decision-log");
const minimalTrigger = required<HTMLElement>("#minimal-trigger");
const behaviors = required<HTMLElement>("#behaviors");
const behaviorDiff = required<HTMLElement>("#behavior-diff");
const comparison = required<HTMLElement>("#comparison");
const runtimeBadge = required<HTMLElement>("#runtime-badge");
const runtimeProof = required<HTMLElement>("#runtime-proof");
const plannerProof = required<HTMLElement>("#planner-proof");
const settlementProof = required<HTMLElement>("#settlement-proof");

let activeInvestigation: Investigation | undefined;
let pollingGeneration = 0;
let renderedExperimentIds = new Set<string>();

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`필수 UI 요소를 찾을 수 없습니다: ${selector}`);
  }
  return element;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const result = document.createElement(tag);
  if (className) {
    result.className = className;
  }
  if (text !== undefined) {
    result.textContent = text;
  }
  return result;
}

function statusLabel(status: InvestigationStatus): string {
  const labels: Record<InvestigationStatus, string> = {
    queued: "실행 대기",
    running: "환경 탐색 중",
    completed: "조사 완료",
    failed: "조사 실패",
  };
  return labels[status];
}

function phaseLabel(phase: ExperimentRecord["phase"]): string {
  return {
    baseline: "BASELINE",
    search: "SEARCH",
    minimize: "MINIMIZE",
  }[phase];
}

function experimentStatusLabel(status: ExperimentRecord["status"]): string {
  return {
    running: "실행 중",
    completed: "완료",
    failed: "실패",
  }[status];
}

function environmentEntries(
  environment: BrowserEnvironment,
): [string, string][] {
  return [
    ["region", environment.region],
    ["device", environment.device],
    ["referrer", environment.referrer],
    ["adblock", environment.adblock ? "on" : "off"],
    ["locale", environment.locale],
  ];
}

function formatDuration(durationMs: number): string {
  return durationMs >= 1_000
    ? `${(durationMs / 1_000).toFixed(1)}s`
    : `${durationMs}ms`;
}

function createEnvironment(environment: BrowserEnvironment): HTMLElement {
  const container = element("dl", "environment");
  for (const [key, value] of environmentEntries(environment)) {
    const pair = element("div", "environment-pair");
    pair.append(element("dt", undefined, key), element("dd", undefined, value));
    container.append(pair);
  }
  return container;
}

function createExperiment(record: ExperimentRecord, isNew: boolean): HTMLElement {
  const item = element(
    "article",
    `experiment ${record.status}${isNew ? " is-new" : ""}`,
  );
  const heading = element("div", "experiment-heading");
  const identity = element("div", "experiment-identity");
  identity.append(
    element("span", "sequence", String(record.sequence).padStart(2, "0")),
    element("span", `phase ${record.phase}`, phaseLabel(record.phase)),
  );
  const status = element(
    "span",
    `experiment-status ${record.status}`,
    experimentStatusLabel(record.status),
  );
  heading.append(identity, status);

  const reason = element("p", "experiment-reason", record.reason);
  item.append(heading, reason, createEnvironment(record.environment));

  if (record.observation) {
    const result = element("div", "experiment-result");
    const primary = element("div");
    primary.append(
      element("span", "result-label", "FINAL"),
      element("span", "result-value", record.observation.finalUrl),
    );
    const secondary = element("div", "result-secondary");
    secondary.append(
      element(
        "span",
        undefined,
        `${record.observation.statusCode ?? "—"} · ${formatDuration(record.observation.durationMs)}`,
      ),
      element(
        "span",
        "fingerprint",
        record.fingerprint ? record.fingerprint.slice(0, 10) : "NO FINGERPRINT",
      ),
    );
    result.append(primary, secondary);
    item.append(result);
  }

  if (record.error) {
    item.append(element("p", "experiment-error", record.error));
  }

  return item;
}

function shortAddress(value: string): string {
  return value.length > 18
    ? `${value.slice(0, 7)}…${value.slice(-7)}`
    : value;
}

function renderProof(options: {
  container: HTMLElement;
  index: string;
  title: string;
  detail: string;
  state: "waiting" | "active" | "ready" | "failed" | "disabled";
  provider?: string;
  link?: { href: string; label: string };
}): void {
  options.container.className = `provenance-step ${options.state}`;
  options.container.dataset.provider = options.provider ?? "";
  const index = element("span", "provenance-index", options.index);
  const title = element("strong", undefined, options.title);
  const detail = element("p", undefined, options.detail);
  const children: HTMLElement[] = [index, title, detail];
  if (options.link) {
    const link = element("a", "provenance-link", options.link.label);
    link.href = options.link.href;
    link.target = "_blank";
    link.rel = "noreferrer noopener";
    children.push(link);
  }
  options.container.replaceChildren(...children);
}

function renderRuntime(runtime: RuntimeInfo): void {
  if (runtime.provider === "cloud-run") {
    runtimeBadge.textContent = `CLOUD RUN / ${runtime.revision ?? "READY"}`;
    renderProof({
      container: runtimeProof,
      index: "01 / HOST",
      title: "GOOGLE CLOUD RUN",
      detail: [runtime.service, runtime.region, runtime.revision]
        .filter(Boolean)
        .join(" · "),
      state: "ready",
      provider: "cloud-run",
    });
    return;
  }

  runtimeBadge.textContent = "LOCAL WITNESS / READY";
  renderProof({
    container: runtimeProof,
    index: "01 / HOST",
    title: "LOCAL NODE",
    detail: "Playwright Chromium witness",
    state: "ready",
    provider: "local",
  });
}

function renderProvenance(investigation: Investigation): void {
  renderRuntime(investigation.runtime);

  if (!investigation.planner) {
    renderProof({
      container: plannerProof,
      index: "02 / PLAN",
      title: "GEMINI PLANNER",
      detail:
        investigation.status === "running"
          ? "단일 변수 관측 후 조합 후보를 정렬합니다."
          : "조사 시작 대기",
      state: investigation.status === "running" ? "active" : "waiting",
    });
  } else if (investigation.planner.provider === "gemini") {
    renderProof({
      container: plannerProof,
      index: "02 / PLAN",
      title: `VERTEX AI / ${investigation.planner.model ?? "GEMINI"}`,
      detail: investigation.planner.rationale,
      state: "ready",
      provider: "gemini",
    });
  } else {
    renderProof({
      container: plannerProof,
      index: "02 / PLAN",
      title: "DETERMINISTIC FALLBACK",
      detail: investigation.planner.error
        ? `${investigation.planner.rationale} · ${investigation.planner.error}`
        : investigation.planner.rationale,
      state: investigation.planner.error ? "failed" : "disabled",
      provider: "deterministic",
    });
  }

  const receipt = investigation.settlement;
  settlementProof.dataset.status = receipt?.status ?? "waiting";
  if (!receipt) {
    renderProof({
      container: settlementProof,
      index: "03 / SETTLE",
      title: "SOLANA DEVNET",
      detail: "minimal trigger 확정 후 보상을 전송합니다.",
      state: investigation.minimalTrigger ? "active" : "waiting",
    });
  } else if (receipt.status === "confirmed") {
    const route =
      receipt.payer && receipt.recipient
        ? `${shortAddress(receipt.payer)} → ${shortAddress(receipt.recipient)}`
        : "payer → recipient";
    renderProof({
      container: settlementProof,
      index: "03 / SETTLE · CONFIRMED",
      title: `${receipt.lamports.toLocaleString("en-US")} LAMPORTS`,
      detail: `${route} · DEVNET`,
      state: "ready",
      provider: "solana",
      ...(receipt.explorerUrl && receipt.signature
        ? {
            link: {
              href: receipt.explorerUrl,
              label: `TX ${shortAddress(receipt.signature)} ↗`,
            },
          }
        : {}),
    });
  } else if (receipt.status === "failed") {
    renderProof({
      container: settlementProof,
      index: "03 / SETTLE · FAILED",
      title: "SOLANA DEVNET",
      detail: receipt.error ?? "보상 전송에 실패했습니다.",
      state: "failed",
      provider: "solana",
    });
  } else if (receipt.status === "submitting") {
    renderProof({
      container: settlementProof,
      index: "03 / SETTLE · PENDING",
      title: "SOLANA DEVNET",
      detail: `${receipt.lamports.toLocaleString("en-US")} lamports 확인 중`,
      state: "active",
      provider: "solana",
    });
  } else {
    renderProof({
      container: settlementProof,
      index: "03 / SETTLE",
      title: "SOLANA DISABLED",
      detail: "로컬 조사에서는 네트워크 보상을 전송하지 않습니다.",
      state: "disabled",
      provider: "solana",
    });
  }
}

function renderTimeline(investigation: Investigation): void {
  const nextKnownIds = new Set(investigation.experiments.map(({ id }) => id));
  const nodes = investigation.experiments.map((record) =>
    createExperiment(record, !renderedExperimentIds.has(record.id)),
  );
  timeline.replaceChildren(...nodes);
  renderedExperimentIds = nextKnownIds;

  const meaningfulKinds = new Set<TimelineEvent["kind"]>([
    "planner-selected",
    "counterexample-found",
    "condition-kept",
    "condition-removed",
    "settlement-submitting",
    "settlement-confirmed",
    "settlement-failed",
    "limit-reached",
    "investigation-completed",
    "investigation-failed",
  ]);
  const decisions = investigation.timeline.filter((event) =>
    meaningfulKinds.has(event.kind),
  );
  if (decisions.length === 0) {
    decisionLog.replaceChildren();
    return;
  }

  const title = element("p", "decision-title", "DECISION LOG");
  const list = element("ol");
  for (const event of decisions) {
    const item = element("li", event.kind);
    item.append(
      element("time", undefined, new Date(event.at).toLocaleTimeString("ko-KR")),
      element("span", undefined, event.message),
    );
    list.append(item);
  }
  decisionLog.replaceChildren(title, list);
}

function renderTrigger(investigation: Investigation): void {
  if (investigation.minimalTrigger) {
    const intro = element(
      "p",
      "trigger-intro",
      `${investigation.minimalTrigger.length}개의 필요조건으로 축소됨`,
    );
    const list = element("ol", "trigger-list");
    for (const condition of investigation.minimalTrigger) {
      const item = element("li");
      item.append(
        element("span", "trigger-key", condition.key),
        element("span", "trigger-operator", "="),
        element("strong", undefined, String(condition.value)),
      );
      list.append(item);
    }
    minimalTrigger.replaceChildren(intro, list);
    return;
  }

  let message = "반례를 찾는 중입니다.";
  if (investigation.status === "failed") {
    message = investigation.error ?? "조사 중 오류가 발생했습니다.";
  } else if (
    investigation.status === "completed" &&
    !investigation.counterexampleExperimentId
  ) {
    message = investigation.limitReached
      ? "실험 한도 안에서 반례를 찾지 못했습니다."
      : "실행한 후보에서 반례가 발견되지 않았습니다.";
  } else if (investigation.counterexampleExperimentId) {
    message = investigation.limitReached
      ? "반례는 찾았지만 최소화 전에 실험 한도에 도달했습니다."
      : "반례의 불필요한 조건을 제거하고 있습니다.";
  }
  minimalTrigger.replaceChildren(element("p", "quiet", message));
}

function renderBehaviors(investigation: Investigation): void {
  if (investigation.behaviors.length === 0) {
    behaviors.replaceChildren(
      element("p", "quiet", "아직 관측된 behavior가 없습니다."),
    );
    return;
  }

  const nodes = investigation.behaviors.map((behavior, index) => {
    const item = element("article", "behavior");
    const heading = element("div", "behavior-heading");
    heading.append(
      element(
        "span",
        "behavior-index",
        index === 0 ? "B0" : `Δ${index}`,
      ),
      element("code", undefined, behavior.fingerprint.slice(0, 10)),
      element(
        "span",
        "behavior-count",
        `${behavior.experimentIds.length}×`,
      ),
    );
    item.append(
      heading,
      element("h3", undefined, behavior.title || "(제목 없음)"),
      element("p", "behavior-url", behavior.finalUrl),
      element(
        "p",
        "behavior-domains",
        behavior.requestedDomains.length > 0
          ? behavior.requestedDomains.join(" · ")
          : "요청 domain 없음",
      ),
    );
    return item;
  });
  behaviors.replaceChildren(...nodes);
}

function behaviorFieldLabel(field: BehaviorDiffChange["field"]): string {
  const labels: Record<BehaviorDiffChange["field"], string> = {
    finalUrl: "FINAL URL",
    statusCode: "STATUS CODE",
    visibleText: "VISIBLE TEXT",
    redirects: "REDIRECT SEQUENCE",
    requestedDomains: "REQUESTED DOMAINS",
  };
  return labels[field];
}

function previewText(value: string, maximumLength = 160): string {
  const characters = Array.from(value);
  if (characters.length <= maximumLength) {
    return value;
  }
  return `${characters.slice(0, maximumLength).join("")}…`;
}

function displayValue(value: string | number | null): string {
  return value === null ? "—" : String(value);
}

function diffValue(
  label: string,
  value: string | number | null,
  preview = false,
): HTMLElement {
  const container = element("div", "diff-value");
  const displayed =
    preview && typeof value === "string"
      ? previewText(value)
      : displayValue(value);
  container.append(
    element("dt", undefined, label),
    element("dd", undefined, displayed),
  );
  return container;
}

function diffSequence(
  label: string,
  values: readonly string[],
): HTMLElement {
  const container = element("div", "diff-value");
  container.append(element("dt", undefined, label));
  const description = element("dd");
  if (values.length === 0) {
    description.append(element("span", "diff-empty", "없음"));
  } else {
    const list = element("ol", "diff-sequence");
    for (const value of values) {
      list.append(element("li", undefined, value));
    }
    description.append(list);
  }
  container.append(description);
  return container;
}

function createBehaviorDiffChange(
  change: BehaviorDiffChange,
  index: number,
): HTMLElement {
  const item = element("article", "behavior-diff-change");
  item.dataset.field = change.field;
  const heading = element("div", "behavior-diff-heading");
  heading.append(
    element("span", "behavior-diff-index", String(index + 1).padStart(2, "0")),
    element("h3", undefined, behaviorFieldLabel(change.field)),
    element("span", "behavior-diff-kind", change.kind.toUpperCase()),
  );
  item.append(heading);

  if (change.kind === "value") {
    const values = element("dl", "diff-values");
    const preview = change.field === "visibleText";
    values.append(
      diffValue("BASELINE", change.baseline, preview),
      diffValue("COUNTEREXAMPLE", change.counterexample, preview),
    );
    item.append(values);

    if (change.field === "visibleText") {
      const details = element("details", "diff-text-details");
      details.append(
        element("summary", undefined, "전체 정규화 텍스트 보기"),
      );
      const fullValues = element("dl", "diff-values full");
      fullValues.append(
        diffValue("BASELINE", change.baseline),
        diffValue("COUNTEREXAMPLE", change.counterexample),
      );
      details.append(fullValues);
      item.append(details);
    }
    return item;
  }

  if (change.kind === "sequence") {
    const values = element("dl", "diff-values");
    values.append(
      diffSequence("BASELINE", change.baseline),
      diffSequence("COUNTEREXAMPLE", change.counterexample),
    );
    item.append(values);
    return item;
  }

  const domains = element("ul", "diff-domain-changes");
  for (const domain of change.added) {
    const item = element("li", "domain-added");
    item.append(
      element("span", "domain-change-marker", "+"),
      element("code", undefined, domain),
    );
    domains.append(item);
  }
  for (const domain of change.removed) {
    const item = element("li", "domain-removed");
    item.append(
      element("span", "domain-change-marker", "−"),
      element("code", undefined, domain),
    );
    domains.append(item);
  }
  item.append(domains);
  return item;
}

function renderBehaviorDiff(investigation: Investigation): void {
  if (!investigation.behaviorDiff) {
    const message = investigation.counterexampleExperimentId
      ? "구조화된 behavior diff를 준비하고 있습니다."
      : "반례가 발견되면 fingerprint를 구성하는 정규화 필드의 차이가 표시됩니다.";
    behaviorDiff.replaceChildren(element("p", "quiet", message));
    return;
  }

  const { changes } = investigation.behaviorDiff;
  if (changes.length === 0) {
    behaviorDiff.replaceChildren(
      element("p", "quiet", "정규화된 behavior 차이가 없습니다."),
    );
    return;
  }

  const summary = element("div", "behavior-diff-summary");
  summary.append(
    element(
      "span",
      "behavior-diff-count",
      `${changes.length} BEHAVIOR SIGNALS CHANGED`,
    ),
    element(
      "p",
      undefined,
      "baseline fingerprint와 최초 counterexample을 구성하는 필드만 비교합니다.",
    ),
  );
  const list = element("div", "behavior-diff-list");
  list.append(
    ...changes.map((change, index) =>
      createBehaviorDiffChange(change, index),
    ),
  );
  behaviorDiff.replaceChildren(summary, list);
}

function screenshotFigure(
  label: string,
  record: ExperimentRecord | undefined,
): HTMLElement {
  const figure = element("figure", "screenshot");
  const caption = element("figcaption");
  caption.append(
    element("span", "screenshot-label", label),
    element(
      "span",
      "screenshot-meta",
      record?.observation
        ? `${record.observation.environment.region} / ${record.observation.environment.device} / ${record.observation.environment.referrer}`
        : "대기 중",
    ),
  );
  figure.append(caption);

  if (record?.observation?.screenshotPath) {
    const image = element("img");
    image.src = `${record.observation.screenshotPath}?v=${encodeURIComponent(record.completedAt ?? "")}`;
    image.alt = `${label} 관측 스크린샷`;
    image.loading = "lazy";
    figure.append(image);
  } else {
    figure.append(
      element(
        "div",
        "screenshot-placeholder",
        label === "BASELINE" ? "baseline 관측 대기" : "counterexample 탐색 대기",
      ),
    );
  }
  return figure;
}

function renderComparison(investigation: Investigation): void {
  const baseline = investigation.experiments.find(
    ({ id }) => id === investigation.baselineExperimentId,
  );
  const counterexample = investigation.experiments.find(
    ({ id }) => id === investigation.counterexampleExperimentId,
  );
  comparison.replaceChildren(
    screenshotFigure("BASELINE", baseline),
    screenshotFigure("COUNTEREXAMPLE", counterexample),
  );
}

function renderInvestigation(investigation: Investigation): void {
  activeInvestigation = investigation;
  currentStatus.textContent = statusLabel(investigation.status);
  statusDot.className = `status-dot ${investigation.status}`;
  experimentCount.textContent = `${investigation.experiments.length} / ${investigation.totalCombinations} EXPERIMENTS`;
  behaviorCount.textContent = `${investigation.behaviors.length} BEHAVIORS`;
  progressValue.style.width = `${Math.min(
    100,
    (investigation.experiments.length / investigation.totalCombinations) * 100,
  )}%`;
  startButton.disabled =
    investigation.status === "queued" || investigation.status === "running";
  startButton.querySelector("span")!.textContent = startButton.disabled
    ? "조사 중"
    : "새 조사";

  renderTimeline(investigation);
  renderTrigger(investigation);
  renderBehaviors(investigation);
  renderBehaviorDiff(investigation);
  renderComparison(investigation);
  renderProvenance(investigation);
}

async function parseResponse<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(body.error ?? `요청 실패 (${response.status})`);
  }
  return body;
}

async function pollInvestigation(id: string, generation: number): Promise<void> {
  if (generation !== pollingGeneration) {
    return;
  }
  try {
    const response = await fetch(`/api/investigations/${encodeURIComponent(id)}`);
    const investigation = await parseResponse<Investigation>(response);
    renderInvestigation(investigation);
    if (
      investigation.status === "queued" ||
      investigation.status === "running"
    ) {
      window.setTimeout(() => {
        void pollInvestigation(id, generation);
      }, 650);
    }
  } catch (error) {
    formError.textContent =
      error instanceof Error ? error.message : "상태를 불러오지 못했습니다.";
    startButton.disabled = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    formError.textContent = "";
    startButton.disabled = true;
    startButton.querySelector("span")!.textContent = "시작 중";
    renderedExperimentIds = new Set();
    pollingGeneration += 1;
    const generation = pollingGeneration;

    try {
      const response = await fetch("/api/investigations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: urlInput.value }),
      });
      const investigation = await parseResponse<Investigation>(response);
      renderInvestigation(investigation);
      await pollInvestigation(investigation.id, generation);
    } catch (error) {
      formError.textContent =
        error instanceof Error ? error.message : "조사를 시작하지 못했습니다.";
      startButton.disabled = false;
      startButton.querySelector("span")!.textContent = "조사 시작";
    }
  })();
});

void (async () => {
  try {
    const response = await fetch("/api/config");
    const config = await parseResponse<{
      fixtureUrl: string;
      runtime: RuntimeInfo;
    }>(response);
    if (!urlInput.value) {
      urlInput.value = config.fixtureUrl;
    }
    renderRuntime(config.runtime);
  } catch {
    urlInput.value = `${window.location.origin}/fixture`;
  }
})();

window.addEventListener("beforeunload", () => {
  pollingGeneration += 1;
});

if (activeInvestigation) {
  renderInvestigation(activeInvestigation);
}
