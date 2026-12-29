# DocChat

[![CI](https://github.com/khushhii24/docchat-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/khushhii24/docchat-rag/actions/workflows/ci.yml)

Ask questions about your own PDFs and notes. DocChat finds the relevant passages, sends them to Gemini, and streams back an answer that cites the file and page each claim came from. If nothing in the documents is relevant, it tells you that instead of guessing.

![An answer about working from another country on the left. On the right, the employee handbook is open with the matching sentence lit up and underlined in red.](.github/screenshot.jpg)

Clicking a source number opens the document and lights up the closest matching sentence, so every answer can be checked.

It doesn't use LangChain or a vector database. The chunker, vector search, BM25, rank fusion and eval metrics are all plain TypeScript in `src/`, which makes it easy to see what each step does. The only external AI service is the Gemini API, for embeddings and chat.

Stack: TypeScript, Node.js, Express, Gemini API, Vitest.

## Running it

You need Node 20+ and a free Gemini key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/khushhii24/docchat-rag.git
cd docchat-rag
npm install
cp .env.example .env   # paste your key into GEMINI_API_KEY
npm run ingest         # indexes everything in ./docs
npm start              # http://localhost:3000
```

To ask about your own files, click **Add documents** (or the + in the question box) or drag them onto the page, as many at once as you like (PDF, `.md` or `.txt`, up to 20 MB each). They join the current chat. **New chat** opens a page where you add files or tick the documents that chat should answer from. Any document can also be left out of a chat, or brought back in. Files are saved in `storage/uploads.json` on your computer, and their text is sent to the Gemini API to be embedded and to answer questions. Long PDFs can take a few minutes on the free tier because of its per-minute limits.

Everyone who can open the site sees the added files, so `render.yaml` turns this off for the public demo (`ALLOW_UPLOADS=false`).

`docs/` has two small sample files about a made-up company. You can also put files there and run `npm run ingest` again. Only new or changed chunks get re-embedded, because each chunk is stored with a hash of its text.

## How it works

Ingest: PDFs are read page by page (with [unpdf](https://github.com/unjs/unpdf)) so answers can cite page numbers. Text is cut into ~900-character chunks with 150 characters of overlap, preferring paragraph and sentence breaks. Chunks are embedded with `gemini-embedding-001` at 768 dimensions and saved to `storage/index.json`.

Query: the question goes to one of three retrievers, set with `RETRIEVER` in `.env`:

- `dense`: cosine similarity on the embeddings. This is the default.
- `bm25`: keyword search, implemented in `src/bm25.ts`. Better for exact things like codes, names and numbers.
- `hybrid`: both, merged with reciprocal rank fusion (k = 60).

With `RERANK=true`, search returns 20 passages instead of 4 and the chat model picks the best 4 before answering (`src/rerank.ts`). If that call fails, takes over 8 seconds or replies with nonsense, the normal search order is used.

In a conversation it searches twice, with and without the previous question, and takes turns between the two result lists. The first search handles follow-ups like "what about interns?", the second handles a change of topic.

If the best chunk's cosine score is under `MIN_SCORE` (0.45), the app replies "not found" without calling the model at all. Otherwise the top 4 chunks go into the prompt wrapped in `<source>` tags, with an instruction to treat them as data. That's a basic guard against prompt injection from document text.

## Evaluation

`eval/questions.json` has labelled questions: each answerable one names the file and an exact phrase that has to appear in a retrieved chunk. A few are deliberately unanswerable, to check that the app refuses them.

```bash
npm run eval                                  # all retrievers (needs the API key)
npm run eval -- --retrievers bm25             # no key needed
npm run eval -- --chunks 400:80,900:150,1500:200
npm run eval:answers -- --split test --min-score 0.72   # asks the chat model, scores its replies
```

It reports hit@1, recall@k, MRR and nDCG@k, each with a 95% bootstrap confidence interval, and writes a markdown report to `eval/results/latest.md`. When comparing two setups it uses a paired bootstrap over the same questions, so a difference is only called real when its interval doesn't include zero. Embeddings are cached in `storage/`, so trying different chunk sizes is cheap after the first run.

`--save-baseline` stores the current results and `--gate eval/baseline.json` exits with an error if recall or nDCG dropped. The 95% interval of the drop has to sit entirely below zero, so a single question flipping won't fail the build.

### Results on ML papers

The two sample docs in `docs/` are too small to tell retrievers apart, so the real test set is 11 arXiv papers (Transformer, BERT, Sentence-BERT, DPR, ColBERT, RAG, LoRA, HyDE, Lost in the Middle, RAGAS, Self-RAG): 177 pages, about 100k words. `eval/papers-questions.json` has 120 questions: 88 answerable (44 asking for an exact fact, 44 reworded so they avoid the paper's wording) and 32 that none of the papers answer (12 in the first version, 20 added later; the tables below that say "100 questions" are from the first version). The PDFs aren't in the repo; `npm run fetch-corpus` downloads them from arXiv.

```bash
npm run fetch-corpus
npm run eval -- --docs corpus/papers --questions eval/papers-questions.json --retrievers bm25 --chunks 400:80,900:150,1500:200
```

BM25 so far (recall@4, 95% CI):

| Chunk size | All 88 | Exact-fact questions | Reworded questions |
|---|---|---|---|
| 400 chars | 0.32 [0.22, 0.42] | 0.55 | 0.09 |
| 900 chars | 0.52 [0.42, 0.63] | 0.71 | 0.34 |
| 1500 chars | 0.60 [0.50, 0.71] | 0.80 | 0.41 |

What this shows:

- Bigger chunks help BM25 (+0.28 recall from 400 to 1500, interval well above zero). Part of that is simply that four big chunks hold more text than four small ones, so a fairer test would fix the total amount of text.
- Keyword search misses most reworded questions. That gap is what dense embeddings are meant to close.
- BM25 refused 0 of the 12 unanswerable questions, because some word always matches. Only the dense score is on a fixed scale, so that's what the refusal check uses.

Dense vs BM25 vs hybrid at 1500-character chunks (recall@4, 95% CI):

| Retriever | All 88 | Exact-fact | Reworded | MRR |
|---|---|---|---|---|
| Dense (Gemini embeddings) | **0.72** [0.61, 0.81] | 0.73 | **0.70** | 0.49 |
| BM25 | 0.60 [0.50, 0.71] | **0.80** | 0.41 | 0.38 |
| Hybrid (RRF, k=60) | 0.67 [0.57, 0.76] | 0.77 | 0.57 | 0.46 |

- Embeddings fix the reworded-question gap: 0.70 vs 0.41 for BM25.
- Hybrid did **not** beat dense here. Equal-weight rank fusion pulls in BM25's misses on reworded questions, and the difference from dense (-0.045) is inside the noise. BM25 still wins on exact facts (numbers, hyperparameters), so a weighted fusion or a reranker is the next thing to try rather than plain RRF.
- The refusal threshold of 0.45 was set on the two toy docs and is far too low for papers on one topic: dense refused 0 of the 12 unanswerable questions. Sweeping it on cached embeddings:

| MIN_SCORE | Unanswerable refused | Answerable wrongly refused |
|---|---|---|
| 0.60 | 0% | 0% |
| 0.65 | 17% | 0% |
| 0.70 | 58% | 1% |
| 0.75 | 92% | 26% |

  0.70 looks like the best trade-off, but it was picked on the same 100 questions, so it is optimistic. A held-out set of questions would give an honest number.

### Tuning on one half, reporting on the other

Picking settings on the same questions you report on flatters the result, so the questions are now split in two by a hash of their id: 56 "dev" questions for tuning and 44 "test" questions for reporting (`--split dev|test`). All of this ran on cached embeddings.

**Weighted fusion.** Hybrid now takes a dense weight (`HYBRID_DENSE_WEIGHT`, 0.5 = plain RRF). On dev:

| Retriever | recall@4 | MRR | nDCG@4 |
|---|---|---|---|
| dense | **0.77** | 0.49 | **0.55** |
| hybrid, weight 0.5 (plain RRF) | 0.69 | 0.44 | 0.49 |
| hybrid, weight 0.7 | 0.71 | 0.49 | 0.53 |
| hybrid, weight 0.8 / 0.9 | 0.71 | 0.49 | 0.53 |

Leaning towards dense fixes most of what plain RRF lost, but still doesn't beat dense alone. On the 44 test questions dense, BM25 and hybrid at 0.7 are within 0.03 of each other and none of the differences is significant (dense recall@4 is 0.65 there; the test half happens to be harder). So dense stays the default. On this corpus the keyword list adds noise faster than it adds the exact-term matches it is good at.

**Refusal threshold.** Swept on dev only: 0.70 refused 6 of 8 unanswerable questions and 0.72 refused 7 of 8, both without refusing any answerable question; 0.73 started refusing real ones. Chosen: 0.72. On the test half that gives:

| MIN_SCORE 0.72, dense | Result |
|---|---|
| Unanswerable correctly refused | 3 of 4 |
| Answerable wrongly refused | 2 of 40 (5%) |

Only 4 unanswerable questions landed in the test half, so the refusal number is very rough; more unanswerable questions are the obvious next addition. The default in `.env.example` stays at 0.45 because the right value depends on the documents: papers on one topic score everything higher than a mixed folder would.

**20 more unanswerable questions.** Written after 0.72 was chosen, so all of them are unseen. Dense at 0.72 refused **12 of 20**. The pattern in what got through is the useful part:

| Refused (nothing close in the papers) | Answered anyway (a near-miss in the papers) |
|---|---|
| GraphRAG, Mamba, KIVI, Gemini 1.5 context, ColPali, MTEB leaderboard, ViT patch size, semantic chunking | DoRA (landed on LoRA), PLAID (ColBERT), Sentence-T5 (Sentence-BERT), grouped-query attention (Transformer), Corrective RAG and monoT5 (Self-RAG), late chunking, RAG-Fusion |

A similarity threshold can tell "nothing about this here" from "something about this here", but not "a similar method" from "this method": a question about DoRA is genuinely close to the LoRA paper. Those cases have to be caught at the answer step, where the prompt tells the model to say it couldn't find the answer. Answer-level evaluation (below) measures that.

Across all 32 unanswerable questions, 0.72 refuses 69% and wrongly refuses 2 of 88 answerable ones (2%).

The free Gemini tier allows 1000 embedding texts a day, so the embedding cache saves as it goes; 400 and 900-character runs for dense and hybrid will follow.

### Scoring the answers, not just retrieval

`npm run eval:answers` sends every question to the chat model (gemini-3.5-flash-lite, top 4 dense chunks at 1500 characters), including the ones the relevance gate would block, so the gate and the model can be scored separately. Replies are cached, so re-scoring is free.

**Unanswerable questions (all 32).** The model said it couldn't find the answer for **32 of 32**, including every near-miss the threshold let through: asked about DoRA with LoRA passages in front of it, it replied that it could not find information about DoRA. With this prompt and model, the gate isn't what stops off-topic questions; the instruction is.

**Test half (40 answerable, 12 unanswerable):**

| | Model alone | Gate + model |
|---|---|---|
| Unanswerable refused | 12 of 12 | 12 of 12 |
| Answerable wrongly refused | 3 of 40 (8%) | 3 of 40 (8%) |
| Answer cites a source that holds the answer | 68% [51, 81] | |
| ...when that source was retrieved at all | 96% [88, 100] | |

So citations are accurate when retrieval does its job; nearly all the missing citation accuracy is retrieval missing the passage. What the model does then is the weak spot: in 11 of 40 answerable questions the right passage wasn't among the four, and instead of refusing, the model answered from whatever was there. Some of those answers are fine (the fact also appears in another passage), some are incomplete, and one is wrong: DPR's passages are 100 *words*, and the model said 100 *tokens*. Refusing well on off-topic questions doesn't mean refusing when the evidence is merely thin.

Two of the three false refusals were the gate and the model agreeing the passages didn't help, which is what should happen when retrieval misses. The third (Self-RAG's training hyperparameters) had the right paper retrieved but not the table, so the model was being honest.

### Reranking

On the 88 answerable questions, dense search puts the right passage in the top 4 for 63 and in the top 20 for 79. So most misses are ranking mistakes, which a second look can fix. The reranker shows the chat model 20 passages next to the question and keeps the 4 it picks. The settings were fixed on the dev half before the test half was run.

| 1500-character chunks | Dense | Dense + rerank | Difference (95% CI) |
|---|---|---|---|
| Dev recall@4 (48 questions) | 0.77 | 0.94 | +0.17 [+0.06, +0.27] |
| **Test recall@4 (40 questions)** | 0.65 | **0.80** | +0.15 [+0.05, +0.25] |
| Test, right passage ranked first | 0.40 | 0.65 | |
| Test MRR | 0.50 | 0.72 | +0.22 [+0.11, +0.34] |

On the same test questions, answers citing a source that holds the answer went from 68% [51, 81] to 81% [68, 92]. Refusals didn't change: 12 of 12 unanswerable questions refused, 3 of 40 answerable ones wrongly refused.

What it doesn't fix:

- 6 of the 40 test questions have the right passage outside the top 20, so the reranker never sees it.
- The "100 tokens" mistake about DPR is still there, because that passage is still missed.
- It adds a second model call per question: typically 1 to 2 seconds (3.9 at worst in 8 timed calls), and it uses the free quota faster. That's why it is off by default.

```bash
npm run eval -- --docs corpus/papers --questions eval/papers-questions.json --chunks 1500:200 --retrievers dense --split test --rerank 20
```

## Settings

All in `.env` (see `.env.example`): `GEMINI_API_KEY`, `CHAT_MODEL`, `EMBED_MODEL`, `EMBED_DIM`, `RETRIEVER`, `HYBRID_DENSE_WEIGHT`, `RERANK`, `RERANK_CANDIDATES`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `TOP_K`, `MIN_SCORE`, `PORT`, `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_PER_DAY`, `TRUST_PROXY`, `ALLOW_UPLOADS`, `DEMO_NOTE`.

The server allows 10 questions a minute per visitor and 200 a day in total, so a public demo can't burn through the API quota. The counts are kept in memory and reset when the server restarts. `render.yaml` has the settings for hosting it on Render: the index is built during the deploy, and the key is entered in Render's dashboard.

## Code layout

```
src/
  loaders.ts, chunker.ts, corpus.ts   reading files and chunking
  gemini.ts                           embedding + streaming chat clients, retries on 429/5xx
  vectorStore.ts                      JSON-backed vector store, brute-force cosine search
  bm25.ts, retrieval.ts               keyword search, retrievers, rank fusion, relevance gate
  rerank.ts                           second look: the chat model picks the best 4 of 20
  library.ts                          documents added from the page, on top of the indexed ones
  rag.ts                              prompt building and answer streaming
  app.ts, rateLimit.ts                Express API (SSE), documents, question limits
  server.ts                           loads the index and starts the app
  ingest.ts                           indexing CLI
  metrics.ts, evaluate.ts, eval.ts    metrics, bootstrap CIs, eval runner
  embedCache.ts                       on-disk embedding cache for eval
  chatCache.ts                        on-disk reply cache for eval
  answers.ts, answerEval.ts           answer-level eval: refusals, citation accuracy
public/                               the page: chat on the left, highlighted source document on the right
tests/                                Vitest, uses fake embedders so no key is needed
```

`npm test` runs the tests and `npm run typecheck` type-checks the project.

## Why no vector database

For a few thousand chunks, looping over an array is fast enough and needs no setup. `VectorStore.search()` is small enough to swap for pgvector or Qdrant if the corpus grows.

## Next

- Picking MIN_SCORE from a sample of the user's own documents
- Making the model refuse when retrieval missed: a check that the answer is actually supported by a cited passage

## License

MIT
