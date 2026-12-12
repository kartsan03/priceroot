// Shared by the buildless browser and the CLI packer. All display numbers are packed here.
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const words = value => String(value ?? '').replaceAll('_', ' ');
export const short = value => value?.length > 18 ? `${value.slice(0, 7)}…${value.slice(-7)}` : value ?? '';
export function assertPublic(value) {
  if (/x-cg-pro-api-key|Bearer|\bsk-/i.test(typeof value === 'string' ? value : JSON.stringify(value))) throw new Error('Credential marker in public data');
}
export const number = value => value == null ? '—' : Number(value).toLocaleString('en-US', {maximumSignificantDigits:4});
export const count = value => Number(value).toLocaleString('en-US', {maximumFractionDigits:0});
// Keep the recorded display fields byte-compatible when regenerating packs.
export const packedUsd = value => value == null ? '—' : `$${number(value)}`;
const subDollar = new Intl.NumberFormat('en-US', {maximumSignificantDigits:3});
const dollars = new Intl.NumberFormat('en-US', {minimumFractionDigits:2,maximumFractionDigits:2});
const tokens = new Intl.NumberFormat('en-US', {maximumSignificantDigits:6});
export function usd(value) {
  const n=Number(value);
  if(value==null || !Number.isFinite(n))return '—';
  return `${n<0?'−':''}$${(Math.abs(n)<1?subDollar:dollars).format(Math.abs(n))}`;
}
// Amounts of 1 or more keep every whole unit (at most 2 decimals); smaller amounts keep 6 significant figures.
const wholeTokens = new Intl.NumberFormat('en-US', {maximumFractionDigits:2});
export const amount = value => value==null || !Number.isFinite(Number(value)) ? '—' : Math.abs(Number(value))>=1 ? wholeTokens.format(value) : tokens.format(value);
const unique = items => [...new Map(items.map(e => [`${e.url}\n${e.fetched_at}`, e])).values()];
// Raw trade rows and long pool lists stay in the source files (hashed and sealed); the page keeps counts and the top pools.
function compactResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const { raw_rows, ...rest } = result, out = raw_rows ? { ...rest, raw_rows_count: raw_rows.length } : rest;
  if (Array.isArray(out.pools) && out.pools.length > 20)
    Object.assign(out, { pools_total: out.pools.length, pools: [...out.pools].sort((a, b) => (b.reserve_usd ?? 0) - (a.reserve_usd ?? 0)).slice(0, 20) });
  return out;
}
export function packRun({ id, label, summary, investigations, csv = {}, models = {}, model_name = null }) {
  const rows = investigations.map(({ trace: _trace, ...source }) => { const row = { ...source, trace: _trace };
    const exchanges = models[row.model?.event_id] ?? row.model?.exchanges ?? [];
    const model = row.model ? { ...row.model, exchanges } : undefined;
    const evidence = unique([
      ...(row.event.source_url ? [{url: row.event.source_url, fetched_at: row.event.source_fetched_at ?? null}] : []),
      ...row.tier.evidence, ...(row.classification?.evidence ?? []),
      ...row.trace.flatMap(t => t.result?.evidence ?? []),
    ]);
    for (const url of row.decision.evidence_urls) if (!evidence.some(e => e.url === url)) evidence.push({url, fetched_at: null});
    const point = row.tier.result_type === 'point' && row.decision.price_usd != null;
    const value = point ? Number(row.event.amount) * row.decision.price_usd : null;
    const calls = exchanges.flatMap(x => x.reply?.message?.tool_calls ?? []);
    let choice = 0;
    const steps = row.trace.map((t, i) => {
      let model_input;
      if (t.tool === 'planner' && t.result.message === 'model tool choice') {
        try {model_input = JSON.parse(calls[choice]?.function.arguments);} catch { /* malformed recorded call */ }
        choice++;
      }
      return {...t, result:compactResult(t.result), step:i+1, ...(model_input ? {model_input} : {})};
    });
    const priceSources = row.tier.tier === 'exact_trade' ? evidence.filter(x=>/\/wallets\/.*\/trades/.test(x.url)) :
      row.tier.tier === 'nearest_trades' ? row.trace.filter(t=>t.tool==='trades_near' && t.result.accepted && t.result.median_usd===row.decision.price_usd).flatMap(t=>t.result.evidence ?? []) :
      row.trace.filter(t=>t.tool==='price_at').flatMap(t=>t.result.evidence ?? []);
    return { ...source, ...(model ? { model } : {}), evidence, price_evidence_url:priceSources.at(-1)?.url ?? null,
      value_usd: Number.isFinite(value) ? value : null,
      display: { time: row.event.time.replace('T', ' ').replace(/Z$/, ''),
        price: point ? packedUsd(row.decision.price_usd) : row.tier.band ? `${row.tier.band.map(packedUsd).join(' – ')} range` : '—',
        value: point ? packedUsd(Number.isFinite(value) ? value : null) : row.indicative_usd == null ? '—' : `${packedUsd(row.indicative_usd)} indicative`,
        amount: Number(row.event.amount).toLocaleString('en-US', {maximumFractionDigits:20}) },
      steps,
    };
  }).sort((a,b) => a.event.time.localeCompare(b.event.time) || a.event.id.localeCompare(b.event.id));
  const counts = { priced: rows.filter(r => r.tier.result_type === 'point').length,
    exact_trade: rows.filter(r => r.tier.tier === 'exact_trade').length,
    nearest_trades: rows.filter(r => r.tier.tier === 'nearest_trades').length,
    candle_range: rows.filter(r => r.tier.result_type === 'range').length,
    could_not_determine: rows.filter(r => r.tier.result_type === 'refusal').length,
    review: rows.filter(r => r.decision.escalate).length };
  const totals = rows.reduce((a,r) => {
    for (const key of Object.keys(a)) a[key] += r.model?.[key] ?? 0;
    return a;
  }, {prompt_tokens:0, completion_tokens:0, cost_usd:0, latency_ms:0});
  totals.tokens = totals.prompt_tokens + totals.completion_tokens;
  const times = rows.flatMap(r => r.evidence.map(e => e.fetched_at)).filter(Boolean).sort();
  const result = { id, label, wallet: summary.wallet, window: { from: summary.from, to: summary.to },
    planner: rows.some(r => r.model) || summary.model_system_prompt ? 'llm' : 'fixed',
    model_name: model_name ?? summary.model_name ?? null, totals, counts, summary, investigations: rows, csv,
    fetched: { from: times[0] ?? null, to: times.at(-1) ?? null } };
  assertPublic(result);
  return result;
}
export function packBaseline(source) {
  const stats = s => {
    if (!s || !s.market || !Number.isFinite(s.n)) throw new Error('Expected baseline cause summaries');
    return {n:s.n, priced:s.priced, refused:s.refused, range_only:s.range_only,
      refusal_rate:s.refusal_rate, market:Object.fromEntries(['n','p50','p90','evaluated','false_prices','false_price_rate'].map(k=>[k,s.market[k]])), coingecko_calls_per_row:s.coingecko_calls_per_row,
      display:{refusal:`${number(s.refusal_rate*100)}%`, p50:s.market.p50==null?'—':`${number(s.market.p50)}%`,
        p90:s.market.p90==null?'—':`${number(s.market.p90)}%`,
        false_price:s.market.false_price_rate==null?'—':`${number(s.market.false_price_rate*100)}%`, calls:number(s.coingecko_calls_per_row)}};
  };
  const arms = Object.fromEntries(['naive','v2'].map(key=>[key,{normal:stats(source.arms?.[key]?.per_cause?.normal)}]));
  // Launch and pre-coverage rows are counts only: no market error is meaningful there.
  const result={window:{from:source.from,to:source.to},cause:'normal',arms,
    launch_rows:source.arms.v2.per_cause.launch_window.n,pre_coverage_rows:source.arms.v2.per_cause.pre_coverage.n,
    call_basis:source.coingecko_call_basis,truth:source.truth};
  assertPublic(result);return result;
}
export function packMethod(source, universe, sha256) {
  const heldout = source.heldout ?? source;
  if (!heldout.overall || !heldout.per_cause) throw new Error('Expected eval or batch summary JSON');
  const percent = n => n == null ? '—' : `${n.toFixed(2)}%`;
  const stats = s => ({...s, display: {own_p50:percent(s.own_fill.p50), own_p90:percent(s.own_fill.p90),
    market_p50:percent(s.market.p50), market_p90:percent(s.market.p90)}});
  return { source, window: source.window ?? {from:source.from, to:source.to}, mode:source.mode,
    wallet_count:source.wallets.length, overall:stats(heldout.overall),
    per_cause:Object.fromEntries(Object.entries(heldout.per_cause).map(([k,v])=>[k,stats(v)])),
    refused_share:percent(heldout.overall.n ? heldout.overall.refused / heldout.overall.n * 100 : null),
    launch_refused:heldout.per_cause.launch_window?.refused ?? 0,
    blind_seconds:universe.method.MARKET_TRUTH_SECONDS, coverage_start:universe.method.COVERAGE_START.slice(0,7),
    universe:{sha256, commit:universe.method.repo_commit, file:'universe_v1.json'} };
}

