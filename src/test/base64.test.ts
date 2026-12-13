import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "@/lib/base64";

describe("bytesToBase64", () => {
  it("encodes image-sized data without overflowing the call stack", () => {
    // 1 MB: far more bytes than a single String.fromCharCode(...bytes) call can take.
    const bytes = new Uint8Array(1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("matches the standard encoding at slice boundaries and for empty input", () => {
    for (const size of [0, 1, 0x7fff, 0x8000, 0x8001, 3 * 0x8000 + 5]) {
      const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 13) & 0xff);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
  });
});
