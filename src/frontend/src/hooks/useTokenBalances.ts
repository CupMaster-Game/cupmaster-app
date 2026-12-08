import { tokenAddress } from '@/lib/gd';
import erc20Abi from '@backend/abis/erc20.abi';
import { GD_TOKEN_ID, STABLE_TOKEN_IDS, type PaymentTokenId } from '@backend/constants';
import { zeroAddress } from 'viem';
import { useAccount, useReadContracts } from 'wagmi';

const TOKEN_IDS: readonly PaymentTokenId[] = [GD_TOKEN_ID, ...STABLE_TOKEN_IDS];

export type TokenBalances = Partial<Record<PaymentTokenId, bigint>>;

export interface TokenBalancesResult {
  balances: TokenBalances;
  gdBalance: bigint | undefined;
  refetch: () => Promise<unknown>;
  isLoading: boolean;
}

/**
 * Live G$ and stablecoin balances of the connected wallet, refreshed every
 * 15 s. Every caller shares one query (wagmi caches by its arguments), so a
 * refetch() after a purchase updates the top bar too. A balance is undefined
 * while unknown.
 */
export function useTokenBalances(): TokenBalancesResult {
  const { address } = useAccount();
  const { data, refetch, isLoading } = useReadContracts({
    contracts: TOKEN_IDS.map((id) => ({
      address: tokenAddress(id),
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [address ?? zeroAddress],
    })),
    query: { enabled: !!address, refetchInterval: 15_000 },
  });

  const balances: TokenBalances = {};
  TOKEN_IDS.forEach((id, i) => {
    const r = data?.[i];
    // The mapped contracts lose their per-call typing; balanceOf returns uint256.
    const result: unknown = r?.status === 'success' ? r.result : undefined;
    if (typeof result === 'bigint') balances[id] = result;
  });

  return { balances, gdBalance: balances[GD_TOKEN_ID], refetch, isLoading };
}
