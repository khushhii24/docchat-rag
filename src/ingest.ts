import { config, requireApiKey } from "./config.js";
import { buildChunks } from "./corpus.js";
import { createGemini, GeminiEmbedder } from "./gemini.js";
import { loadDocuments } from "./loaders.js";
import { VectorStore } from "./vectorStore.js";

async function main() {
  const embedder = new GeminiEmbedder(createGemini(requireApiKey()), config.embedModel, config.embedDim);
  const started = Date.now();

  console.log(`Reading documents from ./${config.docsDir} ...`);
  const pages = await loadDocuments(config.docsDir);
  if (pages.length === 0) {
    console.error(`No .pdf, .md or .txt files found in ./${config.docsDir}`);
    process.exit(1);
  }
  const files = new Set(pages.map((p) => p.source));

  const pending = buildChunks(pages, config.chunkSize, config.chunkOverlap);

  // reuse vectors for unchanged chunks
  const previous = await VectorStore.load(config.indexPath);
  const sameSetup = previous.embedModel === config.embedModel && previous.dimensions === config.embedDim;
  const cache = new Map(sameSetup ? previous.chunks.map((c) => [c.hash, c.embedding]) : []);
  const toEmbed = pending.filter((c) => !cache.has(c.hash));

  console.log(
    `${files.size} files, ${pages.length} pages, ${pending.length} chunks ` +
      `(${pending.length - toEmbed.length} unchanged, ${toEmbed.length} to embed)`,
  );

  const vectors = toEmbed.length ? await embedder.embedDocuments(toEmbed.map((c) => c.text)) : [];
  toEmbed.forEach((c, i) => cache.set(c.hash, vectors[i]));

  const store = new VectorStore(
    pending.map((c) => ({ ...c, embedding: cache.get(c.hash)! })),
    config.embedModel,
  );
  await store.save(config.indexPath);

  console.log(`Saved ${store.size} chunks to ${config.indexPath} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
