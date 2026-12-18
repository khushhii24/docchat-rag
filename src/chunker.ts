/**
 * Splits text into overlapping chunks of at most `size` characters.
 * It tries to cut at a paragraph break, then a sentence end, then a line
 * break, then a space, so chunks rarely end in the middle of a word.
 */
export function chunkText(text: string, size: number, overlap: number): string[] {
  if (size <= 0) throw new Error("size must be positive");
  if (overlap < 0 || overlap >= size / 2) throw new Error("overlap must be between 0 and size/2");

  const clean = text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks: string[] = [];
  const minCut = Math.floor(size * 0.6); // never cut earlier than 60% of the chunk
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

    // Step back by `overlap` characters, then forward to the next word start.
    let next = end - overlap;
    const space = clean.indexOf(" ", next);
    if (space !== -1 && space < end) next = space + 1;
    start = Math.max(next, start + 1);
  }

  return chunks;
}
