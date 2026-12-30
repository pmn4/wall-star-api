import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { mintParentToken } from "../src/auth/parentToken.js";
import { ConsentMethod } from "../internal/privacy/parentConsent.js";

export type ParentFixtureOptions = {
  /** When true, consent satisfies the COPPA hard gate for under-13 publishing. */
  coppaVerified?: boolean;
  displayName?: string;
};

export async function insertParentAccountFixture(
  pool: Pool,
  householdId: string,
  options: ParentFixtureOptions = {},
): Promise<string> {
  const parentId = randomUUID();
  const displayName = options.displayName ?? "Fixture Parent";
  if (options.coppaVerified) {
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method, consent_verified_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, now())`,
      [parentId, householdId, displayName, ConsentMethod.emailPlus],
    );
  } else {
    await pool.query(
      `INSERT INTO parent_accounts (id, household_id, display_name, consent_method)
       VALUES ($1::uuid, $2::uuid, $3, $4)`,
      [parentId, householdId, displayName, ConsentMethod.legacyStubUnverified],
    );
  }
  return parentId;
}

/** Parent bearer token for consent routes (no self-link / unverified flag required). */
export async function insertParentWithWspToken(
  pool: Pool,
  householdId: string,
  options: ParentFixtureOptions = {},
): Promise<{ parentAccountId: string; parentToken: string }> {
  const parentAccountId = await insertParentAccountFixture(pool, householdId, options);
  const { token, tokenHash } = mintParentToken();
  await pool.query(
    `INSERT INTO parent_credentials (parent_account_id, token_hash) VALUES ($1::uuid, $2)`,
    [parentAccountId, tokenHash],
  );
  return { parentAccountId, parentToken: token };
}
