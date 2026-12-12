import type { Category } from './types.ts';

export const NATIVE_SOL = 'So11111111111111111111111111111111111111111';
// Display labels only; none of these identifiers decide a category.
export const PROGRAM_LABELS: Record<string, string> = {
  ComputeBudget111111111111111111111111111111: 'Compute Budget',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'SPL Token',
  '11111111111111111111111111111111': 'System Program',
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: 'Associated Token Account',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022',
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'Pump.fun bonding curve',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap AMM',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: 'Jupiter v6',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpool',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
};
function rawDecimal(raw: bigint, decimals: number): string {
  const digits = (raw < 0n ? -raw : raw).toString().padStart(decimals + 1, '0');
  return (raw < 0n ? '-' : '') + (decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits);
}
export function classify(data: any, wallet: string) {
  const unavailable = { category: 'unknown' as Category, status: 'tx_unavailable', wallet_signed: null as boolean | null,
    wallet_token_changes: [] as Array<{ mint: string; amount: string }>, programs: [] as Array<{ id: string; label?: string }> };
  const tx = data?.result;
  if (!tx || data.error) return unavailable;
  const meta = tx.meta, message = tx.transaction?.message, keys = message?.accountKeys;
  if (!meta || !Array.isArray(keys) || !Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances)) return unavailable;
  const addresses = keys.map((k: any) => typeof k === 'string' ? k : k.pubkey);
  const signed = keys.some((k: any, i: number) => addresses[i] === wallet &&
    (typeof k === 'object' ? k.signer : i < (message.header?.numRequiredSignatures ?? 0)));
  const balances = new Map<string, { before: bigint; after: bigint; decimals: number }>();
  const owned = new Set<number>();
  try {
    for (const [phase, rows] of [['before', meta.preTokenBalances], ['after', meta.postTokenBalances]] as const) {
      for (const b of rows) {
        if (b.owner !== wallet) continue;
        owned.add(b.accountIndex);
        const { amount, decimals } = b.uiTokenAmount;
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return unavailable;
        const item = balances.get(b.mint) ?? { before: 0n, after: 0n, decimals };
        if (item.decimals !== decimals) return unavailable;
        item[phase] += BigInt(amount); balances.set(b.mint, item);
      }
    }
  } catch { return unavailable; }
  const instructions = [...(message.instructions ?? []), ...(meta.innerInstructions ?? []).flatMap((i: any) => i.instructions ?? [])];
  const index = addresses.indexOf(wallet);
  if (index >= 0 && meta.preBalances?.[index] != null && meta.postBalances?.[index] != null) {
    let delta = BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]);
    if (addresses[0] === wallet) delta += BigInt(meta.fee ?? 0); // remove the fee from the economic change
    // Remove identifiable token-account rent payments/refunds from native SOL flows.
    for (const i of instructions) {
      const p = i.parsed, info = p?.info;
      if (p?.type === 'createAccount' && info?.source === wallet && owned.has(addresses.indexOf(info.newAccount))) delta += BigInt(info.lamports ?? 0);
      if (p?.type === 'closeAccount' && info?.destination === wallet) {
        const account = addresses.indexOf(info.account);
        if (owned.has(account)) delta -= BigInt(meta.preBalances[account] ?? 0) - BigInt(meta.postBalances[account] ?? 0);
      }
    }
    balances.set(NATIVE_SOL, { before: 0n, after: delta, decimals: 9 });
  }
  const changes = [...balances].map(([mint, b]) => ({ mint, raw: b.after - b.before, amount: rawDecimal(b.after - b.before, b.decimals) })).filter(b => b.raw !== 0n);
  const incoming = changes.filter(b => b.raw > 0n), outgoing = changes.filter(b => b.raw < 0n);
  const minted = new Set(instructions.filter((i: any) => /^mintTo(Checked)?$/.test(i.parsed?.type)).map((i: any) => i.parsed.info?.mint));
  const burned = new Set(instructions.filter((i: any) => /^burn(Checked)?$/.test(i.parsed?.type)).map((i: any) => i.parsed.info?.mint));
  let category: Category = 'unknown';
  if (!meta.err) {
    if (outgoing.length === 2 && incoming.length === 1 && minted.has(incoming[0].mint)) category = 'lp_add';
    else if (outgoing.length === 1 && incoming.length === 2 && burned.has(outgoing[0].mint)) category = 'lp_remove';
    else if (outgoing.length && incoming.length) category = outgoing.length === 1 && incoming.length === 1 ? 'swap' : 'unknown';
    else if (incoming.length && !outgoing.length) {
      if (signed && incoming.some(b => minted.has(b.mint))) category = 'mint';
      else category = signed ? 'claim' : 'unsolicited_receipt';
    } else if (!changes.length && instructions.some((i: any) => /^(transfer|transferChecked)$/.test(i.parsed?.type) &&
      owned.has(addresses.indexOf(i.parsed.info?.source)) && owned.has(addresses.indexOf(i.parsed.info?.destination)))) category = 'transfer_in'; // a transfer among the wallet's token accounts, net zero
  }
  return { category, status: meta.err ? 'tx_failed' : 'confirmed', wallet_signed: signed,
    wallet_token_changes: changes.map(({ mint, amount }) => ({ mint, amount })),
    programs: [...new Set<string>(instructions.map((i: any) => i.programId ?? addresses[i.programIdIndex]).filter(Boolean))]
      .map(id => ({ id, ...(PROGRAM_LABELS[id] ? { label: PROGRAM_LABELS[id] } : {}) })) };
}
