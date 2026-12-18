# DocChat

Ask questions about your own PDFs and notes. DocChat finds the relevant passages, sends them to Gemini, and streams back an answer that cites the file and page each claim came from. If nothing in the documents is relevant, it tells you that instead of guessing.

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

`docs/` has two small sample files about a made-up company. Put your own PDFs, `.md` or `.txt` files there and run `npm run ingest` again. Only new or changed chunks get re-embedded, because each chunk is stored with a hash of its text.

## How it works

Ingest: PDFs are read page by page (with [unpdf](https://github.com/unjs/unpdf)) so answers can cite page numbers. Text is cut into ~900-character chunks with 150 characters of overlap, preferring paragraph and sentence breaks. Chunks are embedded with `gemini-embedding-001` at 768 dimensions and saved to `storage/index.json`.

Query: the question (plus the previous user turn, so short follow-ups work) goes to one of three retrievers, set with `RETRIEVER` in `.env`:

- `dense`: cosine similarity on the embeddings. This is the default.
- `bm25`: keyword search, implemented in `src/bm25.ts`. Better for exact things like codes, names and numbers.
- `hybrid`: both, merged with reciprocal rank fusion (k = 60).

If the best chunk's cosine score is under `MIN_SCORE` (0.45), the app replies "not found" without calling the model at all. Otherwise the top 4 chunks go into the prompt wrapped in `<source>` tags, with an instruction to treat them as data. That's a basic guard against prompt injection from document text.

## Evaluation

`eval/questions.json` has labelled questions: each answerable one names the file and an exact phrase that has to appear in a retrieved chunk. A few are deliberately unanswerable, to check that the app refuses them.

```bash
npm run eval                                  # all retrievers (needs the API key)
npm run eval -- --retrievers bm25             # no key needed
npm run eval -- --chunks 400:80,900:150,1500:200
```

It reports hit@1, recall@k, MRR and nDCG@k, each with a 95% bootstrap confidence interval, and writes a markdown report to `eval/results/latest.md`. When comparing two setups it uses a paired bootstrap over the same questions, so a difference is only called real when its interval doesn't include zero. Embeddings are cached in `storage/`, so trying different chunk sizes is cheap after the first run.

`--save-baseline` stores the current results and `--gate eval/baseline.json` exits with an error if recall or nDCG dropped. The 95% interval of the drop has to sit entirely below zero, so a single question flipping won't fail the build.

### Results on ML papers

The two sample docs in `docs/` are too small to tell retrievers apart, so the real test set is 11 arXiv papers (Transformer, BERT, Sentence-BERT, DPR, ColBERT, RAG, LoRA, HyDE, Lost in the Middle, RAGAS, Self-RAG): 177 pages, about 100k words. `eval/papers-questions.json` has 100 questions: 88 answerable (44 asking for an exact fact, 44 reworded so they avoid the paper's wording) and 12 that none of the papers answer. The PDFs aren't in the repo; `npm run fetch-corpus` downloads them from arXiv.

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

Dense and hybrid numbers are next. The free Gemini tier allows 1000 embedding texts a day, so the cache saves as it goes and the run is spread over a few days.

## Settings

All in `.env` (see `.env.example`): `GEMINI_API_KEY`, `CHAT_MODEL`, `EMBED_MODEL`, `EMBED_DIM`, `RETRIEVER`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `TOP_K`, `MIN_SCORE`, `PORT`.

## Code layout

```
src/
  loaders.ts, chunker.ts, corpus.ts   reading files and chunking
  gemini.ts                           embedding + streaming chat clients, retries on 429/5xx
  vectorStore.ts                      JSON-backed vector store, brute-force cosine search
  bm25.ts, retrieval.ts               keyword search, retrievers, rank fusion, relevance gate
  rag.ts                              prompt building and answer streaming
  server.ts                           Express API (SSE) + static UI in public/
  ingest.ts                           indexing CLI
  metrics.ts, evaluate.ts, eval.ts    metrics, bootstrap CIs, eval runner
  embedCache.ts                       on-disk embedding cache for eval
tests/                                Vitest, uses fake embedders so no key is needed
```

`npm test` runs the tests and `npm run typecheck` type-checks the project.

## Why no vector database

For a few thousand chunks, looping over an array is fast enough and needs no setup. `VectorStore.search()` is small enough to swap for pgvector or Qdrant if the corpus grows.

## Next

- Dense and hybrid results on the papers
- Reranking the top results
- Scoring the answers too, not just retrieval (citation accuracy, refusals)

## License

MIT
