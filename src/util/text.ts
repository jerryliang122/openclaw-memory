/** Token helpers shared by recall scoring and recall tools. */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/;

/**
 * Split text into comparable tokens.
 *
 * Latin text is lowercased and split on non-word characters. CJK text has no
 * word boundaries, so each character becomes a token and adjacent characters
 * become bigrams, which gives usable lexical overlap for Chinese and Japanese.
 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  const latin = text.toLowerCase().match(/[a-z0-9_]+/g);
  if (latin) tokens.push(...latin);

  const cjkChars = [...text].filter((char) => CJK.test(char));
  for (const char of cjkChars) tokens.push(char);
  for (let index = 0; index + 1 < cjkChars.length; index += 1) {
    tokens.push(`${cjkChars[index]}${cjkChars[index + 1]}`);
  }
  return tokens;
}

/**
 * Lexical relevance of `record` for `query`, in the range 0..1.
 *
 * The score is the share of distinct query tokens found in the record text and
 * title, so a longer record does not outrank a precise one.
 */
export function scoreText(query: string, recordText: string, recordTitle?: string): number {
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0) return 0;
  const haystack = new Set(tokenize(`${recordTitle ?? ""} ${recordText}`));
  let matched = 0;
  for (const token of queryTokens) {
    if (haystack.has(token)) matched += 1;
  }
  return matched / queryTokens.length;
}

/** Short excerpt for a record, clipped to `maxChars`. */
export function excerpt(text: string, maxChars = 400): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}
