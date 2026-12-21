interface Searchable {
  label: string;
  hint: string;
  keywords?: string;
}

const normalize = (text: string) =>
  text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Grupos con las secciones que coinciden (sin distinguir tildes ni mayúsculas). */
export function filterSections<I extends Searchable, G extends { title: string; items: I[] }>(
  groups: G[],
  query: string,
): G[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  return groups
    .map(group => ({
      ...group,
      items: group.items.filter(item => {
        const text = normalize(`${group.title} ${item.label} ${item.hint} ${item.keywords ?? ''}`);
        return words.every(word => text.includes(word));
      }),
    }))
    .filter(group => group.items.length > 0);
}
