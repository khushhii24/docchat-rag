// Downloads the papers listed in corpus/papers.json from arXiv into corpus/papers/.
// The PDFs aren't committed (arXiv's default license doesn't allow redistribution).
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

interface Paper {
  id: string;
  file: string;
  title: string;
}

const dir = "corpus/papers";
const papers = JSON.parse(await readFile("corpus/papers.json", "utf8")) as Paper[];
await mkdir(dir, { recursive: true });

for (const p of papers) {
  const out = path.join(dir, p.file);
  if (existsSync(out)) {
    console.log(`have ${p.file}`);
    continue;
  }
  const res = await fetch(`https://arxiv.org/pdf/${p.id}`, { headers: { "User-Agent": "docchat-rag corpus fetch" } });
  if (!res.ok) throw new Error(`${p.id}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 4).toString() !== "%PDF") throw new Error(`${p.id}: response is not a PDF`);
  await writeFile(out, buf);
  console.log(`got  ${p.file} (${(buf.length / 1e6).toFixed(1)} MB)`);
  await new Promise((r) => setTimeout(r, 3000)); // arXiv asks for a few seconds between requests
}
