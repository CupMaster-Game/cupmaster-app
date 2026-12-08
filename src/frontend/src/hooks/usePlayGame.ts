import { getAuthedApi } from '@/lib/api';
import { ATTRIBUTION_SUFFIX } from '@/lib/attribution';
import {
  APPROVAL_AMOUNTS,
  FEE_BUFFER_USD,
  GAME_ADDRESS,
  hasFeeBalance,
  to18,
  tokenAddress,
} from '@/lib/gd';
import { isUserRejection, waitForSuccess } from '@/lib/tx';
import cupmasterGameAbi from '@backend/abis/cupmaster-game.abi';
import erc20Abi from '@backend/abis/erc20.abi';
import {
  GD_TOKEN_ID,
  PAYMENT_TOKENS,
  STABLE_TOKEN_IDS,
  type GameTypeId,
  type PaymentTokenId,
  type StableTokenId,
} from '@backend/constants';
import { useCallback, useState } from 'react';
import { parseUnits } from 'viem';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';

// Buys one energy for a game type. Pays with G$ when the wallet holds enough
// of it, otherwise with the stablecoin it holds the most of (the old flow):
// approve once if needed, call buy(gameType, token), then submit the tx hash to
// the backend for verification + energy credit.

export type TxStatus =
  | null
  | 'awaiting_wallet'
  | 'confirming'
  | 'submitting'
  | 'rejected'
  | 'error'
  | 'success';

export type BuyError =
  | null
  | 'no_wallet'
  | 'insufficient_balance'
  | 'insufficient_fee'
  | 'not_available'
  | 'submit_failed';

const TOKEN_IDS: readonly PaymentTokenId[] = [GD_TOKEN_ID, ...STABLE_TOKEN_IDS];

/** User-facing text for a BuyError. `needsGd` errors are solved on Get G$. */
export function buyErrorMessage(error: BuyError): { text: string; needsGd: boolean } | null {
  switch (error) {
    case 'insufficient_balance':
      return {
        text: 'Not enough balance to buy energy. Top up G$ or USDT/USDC/USDm.',
        needsGd: false,
      };
    case 'insufficient_fee':
      return {
        text: 'You need a little stablecoin (about $0.01) in your wallet to pay the network fee.',
        needsGd: false,
      };
    case 'not_available':
      return { text: 'Energy cannot be bought right now. Please try again later.', needsGd: false };
    case 'submit_failed':
      return {
        text: 'Purchase confirmed on-chain but failed to register. Try again in a moment.',
        needsGd: false,
      };
    case 'no_wallet':
      return { text: 'Please connect your wallet first.', needsGd: false };
    case null:
      return null;
  }
}

