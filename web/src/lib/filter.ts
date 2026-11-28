// Filtering a track list by what's typed: title or channel, ignoring case and accents.

/** Lowercase, accents dropped: "Beyoncé" → "beyonce". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A test for tracks matching `query` (every word somewhere in the title or channel), or undefined for an empty query. */
export function trackFilter(query: string): ((track: { title: string; author: string }) => boolean) | undefined {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  return (track) => {
    const text = fold(`${track.title} ${track.author}`);
    return words.every((w) => text.includes(w));
  };
}
