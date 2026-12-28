import { createApp } from "./app.js";
import { config, requireApiKey } from "./config.js";
import { createGemini, GeminiChat, GeminiEmbedder } from "./gemini.js";
import { loadDocuments } from "./loaders.js";
import { RagPipeline } from "./rag.js";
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
  const rag = new RagPipeline(
    createRetriever(config.retriever, store, embedder, { denseWeight: config.hybridDenseWeight }),
    new GeminiChat(ai, config.chatModel, CHAT_ATTEMPTS),
    { topK: config.topK, minScore: config.minScore },
  );

  // Only files that were indexed: a new file in the folder isn't searchable until the next ingest.
  const indexed = new Set(store.chunks.map((c) => c.source));
  const documents = (await loadDocuments(config.docsDir).catch(() => [])).filter((d) => indexed.has(d.source));

  const app = createApp(rag, {
    documents,
    info: {
      files: indexed.size,
      chunks: store.size,
      retriever: config.retriever,
      chatModel: config.chatModel,
      embedModel: config.embedModel,
      note: config.demoNote,
    },
    perMinute: config.rateLimitPerMinute,
    perDay: config.rateLimitPerDay,
    trustProxy: config.trustProxy,
  });

  app.listen(config.port, () => {
    console.log(`DocChat is running at http://localhost:${config.port} (${store.size} chunks indexed)`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
