import "dotenv/config";

export function getAdminCreds():
  | { username: string; password: string }
  | undefined {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD?.trim();
  if (!username || !password) {
    return undefined;
  }
  return { username, password };
}

export function getAdminSessionSecret(): string {
  return (
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    "dev-admin-session-secret-change-me"
  );
}

export const config = {
  host: process.env.HOST ?? "0.0.0.0",
  port: Number(process.env.PORT ?? "3000"),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://wallstar:wallstar@localhost:5432/wallstar",
  nodeEnv: process.env.NODE_ENV ?? "development",
  rateLimit: {
    /** Anonymous GET bootstrap, game detail, leaderboard (per client IP). */
    publicReadMax: Number(process.env.PUBLIC_READ_RATE_LIMIT_MAX ?? "120"),
    publicReadWindow: process.env.PUBLIC_READ_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/onboarding/claim (per client IP). */
    onboardingClaimMax: Number(process.env.ONBOARDING_CLAIM_RATE_LIMIT_MAX ?? "30"),
    onboardingClaimWindow: process.env.ONBOARDING_CLAIM_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/communities/:id/join and /leave (per client IP). */
    communityMutationMax: Number(process.env.COMMUNITY_MUTATION_RATE_LIMIT_MAX ?? "60"),
    communityMutationWindow: process.env.COMMUNITY_MUTATION_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/invites (per client IP). */
    inviteCreateMax: Number(process.env.INVITE_CREATE_RATE_LIMIT_MAX ?? "20"),
    inviteCreateWindow: process.env.INVITE_CREATE_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/invites (per device token hash). */
    inviteCreateDeviceMax: Number(process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_MAX ?? "10"),
    inviteCreateDeviceWindow: process.env.INVITE_CREATE_DEVICE_RATE_LIMIT_WINDOW ?? "1 minute",
    /** GET resolve / POST retry on invites (per client IP). */
    invitePublicReadMax: Number(process.env.INVITE_PUBLIC_READ_RATE_LIMIT_MAX ?? "120"),
    invitePublicReadWindow: process.env.INVITE_PUBLIC_READ_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/parent/session (per client IP). */
    parentSessionMax: Number(process.env.PARENT_SESSION_RATE_LIMIT_MAX ?? "10"),
    parentSessionWindow: process.env.PARENT_SESSION_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/households/me/parent-link-code (per client IP). */
    parentLinkCodeMax: Number(process.env.PARENT_LINK_CODE_RATE_LIMIT_MAX ?? "5"),
    parentLinkCodeWindow: process.env.PARENT_LINK_CODE_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/households/me/parent-link-code (per device token hash). */
    parentLinkCodeDeviceMax: Number(process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_MAX ?? "5"),
    parentLinkCodeDeviceWindow:
      process.env.PARENT_LINK_CODE_DEVICE_RATE_LIMIT_WINDOW ?? "1 minute",
    /** Max entries in the in-memory parent link-code per-device bucket map. */
    parentLinkCodeDeviceBucketMax: Number(
      process.env.PARENT_LINK_CODE_DEVICE_BUCKET_MAX ?? "10000",
    ),
    /** POST /v1/parent/consent/start (per client IP). */
    parentConsentStartMax: Number(process.env.PARENT_CONSENT_START_RATE_LIMIT_MAX ?? "10"),
    parentConsentStartWindow: process.env.PARENT_CONSENT_START_RATE_LIMIT_WINDOW ?? "1 minute",
    /** POST /v1/parent/consent/start (per parent token hash). */
    parentConsentStartParentMax: Number(process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_MAX ?? "5"),
    parentConsentStartParentWindow:
      process.env.PARENT_CONSENT_START_PARENT_RATE_LIMIT_WINDOW ?? "1 minute",
    /** Max entries in the in-memory parent consent-start per-parent bucket map. */
    parentConsentStartParentBucketMax: Number(
      process.env.PARENT_CONSENT_START_PARENT_BUCKET_MAX ?? "10000",
    ),
    /** Failed code entries on POST /v1/parent/consent/confirm before the pending request is burned. */
    parentConsentConfirmMaxAttempts: Number(
      process.env.PARENT_CONSENT_CONFIRM_MAX_ATTEMPTS ?? "5",
    ),
  },
  admin: {
    cookieName: "wallstar_admin_session",
    sessionTtlSeconds: Number(process.env.ADMIN_SESSION_TTL_SECONDS ?? "86400"),
  },
  invites: {
    /** Base URL for community invite deep links (no trailing slash). */
    communityInviteUrlBase:
      process.env.COMMUNITY_INVITE_URL_BASE?.trim() || "https://wallstar.app/invite",
  },
  deploy: {
    gitSha:
      process.env.HEROKU_SLUG_COMMIT?.trim() ||
      process.env.SOURCE_VERSION?.trim() ||
      null,
    herokuRelease: process.env.HEROKU_RELEASE_VERSION?.trim() || null,
  },
};

export function adminAuthEnabled(): boolean {
  return getAdminCreds() !== undefined;
}
