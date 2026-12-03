// Confluence spaces as the review picker and Rovo see them: plain values, no Forge calls, so they are tested alone.

/** Spaces from Confluence's REST v2, as {id, key, name}: a person's own space is named as theirs and listed last. */
export function asSpaces(results) {
  const spaces = (results || []).map((s) => ({
    id: String(s.id), key: s.type === 'personal' ? 'personal' : s.key, name: s.type === 'personal' ? 'Your personal space' : s.name,
  }));
  return [...spaces.filter((s) => s.key !== 'personal'), ...spaces.filter((s) => s.key === 'personal')];
}

/** The space a person named in a chat, by its key or its name in any case; null rather than a guess. */
export function pickSpace(spaces, named) {
  const words = String(named || '').trim().toLowerCase();
  if (!words) return null;
  if (/\bpersonal\b|\bmy (own )?space\b/.test(words)) return spaces.find((s) => s.key === 'personal') || null;
  return spaces.find((s) => s.key.toLowerCase() === words || s.name.toLowerCase() === words) || null;
}
