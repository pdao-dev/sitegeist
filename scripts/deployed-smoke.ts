type TriggerCondition = {
  key: string;
  value: string | number | boolean;
};

type PlannerSummary = {
  provider?: string;
  model?: string;
};

type SettlementSummary = {
  status?: string;
  cluster?: string;
  signature?: string;
  explorerUrl?: string;
  payer?: string;
  recipient?: string;
  lamports?: number;
};

type InvestigationSummary = {
  id?: string;
  status?: string;
  error?: string;
  totalCombinations?: number;
  experiments?: unknown[];
  behaviors?: unknown[];
  minimalTrigger?: TriggerCondition[];
  planner?: PlannerSummary;
  settlement?: SettlementSummary;
};

export {};

const baseUrlInput =
  process.argv[2] ?? process.env.SITEGEIST_APP_URL ?? process.env.SITEGEIST_BASE_URL;

if (!baseUrlInput) {
  throw new Error(
    "배포 URL이 필요합니다: pnpm tsx scripts/deployed-smoke.ts https://SERVICE.run.app",
  );
}

const baseUrl = new URL(baseUrlInput);
if (!(["http:", "https:"] as const).includes(baseUrl.protocol as "http:" | "https:")) {
  throw new Error("배포 URL은 http 또는 https만 사용할 수 있습니다.");
}

const timeoutMs = readPositiveNumber(
  process.env.SITEGEIST_DEPLOYED_SMOKE_TIMEOUT_MS,
  10 * 60_000,
);
const pollIntervalMs = readPositiveNumber(
  process.env.SITEGEIST_DEPLOYED_SMOKE_POLL_MS,
  2_000,
);
const deadline = Date.now() + timeoutMs;

const fixtureUrl = new URL("/fixture", baseUrl).toString();
const createUrl = new URL("/api/investigations", baseUrl);
const started = await requestJson<InvestigationSummary>(createUrl, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ url: fixtureUrl, maxExperiments: 20 }),
});

if (!started.id) {
  throw new Error("조사 생성 응답에 id가 없습니다.");
}

let result = started;
while (result.status === "queued" || result.status === "running") {
  if (Date.now() >= deadline) {
    throw new Error(`배포 조사가 ${timeoutMs}ms 안에 완료되지 않았습니다.`);
  }

  await delay(pollIntervalMs);
  result = await requestJson<InvestigationSummary>(
    new URL(`/api/investigations/${encodeURIComponent(started.id)}`, baseUrl),
  );
}

if (result.status !== "completed") {
  throw new Error(
    `배포 조사가 완료되지 않았습니다: status=${result.status ?? "unknown"}${result.error ? `, error=${result.error}` : ""}`,
  );
}

assertMinimalTrigger(result.minimalTrigger);

if (result.planner?.provider !== "gemini") {
  throw new Error(
    `실제 Gemini planner가 사용되지 않았습니다: provider=${result.planner?.provider ?? "missing"}`,
  );
}

if (result.planner.model !== "gemini-3.6-flash") {
  throw new Error(
    `Gemini 3.6 Flash 증거가 없습니다: model=${result.planner.model ?? "missing"}`,
  );
}

if (
  result.settlement?.status !== "confirmed" ||
  result.settlement.cluster !== "devnet" ||
  !result.settlement.signature
) {
  throw new Error(
    `Solana Devnet settlement가 확정되지 않았습니다: status=${result.settlement?.status ?? "missing"}, cluster=${result.settlement?.cluster ?? "missing"}`,
  );
}

if (!isSolanaSignature(result.settlement.signature)) {
  throw new Error("Solana settlement signature 형식이 올바르지 않습니다.");
}

const explorerUrl =
  result.settlement.explorerUrl ??
  `https://explorer.solana.com/tx/${result.settlement.signature}?cluster=devnet`;

console.log("Deployed smoke: passed");
console.log(`Service: ${baseUrl.origin}`);
console.log(`Investigation: ${result.id ?? started.id}`);
console.log(
  `Experiments: ${result.experiments?.length ?? "unknown"}/${result.totalCombinations ?? 32}`,
);
console.log(`Behaviors: ${result.behaviors?.length ?? "unknown"}`);
console.log(`Planner: Gemini (${result.planner.model})`);
console.log("Minimal trigger: region=KR, device=mobile, referrer=google");
console.log(
  `Settlement: confirmed ${result.settlement.lamports ?? "unknown"} lamports on devnet`,
);
if (result.settlement.payer && result.settlement.recipient) {
  console.log(
    `Transfer: ${result.settlement.payer} -> ${result.settlement.recipient}`,
  );
}
console.log(`Signature: ${result.settlement.signature}`);
console.log(`Explorer: ${explorerUrl}`);

function assertMinimalTrigger(trigger: TriggerCondition[] | undefined): void {
  const expected = new Map<string, string>([
    ["region", "KR"],
    ["device", "mobile"],
    ["referrer", "google"],
  ]);

  if (!trigger || trigger.length !== expected.size) {
    throw new Error(
      `minimal trigger 조건 수가 다릅니다: expected=${expected.size}, actual=${trigger?.length ?? 0}`,
    );
  }

  for (const condition of trigger) {
    if (expected.get(condition.key) !== String(condition.value)) {
      throw new Error(
        `예상하지 못한 minimal trigger 조건: ${condition.key}=${String(condition.value)}`,
      );
    }
    expected.delete(condition.key);
  }

  if (expected.size > 0) {
    throw new Error(
      `minimal trigger에 조건이 없습니다: ${[...expected.keys()].join(", ")}`,
    );
  }
}

function isSolanaSignature(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{64,128}$/.test(value);
}

async function requestJson<T>(
  url: URL,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new Error(`HTTP 요청 실패: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as T;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function readPositiveNumber(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`양의 숫자가 필요합니다: ${value}`);
  }
  return parsed;
}
