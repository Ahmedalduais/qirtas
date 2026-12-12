/**
 * Short, human title for a chat from its first message, e.g.
 * "Can you fix the flaky auth test?" → "Fix the flaky auth test".
 *
 * Kept deliberately simple: no model call, no waiting, and it never replaces a
 * title the user picked.
 */

const LEAD_INS = [
  /^(please|pls)\s+/i,
  /^(can|could|would|will)\s+you\s+/i,
  /^(help me|i want to|i need to|i'd like to)\s+/i,
  /^(أرجو|من فضلك|هل يمكنك|هل تستطيع|ساعدني في|أريد أن|أريد)\s+/u,
];

const EDGE_PUNCTUATION = /^[\s"'“”«»()[\]{}]+|[\s"'“”«»()[\]{}]+$/gu;

export function smartChatTitle(text: string, fallback: string, max = 42) {
  const firstLine = text.trim().split(/\r?\n/, 1)[0] ?? "";
  let line = firstLine.replace(/\s+/g, " ").trim();

  for (const pattern of LEAD_INS) {
    const next = line.replace(pattern, "").trim();
    if (next !== line) line = next;
  }

  line = line.replace(EDGE_PUNCTUATION, "").replace(/[.،,;:!?]+$/u, "").trim();
  if (!line) return fallback;
  if (line.length <= max) return line;

  const cut = line.slice(0, max);
  const wordBoundary = cut.replace(/\s+\S*$/, "");
  return `${wordBoundary || cut}…`;
}
