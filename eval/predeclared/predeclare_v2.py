# Builds the predeclared airdrop-recipient cohort (universe v2) by fixed rules, before any result on these wallets.
import json, sys, time, hashlib
from cg import get, CALLS  # small CoinGecko GET helper: key read from the environment file, sent only as a header
V1 = json.load(open("eval/predeclared/universe_v1.json"))
EXCL = set(V1["excluded_dev_wallets"]) | {w["wallet"] for w in V1["wallets"]}
def iso(t): return time.strftime("%Y-%m-%dT%H:%M", time.gmtime(t))
st, new = get("/coins/list/new")
st, allc = get("/coins/list", include_platform="true")
sol = {c["id"]: c["platforms"].get("solana") for c in (allc or []) if c.get("platforms", {}).get("solana")}
cands = [dict(c, mint=sol[c["id"]]) for c in (new or []) if c["id"] in sol]   # file order = CoinGecko's order (newest first)
chosen, checked = [], []
for c in cands:
    if len(chosen) >= 12: break
    st, h = get(f"/onchain/networks/solana/tokens/{c['mint']}/top_holders", holders=40)
    holders = (((h or {}).get("data") or {}).get("attributes") or {}).get("holders") or []
    tried = 0; pick = None
    for x in holders:
        w = x.get("address")
        if not w or x.get("label") or w in EXCL or tried >= 5: continue
        tried += 1
        lo = max(c["activated_at"] - 29 * 86400, int(time.mktime(time.strptime("2026-05-15", "%Y-%m-%d")) - time.timezone))
        st, t = get(f"/onchain/networks/solana/wallets/{w}/transfers", **{"from": iso(lo), "to": iso(c["activated_at"]), "direction": "in", "per_page": 300})
        ins = [r for r in (t or {}).get("data", []) if r["attributes"].get("token_address") == c["mint"]]
        if not ins: continue
        st, tr = get(f"/onchain/networks/solana/wallets/{w}/trades", **{"from": iso(lo), "to": iso(c["activated_at"]), "per_page": 300})
        swap_tx = {r["attributes"]["tx_hash"] for r in (tr or {}).get("data", [])}
        plain = [r for r in ins if r["attributes"]["tx_hash"] not in swap_tx]
        if plain: pick = w; break
    checked.append({"coin": c["id"], "mint": c["mint"], "activated_at": c["activated_at"], "holders_tried": tried, "picked": pick})
    if pick: EXCL.add(pick); chosen.append({"wallet": pick, "source": "airdrop_recipient", "via_coin": c["id"], "via_mint": c["mint"], "listed_at": iso(c["activated_at"])})
universe = {
  "name": "G1 predeclared wallet universe v2 (airdrop recipients)", "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
  "supplements": {"universe": "v1", "sha256": "3de0d1734bce07033b295dff115d7037abcf26a2251e28eb60a901fb0939cd07",
                  "sealed_signature": "4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j"},
  "why": "v1 has traders and LP providers but no airdrop recipients, the group the plan promised; v2 adds it before any v1 or v2 result is seen. v1 stays sealed and is reported in full.",
  "window": V1["window"],
  "selection_rules": [
    "coins/list/new at created_at (CoinGecko order, newest first) joined with coins/list?include_platform=true; keep coins with a Solana mint",
    "for each kept coin in order, while fewer than 12 wallets are chosen: top_holders (holders=40); try at most the first 5 holders with no label, not in v1 and not a dev wallet",
    "a tried holder qualifies if its wallet transfers (direction=in, from max(listing-29 d, 2026-05-15) to the CoinGecko listing time, one page of 300) include that mint in a transaction that is not in its wallet trades (one page of 300) over the same span: a plain receipt before CoinGecko listed the coin; the first qualifying holder is chosen, one per coin"],
  "excluded": "the 6 dev wallets and the 28 v1 wallets",
  "method": V1["method"], "material_threshold_usd": V1["material_threshold_usd"],
  "kill_criterion": V1["kill_criterion"],
  "report": "v1, v2 and v1+v2 reported separately and combined; all wallets reported; none dropped after collection",
  "coins_checked": checked, "wallets": chosen}
canon = json.dumps(universe, sort_keys=True, separators=(",", ":")).encode()
open("eval/predeclared/universe_v2.json", "wb").write(canon)
print(json.dumps({"solana_new_coins": len(cands), "coins_checked": len(checked), "wallets": len(chosen), "calls": CALLS[0], "sha256": hashlib.sha256(canon).hexdigest()}))