const percent = value => value == null ? '—' : `${number(value)}%`;
const countDisplay = source => Object.fromEntries(Object.entries(source).map(([key,value])=>[key,value == null ? '—' : count(value)]));
function batchStats(s) {
  const truth=value=>Object.fromEntries(['n','p50','p90','evaluated','false_prices','false_price_rate'].filter(k=>k in value).map(k=>[k,value[k]]));
  return {n:s.n, priced:s.priced, refused:s.refused, range_only:s.range_only,
    own_fill:truth(s.own_fill), market:truth(s.market),
    display:{...countDisplay({n:s.n,priced:s.priced,refused:s.refused,range_only:s.range_only,own_n:s.own_fill.n,market_n:s.market.n}),
      own_p50:percent(s.own_fill.p50),own_p90:percent(s.own_fill.p90),market_p50:percent(s.market.p50),market_p90:percent(s.market.p90)}};
}
export function packBatchSummary(source, sha256) {
  const counts=Object.fromEntries(['exceptions_discovered','investigated','material_count','material_priced_tier_1_2','material_indicative_usd'].map(k=>[k,source[k]]));
  counts.material_priced_share=source.material_count ? source.material_priced_tier_1_2/source.material_count : null;
  counts.refused=Object.values(source.refusals_by_cause).reduce((a,b)=>a+b,0);
  const complete=source.wallets.filter(w=>['complete','no_exceptions'].includes(w.status)).length;
  const checks=source.kill_criterion.checks.map(c=>{
    const format=value=>c.criterion==='priced_tier_1_2_share_min'?percent(value==null?null:value*100):c.criterion==='heldout_market_p50_max_pct_non_launch'?percent(value):value==null?'—':count(value);
    return {...c,display:{actual:format(c.actual),threshold:`${c.operator} ${format(c.threshold)}`}};
  });
  checks.push({criterion:'every wallet complete',operator:'=',threshold:source.wallets.length,actual:`${complete} / ${source.wallets.length}`,pass:source.complete,
    display:{actual:`${count(complete)} / ${count(source.wallets.length)}`,threshold:`${count(source.wallets.length)} / ${count(source.wallets.length)}`}});
  return {sha256,complete:source.complete,counts,indicative_label:'Indicative USD · sizing evidence only; not accepted prices',
    by_tier:source.by_tier,refusals_by_cause:source.refusals_by_cause,
    heldout:{overall:batchStats(source.heldout.overall),non_launch:batchStats(source.heldout.non_launch),
      per_cause:Object.fromEntries(Object.entries(source.heldout.per_cause).map(([k,s])=>[k,batchStats(s)]))},
    kill_criterion:{...source.kill_criterion,checks},
    wallets:source.wallets.map(w=>{
      const values=Object.fromEntries(['exceptions_discovered','investigated','material_count','material_priced_tier_1_2','heldout_n'].map(k=>[k,w[k]]));
      return {wallet:w.wallet,status:w.status,...values,errors:w.errors,display:countDisplay(values)};
    }),
    display:{...countDisplay(Object.fromEntries(Object.entries(counts).filter(([k])=>!['material_indicative_usd','material_priced_share'].includes(k)))),
      material_indicative_usd:packedUsd(counts.material_indicative_usd),material_priced_share:percent(counts.material_priced_share==null?null:counts.material_priced_share*100),
      primary:source.heldout.non_launch.market.p50==null?'—':`${source.heldout.non_launch.market.p50.toFixed(2)}%`}};
}
export function packBatchBaseline(source) {
  const stats=s=>{const packed=batchStats(s);return {...packed,refusal_rate:s.refusal_rate,coingecko_calls_per_row:s.coingecko_calls_per_row,
    display:{...packed.display,refusal:percent(s.refusal_rate*100),p50:percent(s.market.p50),p90:percent(s.market.p90),
      false_price:percent(s.market.false_price_rate==null?null:s.market.false_price_rate*100),calls:number(s.coingecko_calls_per_row)}};};
  return {baseline:source.baseline,held_out_rows_of:source.held_out_rows_of,
    arms:Object.fromEntries(['naive','agent'].map(key=>{
      const s=source.arms[key];
      return [key,{...stats(s),non_launch:stats(s.non_launch),per_cause:Object.fromEntries(Object.entries(s.per_cause).map(([k,v])=>[k,stats(v)]))}];
    })),launch_rows:source.arms.agent.per_cause.launch_window?.n??0,
    display:{launch_rows:count(source.arms.agent.per_cause.launch_window?.n??0)},
    truth:'Market price at the event second; the same held-out rows as the corresponding run',
    call_basis:'Naive: one token hour-close request per row. Agent: per-row calls not recorded.'};
}
export function packTriage(source) {
  return {input:source.input,arms:source.arms.map(a=>({...Object.fromEntries(['arm','rows','right','wrong','refused','coingecko_urls_per_row','model_cost_usd'].map(k=>[k,a[k]])),
    display:{...countDisplay({right:a.right,wrong:a.wrong,refused:a.refused}),urls:number(a.coingecko_urls_per_row),cost:packedUsd(a.model_cost_usd)}}))};
}
export function packCounterTruth(source) {
  const group=g=>({n:g.n,p50:g.p50,p90:g.p90,false_price_rate:g.false_price_rate,
    display:{n:count(g.n),p50:percent(g.p50),p90:percent(g.p90),false_price:percent(g.false_price_rate==null?null:g.false_price_rate*100)}});
  return {truth:source.truth,held_out_rows_of:source.held_out_rows_of,rows:source.rows,rows_with_truth:source.rows_with_truth,
    display:{rows:count(source.rows),rows_with_truth:count(source.rows_with_truth)},
    arms:Object.fromEntries(['naive','agent'].map(k=>[k,Object.fromEntries(['all','non_launch','normal'].map(g=>[g,group(source.arms[k][g])]))]))};
}
