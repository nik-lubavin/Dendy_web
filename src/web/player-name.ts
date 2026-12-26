const MAX_LENGTH = 20;

/** Makes a name fit to be shown. The name of the other player can be anything at all. */
export function cleanName(name: unknown): string {
  const text = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  // By characters, so as not to cut one in half.
  return [...text].slice(0, MAX_LENGTH).join('').trim() || 'Игрок';
}
