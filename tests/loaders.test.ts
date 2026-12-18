import { describe, expect, it } from "vitest";
import { cleanPdfText } from "../src/loaders.js";

describe("cleanPdfText", () => {
  it("rejoins words split across lines", () => {
    expect(cleanPdfText("selects ef-\nficient passages")).toBe("selects efficient passages");
  });

  it("leaves a hyphen before a capital or number alone", () => {
    expect(cleanPdfText("Lucene-\nBM25 and top-\n20")).toBe("Lucene-\nBM25 and top-\n20");
  });

  it("leaves hyphens inside a line alone", () => {
    expect(cleanPdfText("state-of-the-art")).toBe("state-of-the-art");
  });
});
