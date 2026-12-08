/**
 * One-off: create a single pending (unclaimed) reward for a specific user.
 *
 * A "pending claimable reward" is a `user_payouts` row that has no matching
 * `user_claims` row yet — exactly what `getPendingPayouts()` returns and what
 * the frontend lets a user claim on-chain. This script inserts one such row,
 * signed with the same signer key + claim payload the tournament job uses
 * (src/utils/signer.ts), in the tournament payout token, so
 * the resulting signature is actually valid against the on-chain contract.
 *
 * Edit the constants below (USER_ID, AMOUNT), then run:
 *   node --experimental-strip-types scripts/generate-pending-reward.ts
 *
 * Requires the same env the backend uses (config.ts): DATABASE_URL,
 * ENCRYPTED_PASS, ENCRYPTED_SIGNER_PRIVATE_KEY, PASS, plus the Celo RPC config
 * consumed by getCupmasterSeed().
 */

import { parseUnits, toHex } from 'viem';
import { PAYMENT_TOKENS, TOURNAMENT_PAYOUT_TOKEN_ID } from '../src/constants.ts';
import { sql } from '../src/db/index.ts';
import { getCupmasterSeed } from '../src/utils/celo-rpc-reader.ts';
import { getSigner, randomActionId, signClaim } from '../src/utils/signer.ts';

// ---------------------------------------------------------------------------
// Edit these two constants.
// ---------------------------------------------------------------------------

// User to receive the pending reward.
const USER_ID = '3732930211274365537';

// Reward amount in human-readable units of TOURNAMENT_PAYOUT_TOKEN_ID
// (currently G$, e.g. '100' = 100 G$).
const AMOUNT = '100';

// ---------------------------------------------------------------------------

const payoutToken = PAYMENT_TOKENS[TOURNAMENT_PAYOUT_TOKEN_ID];

async function main(): Promise<void> {
  const amountWei = parseUnits(AMOUNT, payoutToken.decimals);
  if (amountWei <= 0n) {
    throw new Error(`AMOUNT must be > 0 (got "${AMOUNT}")`);
  }

  try {
    const users = await sql<{ address: string }[]>`
      SELECT address FROM users WHERE user_id = ${USER_ID}
    `;
    const user = users[0];
    if (!user) {
      throw new Error(`No user found with user_id ${USER_ID}`);
    }

    const seed = await getCupmasterSeed();
    const signer = getSigner();

    const actionIdBigInt = randomActionId();
    const actionId = toHex(actionIdBigInt);
    const signature = await signClaim(
      signer,
      seed,
      actionIdBigInt,
      user.address,
      payoutToken.address,
      amountWei
    );

    const rows = await sql<{ payout_id: string }[]>`
      INSERT INTO user_payouts
        (user_id, payout_type, action_id, amount, payment_token, signature)
      VALUES
        (${USER_ID}::bigint, 'tournament_reward', ${actionId},
         ${amountWei.toString()}::numeric, ${TOURNAMENT_PAYOUT_TOKEN_ID}::smallint, ${signature})
      RETURNING payout_id
    `;

    console.log(
      `generate-pending-reward: created payout ${rows[0]?.payout_id ?? '?'} ` +
        `for user ${USER_ID} — ${AMOUNT} ${payoutToken.symbol} (${amountWei.toString()} wei), ` +
        `action_id ${actionId}`
    );
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  console.error('generate-pending-reward: failed', err);
  process.exit(1);
});
