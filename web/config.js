// Seal reads go through the read-only relay in api/seal-rpc.ts (two methods, seal account only): the public RPC
// answers 403 to browser calls from some networks. Point this at any Solana RPC to read the chain directly.
export const RPC_URL = '/api/seal-rpc';
export const LIVE_SEALS = true;
