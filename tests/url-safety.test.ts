import { describe, expect, it } from "vitest";

import {
  assertSafeUrl,
  isBlockedAddress,
  UnsafeUrlError,
} from "../src/server/url-safety.js";

describe("SSRF protection", () => {
  it("http와 https 외의 scheme을 차단한다", async () => {
    await expect(assertSafeUrl("file:///etc/passwd")).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(
      assertSafeUrl("ftp://example.com/file"),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("loopback, private, link-local, metadata 주소를 차단한다", async () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://10.1.2.3/",
      "http://172.16.0.1/",
      "http://192.168.1.20/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:7f00:1]/",
      "http://metadata.google.internal/",
    ]) {
      await expect(assertSafeUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it("DNS 결과가 사설 주소면 차단한다", async () => {
    await expect(
      assertSafeUrl("https://rebind.example/", {
        resolveHostname: async () => ["10.0.0.9"],
      }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("public 주소는 허용하고 localhost는 개발 모드에서만 허용한다", async () => {
    await expect(
      assertSafeUrl("https://public.example/", {
        resolveHostname: async () => ["93.184.216.34"],
      }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeUrl("http://localhost:4173/fixture", { development: true }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeUrl("http://127.0.0.1:4173/fixture", { development: true }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeUrl("http://localhost:4173/fixture"),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("대표적인 비공개 주소 범위를 식별한다", () => {
    expect(isBlockedAddress("192.168.0.1")).toBe(true);
    expect(isBlockedAddress("fe80::1")).toBe(true);
    expect(isBlockedAddress("::ffff:7f00:1")).toBe(true);
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false);
  });
});
