/** Validation for parent-set private group display names (never shown on public surfaces). */

export const PRIVATE_GROUP_NAME_MAX_LEN = 20;

export type PrivateGroupNameValidation =
  | { ok: true; normalized: string }
  | { ok: false; message: string };

/** Unicode categories that must never appear in stored names (reject, do not strip). */
const FORBIDDEN_CHAR_RE = /\p{Cf}|\p{Cc}|\p{Co}/u;

/** Line and paragraph separators must be rejected, not folded into spaces. */
const LINE_OR_PARAGRAPH_SEPARATOR_RE = /\p{Zl}|\p{Zp}/u;

/** Blank-looking fillers (Hangul / braille padding) that NFKC may normalize. */
const BLANK_FILLER_CODEPOINTS = new Set<number>([
  0x115f, 0x1160, 0x3164, 0xffa0, 0x2800,
]);

const LATIN_RE = /\p{Script=Latin}/u;
const CYRILLIC_RE = /\p{Script=Cyrillic}/u;
const GREEK_RE = /\p{Script=Greek}/u;

const DIGIT_WORDS: Readonly<Record<string, string>> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const URL_SCHEME_RE = /\bhttps?:\/\//i;
const WWW_RE = /\bwww\./i;
const AT_HANDLE_RE = /@[a-z0-9_]{2,}/i;
const GLUED_PROVIDER_DOMAIN_RE =
  /(?:^|[a-z0-9])(?:gmailcom|yahoocom|hotmailcom|outlookcom|icloudcom|protonmailcom)(?:$|[a-z0-9])/i;

const HONORIFIC_WORD =
  "mr|mrs|ms|mx|dr|jr|sr|st|prof|coach|rev";

/** Honorific abbreviation followed by a space (e.g. "Mr. Will") — not a hostname label. */
const HONORIFIC_THEN_SPACE_RE = new RegExp(`\\b(?:${HONORIFIC_WORD})\\.\\s`, "i");

const HONORIFIC_DOT_PREFIX_RE = new RegExp(`^(?:${HONORIFIC_WORD})\\.`, "i");
const HONORIFIC_DOT_INTERNAL_RE = new RegExp(`\\.?(?:${HONORIFIC_WORD})\\.`, "gi");

/**
 * Trailing surname initial only when the preceding token has no dot
 * (e.g. "Will N." — not "bob.l y").
 */
const TRAILING_LAST_INITIAL_RE = /(?:^|\s)[^\s.]+\s[a-z]\.?\s*$/i;

function hasTrailingLastInitialExemption(normalized: string): boolean {
  return TRAILING_LAST_INITIAL_RE.test(normalized);
}

function collapseInternalWhitespace(value: string): string {
  return value.replace(/[^\S\r\n]+/g, " ");
}

function containsForbiddenCharacters(value: string): boolean {
  return FORBIDDEN_CHAR_RE.test(value);
}

function containsLineOrParagraphSeparator(value: string): boolean {
  return LINE_OR_PARAGRAPH_SEPARATOR_RE.test(value);
}

function containsBlankFillers(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.codePointAt(i);
    if (code === undefined) {
      continue;
    }
    if (BLANK_FILLER_CODEPOINTS.has(code)) {
      return true;
    }
    if (code > 0xffff) {
      i += 1;
    }
  }
  return false;
}

function mixesLatinWithCyrillicOrGreek(value: string): boolean {
  const hasLatin = LATIN_RE.test(value);
  if (!hasLatin) {
    return false;
  }
  return CYRILLIC_RE.test(value) || GREEK_RE.test(value);
}

function normalizedForStrictDomainCheck(normalized: string): string {
  if (!hasTrailingLastInitialExemption(normalized)) {
    return normalized;
  }
  return normalized.replace(/\s[a-z]\.?\s*$/i, "");
}

function squashGluedDotWords(squashed: string): string {
  return squashed.replace(/([a-z0-9]{2,})dot([a-z]{2,})/gi, "$1.$2");
}

function squashedForStrictDomainCheck(normalized: string, squashed: string): string {
  let candidate = squashed;
  if (HONORIFIC_THEN_SPACE_RE.test(normalized)) {
    candidate = candidate.replace(HONORIFIC_DOT_PREFIX_RE, "");
    candidate = candidate.replace(HONORIFIC_DOT_INTERNAL_RE, ".");
  }
  if (hasTrailingLastInitialExemption(normalized)) {
    candidate = candidate.replace(/[a-z]$/i, "");
  }
  return candidate;
}

