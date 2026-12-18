import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chunkText } from "../src/chunker.js";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("chunkText", () => {
  it("returns nothing for empty or whitespace-only text", () => {
    expect(chunkText("", 100, 10)).toEqual([]);
    expect(chunkText("   \n\n  ", 100, 10)).toEqual([]);
  });

  it("keeps short text as a single chunk", () => {
    expect(chunkText("Hello world.", 100, 10)).toEqual(["Hello world."]);
  });

  it("never exceeds the chunk size", () => {
    const chunks = chunkText(words(500), 200, 40);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
  });

  it("does not cut words in half", () => {
    const text = words(400);
    const all = new Set(text.split(" "));
    for (const c of chunkText(text, 150, 30)) {
      for (const w of c.split(" ")) expect(all.has(w)).toBe(true);
    }
  });

  it("overlaps neighbouring chunks", () => {
    const chunks = chunkText(words(300), 200, 50);
    for (let i = 1; i < chunks.length; i++) {
      const lastWordOfPrev = chunks[i - 1].split(" ").at(-1)!;
      expect(chunks[i]).toContain(lastWordOfPrev);
    }
  });

  it("covers the whole text", () => {
    const text = words(300);
    const joined = chunkText(text, 120, 20).join(" ");
    for (const w of text.split(" ")) expect(joined).toContain(w);
  });

  it("prefers to break at paragraph boundaries", () => {
    const para = (s: string) => `${s} `.repeat(15).trim() + ".";
    const text = `${para("alpha")}\n\n${para("beta")}\n\n${para("gamma")}`;
    const [first] = chunkText(text, 200, 20);
    expect(first.endsWith(".")).toBe(true);
  });

  it("rejects an overlap that is too large", () => {
    expect(() => chunkText("x", 100, 60)).toThrow();
  });

  it("keeps every eval passage whole inside at least one chunk", () => {
    const cases = JSON.parse(readFileSync("eval/questions.json", "utf8")) as { expectedSource: string; mustContain: string }[];
    for (const c of cases.filter((q: { expectedSource?: string }) => q.expectedSource)) {
      const chunks = chunkText(readFileSync(`docs/${c.expectedSource}`, "utf8"), 900, 150);
      expect(chunks.some((ch) => ch.includes(c.mustContain)), c.mustContain).toBe(true);
    }
  });
});
