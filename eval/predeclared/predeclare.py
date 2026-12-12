# Builds the predeclared wallet universe by fixed rules (written before any result on these wallets is seen).
import json, os, sys, time, hashlib
from cg import get, CALLS  # small CoinGecko GET helper: key read from the environment file, sent only as a header
DEV = {"55KggoKVUt9QP9AWdQEDKKW7dWqHWrYSKLzTpxyCepSa", "GhMxDMDe3YgkHDLYeCPrJ5CKi1N8kVYtSRpKDViG28ue", "FcSCwPNo9jEi6T2hpJyS6Qyf7gnbCQBMRp9j4EQq4G58",
       "579zerMkXu979CjqTytivkRxzhVdiN7sovS7AnMxaDic", "2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828", "2NA3p8Dvo8qWzYyJ7rwTaVZD66EH2eq2NSyFCScsbhHW"}
pools = []
for page in (1, 2):
    st, b = get("/onchain/networks/solana/trending_pools", include="base_token", page=page, duration="24h")
    for p in (b or {}).get("data", []):
        a = p["attributes"]; m = p["relationships"]["base_token"]["data"]["id"].split("_", 1)[1]
        if (a.get("pool_created_at") or "") >= "2026-06-01" and float(a.get("reserve_in_usd") or 0) >= 50000 and m not in {x["mint"] for x in pools}:
            pools.append({"pool": a["address"], "name": a["name"], "mint": m, "created": a.get("pool_created_at"), "dex": p["relationships"].get("dex", {}).get("data", {}).get("id")})
chosen, seen = [], set(DEV)
for p in pools:
    if sum(1 for c in chosen if c["source"] == "trader") >= 20: break
    st, b = get(f"/onchain/networks/solana/tokens/{p['mint']}/top_traders", traders=50)
    for t in (((b or {}).get("data") or {}).get("attributes") or {}).get("traders") or []:
        n = int(t.get("total_buy_count") or 0) + int(t.get("total_sell_count") or 0)
        if 4 <= n <= 60 and t["address"] not in seen:
            seen.add(t["address"]); chosen.append({"wallet": t["address"], "source": "trader", "via_mint": p["mint"], "via_pool": p["pool"]}); break
for p in [x for x in pools if x["dex"] == "pumpswap"]:
    if sum(1 for c in chosen if c["source"] == "lp") >= 10: break
    st, b = get(f"/onchain/networks/solana/pools/{p['pool']}/liquidity_events")
    got = 0
    for e in (b or {}).get("data", []):
        w = e["attributes"].get("tx_from_address")
        if w and w not in seen:
            seen.add(w); chosen.append({"wallet": w, "source": "lp", "via_mint": p["mint"], "via_pool": p["pool"], "kind": e["attributes"].get("kind")}); got += 1
        if got >= 2: break
universe = {
  "name": "G1 predeclared wallet universe v1", "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
  "window": {"from": "2026-05-15", "to": "2026-12-05", "note": "UTC; closed before collection starts"},
  "selection_rules": [
    "trending_pools (solana, duration=24h, pages 1-2, include=base_token) at created_at; keep pools created >= 2026-06-01 with reserve >= $50k; one per base mint",
    "trader: for each kept pool in order, the first top_traders wallet (traders=50, CoinGecko order) with 4-60 total trades in that token, not already chosen; stop at 20",
    "lp: for each kept pumpswap pool in order, the first 2 new tx_from_address wallets in liquidity_events; stop at 10",
    "excluded: the 6 wallets used during development (listed in excluded_dev_wallets)"],
  "excluded_dev_wallets": sorted(DEV),
  "method": {"repo_commit": "40ba34c", "LAUNCH_WINDOW_MIN": 15, "K": 5, "TRADE_WINDOWS_S": [60, 300, 1800], "SPREAD_LIMIT": 1.5,
             "SUSPECT_POOL_RATIO": 3, "COVERAGE_START": "2026-05-01T00:00:00Z", "MARKET_TRUTH_SECONDS": 2,
             "events_per_wallet_cap": 40, "heldout_rows_per_wallet_cap": 30},
  "material_threshold_usd": 1.0,
  "kill_criterion": {"material_exceptions_min": 20, "priced_tier_1_2_share_min": 0.5, "heldout_market_p50_max_pct_non_launch": 10.0, "heldout_n_min": 100},
  "report": "all wallets reported, including wallets with no exceptions; no wallet dropped after collection",
  "pools_seen": pools, "wallets": chosen}
canon = json.dumps(universe, sort_keys=True, separators=(",", ":")).encode()
out = os.environ.get("UNPRICED_PREDECLARE_OUT", "out/predeclare/universe_v1.json")  # never overwrites the sealed copy
os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
open(out, "wb").write(canon)
print(json.dumps({"wallets": len(chosen), "traders": sum(c["source"] == "trader" for c in chosen), "lp": sum(c["source"] == "lp" for c in chosen),
                  "pools": len(pools), "pumpswap_pools": sum(p["dex"] == "pumpswap" for p in pools), "calls": CALLS[0], "sha256": hashlib.sha256(canon).hexdigest()}))
