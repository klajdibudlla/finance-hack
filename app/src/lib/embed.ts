/** Deterministic, keyless text embedding (hashed bag-of-words, 256 dims, L2-normalised). Same vectors in mock and Atlas. */
export const EMBED_DIMS = 256;
export function embed(text: string): number[] {
  const v = new Array(EMBED_DIMS).fill(0);
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2)) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[(h >>> 0) % EMBED_DIMS] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
export const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
