// Inspector views built from sealed files: one row as a calm card, the newest sealed pack, and a live recovery receipt.
// The human layer comes first; traces, JSON and the Koinly row sit in drawers under the card.
import {escape as e, short, words, count, amount, usd} from './data.js';
import {label} from './copy.js';
import {resultCard, resultDrawers, eventTime, evidenceList, json, link, verdict as tierVerdict} from './presentation.js';
import {caseKoinlyCsv} from './case.js';
import {canonicalJson} from './receipt.js';
import {changeSignificantDigit, hex} from './seal.js';

// Two rows from the Dec 7 sealed run, shipped byte for byte so the browser can hash them against the pack.
export const SAMPLE_ROWS = {
  swap: {day: '2026-12-07', wallet: 'HTtAfcqjdxtZSznHPNfREcphmvKaKUsqT1WjsT95dKum', index: 0},
  refusal: {day: '2026-12-07', wallet: '8e9bkF9q2cZqRpLqGNgimr19mhHarW7p1yvSreTC6qg6', index: 2},
};
export const rowHash = ({day, wallet, index}) => `#/row/${day}/${wallet}/${index}`;
export function rowRoute(hash) {
  const match = /^#\/row\/(\d{4}-\d{2}-\d{2})\/([1-9A-HJ-NP-Za-km-z]{32,44})\/(\d{1,4})$/.exec(hash);
  return match ? {day: match[1], wallet: match[2], index: Number(match[3])} : null;
}
export const rowFile = ({day, wallet}) => `runs/sealed/${day}/${wallet}/investigations.json`;

