// Provider venue identifiers remain scoped to the source that reported them.
export function normalizeDexId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) return undefined;
  const id = value.toLowerCase();
  return id === "unknown" ? undefined : id;
}

export function geckoDexId(relationships) {
  const dex = relationships?.dex?.data;
  return dex?.type === "dex" ? normalizeDexId(dex.id) : undefined;
}
