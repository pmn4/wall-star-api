/** Validation for parent-set private group display names (never shown on public surfaces). */

function containsControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      return true;
    }
  }
  return false;
}
const URL_RE = /\b(https?:\/\/|www\.)/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
/** Digit runs that look like phone numbers (7+ digits with optional separators). */
const PHONE_RE = /(?:\+?\d[\d\s().-]{5,}\d)/;

export const PRIVATE_GROUP_NAME_MAX_LEN = 20;

export type PrivateGroupNameValidation =
  | { ok: true; normalized: string }
  | { ok: false; message: string };

export function validatePrivateGroupName(raw: unknown): PrivateGroupNameValidation {
  if (typeof raw !== "string") {
    return { ok: false, message: "private_group_name must be a string" };
  }
  const normalized = raw.trim();
  if (normalized.length < 1) {
    return { ok: false, message: "private_group_name must be 1–20 characters after trimming" };
  }
  if (normalized.length > PRIVATE_GROUP_NAME_MAX_LEN) {
    return { ok: false, message: "private_group_name must be at most 20 characters" };
  }
  if (containsControlChars(normalized)) {
    return { ok: false, message: "private_group_name must not contain control characters" };
  }
  if (URL_RE.test(normalized)) {
    return { ok: false, message: "private_group_name must not contain URLs" };
  }
  if (EMAIL_RE.test(normalized)) {
    return { ok: false, message: "private_group_name must not contain email addresses" };
  }
  if (PHONE_RE.test(normalized)) {
    return { ok: false, message: "private_group_name must not contain phone numbers" };
  }
  return { ok: true, normalized };
}
