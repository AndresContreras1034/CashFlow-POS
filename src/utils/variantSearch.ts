export function getVariantSearchQuery(value: string): string | null {
  const query = value.trim();
  return query.length >= 3 ? query : null;
}
