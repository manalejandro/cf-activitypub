/** Recognizes exact metadata titles emitted by bot-challenge pages. */
export function isChallengePreviewTitle(title: unknown): boolean {
  if (typeof title !== "string") return false;
  const normalized = title.trim().replace(/\s+/g, " ").replace(/\u2019/g, "'").replace(/\u2026/g, "...").toLowerCase();
  return normalized === "making sure you're not a bot!" || normalized === "just a moment...";
}
