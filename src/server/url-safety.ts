import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "169.254.169.254",
  "100.100.100.200",
]);

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export type UrlSafetyOptions = {
  development?: boolean;
  allowedDevelopmentHosts?: readonly string[];
  resolveHostname?: (hostname: string) => Promise<readonly string[]>;
};

async function defaultResolveHostname(
  hostname: string,
): Promise<readonly string[]> {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => answer.address);
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[/u, "").replace(/\]$/u, "").replace(/\.$/u, "").toLowerCase();
}

function isDevelopmentHost(
  hostname: string,
  allowedHosts: readonly string[],
): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    allowedHosts.some((allowed) => normalizeHostname(allowed) === hostname) ||
    (isIP(hostname) !== 0 && isLoopbackAddress(hostname))
  );
}

function parseIpv4(address: string): readonly number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }

  const values = parts.map(Number);
  if (
    values.some(
      (part) => !Number.isInteger(part) || part < 0 || part > 255,
    )
  ) {
    return null;
  }

  return values;
}

function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%", 1)[0] ?? address;
  const ipv4 = parseIpv4(normalized);
  if (ipv4) {
    return ipv4[0] === 127;
  }
  return normalized === "::1" || normalized.startsWith("::ffff:127.");
}

export function isBlockedAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%", 1)[0] ?? address;
  const ipv4 = parseIpv4(normalized);

  if (ipv4) {
    const [a = 0, b = 0, c = 0] = ipv4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }

  if (normalized.startsWith("::ffff:")) {
    // Reject every IPv4-mapped form. This also covers hexadecimal encodings
    // such as ::ffff:7f00:1 that must not bypass the IPv4 range checks.
    return true;
  }

  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/u.test(normalized) ||
    normalized.startsWith("ff") ||
    normalized.startsWith("2001:db8")
  );
}

export async function assertSafeUrl(
  value: string,
  options: UrlSafetyOptions = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UnsafeUrlError("유효한 URL을 입력해 주세요.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("http와 https URL만 조사할 수 있습니다.");
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError("사용자 정보가 포함된 URL은 허용하지 않습니다.");
  }

  const hostname = normalizeHostname(url.hostname);
  if (!hostname) {
    throw new UnsafeUrlError("URL에 호스트 이름이 없습니다.");
  }
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new UnsafeUrlError("메타데이터 엔드포인트는 조사할 수 없습니다.");
  }

  if (
    options.development === true &&
    isDevelopmentHost(hostname, options.allowedDevelopmentHosts ?? [])
  ) {
    return url;
  }

  if (isIP(hostname) !== 0) {
    if (isBlockedAddress(hostname)) {
      throw new UnsafeUrlError("사설 또는 로컬 네트워크 주소는 차단됩니다.");
    }
    return url;
  }

  const resolver = options.resolveHostname ?? defaultResolveHostname;
  let addresses: readonly string[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new UnsafeUrlError("호스트 이름을 확인할 수 없습니다.");
  }

  if (addresses.length === 0) {
    throw new UnsafeUrlError("호스트 이름에 연결된 주소가 없습니다.");
  }
  if (addresses.some(isBlockedAddress)) {
    throw new UnsafeUrlError(
      "사설, loopback 또는 link-local 주소로 해석되는 호스트는 차단됩니다.",
    );
  }

  return url;
}
