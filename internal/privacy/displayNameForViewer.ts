/**
 * COPPA display-name policy engine (stub).
 * Production: redact / alias under-13 names for non-parent, non-approved viewers.
 */

export type ViewerPrincipal =
  | { kind: "anonymous" }
  | { kind: "player"; playerProfileId: string; isSelf: boolean }
  | { kind: "parent"; householdId: string }
  | { kind: "friend"; playerProfileId: string; approved: boolean };

export type PlayerNameSubject = {
  playerProfileId: string;
  displayName: string;
  isUnder13: boolean;
  showDisplayNamePublicly: boolean;
};

/** Returns the string safe to show the viewer (stub: passthrough with minimal redaction). */
export function displayNameForViewer(
  subject: PlayerNameSubject,
  viewer: ViewerPrincipal,
): string {
  if (viewer.kind === "parent") {
    return subject.displayName;
  }
  if (viewer.kind === "player" && viewer.isSelf) {
    return subject.displayName;
  }
  if (subject.isUnder13 && !subject.showDisplayNamePublicly) {
    return "Player";
  }
  return subject.displayName;
}