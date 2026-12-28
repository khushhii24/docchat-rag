// Prefer cutting at a paragraph, then sentence, then line, then space.
/** The whitespace clean-up done before chunking. The reader uses it too, so chunks can be found in the page. */
export function cleanText(text: string): string {
  return text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function chunkText(text: string, size: number, overlap: number): string[] {
  if (size <= 0) throw new Error("size must be positive");
  if (overlap < 0 || overlap >= size / 2) throw new Error("overlap must be between 0 and size/2");

  const clean = cleanText(text);
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks: string[] = [];
  const minCut = Math.floor(size * 0.6);
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);

    if (end < clean.length) {
      const window = clean.slice(start + minCut, end);
      for (const sep of ["\n\n", ". ", "\n", " "]) {
        const i = window.lastIndexOf(sep);
        if (i !== -1) {
          end = start + minCut + i + sep.length;
          break;
        }
      }
    }

    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;

    let next = end - overlap;
    const space = clean.indexOf(" ", next);
    if (space !== -1 && space < end) next = space + 1;
    start = Math.max(next, start + 1);
  }

  return chunks;
}
