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
 * `If-None-Match` is malformed and treated as absent.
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
    return !!ifModifiedSince && new Date(ifModifiedSince) >= validators.lastModified;
  }
  return false;
}

/**
 * Evaluate an `If-Match` field-value against an ETag using the strong
 * comparison function (RFC 9110 §8.8.3.2 and §13.1.1).
 *
 * - `*` matches any current representation.
 * - Strong comparison requires neither entity-tag to be weak and their
 *   opaque-tags to match character-by-character.
 */
export function matchETagStrong(ifMatch: string, etag?: string): boolean {
  if (ifMatch.trim() === "*") {
    return true;
  }
  if (!etag || isWeakETag(etag)) {
    return false;
  }
  return splitETags(ifMatch).some((raw) => {
    const tag = raw.trim();
    return tag.length > 0 && !isWeakETag(tag) && tag === etag;
  });
}

/**
 * Evaluate `If-Match` and `If-Unmodified-Since` preconditions against a
 * current representation's validators (RFC 9110 §13.2.2 steps 1–2), returning
 * `true` when a precondition fails (`412 Precondition Failed`).
 *
 * - Step 1 (`If-Match`): evaluated with strong comparison. When `If-Match` is
 *   present, `If-Unmodified-Since` MUST be ignored (RFC 9110 §13.1.4).
 * - Step 2 (`If-Unmodified-Since`): evaluated at one-second granularity only
 *   when `If-Match` is absent, `lastModified` is present, and the field-value
 *   is a valid HTTP-date; missing `lastModified` or invalid dates MUST be
 *   ignored (RFC 9110 §13.1.4).
 */
export function isPreconditionFailed(
  headers: Headers,
  validators: {
    etag?: string;
    lastModified?: Date;
  },
): boolean {
  const ifMatch = headers.get("if-match");
  if (ifMatch !== null) {
    return !matchETagStrong(ifMatch, validators.etag);
  }
  const lastModifiedMs = validators.lastModified?.getTime();
  if (lastModifiedMs === undefined || Number.isNaN(lastModifiedMs)) {
    return false;
  }
  const ifUnmodifiedSince = headers.get("if-unmodified-since");
  if (ifUnmodifiedSince) {
    const unmodifiedSince = parseHTTPDate(ifUnmodifiedSince);
    if (unmodifiedSince !== undefined) {
      return Math.floor(lastModifiedMs / 1000) * 1000 > unmodifiedSince;
    }
  }
  return false;
}

function isWeakETag(tag: string): boolean {
  return tag.startsWith("W/") || tag.startsWith("w/");
}

function opaqueTag(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

/**
 * Split an entity-tag list into individual entity-tags, treating commas inside
 * a quoted opaque-tag as literal. A `"` cannot appear within an opaque-tag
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

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

// RFC 9110 §5.6.7 HTTP-date formats: IMF-fixdate, obs-rfc850-date, obs-asctime-date.
const IMF_FIXDATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const RFC850_DATE_RE =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const ASCTIME_DATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;

function parseHTTPDate(value: string): number | undefined {
  const trimmed = value.trim();
  let day: number;
  let month: number;
  let year: number;
  let hour: number;
  let minute: number;
  let second: number;

  let match = IMF_FIXDATE_RE.exec(trimmed);
  if (match) {
    day = Number(match[1]);
    month = MONTHS[match[2]]!;
    year = Number(match[3]);
    hour = Number(match[4]);
    minute = Number(match[5]);
    second = Number(match[6]);
  } else if ((match = RFC850_DATE_RE.exec(trimmed))) {
    day = Number(match[1]);
    month = MONTHS[match[2]]!;
    year = 2000 + Number(match[3]);
    if (year - new Date().getUTCFullYear() > 50) {
      year -= 100;
    }
    hour = Number(match[4]);
    minute = Number(match[5]);
    second = Number(match[6]);
  } else if ((match = ASCTIME_DATE_RE.exec(trimmed))) {
    month = MONTHS[match[1]]!;
    day = Number(match[2]);
    hour = Number(match[3]);
    minute = Number(match[4]);
    second = Number(match[5]);
    year = Number(match[6]);
  } else {
    return;
  }

  if (hour > 23 || minute > 59 || second > 59) {
    return;
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return;
  }
  return date.getTime();
}