function squashedStrictDomainRegexHit(squashed: string): boolean {
  if (GLUED_PROVIDER_DOMAIN_RE.test(squashed)) {
    return true;
  }
  if (/^([a-z]\.)+[a-z]{2,}$/i.test(squashed)) {
    return false;
  }
  if (/\b[a-z0-9]{2,}\.[a-z]{2,}\b/i.test(squashed)) {
    return true;
  }
  const gluedDot = squashGluedDotWords(squashed);
  if (gluedDot !== squashed) {
    if (/^([a-z]\.)+[a-z]{2,}$/i.test(gluedDot)) {
      return false;
    }
    if (/\b[a-z0-9]{2,}\.[a-z]{2,}\b/i.test(gluedDot)) {
      return true;
    }
  }
  return false;
}

/** Label.tld with 2+ letter TLD and no space immediately after the dot (not "J. Rivera"). */
function containsDomainLikePattern(normalized: string): boolean {
  const candidate = normalizedForStrictDomainCheck(normalized);
  return /\b[a-z0-9][a-z0-9-]*\.(?![\s.])([a-z]{2,})\b/i.test(candidate);
}

function containsDomainInSquashed(normalized: string, squashed: string): boolean {
  return squashedStrictDomainRegexHit(squashedForStrictDomainCheck(normalized, squashed));
}

/**
 * Lowercase, map spoken "at"/"dot", expand spelled-out digits, drop spaces and punctuation.
 * Used to catch obfuscated contact strings.
 */
function squashForContactCheck(value: string): string {
  let s = value.toLowerCase();
  s = s.replace(/\bat\b/g, "@").replace(/\bdot\b/g, ".");
  const tokens = s.split(/[^a-z0-9@.]+/).filter((t) => t.length > 0);
  const expanded = tokens.map((token) => {
    if (DIGIT_WORDS[token]) {
      return DIGIT_WORDS[token]!;
    }
    return token;
  });
  return expanded.join("").replace(/[^a-z0-9@.]+/g, "");
}

function containsPhoneLikeDigits(normalized: string, squashed: string): boolean {
  for (const candidate of [normalized, squashed]) {
    const digitChars = candidate.replace(/\D/g, "");
    if (digitChars.length >= 7) {
      return true;
    }
  }
  return false;
}

function contactViolationMessage(normalized: string, squashed: string): string | null {
  for (const candidate of [normalized, squashed]) {
    if (EMAIL_RE.test(candidate)) {
      return "private_group_name must not contain email addresses";
    }
    if (URL_SCHEME_RE.test(candidate) || WWW_RE.test(candidate)) {
      return "private_group_name must not contain URLs";
    }
    if (AT_HANDLE_RE.test(candidate)) {
      return "private_group_name must not contain social handles";
    }
  }
  if (containsDomainLikePattern(normalized) || containsDomainInSquashed(normalized, squashed)) {
    return "private_group_name must not contain URLs or domain names";
  }
  if (
    /\b(?:gmail|yahoo|hotmail|outlook|icloud|protonmail)(?:dot)?(?:com|net|org)\b/i.test(normalized) ||
    /\b(?:gmail|yahoo|hotmail|outlook|icloud|protonmail)(?:dot)?(?:com|net|org)\b/i.test(squashed)
  ) {
    return "private_group_name must not contain URLs or domain names";
  }
  if (containsPhoneLikeDigits(normalized, squashed)) {
    return "private_group_name must not contain phone numbers";
  }
  return null;
}

export function validatePrivateGroupName(raw: unknown): PrivateGroupNameValidation {
  if (typeof raw !== "string") {
    return { ok: false, message: "private_group_name must be a string" };
  }

  const nfkc = raw.normalize("NFKC");

  if (containsForbiddenCharacters(nfkc)) {
    return {
      ok: false,
      message: "private_group_name must not contain invisible or control characters",
    };
  }

  if (containsLineOrParagraphSeparator(nfkc)) {
    return {
      ok: false,
      message: "private_group_name must not contain invisible or control characters",
    };
  }

  if (containsBlankFillers(nfkc)) {
    return {
      ok: false,
      message: "private_group_name must not contain invisible or control characters",
    };
  }

  if (mixesLatinWithCyrillicOrGreek(nfkc)) {
    return {
      ok: false,
      message: "private_group_name must not mix Latin with Cyrillic or Greek letters",
    };
  }

  const normalized = collapseInternalWhitespace(nfkc.trim());

  if (normalized.length < 1) {
    return { ok: false, message: "private_group_name must be 1–20 characters after trimming" };
  }
  if (normalized.length > PRIVATE_GROUP_NAME_MAX_LEN) {
    return { ok: false, message: "private_group_name must be at most 20 characters" };
  }

  const squashed = squashForContactCheck(normalized);
  const contactMessage = contactViolationMessage(normalized, squashed);
  if (contactMessage) {
    return { ok: false, message: contactMessage };
  }

  return { ok: true, normalized };
}
