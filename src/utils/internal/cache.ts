/**
 * Evaluate an `If-None-Match` field-value against an ETag using the weak
 * comparison function (RFC 9110 §8.8.3.2 and §13.1.2).
 *
 * - `*` matches any current representation.
 * - The field-value is a comma-separated list of entity-tags. An opaque-tag is
 *   a quoted string whose value may itself contain commas, so tags are matched
 *   by their quoted boundaries rather than by naive comma splitting.
 * - Weak comparison ignores the `W/` weakness indicator on either side.
 */
export function matchETag(ifNoneMatch: string, etag: string): boolean {
  if (ifNoneMatch.trim() === "*") {
    return true;
  }
  const target = opaqueTag(etag);
  return splitETags(ifNoneMatch).some((tag) => opaqueTag(tag.trim()) === target);
}

/**
 * Evaluate an incoming conditional request against the current representation's
 * validators, returning `true` when it matches. The caller determines the
 * applicable validators and response status for the request method.
 *
 * RFC 9110 §13.1.3: a recipient MUST ignore `If-Modified-Since` when the request
 * contains an `If-None-Match` header field. `If-None-Match` takes precedence;
 * `If-Modified-Since` is only evaluated when it is absent. A present-but-empty
 * `If-None-Match` is malformed and treated as absent. `If-Modified-Since` is
 * also ignored when its value is not a valid HTTP-date.
 */
export function isCacheMatch(
  headers: Headers,
  validators: {
    etag?: string;
    lastModified?: Date;
    /** Overrides the request header, for a caller holding the original value. */
    ifNoneMatch?: string;
    /** Overrides the request header, for a caller holding the original value. */
    ifModifiedSince?: string;
  },
): boolean {
  const ifNoneMatch = validators.ifNoneMatch ?? headers.get("if-none-match");
  if (ifNoneMatch) {
    return !!validators.etag && matchETag(ifNoneMatch, validators.etag);
  }
  if (validators.lastModified) {
    const ifModifiedSince = validators.ifModifiedSince ?? headers.get("if-modified-since");
    const since = ifModifiedSince ? parseHTTPDate(ifModifiedSince.trim()) : undefined;
    return since !== undefined && since >= validators.lastModified.getTime();
  }
  return false;
}

/**
 * Evaluate `If-Match` and `If-Unmodified-Since` against the current
 * representation, returning `true` when the precondition fails and the request
 * should get a `412 Precondition Failed` (RFC 9110 §13.2.2, steps 1 and 2).
 *
 * - `If-Match` uses the strong comparison function (§8.8.3.2): weak entity-tags
 *   never match, and `*` matches any current representation.
 * - `If-Unmodified-Since` is only evaluated when `If-Match` is absent, and is
 *   ignored when it is not a valid HTTP-date or there is no last-modified date.
 */
export function isPreconditionFailed(
  headers: Headers,
  validators: { etag?: string; lastModified?: Date },
): boolean {
  const ifMatch = headers.get("if-match");
  if (ifMatch !== null) {
    if (ifMatch.trim() === "*") {
      return false;
    }
    const etag = validators.etag;
    if (!etag || etag.startsWith("W/")) {
      return true;
    }
    return !splitETags(ifMatch).some((tag) => tag.trim() === etag);
  }
  const ifUnmodifiedSince = headers.get("if-unmodified-since");
  if (ifUnmodifiedSince && validators.lastModified) {
    const since = parseHTTPDate(ifUnmodifiedSince.trim());
    return since !== undefined && validators.lastModified.getTime() > since;
  }
  return false;
}

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const TIME = String.raw`\d{2}:\d{2}:\d{2}`;

// RFC 9110 §5.6.7: recipients must accept IMF-fixdate and the obsolete RFC 850
// and asctime formats.
const HTTP_DATE_FORMATS = [
  new RegExp(
    String.raw`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<day>\d{2}) (?:${MONTHS}) \d{4} ${TIME} GMT$`,
  ),
  new RegExp(
    String.raw`^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?<day>\d{2})-(?:${MONTHS})-\d{2} ${TIME} GMT$`,
  ),
  new RegExp(
    String.raw`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:${MONTHS}) (?<day>[ \d]\d) ${TIME} \d{4}$`,
  ),
];

/**
 * Parse an HTTP-date (RFC 9110 §5.6.7) into a timestamp, or return `undefined`
 * when the value is not a valid HTTP-date. `Date.parse` alone would also accept
 * other formats such as ISO 8601, which must be ignored.
 */
function parseHTTPDate(value: string): number | undefined {
  const match = HTTP_DATE_FORMATS.map((re) => re.exec(value)).find(Boolean);
  if (!match) {
    return undefined;
  }
  // asctime has no zone designator but is always UTC.
  const time = Date.parse(value.endsWith(" GMT") ? value : `${value} GMT`);
  // Reject invalid calendar dates such as `31 Feb`, which `Date.parse` rolls over.
  if (Number.isNaN(time) || new Date(time).getUTCDate() !== Number(match.groups!.day)) {
    return undefined;
  }
  return time;
}

function opaqueTag(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

/**
 * Split an `If-None-Match` list into entity-tags, treating commas inside a
 * quoted opaque-tag as literal. A `"` cannot appear within an opaque-tag
 * (RFC 9110 §8.8.3), so it unambiguously toggles the quoted state.
 */
function splitETags(value: string): string[] {
  const tags: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of value) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      tags.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  tags.push(current);
  return tags;
}
