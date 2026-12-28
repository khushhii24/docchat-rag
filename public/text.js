// Text helpers for the page. No DOM in here, so tests can run them directly.

const STOPWORDS = new Set("the and for are you your with that this from they their can has have not but per each will based provided documents document".split(" "));

const MIN_MATCH = 0.25; // below this the page lights the whole passage instead of one sentence

export function words(text) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => (w.length > 2 || /\d/.test(w)) && !STOPWORDS.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)),
  );
}

/** Sentences with their positions in the text. A line break also ends a sentence. */
export function splitSentences(text) {
  return [...text.matchAll(/\S.*?(?:[.!?](?=\s|$)|$)/gm)].map((m) => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/**
 * Index of the sentence sharing the most words with the claim, or -1 if nothing is close.
 * Only a reading aid: it compares words, it doesn't prove the claim is right.
 */
export function closestSentence(claim, sentences) {
  const wanted = words(claim);
  let best = -1;
  let bestScore = MIN_MATCH;
  sentences.forEach((s, i) => {
    const have = words(s.text);
    const shared = [...wanted].filter((w) => have.has(w)).length;
    if (shared < 2) return;
    const score = (2 * shared) / (wanted.size + have.size);
    if (score > bestScore) [best, bestScore] = [i, score];
  });
  return best;
}

/**
 * Splits a model answer into lines of parts: plain text, bold text and citations.
 * Each citation carries the words it was attached to, so the page can find them in the source.
 */
export function parseAnswer(text) {
  return text.split("\n").filter((line) => line.trim()).map((line) => {
    const bullet = /^\s*[*-]\s+/.test(line);
    const parts = [];
    let claim = "";
    let lastWasCite = false;
    for (const token of line.replace(/^\s*[*-]\s+/, "").split(/(\*\*.+?\*\*|\[\d+(?:\s*,\s*\d+)*\])/)) {
      if (!token) continue;
      if (/^\[\d/.test(token)) {
        for (const id of token.match(/\d+/g)) parts.push({ type: "cite", id: Number(id), claim: claim.trim() });
        lastWasCite = true;
        continue;
      }
      const bold = token.startsWith("**") && token.endsWith("**") && token.length > 4;
      const value = bold ? token.slice(2, -2) : token;
      if (lastWasCite && /[\p{L}\p{N}]/u.test(value)) claim = "";
      if (value.trim()) lastWasCite = false;
      claim += value;
      parts.push({ type: bold ? "bold" : "text", text: value });
    }
    return { bullet, parts };
  });
}

/**
 * Drops a stock opening such as "Based on the provided documents," so the answer starts with the answer.
 * While text is still arriving, returns "" until it's clear whether there is such an opening.
 */
export function dropOpener(text, done = true) {
  if (!done && text.length < 60 && /^\s*(b|a)/i.test(text) && !/[,:.\n]/.test(text)) return "";
  const rest = text.replace(/^\s*(?:based on|according to) the (?:provided |given )?(?:documents?|sources?)(?: provided)?\s*[,:]\s*/i, "");
  return rest === text || !rest ? text : rest.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}