const fine = new Intl.NumberFormat('en-US', {maximumSignificantDigits: 4});
// Four significant digits below a dollar, cents above: enough to read, never a wall of decimals.
export const price4 = value => {
  const n = Number(value);
  return value == null || !Number.isFinite(n) ? '—' : Math.abs(n) >= 1 ? usd(n) : `$${fine.format(n)}`;
};
const tokens = value => Math.abs(Number(value)) >= 1000 ? count(value) : amount(value);
const coins = {'usd-coin': 'USDC', solana: 'SOL', tether: 'USDT', 'wrapped-solana': 'SOL'};
const mints = {So11111111111111111111111111111111111111111: 'SOL', So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT'};
const coinOf = details => coins[details?.counter_coin_id] ?? mints[details?.counter_mint] ?? words(details?.counter_coin_id ?? 'the other token');
const symbolOf = value => !value ? 'token' : value.length > 14 ? short(value) : value;
const span = seconds => seconds >= 3600 ? `${count(seconds / 3600)} h` : seconds >= 60 ? `${count(seconds / 60)} min` : `${count(seconds)} s`;
const monthDay = unix => new Date(unix * 1000).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const results = (row, tool) => (row.trace ?? []).filter(step => step.tool === tool).map(step => step.result ?? {});
const first = (row, tool) => results(row, tool)[0] ?? {};
const cents = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
const rowValue = (tier, quantity) => {
  if (typeof tier.price_usd !== 'number' || !Number.isFinite(tier.price_usd)) return '—';
  const value = tier.price_usd * Number(quantity);
  return Number.isFinite(value) ? value >= 0.01 ? cents.format(value) : price4(value) : '—';
};
// The quantity in the unit the price is quoted per, so Received × price is the row value. A receipt carries it unit-labelled;
// an older counter-leg receipt or sealed row still holds the token amount its price was divided by; otherwise the row's amount.
// Read only: nothing hashed is rewritten. (A Token-2022 scaled-UI token prices one UI unit, the raw change times its multiplier.)
export function quantityOf(row) {
  const counted = row.tier?.tier === 'counter_leg' ? Number(row.tier.details?.token_amount) : NaN;
  return row.quantity?.amount ?? (Number.isFinite(counted) && counted > 0 ? counted : row.event.amount);
}

// What the card says, built only from the sealed row.
export function rowStory(row) {
  const {event, tier} = row, profile = first(row, 'token_profile'), quantity = quantityOf(row);
  const symbol = symbolOf(event.symbol ?? profile.symbol), name = profile.name && profile.name !== symbol ? profile.name : '';
  const received = `${tokens(quantity)} ${symbol}`, base = {symbol, name, received, time: eventTime(event.time)};
  const priced = {mark: 'tag', tone: 'priced', verdictText: 'Recovered', figure: {value: price4(tier.price_usd), raw: tier.price_usd, unit: `per ${symbol}`}};
  if (tier.result_type === 'point' && tier.tier === 'counter_leg') {
    const d = tier.details ?? {}, coin = coinOf(d), paid = `${tokens(d.counter_amount)} ${coin}`;
    return {...base, ...priced, tamper: 'figure',
      why: `The wallet paid ${paid} for ${tokens(quantity)} ${symbol} in one swap. CoinGecko put ${coin} at ${price4(d.counter_usd)} at that second, so each ${symbol} cost ${price4(tier.price_usd)}.`,
      facts: [['Paid', paid], ['Received', received], ['Row value', rowValue(tier, quantity)]]};
  }
  if (tier.result_type === 'point' && tier.tier === 'nearest_trades') {
    const d = tier.details ?? {}, pools = d.pools?.length ?? 0, spread = (d.spread - 1) * 100;
    return {...base, ...priced, tamper: 'figure',
      why: `The median of ${count(d.count)} trades within ${count(d.max_offset_seconds)} seconds of the transfer${pools ? `, across ${count(pools)} ${pools === 1 ? 'pool' : 'pools'}` : ''}. The wallet’s own transaction is left out.`,
      facts: [['Pools', pools ? `${count(pools)}${Number.isFinite(spread) ? ` · spread ${spread.toFixed(2)}%` : ''}` : '—'],
        ['Trades used', `${count(d.count)} within ±${count(d.half_width_seconds ?? d.max_offset_seconds)} s`], ['Row value', rowValue(tier, quantity)]]};
  }
  if (tier.result_type === 'refusal') {
    const checks = tier.details?.checks ?? [], widest = checks.at(-1), need = Number(/count < (\d+)/.exec(widest?.failed_checks?.join(' ') ?? '')?.[1]);
    const candle = tier.details?.latest_observed_candle ?? first(row, 'price_at').latest_observed_candle;
    const why = widest && Number.isFinite(need)
      ? `${widest.count ? `Only ${count(widest.count)} ${widest.count === 1 ? 'trade' : 'trades'}` : 'Nobody traded'} ${symbol} within ${span(widest.half_width_seconds)} of the transfer, and a price needs at least ${count(need)}.${candle ? ` The last price candle is from ${monthDay(candle)}.` : ''} No number was booked.`
      : tierVerdict(tier);
    return {...base, mark: 'stop', tone: 'refused', verdictText: 'Refused', tamper: 'received',
      figure: {value: 'No price', unit: label('cause', tier.cause ?? 'evidence_unavailable').toLowerCase()}, why,
      facts: [widest ? [`Trades ±${span(widest.half_width_seconds)}`, Number.isFinite(need) ? `${count(widest.count)} of ${count(need)} needed` : count(widest.count)] : ['Cause', label('cause', tier.cause ?? 'evidence_unavailable')],
        ['Last candle', candle ? monthDay(candle) : 'none'], ['Received', received]]};
  }
  return {...base, ...priced, tone: tier.result_type === 'range' ? 'range' : 'priced', verdictText: tier.result_type === 'range' ? 'Range' : 'Recovered', tamper: 'received',
    figure: tier.result_type === 'range' && tier.band?.length ? {value: tier.band.map(price4).join(' – '), raw: tier.band.join(' – '), unit: `per ${symbol}`} : priced.figure,
    why: tierVerdict(tier), facts: [['Method', label('tier', tier.tier)], ['Received', received], ['Row value', rowValue(tier, quantity)]]};
}

// The literal the "Change one digit" button edits inside the sealed file.
export const rowNeedle = row => row.tier.result_type === 'point' && Number.isFinite(row.tier.price_usd)
  ? `"price_usd": ${JSON.stringify(row.tier.price_usd)}` : `"amount": ${JSON.stringify(row.event.amount)}`;

// The engine's trace, one plain line per step.
export function rowSteps(row) {
  return (row.trace ?? []).map(step => {
    const r = step.result ?? {};
    switch (step.tool) {
      case 'tx_details': return ['Transaction read', `${words(r.category ?? 'transfer')} · ${r.wallet_signed ? 'signed by the wallet' : 'not signed by the wallet'}`, 'ok'];
      case 'scaled_amount_check': return ['Units checked', r.status === 'ok' ? `display multiplier ${amount(r.multiplier)}` : words(r.status), r.status === 'ok' ? 'ok' : 'warn'];
      case 'counter_leg': return ['Own swap', r.result_type === 'point' ? `priced from the other leg at ${price4(r.price_usd)}` : 'no other leg to price from', r.result_type === 'point' ? 'used' : 'skip'];
      case 'token_profile': return ['Token profile', `${r.name ?? r.symbol ?? 'unknown token'} · ${r.coingecko_coin_id ? 'listed on CoinGecko' : 'onchain only, no CoinGecko coin'}`, 'ok'];
      case 'price_at': return ['Price candle', r.mid_usd != null ? `${r.interval ?? 'nearest'} candle ${price4(r.low)} – ${price4(r.high)}` : `none at the transfer${r.latest_observed_candle ? `; the last is from ${monthDay(r.latest_observed_candle)}` : ''}`, r.mid_usd != null ? 'ok' : 'warn'];
      case 'trades_near': return [`Trades ±${span(r.half_width_seconds ?? step.input?.half ?? 0)}`, `${count(r.count ?? 0)} usable of ${count(r.observed_count ?? 0)} seen${r.accepted ? ` · median ${price4(r.median_usd)}` : ''}`, r.accepted ? 'used' : 'fail'];
      default: return [words(step.tool), '', 'ok'];
    }
  }).filter((step, i, all) => i === 0 || step.join('|') !== all[i - 1].join('|'));
}
const stepList = steps => `<ol class="rc-steps">${steps.map(([title, text, state], i) => `<li data-state="${e(state)}"><span class="rc-step-n">${i + 1}</span><span><strong>${e(title)}</strong>${text ? `<small>${e(text)}</small>` : ''}</span></li>`).join('')}</ol>`;
const uniqueEvidence = items => [...new Map((items ?? []).map(item => [item.url, item])).values()];
const koinlyDrawer = (symbol, time, tier) => {
  if (tier.result_type !== 'point') return {note: 'no row', body: `<p class="rc-note">No Koinly row. ${tier.result_type === 'refusal' ? 'A refused price stays flagged for review instead of becoming a number.' : 'A range is not a single rate, so it stays flagged for review.'}</p>`};
  const file = caseKoinlyCsv(symbol, time, tier.price_usd);
  return {note: file.filename, file, body: `<p class="rc-note">One row for Koinly’s custom prices: the event second and the recovered rate. Settings → Custom prices → choose the token → upload.</p>
    <pre class="rc-csv">${e(file.content)}</pre><button type="button" class="rc-btn dark" data-koinly>Download ${e(file.filename)}</button>`};
};

export function renderSealedRow(row, {day, wallet, index}, pack = null) {
  const story = rowStory(row), koinly = koinlyDrawer(row.event.symbol ?? story.symbol, row.event.time, row.tier);
  const file = rowFile({day, wallet}), packName = pack?.file?.split('/').pop() ?? `pack-${day}.json`;
  const facts = story.facts.map(([term, value]) => [term, term === 'Received' && story.tamper === 'received' ? `<span data-received>${e(value)}</span>` : e(value)]);
  const proof = `<div class="rc-proof" data-state="checking" id="row-proof">
      <span class="rc-proof-mark" aria-hidden="true"><span class="px" data-px="seal"></span></span>
      <span class="rc-proof-text"><span class="rc-proof-label">SHA-256 of this run file</span><code class="rc-proof-value" data-digest>computing…</code></span>
      <output class="rc-badge" data-badge data-state="checking" aria-live="polite">checking</output>
      <button type="button" class="rc-btn small" data-row-tamper aria-pressed="false">Change one digit</button>
    </div>
    <p class="rc-chain">Listed in <a href="#/seal">${e(packName)}</a>, whose SHA-256 is written in a Solana memo.</p>`;
  const card = resultCard({mark: story.mark, eyebrow: `Sealed run · ${e(story.time)}`, title: e(story.symbol), name: e([story.name, `wallet ${short(wallet)}`].filter(Boolean).join(' · ')),
    tone: story.tone, verdictText: story.verdictText, figure: {value: e(story.figure.value), raw: story.figure.raw, unit: e(story.figure.unit)},
    why: e(story.why), facts, proof});
  const evidence = `${stepList(rowSteps(row))}<h3 class="rc-sub">Sources</h3>${evidenceList(uniqueEvidence(row.tier.evidence))}`;
  const audit = `<p class="rc-note">The row as sealed, without its raw trade lists. Full file: <a href="${e(file)}">${e(file.split('/').pop())}</a> · row ${index + 1}.</p>
    <pre class="rc-json">${json({event: row.event, tier: row.tier, decision: row.decision, classification: row.classification})}</pre>`;
  return `<section class="rc-wrap" aria-label="Sealed row">${card}</section>${resultDrawers([
    {id: 'row-evidence', title: 'Evidence', note: 'price-source steps and sources', body: evidence},
    {id: 'row-audit', title: 'Audit JSON', note: 'full precision', body: audit},
    {id: 'row-koinly', title: 'Koinly CSV', note: koinly.note, body: koinly.body}])}`;
}
export const rowKoinly = row => row.tier.result_type === 'point' ? caseKoinlyCsv(row.event.symbol ?? 'token', row.event.time, row.tier.price_usd) : null;

// The tampered figure: a price shown in red, or the received amount when the row has no price.
export function tamperedText(row, value) {
  const story = rowStory(row);
  return story.tamper === 'figure' ? price4(Number(value)) : `${tokens(value)} ${story.symbol}`;
}

const sum = (day, key) => day.wallets.reduce((total, wallet) => total + (wallet[key] ?? 0), 0);
export const blinkUrl = (origin, sha256) => `https://dial.to/?action=${encodeURIComponent(`solana-action:${origin}/api/actions/seal?sha256=${sha256}`)}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const longDay = day => { const [y, m, d] = String(day).slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
export function renderSealView(days, origin, rows = []) {
  const day = days?.[0];
  if (!day?.seal) return '<p class="empty">No sealed runs available.</p>';
  const {seal} = day, n = day.wallets.length, name = seal.file.split('/').pop(), action = `${origin}/api/actions/seal?sha256=${seal.sha256}`;
  const checked = sum(day, 'investigated'), priced = sum(day, 'priced'), refused = sum(day, 'refused'), range = Math.max(0, checked - priced - refused);
  const verify = `<div class="rc-hashes verification" data-pack>
      <div class="rc-hash"><span>SHA-256 of the file, computed in your browser</span><code data-pack-digest>computing…</code></div>
      <div class="rc-hash"><span>SHA-256 in the Solana memo · ${e(eventTime(seal.confirmed_at))}</span><code>${e(seal.sha256)}</code></div>
      <div class="rc-actions"><button type="button" class="rc-btn dark" data-pack-verify>Verify on Solana</button><button type="button" class="rc-btn" data-pack-tamper aria-pressed="false">Change one digit</button>
        <a class="rc-link" href="https://solscan.io/tx/${encodeURIComponent(seal.signature)}" target="_blank" rel="noreferrer">Solscan ↗</a></div>
      <output class="rc-status" data-pack-status aria-live="polite">Not checked yet</output>
    </div>`;
  const card = resultCard({mark: 'seal', eyebrow: `Sealed on Solana · ${e(eventTime(seal.confirmed_at))}`, title: `Daily Proof · ${e(longDay(day.day))}`, name: `<span class="mono rc-file">${e(name)}</span>`,
    tone: 'sealed', verdictText: 'Sealed', figure: {value: `${count(n)}/${count(n)}`, unit: 'watchlist wallets sealed'},
    why: `${count(checked)} rows checked: ${count(priced)} priced, ${count(range)} given a price range, ${count(refused)} refused with a cause. The pack lists every wallet’s run file by SHA-256, and the pack’s own SHA-256 is written in a Solana memo. Recompute it here; change one digit and it stops matching.`,
    facts: [['Rows checked', count(checked)], ['Priced', count(priced)], ['Price range', count(range)], ['Refused', count(refused)]],
    extra: verify,
    actions: `<div class="rc-attest"><a class="rc-btn soft" href="${e(blinkUrl(origin, seal.sha256))}" target="_blank" rel="noreferrer">Attest this proof on Solana ↗</a><span class="rc-attest-help">Optional: write a memo from your wallet confirming you verified this hash.</span></div>${rows.map(([text, hash]) => `<a class="rc-btn" href="${e(hash)}">${e(text)}</a>`).join('')}`});
  const wallets = `<ul class="rc-wallets">${day.wallets.map(w => { const r = Math.max(0, (w.investigated ?? 0) - (w.priced ?? 0) - (w.refused ?? 0)); return `<li><a href="#/run/daily/${e(day.day)}/${e(w.wallet)}"><code>${e(short(w.wallet))}</code><span>${count(w.priced ?? 0)} priced${r ? ` · ${count(r)} range` : ''} · ${count(w.refused ?? 0)} refused</span></a></li>`; }).join('')}</ul>`;
  const blink = `<p class="rc-note">Attesting is optional. A Solana Action returns an unsigned memo transaction that repeats this pack’s SHA-256. Your wallet signs and pays the fee; the server holds no keys.</p>
    <dl class="rc-kv"><dt>Action</dt><dd><code>${e(action)}</code></dd><dt>Rules</dt><dd><code>${e(origin)}/actions.json</code></dd><dt>Memo</dt><dd><code>priceroot:v1:attest:${e(seal.sha256)}</code></dd></dl>
    <p>${link(blinkUrl(origin, seal.sha256), 'Open in dial.to ↗')}</p>`;
  const earlier = days.slice(1).map(d => `<li><a href="#/run/daily/${e(d.day)}/${e(d.wallets[0]?.wallet ?? '')}"><span>${e(d.day)}</span><span>${count(d.wallets.length)} wallets · ${count(sum(d, 'priced'))} priced · ${count(sum(d, 'refused'))} refused</span></a></li>`).join('');
  return `<section class="rc-wrap" aria-label="Verify the newest seal">${card}</section>${resultDrawers([
    {id: 'seal-wallets', title: 'Wallets', note: `${count(n)} in this pack`, body: wallets},
    {id: 'seal-blink', title: 'Solana Action', note: 'attest from any wallet', body: blink},
    {id: 'seal-audit', title: 'Audit JSON', note: 'seal record', body: `<pre class="rc-json">${json(seal)}</pre>`},
    earlier && {id: 'seal-earlier', title: 'Earlier runs', note: `${count(days.length - 1)} sealed days`, body: `<ul class="rc-wallets">${earlier}</ul>`}])}`;
}

// A live /api/recover answer: the same card, with a receipt digest the browser recomputes.
export const recoveryBody = ({sha256, ...body}) => body;
export const recoveryRow = recovery => ({event: {symbol: recovery.symbol, time: recovery.time, amount: recovery.amount, mint: recovery.mint},
  quantity: recovery.quantity, tier: recovery.tier, trace: []});
// The digest-covered number "Change one digit" edits is the one the card shows: the price, or else the Received quantity.
// A refusal with neither (a multi-signer transaction has no amount) gets no tamper button instead of one that breaks the badge.
const hasDigit = value => value != null && /\d/.test(String(value));
export function recoveryTamperField(recovery) {
  if (rowStory(recoveryRow(recovery)).tamper === 'figure' && Number.isFinite(recovery.tier?.price_usd)) return 'price';
  return hasDigit(recovery.quantity?.amount) ? 'quantity' : hasDigit(recovery.amount) ? 'amount' : null;
}
export async function recoveryDigest(recovery, changed = false) {
  const body = structuredClone(recoveryBody(recovery)), field = changed ? recoveryTamperField(recovery) : null;
  const edit = value => new TextDecoder().decode(changeSignificantDigit(new TextEncoder().encode(String(value))));
  if (changed && !field) throw new Error('This receipt has no number on the card to change.');
  if (field === 'price') body.tier.price_usd = Number(edit(body.tier.price_usd));
  if (field === 'quantity') body.quantity.amount = edit(body.quantity.amount);
  if (field === 'amount') body.amount = edit(body.amount);
  const value = field === 'price' ? body.tier.price_usd : field === 'quantity' ? body.quantity.amount : field === 'amount' ? body.amount : null;
  return {digest: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(body)))), body, value};
}
// The engine's own words for a refusal, "Could not determine: <cause> (<reason>).", after the plain cause sentence.
export function refusalWhy(tier) {
  const reason = /^Could not determine: [a-z_]+ \((.+)\)\.?$/s.exec(tier.reason ?? '')?.[1]?.trim();
  return reason ? `${tierVerdict(tier)} ${reason[0].toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? '' : '.'}` : tierVerdict(tier);
}
export function renderRecovery(recovery) {
  const row = recoveryRow(recovery);
  const story = rowStory(row), koinly = koinlyDrawer(recovery.symbol ?? story.symbol, recovery.time, recovery.tier);
  const facts = story.facts.map(([term, value]) => [term, term === 'Received' && story.tamper === 'received' ? `<span data-received>${e(value)}</span>` : e(value)]);
  const proof = `<div class="rc-proof" data-state="checking" id="row-proof">
      <span class="rc-proof-mark" aria-hidden="true"><span class="px" data-px="receipt"></span></span>
      <span class="rc-proof-text"><span class="rc-proof-label">SHA-256 of this receipt</span><code class="rc-proof-value" data-digest>computing…</code></span>
      <output class="rc-badge" data-badge data-state="checking" aria-live="polite">checking</output>
      ${recoveryTamperField(recovery) ? '<button type="button" class="rc-btn small" data-recovery-tamper aria-pressed="false">Change one digit</button>' : ''}
    </div>
    <p class="rc-chain">Computed over the receipt’s canonical JSON. ${recovery.source === 'recorded' ? e(recovery.note ?? 'Replayed from a recorded case on this server.') : 'Fetched live from Solana mainnet and CoinGecko.'}</p>`;
  const card = resultCard({mark: story.mark, eyebrow: `${recovery.source === 'recorded' ? 'Recorded recovery' : 'Live recovery'} · ${e(story.time)}`, title: e(story.symbol),
    name: e([story.name, recovery.wallet ? `wallet ${short(recovery.wallet)}` : '', recovery.category ? words(recovery.category) : ''].filter(Boolean).join(' · ')),
    tone: story.tone, verdictText: story.verdictText, figure: {value: e(story.figure.value), raw: story.figure.raw, unit: e(story.figure.unit)},
    why: e(recovery.tier.reason && story.tone === 'refused' && !recovery.tier.details?.checks ? refusalWhy(recovery.tier) : story.why), facts, proof});
  return `<section class="rc-wrap" aria-label="Recovered price">${card}</section>${resultDrawers([
    {id: 'recovery-evidence', title: 'Evidence', note: `${count(recovery.coingecko_calls ?? 0)} CoinGecko ${recovery.coingecko_calls === 1 ? 'call' : 'calls'}`, body: `<p class="rc-note">Transaction <code>${e(short(recovery.signature))}</code></p>${evidenceList(uniqueEvidence(recovery.evidence))}`},
    {id: 'recovery-audit', title: 'Audit JSON', note: 'full precision', body: `<pre class="rc-json">${json(recovery)}</pre>`},
    {id: 'recovery-koinly', title: 'Koinly CSV', note: koinly.note, body: koinly.body}])}`;
}
export const recoveryKoinly = recovery => recovery?.tier?.result_type === 'point' ? caseKoinlyCsv(recovery.symbol ?? 'token', recovery.time, recovery.tier.price_usd) : null;
// A bare signature or an explorer link goes to /api/recover; anything else is a free-form question for /api/ask.
export const looksLikeSignature = text => /^[1-9A-HJ-NP-Za-km-z]{60,90}$/.test(text.trim()) || /\/tx\/[1-9A-HJ-NP-Za-km-z]{60,90}(?:[/?#]|$)/.test(text.trim());
