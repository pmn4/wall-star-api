/** Known age bands that do not require parent hold (13+). ~Nas (probably): "If it ain't on the list, guard the kid." */

const TEEN_PLUS_AGE_BANDS = new Set(["teen", "13plus", "13_plus", "adult"]);

export const AgeSource = {
  selfDeclared: "self_declared",
  appleDeclared: "apple_declared",
  appleConfirmed: "apple_confirmed",
} as const;

export type AgeSourceValue = (typeof AgeSource)[keyof typeof AgeSource];

const VALID_AGE_SOURCES = new Set<string>(Object.values(AgeSource));

export function parseAgeSource(raw: unknown): AgeSourceValue | null {
  if (raw === undefined) {
    return AgeSource.selfDeclared;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!VALID_AGE_SOURCES.has(trimmed)) {
    return null;
  }
  return trimmed as AgeSourceValue;
}

export function isUnder13AgeBand(ageBand: string | undefined | null): boolean {
  if (ageBand == null || ageBand.trim() === "") {
    return true;
  }
  return !TEEN_PLUS_AGE_BANDS.has(ageBand.trim().toLowerCase());
}

/**
 * Whether onboarding should treat the player as under-13 (parent hold path).
 * age_source is recorded for future policy; server cannot verify Apple signals today.
 */
export function playerRequiresParentHold(
  ageBand: string | undefined | null,
  _ageSource: AgeSourceValue,
): boolean {
  return isUnder13AgeBand(ageBand);
}

export function normalizedAgeBandForResponse(ageBand: string | undefined | null): string {
  if (ageBand == null || ageBand.trim() === "") {
    return "under13";
  }
  const lower = ageBand.trim().toLowerCase();
  if (TEEN_PLUS_AGE_BANDS.has(lower)) {
    return lower;
  }
  return "under13";
}