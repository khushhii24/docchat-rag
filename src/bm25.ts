// Okapi BM25. k1 caps how much repeated terms add, b controls the length penalty.
// idf uses the ln(1 + ...) form so it never goes negative.

const STOPWORDS = new Set(
  ("a an and are as at be but by can do does for from has have how i if in is it its " +
    "me my of on or our so that the their them there these this to was we what when " +
    "where which who why will with you your").split(" "),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(stem)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

// just plurals, a real stemmer felt like overkill here
export function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

export class Bm25Index {
  private readonly k1: number;
  private readonly b: number;
  private readonly termFreqs: Map<string, number>[];
  private readonly lengths: number[];
  private readonly docFreq = new Map<string, number>();
  private readonly avgLength: number;

  constructor(documents: string[], options: Bm25Options = {}) {
    this.k1 = options.k1 ?? 1.2;
    this.b = options.b ?? 0.75;
    this.termFreqs = documents.map((doc) => {
      const tf = new Map<string, number>();
      for (const t of tokenize(doc)) tf.set(t, (tf.get(t) ?? 0) + 1);
      return tf;
    });
    this.lengths = this.termFreqs.map((tf) => [...tf.values()].reduce((a, n) => a + n, 0));
    for (const tf of this.termFreqs) {
      for (const t of tf.keys()) this.docFreq.set(t, (this.docFreq.get(t) ?? 0) + 1);
    }
    const total = this.lengths.reduce((a, n) => a + n, 0);
    this.avgLength = documents.length ? total / documents.length : 0;
  }

  get size(): number {
    return this.termFreqs.length;
  }

  idf(term: string): number {
    const df = this.docFreq.get(term) ?? 0;
    return Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
  }

  scores(query: string): number[] {
    const terms = [...new Set(tokenize(query))];
    return this.termFreqs.map((tf, i) => {
      const norm = this.k1 * (1 - this.b + (this.b * this.lengths[i]) / (this.avgLength || 1));
      let score = 0;
      for (const t of terms) {
        const f = tf.get(t);
        if (f) score += (this.idf(t) * f * (this.k1 + 1)) / (f + norm);
      }
      return score;
    });
  }
}
