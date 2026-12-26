/** An explicitly invalid or disjoint scope never widens the grant. */
export function clampScope(
  requested: unknown,
  appScopes: string | undefined,
  fallback: string
): string | null {
  const split = (value: string) => [...new Set(value.split(/[\s,]+/).filter(Boolean))];
  const allowed = split(appScopes ?? fallback);
  if (allowed.length === 0) return null;
  if (requested === undefined) return allowed.join(" ");
  if (typeof requested !== "string") return null;
  const granted = split(requested).filter((scope) => allowed.includes(scope));
  return granted.length ? granted.join(" ") : null;
}
