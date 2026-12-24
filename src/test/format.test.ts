import { describe, expect, it } from "vitest";

import { parseAmount } from "../lib/format";

describe("parseAmount", () => {
  // The same table is in `domain/money.rs`: what the editor shows has to be
  // what Rust stores.
  it("reads a typed amount like Rust does", () => {
    const table: [string, number | null][] = [
      ["12٫50", 1250],
      ["١٢٫٥", 1250],
      ["12,50", 1250],
      ["1,234.50", 123_450],
      ["1,234,567", 123_456_700],
      [" 1 234.5 ", 123_450],
      ["12.991", 1299],
      ["12.995", 1300],
      [".5", 50],
      ["", null],
      [".", null],
      ["1.2.3", null],
      ["-5", null],
      ["abc", null],
    ];
    for (const [text, minor] of table) expect(parseAmount(text), text).toBe(minor);
  });
});
