import { createApp } from "./app.js";
import { config, requireApiKey } from "./config.js";
import { createGemini, GeminiChat, GeminiEmbedder } from "./gemini.js";
import { DocumentLibrary } from "./library.js";
import { loadDocuments } from "./loaders.js";
import { RagPipeline } from "./rag.js";
import { Reranker } from "./rerank.js";
import { createRetriever } from "./retrieval.js";
import { VectorStore } from "./vectorStore.js";

// someone is waiting for the answer, so give up much sooner than ingest and eval do
const CHAT_ATTEMPTS = 2;

async function main() {
  const store = await VectorStore.load(config.indexPath);
  if (store.size === 0) {
    console.error(`The index at ${config.indexPath} is empty. Run "npm run ingest" first.`);
    process.exit(1);
  }
  if (store.embedModel !== config.embedModel) {
    console.error(`The index was built with ${store.embedModel}, but EMBED_MODEL is ${config.embedModel}. Run "npm run ingest" again.`);
    process.exit(1);
  }

  const ai = createGemini(requireApiKey());
  const embedder = new GeminiEmbedder(ai, config.embedModel, config.embedDim, CHAT_ATTEMPTS);

  // Only files that were indexed: a new file in the folder isn't searchable until the next ingest.
  const indexed = new Set(store.chunks.map((c) => c.source));
  const pages = (await loadDocuments(config.docsDir).catch(() => [])).filter((d) => indexed.has(d.source));
  const library = new DocumentLibrary(store, pages, new GeminiEmbedder(ai, config.embedModel, config.embedDim), {
    file: config.uploadsPath,
    chunkSize: config.chunkSize,
    chunkOverlap: config.chunkOverlap,
    createRetriever: (s) => createRetriever(config.retriever, s, embedder, { denseWeight: config.hybridDenseWeight }),
  });
  if (config.allowUploads) await library.load();

  const rag = new RagPipeline(
    library,
    new GeminiChat(ai, config.chatModel, CHAT_ATTEMPTS),
    {
      topK: config.topK,
      minScore: config.minScore,
      // one attempt only: if it fails, the normal search order is good enough
      reranker: config.rerank ? new Reranker(new GeminiChat(ai, config.chatModel, 1, 0), config.rerankCandidates) : undefined,
    },
  );

  const app = createApp(rag, {
    library,
    allowUploads: config.allowUploads,
    info: () => ({
      files: library.list().length,
      chunks: library.chunkCount,
      retriever: config.retriever,
      chatModel: config.chatModel,
      embedModel: config.embedModel,
      note: config.demoNote,
    }),
    perMinute: config.rateLimitPerMinute,
    perDay: config.rateLimitPerDay,
    trustProxy: config.trustProxy,
  });

  app.listen(config.port, () => {
    console.log(`DocChat is running at http://localhost:${config.port} (${library.chunkCount} chunks indexed)`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
