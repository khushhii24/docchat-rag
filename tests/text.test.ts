import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS file served to the browser
import { closestSentence, dropOpener, paragraphStarts, parseAnswer, splitSentences } from "../public/text.js";

const DOC = "Full-time employees get 24 days of paid leave per calendar year. Leave builds up at 2 days per month.\nInterns get 1 day of paid leave for each full month.";

describe("splitSentences", () => {
  it("keeps positions that match the original text", () => {
    const sentences = splitSentences(DOC);
    expect(sentences).toHaveLength(3);
    for (const s of sentences) expect(DOC.slice(s.start, s.end)).toBe(s.text);
  });
  it("joins the lines of a wrapped PDF sentence", () => {
    const pdf = "We train on two\ndatasets. Results\nare below.\n\nTable 1";
    expect(splitSentences(pdf, true).map((s: { text: string }) => s.text)).toEqual([
      "We train on two\ndatasets.", "Results\nare below.", "Table 1",
    ]);
  });
  it("doesn't stop at abbreviations", () => {
    expect(splitSentences("We use a model (e.g. BERT) as shown in Fig. 2 by Lee et al. in 2020. It works.")).toHaveLength(2);
  });
  it("doesn't split inside an email address", () => {
    expect(splitSentences("Write to help@brightline.example today.")).toHaveLength(1);
  });
});

describe("paragraphStarts", () => {
  it("joins full lines and breaks after a short last line or a heading", () => {
    const lines = ["1 Introduction", "This is a line that fills the whole column", "and this one carries on until it ends here", "early.", "A new paragraph begins on this line of text"];
    expect(paragraphStarts(lines)).toEqual([true, true, false, false, true]);
  });
});

describe("closestSentence", () => {
  const sentences = splitSentences(DOC);
  it("finds the sentence behind a claim", () => {
    expect(closestSentence("Employees get 24 days of paid leave a year", sentences)).toBe(0);
    expect(closestSentence("Interns get 1 day of leave for each full month", sentences)).toBe(2);
  });
  it("doesn't point at a sentence that only shares a couple of common words", () => {
    const support = splitSentences("Free and Pro users can email support@brightline.example; replies usually come within one working day.");
    expect(closestSentence("Pro: INR 299 per user per month (billed yearly) or INR 349 per user per month (billed monthly)", support)).toBe(-1);
  });
  it("returns -1 when nothing is close", () => {
    expect(closestSentence("The refund window is generous", sentences)).toBe(-1);
  });
});

describe("parseAnswer", () => {
  it("separates bullets, bold text and citations", () => {
    const [intro, bullet] = parseAnswer("Two plans:\n* **Pro:** INR 299 [2][3].");
    expect(intro.bullet).toBe(false);
    expect(bullet.bullet).toBe(true);
    expect(bullet.parts[0]).toEqual({ type: "bold", text: "Pro:" });
    expect(bullet.parts.filter((p: { type: string }) => p.type === "cite")).toEqual([
      { type: "cite", id: 2, claim: "Pro: INR 299" },
      { type: "cite", id: 3, claim: "Pro: INR 299" },
    ]);
  });
  it("gives each citation only its own claim", () => {
    const [line] = parseAnswer("Leave is 24 days [1]. Sick leave is 10 days [2, 4].");
    const cites = line.parts.filter((p: { type: string }) => p.type === "cite");
    expect(cites.map((c: { id: number }) => c.id)).toEqual([1, 2, 4]);
    expect(cites[1].claim).toContain("Sick leave is 10 days");
    expect(cites[1].claim).not.toContain("24");
  });
});

describe("dropOpener", () => {
  it("removes a stock opening and keeps the rest", () => {
    expect(dropOpener("Based on the provided documents, yes, you can [3].")).toBe("Yes, you can [3].");
    expect(dropOpener("Based on the provided documents:\n* **Pro** [1]")).toBe("* **Pro** [1]");
  });
  it("leaves openings that say something", () => {
    expect(dropOpener("Based on the employee handbook, 24 days.")).toBe("Based on the employee handbook, 24 days.");
  });
  it("waits while the opening is still arriving, but never hides a finished answer", () => {
    expect(dropOpener("Based on the prov", false)).toBe("");
    expect(dropOpener("Based on the prov", true)).toBe("Based on the prov");
  });
});
