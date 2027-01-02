/**
 * Reparte las tiendas entre los días de entrega. Las que ya estaban en uno de esos días se quedan donde estaban;
 * las demás llenan los días en orden, en bloques parejos (tiendas seguidas quedan el mismo día).
 */
export function splitStops(stores: readonly number[], current: readonly (readonly number[])[]): number[][] {
  const own = new Set(stores);
  const days = current.map(stops => [...stops]);
  const placed = new Set(days.flat());
  const size = Math.ceil(new Set([...placed, ...own]).size / Math.max(1, days.length));
  let day = 0;
  for (const store of stores) {
    if (placed.has(store)) continue;
    while (day < days.length - 1 && days[day].length >= size) day += 1;
    days[day]?.push(store);
    placed.add(store);
  }
  return days;
}
