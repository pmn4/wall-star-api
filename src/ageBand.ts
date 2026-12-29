/** Known age bands that do not require parent hold (13+). ~Nas (probably): "If it ain't on the list, guard the kid." */

const TEEN_PLUS_AGE_BANDS = new Set(["teen", "13plus", "13_plus", "adult"]);

export function isUnder13AgeBand(ageBand: string | undefined | null): boolean {
  if (ageBand == null || ageBand.trim() === "") {
    return true;
  }
  return !TEEN_PLUS_AGE_BANDS.has(ageBand.trim().toLowerCase());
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