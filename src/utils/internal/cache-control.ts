const RE_PRIVATE = /(?:^|,)\s*(private|no-store)\s*(?=[=,]|$)/gi;
const RE_PUBLIC = /(?:^|,)\s*public\s*(?:[=,]|$)/i;

/**
 * Whether a `Cache-Control` value keeps shared caches from storing the response:
 * `private` lets only a private cache (a browser) store it, `no-store` lets none.
 */
export function isPrivateCacheControl(value: string): boolean {
  return privateCacheDirectives(value).length > 0;
}

/** The `private` and `no-store` directives of a `Cache-Control` value, lowercased. */
export function privateCacheDirectives(value: string): string[] {
  return [...withoutQuotedStrings(value).matchAll(RE_PRIVATE)].map((match) =>
    match[1]!.toLowerCase(),
  );
}

/** Whether a `Cache-Control` value holds the `public` directive. */
export function isPublicCacheControl(value: string): boolean {
  return RE_PUBLIC.test(withoutQuotedStrings(value));
}

function withoutQuotedStrings(value: string): string {
  // Drop quoted arguments (RFC 9110 §5.6.4), so a comma inside one doesn't start a directive.
  // Quoted-pairs go first, which leaves every remaining quote a delimiter. An unclosed quote
  // runs to the end of the value, as a strict recipient reads it.
  return value.replace(/\\./gs, "").replace(/"[^"]*"?/g, "");
}
