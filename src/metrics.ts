// Retrieval metrics + bootstrap CIs. With ~20-100 questions a single question
// moves the mean a lot, so raw averages on their own are misleading.

export interface QuestionScores {
  hit1: number;
  recallK: number;
  mrr: number;
  ndcgK: number;
}

export const METRIC_NAMES = ["hit1", "recallK", "mrr", "ndcgK"] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

// relevant[i] = is the i-th result relevant; totalRelevant = relevant chunks in the whole corpus (for idcg)
export function scoreRanking(relevant: boolean[], k: number, totalRelevant: number): QuestionScores {
  const top = relevant.slice(0, k);
  const first = top.indexOf(true);
  const dcg = top.reduce((sum, rel, i) => sum + (rel ? 1 / Math.log2(i + 2) : 0), 0);
  let idcg = 0;
  for (let i = 0; i < Math.min(totalRelevant, k); i++) idcg += 1 / Math.log2(i + 2);
  return {
    hit1: top[0] ? 1 : 0,
    recallK: first >= 0 ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
    ndcgK: idcg > 0 ? dcg / idcg : 0,
  };
}

// mulberry32, seeded so the CIs don't change between runs
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);

function percentile(sorted: number[], p: number): number {
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export interface Estimate {
  mean: number;
  low: number;
  high: number;
}

export function bootstrapCI(values: number[], resamples = 2000, seed = 42): Estimate {
  if (values.length === 0) return { mean: 0, low: 0, high: 0 };
  const rand = seededRandom(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(rand() * values.length)];
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return { mean: mean(values), low: percentile(means, 0.025), high: percentile(means, 0.975) };
}

// paired: bootstrap the per-question differences (b - a), not two separate CIs
export function pairedDifference(a: number[], b: number[], resamples = 2000, seed = 42): Estimate & { significant: boolean } {
  if (a.length !== b.length) throw new Error(`Paired comparison needs equal lengths (${a.length} vs ${b.length})`);
  const est = bootstrapCI(b.map((x, i) => x - a[i]), resamples, seed);
  return { ...est, significant: est.low > 0 || est.high < 0 };
}
