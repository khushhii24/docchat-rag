import { GoogleGenAI } from "@google/genai";
import { normalize } from "./vectorStore.js";

export interface Embedder {
  readonly model: string;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export interface ChatModel {
  stream(systemPrompt: string, userPrompt: string): AsyncIterable<string>;
}

const BATCH_SIZE = 50;

export class GeminiEmbedder implements Embedder {
  constructor(
    private ai: GoogleGenAI,
    readonly model: string,
    private dimensions: number,
    private attempts = 6,
  ) {}

  private async embed(texts: string[], taskType: string): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const res = await withRetry(() =>
        this.ai.models.embedContent({
          model: this.model,
          contents: batch,
          config: { taskType, outputDimensionality: this.dimensions },
        }),
        this.attempts,
      );
      const vectors = res.embeddings?.map((e) => e.values ?? []) ?? [];
      if (vectors.length !== batch.length || vectors.some((v) => v.length === 0)) {
        throw new Error(`Embedding API returned ${vectors.length} vectors for ${batch.length} texts`);
      }
      // Reduced-dimension Gemini embeddings are not unit length, so normalize them.
      out.push(...vectors.map(normalize));
    }
    return out;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts, "RETRIEVAL_DOCUMENT");
  }

  async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([text], "RETRIEVAL_QUERY"))[0];
  }
}

export class GeminiChat implements ChatModel {
  constructor(
    private ai: GoogleGenAI,
    private model: string,
    private attempts = 6,
    private temperature = 0.2,
  ) {}

  async *stream(systemPrompt: string, userPrompt: string): AsyncIterable<string> {
    const response = await withRetry(() =>
      this.ai.models.generateContentStream({
        model: this.model,
        contents: userPrompt,
        config: { systemInstruction: systemPrompt, temperature: this.temperature },
      }),
      this.attempts,
    );
    for await (const chunk of response) {
      if (chunk.text) yield chunk.text;
    }
  }
}

// 429 / 5xx only. Free-tier quotas reset per minute, so rate limits get a longer wait.
export async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      const retryable = status === 429 || (status !== undefined && status >= 500);
      if (!retryable || attempt >= attempts) throw err;
      const delay = status === 429 ? Math.min(60_000, 5000 * 2 ** (attempt - 1)) : 1000 * 2 ** (attempt - 1);
      console.warn(`Gemini API error ${status}, retrying in ${delay} ms...`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

export function createGemini(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}
