// npm run eval:answers [-- --questions eval/papers-questions.json --docs corpus/papers --chunks 1500:200 --split test --min-score 0.72 --rerank 20]
// Asks the chat model every question (even ones the relevance gate would block) and scores the replies:
// does it refuse when the papers can't answer, and does it cite a source that really holds the answer?
// Replies are cached in storage/answer-cache.json so a rerun or a quota stop costs nothing extra.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { scoreAnswers, type AnswerRecord, type AnswerMetrics } from "./answers.js";
import { CachedChat } from "./chatCache.js";
import { config, requireApiKey } from "./config.js";
import { buildChunks } from "./corpus.js";
import { CachedEmbedder } from "./embedCache.js";
import { isAnswerable, isRelevant, questionSplit, type EvalCase } from "./evaluate.js";
import { createGemini, GeminiChat, GeminiEmbedder } from "./gemini.js";
import { loadDocuments } from "./loaders.js";
import type { Estimate } from "./metrics.js";
import { buildPrompt, SYSTEM_PROMPT } from "./rag.js";
import { Reranker } from "./rerank.js";
import { createRetriever, passesRelevanceGate } from "./retrieval.js";
import { VectorStore } from "./vectorStore.js";

const { values: args } = parseArgs({
  options: {
    questions: { type: "string", default: "eval/papers-questions.json" },
    docs: { type: "string", default: "corpus/papers" },
    chunks: { type: "string", default: "1500:200" },
    split: { type: "string" },
    "min-score": { type: "string" },
    rerank: { type: "string" }, // candidates for the reranker
    "unanswerable-only": { type: "boolean", default: false },
    cache: { type: "string", default: "storage/answer-cache.json" },
    out: { type: "string", default: "eval/results/answers" },
  },
});

const pct = (e: Estimate) => `${(e.mean * 100).toFixed(0)}% [${(e.low * 100).toFixed(0)}, ${(e.high * 100).toFixed(0)}]`;

function render(m: AnswerMetrics, minScore: number, model: string, note: string): string {
  return [
    `# Answer-level evaluation`,
    ``,
    `Chat model: ${model} · relevance gate MIN_SCORE=${minScore} · ${note}`,
    ``,
    `| Measure | Model alone (gate off) | Full system (gate + model) |`,
    `|---|---|---|`,
    `| Refuses unanswerable questions (n=${m.unanswerable}) | ${pct(m.modelRefusesUnanswerable)} | ${pct(m.systemRefusesUnanswerable)} |`,
    `| Wrongly refuses answerable questions (n=${m.answerable}) | ${pct(m.modelFalseRefusals)} | ${pct(m.systemFalseRefusals)} |`,
    ``,
    `Answers that cite a source which really contains the answer: ${pct(m.citationCorrect)} (answered, answerable questions only).`,
    `When the right passage was among the sources, the answer cited it: ${pct(m.citationCorrectWhenRetrieved)}.`,
    `Answered although no retrieved source held the answer (worth reading by hand): ${m.answeredWithoutRightPassage}.`,
    `Citations pointing at a source number that was never given: ${m.citationsOutOfRange}.`,
    ``,
    `Brackets are 95% bootstrap confidence intervals.`,
    ``,
  ].join("\n");
}

async function main() {
  const apiKey = requireApiKey();
  const minScore = args["min-score"] ? Number(args["min-score"]) : config.minScore;
  const [size, overlap] = args.chunks!.split(":").map(Number);

  const all = JSON.parse(await readFile(args.questions!, "utf8")) as EvalCase[];
  let cases = args.split ? all.filter((c) => questionSplit(c.id) === args.split) : all;
  if (args["unanswerable-only"]) cases = cases.filter((c) => !isAnswerable(c));
  console.log(`${cases.length} questions (${cases.filter((c) => !isAnswerable(c)).length} unanswerable)`);

  const ai = createGemini(apiKey);
  const embedder = await CachedEmbedder.open(
    new GeminiEmbedder(ai, config.embedModel, config.embedDim),
    "storage/embed-cache.json",
    `dim${config.embedDim}`,
  );
  const pending = buildChunks(await loadDocuments(args.docs!), size, overlap);
  const vectors = await embedder.embedDocuments(pending.map((c) => c.text));
  await embedder.save();
  const store = new VectorStore(pending.map((c, i) => ({ ...c, embedding: vectors[i] })), config.embedModel);
  const retriever = createRetriever("dense", store, embedder);
  const chat = new GeminiChat(ai, config.chatModel);

  const candidates = args.rerank ? Number(args.rerank) : 0;
  const rerankChat = await CachedChat.open(new GeminiChat(ai, config.chatModel, 6, 0), "storage/rerank-cache.json", config.chatModel);
  const reranker = candidates ? new Reranker(rerankChat, candidates, 10 * 60_000) : undefined;

  const cache: Record<string, string> = existsSync(args.cache!) ? JSON.parse(await readFile(args.cache!, "utf8")) : {};
  const records: AnswerRecord[] = [];
  let calls = 0;

  for (const [i, c] of cases.entries()) {
    const found = await retriever.retrieve(c.question, reranker ? candidates : config.topK);
    const hits = reranker ? await reranker.rerank(c.question, found, config.topK) : found;
    const key = `${config.chatModel}|${size}:${overlap}|${reranker ? `rerank${candidates}|` : ""}${c.id}`;
    if (cache[key] === undefined) {
      let text = "";
      for await (const t of chat.stream(SYSTEM_PROMPT, buildPrompt(c.question, hits))) text += t;
      cache[key] = text;
      calls++;
      if (calls % 10 === 0) await writeFile(args.cache!, JSON.stringify(cache, null, 1));
      process.stdout.write(`\r${i + 1}/${cases.length} answered (${calls} new model calls)`);
    }
    records.push({
      id: c.id,
      answerable: isAnswerable(c),
      gatePassed: passesRelevanceGate(found, minScore),
      answer: cache[key],
      sources: hits.map((h) => h.chunk),
    });
  }
  await mkdir(path.dirname(args.cache!), { recursive: true });
  await writeFile(args.cache!, JSON.stringify(cache, null, 1));
  if (reranker) await rerankChat.save();
  console.log(`\n${calls} new model calls, ${cases.length - calls} from cache`);

  const byId = new Map(cases.map((c) => [c.id, c]));
  const metrics = scoreAnswers(records, cases);
  const note = `${size}-char chunks, dense retrieval${reranker ? ` + rerank of ${candidates}` : ""}, top ${config.topK}${args.split ? `, ${args.split} split` : ""}`;
  const report = render(metrics, minScore, config.chatModel, note);
  await mkdir(args.out!, { recursive: true });
  await writeFile(path.join(args.out!, "latest.md"), report);
  await writeFile(path.join(args.out!, "latest.json"), JSON.stringify({ metrics, records: records.map(({ sources, ...r }) => ({ ...r, rightPassageRetrieved: r.answerable ? sources.some((s) => isRelevant(s, byId.get(r.id)!)) : null })) }, null, 2));
  console.log(`\n${report}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