export function usePlayGame() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [txStatus, setTxStatus] = useState<TxStatus>(null);
  const [buyError, setBuyError] = useState<BuyError>(null);

  const resetTxStatus = useCallback(() => {
    setTxStatus(null);
  }, []);
  const resetBuyError = useCallback(() => {
    setBuyError(null);
  }, []);

  const buyEnergy = useCallback(
    async (gameType: GameTypeId): Promise<boolean> => {
      if (!publicClient || !address) {
        setBuyError('no_wallet');
        return false;
      }

      setBuyError(null);
      setTxStatus('awaiting_wallet');

      const stop = (error: BuyError) => {
        setTxStatus(null);
        setBuyError(error);
        return false;
      };

      try {
        // 1. Price of this item in every token, and the wallet's balances.
        const [prices, balances] = await Promise.all([
          Promise.all(
            TOKEN_IDS.map((id) =>
              publicClient.readContract({
                address: GAME_ADDRESS,
                abi: cupmasterGameAbi,
                functionName: 'priceByItem',
                args: [BigInt(gameType), tokenAddress(id)],
              })
            )
          ),
          Promise.all(
            TOKEN_IDS.map((id) =>
              publicClient.readContract({
                address: tokenAddress(id),
                abi: erc20Abi,
                functionName: 'balanceOf',
                args: [address],
              })
            )
          ),
        ]);
        const priceOf = (id: PaymentTokenId) => prices[TOKEN_IDS.indexOf(id)] ?? 0n;
        const balanceOf = (id: PaymentTokenId) => balances[TOKEN_IDS.indexOf(id)] ?? 0n;

        // 2. Pick the token: G$ when the wallet covers the G$ price, otherwise
        //    the stablecoin with the largest balance (ties: USDT > USDC > USDm),
        //    which must cover the price plus ~$0.01 for the network fee.
        let token: PaymentTokenId | null = null;
        const gdPrice = priceOf(GD_TOKEN_ID);
        if (gdPrice > 0n && balanceOf(GD_TOKEN_ID) >= gdPrice) {
          // MiniPay pays network fees in stablecoin.
          const stables = Object.fromEntries(STABLE_TOKEN_IDS.map((id) => [id, balanceOf(id)]));
          if (!hasFeeBalance(stables)) return stop('insufficient_fee');
          token = GD_TOKEN_ID;
        } else {
          let best: StableTokenId = STABLE_TOKEN_IDS[0];
          for (const id of STABLE_TOKEN_IDS) {
            const a = to18(balanceOf(id), PAYMENT_TOKENS[id].decimals);
            const b = to18(balanceOf(best), PAYMENT_TOKENS[best].decimals);
            if (a > b) best = id;
          }
          const price = priceOf(best);
          const fee = parseUnits(FEE_BUFFER_USD, PAYMENT_TOKENS[best].decimals);
          if (price === 0n) {
            return stop(
              TOKEN_IDS.every((id) => priceOf(id) === 0n) ? 'not_available' : 'insufficient_balance'
            );
          }
          if (balanceOf(best) < price + fee) return stop('insufficient_balance');
          token = best;
        }
        const price = priceOf(token);
        const payWith = tokenAddress(token);

        // 3. Approve once (a large amount) if needed.
        const allowance = await publicClient.readContract({
          address: payWith,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [address, GAME_ADDRESS],
        });
        if (allowance < price) {
          const big = parseUnits(APPROVAL_AMOUNTS[token], PAYMENT_TOKENS[token].decimals);
          const approveTxHash = await writeContractAsync({
            address: payWith,
            abi: erc20Abi,
            functionName: 'approve',
            args: [GAME_ADDRESS, price > big ? price : big],
            dataSuffix: ATTRIBUTION_SUFFIX,
          });
          setTxStatus('confirming');
          await waitForSuccess(publicClient, approveTxHash, 'Approve');
          setTxStatus('awaiting_wallet');
        }

        // 4. buy(itemTypeId, token)
        const buyTxHash = await writeContractAsync({
          address: GAME_ADDRESS,
          abi: cupmasterGameAbi,
          functionName: 'buy',
          args: [BigInt(gameType), payWith],
          dataSuffix: ATTRIBUTION_SUFFIX,
        });
        setTxStatus('confirming');
        await waitForSuccess(publicClient, buyTxHash, 'Buy');

        // 5. Submit the tx hash so the backend credits the energy.
        setTxStatus('submitting');
        const authed = getAuthedApi(address);
        const submitRes = await authed?.purchase.submit.$post({
          json: { tx_hash: buyTxHash },
        });
        if (!submitRes?.ok) {
          setBuyError('submit_failed');
          setTxStatus('error');
          return false;
        }

        setTxStatus('success');
        return true;
      } catch (err) {
        if (isUserRejection(err)) {
          setTxStatus('rejected');
        } else {
          console.error('Purchase error', err);
          setTxStatus('error');
        }
        return false;
      }
    },
    [address, publicClient, writeContractAsync]
  );

  return { buyEnergy, txStatus, buyError, resetTxStatus, resetBuyError };
}
