import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";

/** One page of a PDF, or a whole text/markdown file. */
export interface SourcePage {
  source: string; // path relative to the docs folder, e.g. "handbook.pdf"
  page?: number; // 1-based page number for PDFs
  text: string;
}

const TEXT_EXTENSIONS = new Set([".md", ".txt"]);

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else files.push(full);
  }
  return files.sort();
}

// PDFs (two-column papers especially) break words across lines: "ef-\nficient".
// Rejoin when a lowercase letter follows the break. This also merges a few real
// hyphenated words ("dual-\nencoder" -> "dualencoder"), which is the lesser evil for search.
export function cleanPdfText(text: string): string {
  return text.replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2");
}

async function parsePdf(source: string, bytes: Uint8Array): Promise<SourcePage[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes)); // a copy, pdf.js takes the buffer over
  const { text } = await extractText(pdf, { mergePages: false });
  return text
    .map((pageText, i) => ({ source, page: i + 1, text: cleanPdfText(pageText) }))
    .filter((p) => p.text.trim().length > 0);
}

export function isSupported(name: string): boolean {
  const ext = path.extname(name).toLowerCase();
  return ext === ".pdf" || TEXT_EXTENSIONS.has(ext);
}

/** Text of one supported file. Empty if there is no text in it, e.g. a scanned PDF. */
export async function parseDocument(source: string, bytes: Uint8Array): Promise<SourcePage[]> {
  if (path.extname(source).toLowerCase() === ".pdf") return parsePdf(source, bytes);
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe; // Notepad's "Unicode" files
  const text = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes);
  return text.trim() ? [{ source, text }] : [];
}

/** Reads every .pdf, .md and .txt file under `dir` (recursively). */
export async function loadDocuments(dir: string): Promise<SourcePage[]> {
  const pages: SourcePage[] = [];
  for (const file of await listFiles(dir)) {
    const source = path.relative(dir, file).split(path.sep).join("/");
    if (isSupported(file)) pages.push(...(await parseDocument(source, await readFile(file))));
  }
  return pages;
}
