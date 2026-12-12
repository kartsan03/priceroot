import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { redact } from './http.ts';
import type { RunResult } from './run.ts';
import type { Investigation } from './types.ts';

export function decimal(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Cannot export a non-finite rate');
  const [mantissa, exponent] = String(value).toLowerCase().split('e');
  if (!exponent) return mantissa;
  const sign = mantissa.startsWith('-') ? '-' : '', unsigned = mantissa.replace('-', '');
  const [integer, fraction = ''] = unsigned.split('.'), digits = integer + fraction;
  const position = integer.length + Number(exponent);
  return sign + (position <= 0 ? '0.' + '0'.repeat(-position) + digits : position >= digits.length ? digits + '0'.repeat(position - digits.length) : digits.slice(0, position) + '.' + digits.slice(position));
}

const utc = (time: string) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');
const cell = (value: unknown) => {
  let s = value == null ? '' : String(value);
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
const csv = (rows: unknown[][]) => rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
const escape = (text: unknown) => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const link = (url: string) => url.startsWith('https://') ? `<a href="${escape(url)}" rel="noreferrer">${escape(url)}</a>` : escape(url);
export const attribution = `<footer><a class="logo-slot" data-logo-slot href="https://www.coingecko.com/en/api" aria-label="CoinGecko API logo slot">CoinGecko</a><p>Data provided by CoinGecko<br>On-chain data provided by GeckoTerminal</p></footer>`;

const pointPrice = (r: Investigation) => (r.tier.tier === 'exact_trade' || r.tier.tier === 'nearest_trades' || r.tier.tier === 'counter_leg') && r.tier.result_type === 'point' && !r.decision.escalate && r.decision.price_usd !== null && r.decision.price_usd > 0;

export function koinlyCsv(rows: Investigation[]): string {
  return csv([['Date', 'Rate'], ...rows.filter(pointPrice).map(r => [utc(r.event.time), decimal(r.decision.price_usd!)])]);
}

export function buildOutputs(result: RunResult): Record<string, string> {
  // A token/time can carry only one custom rate; never silently overwrite conflicting rates.
  const groups = new Map<string, Investigation[]>();
  for (const r of result.rows) {
    const key = r.event.mint + ':' + utc(r.event.time);
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  const collisions = new Set<string>();
  for (const rows of groups.values()) if (new Set(rows.map(r => r.decision.price_usd).filter(p => p !== null)).size > 1) {
    for (const r of rows) collisions.add(r.event.id);
  }
  const rows = result.rows.map(r => collisions.has(r.event.id) ? { ...r, decision: { ...r.decision, escalate: true, reason: r.decision.reason + ' Conflicting rates for the same token and second.' } } : r);
  const files: Record<string, string> = {};
  files['events.csv'] = csv([['event id', 'time', 'token', 'amount', 'category', 'price', 'value', 'tier', 'confidence', 'escalate', 'result type', 'cause', 'context', 'range low', 'range high', 'range mid', 'narration', 'evidence URL', 'evidence fetched at'],
    ...rows.map(({ event: e, decision: d, tier: t }) => [e.id, e.time, e.mint, e.amount, d.category, d.price_usd == null ? '' : decimal(d.price_usd),
      d.price_usd == null || !Number.isFinite(Number(e.amount) * d.price_usd) ? '' : decimal(Number(e.amount) * d.price_usd),
      d.tier_used, d.confidence, d.escalate, t.result_type, t.cause, t.context.join(' '), t.band?.[0], t.band?.[1], t.mid_usd, d.reason, d.evidence_urls.join(' '), t.evidence.map(e => `${e.url} fetched ${e.fetched_at}`).join(' ')])]);
  const tokens = new Map<string, Investigation[]>();
  for (const r of rows) if (pointPrice(r)) {
    tokens.set(r.event.mint, [...(tokens.get(r.event.mint) || []), r]);
  }
  for (const [mint, rates] of tokens) {
    const safeMint = /^[a-zA-Z0-9]{1,64}$/.test(mint) ? mint : createHash('sha256').update(mint).digest('hex');
    const unique = [...new Map(rates.map(r => [utc(r.event.time), r])).values()].sort((a, b) => a.event.time.localeCompare(b.event.time));
    files[`koinly/${safeMint}.csv`] = koinlyCsv(unique);
  }
  files['escalations.json'] = JSON.stringify([
    ...rows.filter(r => r.decision.escalate).map(r => ({ event: r.event, decision: r.decision })),
    ...result.summary.remaining,
  ], null, 2);
  files['investigations.json'] = JSON.stringify(rows, null, 2);
  files['summary.json'] = JSON.stringify(result.summary, null, 2);
  files['report.html'] = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Missing-Price Investigator · Evidence</title>
<style>body{font:16px/1.5 "Helvetica Neue",Helvetica,Arial,sans-serif;color:#111;background:#fff;margin:3vw}h1{font-size:clamp(2rem,5vw,4rem);line-height:1.05;letter-spacing:-.04em}table{border-collapse:collapse;width:100%}td,th{text-align:left;vertical-align:top;padding:1rem .6rem;border-bottom:1px solid #bbb}th{border-top:3px solid #111}.scroll{overflow:auto}a{color:inherit;overflow-wrap:anywhere}.review{color:#bd1d1d}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:65rem;font-size:.875rem}footer{display:flex;gap:2rem;margin-top:3rem;border-top:3px solid;padding-top:1rem}.logo-slot{align-self:center;border:1px solid;padding:.6rem}summary{cursor:pointer}small{font-size:.875rem}</style>
<main><h1>Missing-Price<br>Investigator</h1><p>Wallet ${escape(result.summary.wallet)} · ${escape(result.summary.from)} to ${escape(result.summary.to)} (exclusive UTC)</p>
<p>${rows.length} investigated · ${rows.filter(r => r.decision.escalate).length} require review · ${result.summary.remaining.length} left · ${result.summary.coingecko_calls} CoinGecko calls</p>
<p>Prices and evidence only. No gains or tax computation. Only accepted point prices are exported to Koinly; ranges and refusals require review.</p>
${result.summary.warnings.map(w => `<p class="review">${escape(w)}</p>`).join('')}
<div class="scroll"><table><thead><tr><th>Event / UTC</th><th>Token / amount</th><th>Category</th><th>USD rate / value</th><th>Evidence tier</th><th>Decision / trace</th></tr></thead><tbody>
${rows.map(({ event: e, tier: t, decision: d, trace }) => `<tr><td>${escape(e.id)}<br><small>${escape(e.time)}</small></td><td>${escape(e.symbol)}<br><small>${escape(e.mint)}</small><br>${escape(e.amount)}</td><td>${escape(d.category)}</td><td>${d.price_usd === null ? (t.result_type === 'range' ? 'Range only' : 'Could not determine') : escape(decimal(d.price_usd))}<br><small>${d.price_usd === null || !Number.isFinite(Number(e.amount) * d.price_usd) ? '' : '$' + escape(decimal(Number(e.amount) * d.price_usd))}${t.band ? '<br>Range $' + t.band.map(decimal).join(' … $') + ' (mid $' + decimal(t.mid_usd!) + ')' : ''}</small></td><td>${escape(d.tier_used)}<br>${Math.round(d.confidence * 100)}%</td><td><strong class="${d.escalate ? 'review' : ''}">${d.escalate ? 'Review required' : 'Evidence accepted'}</strong><p>${escape(d.reason)}</p><details><summary>Sources and tool trace</summary>${d.evidence_urls.map(u => `<p>${link(u)}${t.evidence.filter(e => e.url === u).map(e => ' · fetched ' + escape(e.fetched_at)).join('')}</p>`).join('')}<pre>${escape(JSON.stringify(trace, null, 2))}</pre></details></td></tr>`).join('')}
</tbody></table></div>${result.summary.remaining.length ? `<details><summary>Events left uninvestigated</summary><pre>${escape(JSON.stringify(result.summary.remaining, null, 2))}</pre></details>` : ''}</main>${attribution}</html>`;
  return Object.fromEntries(Object.entries(files).map(([name, text]) => [name, redact(text)]));
}

export async function writeOutputs(out: string, result: RunResult): Promise<string[]> {
  const files = buildOutputs(result);
  const tokenDir = join(out, 'koinly');
  await mkdir(tokenDir, { recursive: true });
  for (const name of await readdir(tokenDir)) {
    if (/^[A-Za-z0-9]{1,64}\.csv$/.test(name) && !files[`koinly/${name}`]) await rm(join(tokenDir, name), { force: true });
  }
  for (const [name, content] of Object.entries(files)) {
    const target = join(out, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { mode: 0o600 });
  }
  return Object.keys(files);
}
