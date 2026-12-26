export function splitForDisclosure<T>(
  items: readonly T[],
  primaryCount: number
): { primary: T[]; more: T[] } {
  const count = Math.max(0, primaryCount);
  return {
    primary: items.slice(0, count),
    more: items.slice(count),
  };
}
