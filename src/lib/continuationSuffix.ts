/** Compare clauses for echo detection only. Keep the original spelling of the returned suffix. */
function clauseKey(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, "").replace(/[,，]/gu, "、").replace(/[.．]/gu, "。");
}

export function continuationSuffix(context: string, response: string): string {
  // Require a whole clause ending at the cursor. A shared topic alone is often intentional.
  const clauses = (text: string) => text.match(/[^、。，．,.！？!?]*[、。，．,.！？!?]/gu) ?? [];
  const source = clauses(context.trimEnd()).map(clauseKey);
  let tail = response.trim();
  while (tail && source.length) {
    const leading = clauses(tail);
    let count = Math.min(source.length, leading.length);
    while (count && !leading.slice(0, count).every((part, i) =>
      source[source.length - count + i] === clauseKey(part))) count--;
    if (!count) break;
    tail = tail.slice(leading.slice(0, count).join("").length).trimStart();
  }
  return tail;
}
