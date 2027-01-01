/** Stable API error codes (spec §5). */
export const ApiErrorCode = {
  unauthorized: "unauthorized",
  forbidden: "forbidden",
  notFound: "not_found",
  validation: "validation_error",
  conflict: "conflict",
  idempotencyReplay: "idempotency_replay",
  idempotencyConflict: "idempotency_conflict",
  idempotencyInProgress: "idempotency_in_progress",
  rateLimited: "rate_limited",
  internal: "internal_error",
  notImplemented: "not_implemented",
  parentApprovalRequired: "parent_approval_required",
  /** Under-13 household lacks VPC required for leaderboard opt-in. */
  parentConsentRequired: "parent_consent_required",
  inviteExpired: "invite_expired",
  /** Community invite code used on onboarding claim; use POST /v1/invites/redeem instead. */
  inviteWrongPurpose: "invite_wrong_purpose",
  /** Parent account lacks a stored 18+ declared age range signal. */
  adultSignalRequired: "adult_signal_required",
  /** Community owner must transfer ownership or delete the group before leaving. */
  ownerMustTransferOrDelete: "owner_must_transfer_or_delete",
  alreadyClaimed: "already_claimed",
  householdPlayerLimit: "household_player_limit",
  consentDeliveryUnavailable: "consent_delivery_unavailable",
  /** Pending consent code burned after too many failed confirm attempts. */
  consentConfirmExhausted: "consent_confirm_exhausted",
} as const;

export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
  /** Optional response headers (e.g. Retry-After on 429). */
  readonly headers?: Readonly<Record<string, string>>;

  constructor(
    code: ApiErrorCode,
    message: string,
    statusCode: number,
    headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.headers = headers;
  }
}

export function errorBody(code: ApiErrorCode, message: string): { code: string; message: string } {
  return { code, message };
}
