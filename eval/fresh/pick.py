"""Daily fresh wallets, picked by the scheduled job itself with a fixed written rule (declared 2026-12-06, before the
first fresh day): wallets nobody chose by hand, run for the days just before the run. The list is sealed before any
data is collected for it.

Rule r2 (from the second fresh day, 2026-12-06):
1. trending_pools (solana, duration=24h, pages 1-2, include=base_token) at run time; keep pools created in the 72 hours
   before the run with reserve >= $20k; one pool per base mint, CoinGecko order.
2. For each kept pool in order: the first top_traders wallet (traders=50, CoinGecko order) with 4-60 total trades in
   that token that is not in an earlier universe, an earlier fresh day, or the development list; stop at 8 wallets.
3. Window: the three UTC days ending with the given day [day - 2, day + 1). Method: the default method at the pinned
   commit, fixed planner.
Rule r1 (first fresh day only, 2026-12-05): any pool age, reserve >= $50k, a one-day window. 6 of its 8 wallets had no
rows that day, so r2 picks wallets active in young pools and reads three days.

Usage: python3 -I pick.py --day YYYY-MM-DD --commit SHA --exclude a.json,b.json --out universe.json
The CoinGecko key is read from the file named by CG_KEY_FILE and only sent as a request header."""
import argparse, hashlib, json, os, time, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone

API = "https://pro-api.coingecko.com/api/v3"
RULE, WALLETS, MIN_TRADES, MAX_TRADES, MIN_RESERVE, MAX_POOL_AGE_H, WINDOW_DAYS = "fresh-r2", 8, 4, 60, 20000, 72, 3
DEV = {"55KggoKVUt9QP9AWdQEDKKW7dWqHWrYSKLzTpxyCepSa", "GhMxDMDe3YgkHDLYeCPrJ5CKi1N8kVYtSRpKDViG28ue",
       "FcSCwPNo9jEi6T2hpJyS6Qyf7gnbCQBMRp9j4EQq4G58", "579zerMkXu979CjqTytivkRxzhVdiN7sovS7AnMxaDic",
       "2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828", "2NA3p8Dvo8qWzYyJ7rwTaVZD66EH2eq2NSyFCScsbhHW"}
calls = 0


def key():
    for line in open(os.environ["CG_KEY_FILE"]):
        if line.startswith("COINGECKO_API_KEY="):
            return line.split("=", 1)[1].strip().strip("'\"")
    raise SystemExit("no COINGECKO_API_KEY in CG_KEY_FILE")


def get(path, **params):
    global calls
    url = f"{API}{path}?{urllib.parse.urlencode(params)}"
    for attempt in range(4):
        calls += 1
        time.sleep(0.4)
        try:
            req = urllib.request.Request(url, headers={"x-cg-pro-api-key": key(), "accept": "application/json"})
            return json.load(urllib.request.urlopen(req, timeout=30))
        except Exception:
            time.sleep(2 ** attempt)
    raise SystemExit(f"CoinGecko request failed: {path}")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--day", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--exclude", default="", help="comma-separated universe JSON files whose wallets are excluded")
    p.add_argument("--out", required=True)
    a = p.parse_args()
    day = date.fromisoformat(a.day)
    seen = set(DEV)
    for path in filter(None, a.exclude.split(",")):
        seen |= {w["wallet"] for w in json.load(open(path))["wallets"]}
    pools, oldest = [], (datetime.now(timezone.utc) - timedelta(hours=MAX_POOL_AGE_H)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for page in (1, 2):
        for item in get("/onchain/networks/solana/trending_pools", include="base_token", page=page, duration="24h").get("data", []):
            attr, mint = item["attributes"], item["relationships"]["base_token"]["data"]["id"].split("_", 1)[1]
            created = attr.get("pool_created_at") or ""
            if created >= oldest and float(attr.get("reserve_in_usd") or 0) >= MIN_RESERVE and mint not in {x["mint"] for x in pools}:
                pools.append({"pool": attr["address"], "name": attr["name"], "mint": mint, "created": created,
                              "reserve_usd": attr.get("reserve_in_usd")})
    chosen = []
    for pool in pools:
        if len(chosen) >= WALLETS:
            break
        traders = ((get(f"/onchain/networks/solana/tokens/{pool['mint']}/top_traders", traders=50).get("data") or {})
                   .get("attributes") or {}).get("traders") or []
        for t in traders:
            n = int(t.get("total_buy_count") or 0) + int(t.get("total_sell_count") or 0)
            if MIN_TRADES <= n <= MAX_TRADES and t["address"] not in seen:
                seen.add(t["address"])
                chosen.append({"wallet": t["address"], "source": "trader", "via_mint": pool["mint"], "via_pool": pool["pool"]})
                break
    universe = {
        "name": f"Fresh wallets {a.day}", "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "rule": RULE,
        "window": {"from": (day - timedelta(days=WINDOW_DAYS - 1)).isoformat(), "to": (day + timedelta(days=1)).isoformat(),
                   "note": "UTC; the three days ending with the run's previous day, closed before collection starts"},
        "selection_rules": [
            f"trending_pools (solana, duration=24h, pages 1-2, include=base_token) at run time; keep pools created after {oldest} (72 h before the run) with reserve >= $20k; one per base mint, CoinGecko order",
            "for each kept pool in order, the first top_traders wallet (traders=50, CoinGecko order) with 4-60 total trades in that token, not in an excluded universe or the development list; stop at 8",
            "window: the three UTC days ending with the previous day; method: the default method at the pinned commit, fixed planner"],
        "excluded_dev_wallets": sorted(DEV),
        "excluded_universes": sorted(os.path.basename(x) for x in filter(None, a.exclude.split(","))),
        "method": {"repo_commit": a.commit, "events_per_wallet_cap": 40, "heldout_rows_per_wallet_cap": 30},
        "material_threshold_usd": 1.0,
        "kill_criterion": {"material_exceptions_min": 0, "priced_tier_1_2_share_min": 0, "heldout_market_p50_max_pct_non_launch": 10.0, "heldout_n_min": 0},
        "report": "all picked wallets reported, including wallets with no rows; no wallet dropped after collection",
        "pools_seen": pools, "wallets": chosen}
    canon = json.dumps(universe, sort_keys=True, separators=(",", ":")).encode()
    open(a.out, "wb").write(canon)
    print(json.dumps({"day": a.day, "wallets": len(chosen), "pools": len(pools), "calls": calls, "sha256": hashlib.sha256(canon).hexdigest()}))


if __name__ == "__main__":
    main()
