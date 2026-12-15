/** Field names listed in a `Vary` value, as written. */
export function varyNames(vary: string | null): string[] {
  return (vary || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}
