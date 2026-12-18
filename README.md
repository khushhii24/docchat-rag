# DocChat: chat with your documents (RAG)

DocChat is a retrieval-augmented generation (RAG) chatbot. Drop PDFs, Markdown or text files into a folder, and ask questions about them in a web chat. Every answer is grounded in your documents and cites the file and page it came from. If the documents don't cover a question, DocChat says so instead of guessing.

Built with **TypeScript, Node.js, Express and the Google Gemini API** (embeddings + chat).

## Features

- **Cited answers**: each statement links back to a numbered source (`[1]`, `[2]`) with file name and PDF page.
- **Grounded by design**: if no chunk passes the similarity threshold, the app answers "not found" *without calling the LLM*, so it cannot make something up.
- **Streaming responses** over server-sent events, shown token by token in the browser.
- **Follow-up questions**: recent conversation turns are used for both retrieval and the prompt.
- **Incremental indexing**: chunks are hashed (SHA-256), so re-running ingestion only embeds new or changed text.
- **Prompt-injection guard**: retrieved text is wrapped in `<source>` tags and the model is told to treat it as data, never as instructions.
- **Retrieval evaluation**: `npm run eval` reports hit@1, hit@k and MRR on a labelled question set.
- **Tested**: 23 unit tests (Vitest) for chunking, vector search, and the RAG pipeline with fake models, so no API key is needed to run them.

## How it works

```mermaid
flowchart LR
  subgraph Ingestion ["npm run ingest"]
    A[PDF / MD / TXT files] --> B[Extract text per page]
    B --> C[Split into overlapping chunks]
    C --> D[Gemini embeddings]
    D --> E[(Vector index<br/>storage/index.json)]
  end
  subgraph Query ["npm start"]
    Q[User question] --> QE[Embed question]
    QE --> S[Cosine similarity search<br/>top-k above threshold]
    E --> S
    S -->|no match| N[Reply: not in documents]
    S -->|matches| P[Prompt = rules + numbered sources + question]
    P --> L[Gemini chat model]
    L --> R[Streamed answer with citations]
  end
```

1. **Load**: PDFs are read page by page with [unpdf](https://github.com/unjs/unpdf), so citations can include page numbers.
2. **Chunk**: text is split into ~900-character chunks with 150 characters of overlap. Cuts are made at paragraph, sentence or word boundaries, never mid-word.
3. **Embed**: chunks are embedded with `gemini-embedding-001` (768 dimensions, `RETRIEVAL_DOCUMENT` task type) and normalized to unit length.
4. **Store**: vectors are saved to a JSON index. Search is brute-force cosine similarity, which is fast for a few thousand chunks.
5. **Retrieve**: the question is embedded with the `RETRIEVAL_QUERY` task type, and the top 4 chunks above a 0.45 similarity score are kept.
6. **Generate**: the chunks go into the prompt as numbered sources, and the chat model streams an answer that cites them.

## Quick start

Requires Node.js 20 or newer and a free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/khushhii24/docchat-rag.git
cd docchat-rag
npm install
cp .env.example .env        # then paste your key into GEMINI_API_KEY
npm run ingest              # index the files in ./docs
npm start                   # open http://localhost:3000
```

The `docs/` folder ships with two sample documents about a fictional company (an employee handbook and a product FAQ). Replace them with your own PDFs or notes and run `npm run ingest` again.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run ingest` | Reads `./docs`, chunks and embeds the text, and saves the index |
| `npm start` | Starts the chat server on `http://localhost:3000` |
| `npm run dev` | Same, restarting on code changes |
| `npm run eval` | Measures retrieval quality on `eval/questions.json` |
| `npm test` | Runs the unit tests (no API key needed) |
| `npm run typecheck` | Type-checks the project |
| `npm run models` | Lists the Gemini models your key can use |

## Evaluating retrieval

`eval/questions.json` holds 16 questions, each labelled with the file and the exact passage that answers it. `npm run eval` embeds each question and checks where that passage ranks:

- **hit@1**: the best result contains the answer
- **hit@k**: the answer is somewhere in the top k results
- **MRR** (mean reciprocal rank): 1.0 means the answer is always ranked first

Use it to compare settings: change `CHUNK_SIZE`, `CHUNK_OVERLAP` or `EMBED_MODEL` in `.env`, run `npm run ingest`, then `npm run eval`.

## Configuration

All settings live in `.env` (see `.env.example`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `GEMINI_API_KEY` | none | Required |
| `CHAT_MODEL` | `gemini-flash-latest` | Model that writes the answers |
| `EMBED_MODEL` | `gemini-embedding-001` | Model that creates the embeddings |
| `EMBED_DIM` | `768` | Embedding size |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | `900` / `150` | Chunk length and overlap, in characters |
| `TOP_K` | `4` | Chunks sent to the model per question |
| `MIN_SCORE` | `0.45` | Minimum cosine similarity for a chunk to count as relevant |

## Project structure

```
src/
  config.ts       settings from .env
  loaders.ts      reads PDF (per page), Markdown and text files
  chunker.ts      splits text into overlapping chunks at natural boundaries
  gemini.ts       Gemini embedding + streaming chat clients, retry with backoff
  vectorStore.ts  normalized vectors, cosine search, JSON persistence
  rag.ts          retrieval, prompt building, grounded answer streaming
  ingest.ts       indexing CLI with hash-based incremental updates
  server.ts       Express API (validated input, SSE streaming) + static UI
  eval.ts         retrieval metrics: hit@1, hit@k, MRR
public/index.html chat UI with streaming and source chips
tests/            Vitest unit tests with fake embedder and LLM
eval/             labelled evaluation questions
docs/             sample documents (replace with your own)
```

## Design choices

- **Why no vector database?** For a personal document set, a normalized in-memory array with dot-product search is simple, fast and has no setup. The `VectorStore` class keeps the same `search()` interface, so it can be swapped for pgvector, Chroma or Qdrant later.
- **Why skip the LLM when nothing matches?** The most common RAG failure is a confident answer built from unrelated context. Refusing at the retrieval step is cheaper and more reliable than asking the model to refuse.
- **Why different task types for documents and questions?** Gemini embeddings are tuned for asymmetric search when documents use `RETRIEVAL_DOCUMENT` and queries use `RETRIEVAL_QUERY`.

## Ideas for next steps

- Hybrid search (BM25 keyword search + vectors) for exact terms like product codes
- Re-ranking the top 20 results with a cross-encoder or the LLM
- File upload from the browser
- Answer-quality evaluation (faithfulness, relevance) with an LLM judge

## License

MIT. See [LICENSE](LICENSE).
