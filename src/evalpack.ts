import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { percentile, summarize, causeTable, baselineSummary } from './eval.ts';
import { TRADE_WINDOWS } from './tools/market.ts';

export type PackRow = Record<string, any>;
export type FlowRow = { run: string; universe: string; wallet: string; metric: string; value: number };
const root = new URL('../', import.meta.url).pathname;
const defaultInput = process.env.PRICEROOT_BATCH_DIR || 'out/batch';
export const rowColumns = ['run','universe','wallet','mint','event_id','tx_hash','event_time','kind','amount','counterparty','cause_class',
  'agent_tier','agent_result_type','agent_price_usd','agent_low_usd','agent_high_usd','refusal_cause','naive_price_usd',
  'market_truth_usd','market_trade_count','market_truth_source','own_fill_usd','onchain_fill_usd','excluded_reason',
  'agent_market_error_pct','naive_market_error_pct','agent_onchain_error_pct','naive_onchain_error_pct',
  'agent_before_only_price_usd','agent_before_only_error_pct'];
const numeric = new Set(rowColumns.filter(k => /_usd$|_pct$|_count$/.test(k)));
export function csv(records: PackRow[], columns: string[]) {
  const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s; };
  return [columns.join(','), ...records.map(r => columns.map(k => cell(r[k])).join(','))].join('\n') + '\n';
}
export function parseCsv(text: string): Record<string, string>[] {
  const lines: string[][] = [], row: string[] = []; let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else if (quoted || !cell) quoted = !quoted; else throw new Error('Invalid CSV quote'); }
    else if (!quoted && (c === ',' || c === '\n')) { row.push(cell.replace(/\r$/, '')); cell = ''; if (c === '\n') { lines.push([...row]); row.length = 0; } }
    else cell += c;
  }
  if (quoted) throw new Error('Unclosed CSV quote');
  if (cell || row.length) { row.push(cell); lines.push(row); }
  const columns = lines.shift() ?? [];
  if (!columns.length || new Set(columns).size !== columns.length) throw new Error('Invalid CSV header');
  return lines.map(values => { if (values.length !== columns.length) throw new Error('CSV column count mismatch'); return Object.fromEntries(columns.map((k, i) => [k, values[i]])); });
}
export async function readRows(file: string, allowEmpty = false): Promise<PackRow[]> {
  const rows = parseCsv(await readFile(file, 'utf8'));
  if (!rows.length && !allowEmpty) throw new Error('No held-out rows');
  for (const r of rows) {
    for (const k of rowColumns) if (!(k in r)) throw new Error(`Missing column ${k}`);
    for (const k of numeric) { const v: any = r[k] === '' ? null : Number(r[k]); if (v !== null && (!Number.isFinite(v) || v < 0)) throw new Error(`Invalid ${k}`); (r as any)[k] = v; }
  }
  return rows;
}
export const priceError = (price: number | null, truth: number | null) => price != null && truth != null && truth > 0 ? Math.abs(price / truth - 1) * 100 : null;
const marketError = (price: number | null, truth: number | null) => price != null && truth != null && truth > 0 ? Math.abs(price - truth) / truth * 100 : null;
export function errors(r: PackRow) {
  const price = r.agent_result_type === 'point' ? r.agent_price_usd : null;
  return { agent_market_error_pct: marketError(price, r.market_truth_usd), naive_market_error_pct: priceError(r.naive_price_usd, r.market_truth_usd),
    agent_onchain_error_pct: priceError(price, r.onchain_fill_usd), naive_onchain_error_pct: priceError(r.naive_price_usd, r.onchain_fill_usd),
    agent_before_only_error_pct: priceError(r.agent_before_only_price_usd, r.market_truth_usd) };
}
export function errorStats(values: number[]) {
  return { n: values.length, median: percentile(values, .5), p90: percentile(values, .9), p95: percentile(values, .95),
    max: values.length ? Math.max(...values) : null, share_gt_20: values.length ? values.filter(v => v > 20).length / values.length : null };
}
export function bootstrap(rows: PackRow[], field: string, cluster: string) {
  const groups = new Map<string, number[]>();
  for (const r of rows) { const group = groups.get(r[cluster]) ?? []; group.push(r[field]); groups.set(r[cluster], group); }
  const keys = [...groups.keys()].sort(), medians: number[] = []; let seed = 1205;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  if (keys.length) for (let i = 0; i < 2000; i++) {
    const values: number[] = [];
    for (let j = 0; j < keys.length; j++) values.push(...groups.get(keys[Math.floor(random() * keys.length)])!);
    medians.push(percentile(values, .5)!);
  }
  return { clusters: keys.length, low: percentile(medians, .025), high: percentile(medians, .975) };
}
function pairs(rows: PackRow[], intervals: boolean) {
  return Object.fromEntries(['market','onchain'].map(truth => {
    const matched = rows.filter(r => r.cause_class !== 'launch_window' && r.agent_result_type === 'point' && r.agent_price_usd > 0 && r.naive_price_usd > 0 && r[`${truth === 'market' ? 'market_truth' : 'onchain_fill'}_usd`] > 0);
    return [truth, { n: matched.length, ...Object.fromEntries(['agent','naive'].map(arm => {
      const field = `${arm}_${truth}_error_pct`;
      return [arm, { ...errorStats(matched.map(r => r[field])), ...(intervals ? { bootstrap_median_95: { mint: bootstrap(matched, field, 'mint'), wallet: bootstrap(matched, field, 'wallet') } } : {}) }];
    })) }];
  }));
}
const evalRows = (rows: PackRow[]) => rows.map(r => ({ tier: { result_type: r.agent_result_type }, cause_class: r.cause_class,
  market_error_percent: r.agent_market_error_pct, own_fill_error_percent: marketError(r.agent_price_usd, r.own_fill_usd) }));
export function heldoutFlow(rows: PackRow[]) {
  const non = rows.filter(r => r.cause_class !== 'launch_window');
  return { heldout: rows.length, launch_second_excluded: rows.length - non.length, non_launch: non.length,
    non_launch_priced: non.filter(r => r.agent_result_type === 'point').length,
    non_launch_refused: non.filter(r => r.agent_result_type === 'refusal').length,
    non_launch_range: non.filter(r => r.agent_result_type === 'range').length,
    with_market_truth: non.filter(r => r.market_truth_usd != null).length,
    priced_with_market_truth: non.filter(r => r.agent_result_type === 'point' && r.market_truth_usd != null).length,
    refused_with_market_truth: non.filter(r => r.agent_result_type === 'refusal' && r.market_truth_usd != null).length,
    range_with_market_truth: non.filter(r => r.agent_result_type === 'range' && r.market_truth_usd != null).length };
}
function unpaired(rows: PackRow[]) {
  return Object.fromEntries(['market','onchain'].map(truth => [truth, Object.fromEntries(['agent','naive'].map(arm =>
    { const field=`${arm}_${truth}_error_pct`,available=rows.filter(r=>r[field]!=null);
      return [arm,{...errorStats(available.map(r=>r[field])),bootstrap_median_95:{mint:bootstrap(available,field,'mint'),wallet:bootstrap(available,field,'wallet')}}]; } ))]));
}
function baseline(rows: PackRow[]) {
  return Object.fromEntries(['agent','naive'].map(arm=>{
    const rr=rows.map(r=>({tier:{result_type:arm==='agent'?r.agent_result_type:r.naive_price_usd==null?'refusal':'point'},cause_class:r.cause_class,
      market_error_percent:r[`${arm}_market_error_pct`],own_fill_error_percent:arm==='agent'?marketError(r.agent_price_usd,r.own_fill_usd):priceError(r.naive_price_usd,r.own_fill_usd),coingecko_calls:arm==='naive'?1:0}));
    const stats=(r:any[])=>({...baselineSummary(r),coingecko_calls_per_row:arm==='agent'?null:r.length?1:null});
    return [arm,{...stats(rr),non_launch:stats(rr.filter(r=>r.cause_class!=='launch_window')),per_cause:Object.fromEntries([...new Set(rows.map(r=>r.cause_class))].sort().map(c=>[c,stats(rr.filter(r=>r.cause_class===c))]))}];
  }));
}
export function recompute(rows: PackRow[], flow: FlowRow[]) {
  const seen = new Set<string>();
  for (const r of rows) {
    const key = [r.run,r.universe,r.wallet,r.event_id].join(':');
    if (seen.has(key)) throw new Error(`Duplicate row ${key}`); seen.add(key);
    if(!['point','range','refusal'].includes(r.agent_result_type) || r.agent_result_type==='point'&&!(r.agent_price_usd>0)) throw new Error(`${key}: invalid agent result`);
    for(const field of ['naive_price_usd','market_truth_usd','own_fill_usd','onchain_fill_usd','agent_before_only_price_usd']) if(r[field]!=null&&!(r[field]>0)) throw new Error(`${key}: invalid ${field}`);
    for (const [k,v] of Object.entries(errors(r))) if (r[k] !== v) throw new Error(`${key}: ${k} differs (${r[k]} vs ${v})`);
    const excluded = r.cause_class === 'launch_window' ? 'launch_second' : r.market_truth_usd == null ? 'no_market_truth' : 'none';
    if (r.excluded_reason !== excluded) throw new Error(`${key}: excluded_reason differs`);
  }
  const runs: Record<string, any> = {};
  const ids = [...new Set(flow.map(f => `${f.run}/${f.universe}`))];
  for (const id of ids) {
    const [run, universe] = id.split('/'), rr = rows.filter(r => r.run === run && r.universe === universe), ff = flow.filter(f => f.run === run && f.universe === universe);
    const totals = Object.fromEntries(ff.filter(f => !f.wallet).map(f => [f.metric, f.value]));
    if (new Set(ff.map(f => `${f.wallet}/${f.metric}`)).size !== ff.length) throw new Error(`${id}: duplicate flow metric`);
    for (const [metric,value] of Object.entries(totals)) {
      const sum = ff.filter(f => f.wallet && f.metric === metric).reduce((n,f) => n + f.value, 0);
      if (Math.abs(sum - value) > 1e-8) throw new Error(`${id}: flow ${metric}: total ${value} != wallets ${sum}`);
    }
    const groups: Record<string, any> = {};
    for (const wallet of [...new Set(ff.filter(f => f.wallet).map(f => f.wallet))]) {
      const wf = Object.fromEntries(ff.filter(f => f.wallet === wallet).map(f => [f.metric,f.value])), wr = rr.filter(r => r.wallet === wallet);
      for (const [k,v] of Object.entries(heldoutFlow(wr))) if (wf[k] !== v) throw new Error(`${id}/${wallet}: ${k} flow differs from rows`);
      for (const [group,keys] of [['investigated',Object.keys(wf).filter(k => k.startsWith('by_tier.'))],['non_launch',['non_launch_priced','non_launch_refused','non_launch_range']]] as [string,string[]][]) {
        if (wf[group] !== keys.reduce((n,k) => n + wf[k],0)) throw new Error(`${id}/${wallet}: ${group} does not reconcile`);
      }
      if (wf.investigated > 40 || wf.material_priced_tier_1_2 > wf.material_count || wf.material_count > wf.investigated || wf.investigated > wf.exceptions_discovered) throw new Error(`${id}/${wallet}: impossible funnel`);
      const refusals = Object.keys(wf).filter(k => k.startsWith('refusals_by_cause.')).reduce((n,k) => n + wf[k],0);
      if (refusals !== wf['by_tier.could_not_determine']) throw new Error(`${id}/${wallet}: refusal causes do not reconcile`);
      groups[wallet] = { flow: wf, heldout: summarize(evalRows(wr)), paired: pairs(wr,false) };
    }
    const non = rr.filter(r => r.cause_class !== 'launch_window'), er = evalRows(rr);
    runs[id] = { run, universe, flow: totals, heldout: { overall: summarize(er), non_launch: summarize(evalRows(non)), per_cause: causeTable(er) },
      unpaired: unpaired(non), baseline:baseline(rr), counter:{rows:new Set(rr.map(r=>r.event_id)).size,rows_with_truth:new Set(rr.filter(r=>r.onchain_fill_usd!=null).map(r=>r.event_id)).size}, paired: pairs(rr,true), before_only: beforeComparison(non),
      per_cause: Object.fromEntries([...new Set(rr.map(r => r.cause_class))].sort().map(c => [c,{ heldout: summarize(evalRows(rr.filter(r => r.cause_class === c))), paired: pairs(rr.filter(r => r.cause_class === c),false) }])),
      per_wallet: groups };
  }
  for (const r of rows) if (!runs[`${r.run}/${r.universe}`]) throw new Error('Rows without flow');
  return { version: 1, bootstrap: { seed: 1205, resamples: 2000, interval: 'percentile 95%; sample clusters with replacement, retain all rows per selected cluster' }, runs };
}
function beforeComparison(rows: PackRow[]) {
  const paired = rows.filter(r => r.agent_before_only_price_usd != null && r.agent_market_error_pct != null && r.agent_before_only_error_pct != null);
  return { priced: rows.filter(r => r.agent_before_only_price_usd != null).length, paired_n: paired.length,
    before_only: errorStats(paired.map(r => r.agent_before_only_error_pct)), two_sided: errorStats(paired.map(r => r.agent_market_error_pct)) };
}
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const pretty = (value: any) => JSON.stringify(value,null,2) + '\n';
function same(actual: any, expected: any, where: string, epsilon = 1e-9) {
  if (isDeepStrictEqual(actual, expected)) return;
  if (typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) < epsilon) return;
  if(Array.isArray(actual)&&Array.isArray(expected)) {
    if(actual.length!==expected.length)throw new Error(`${where}: array length ${actual.length} != ${expected.length}`);
    for(let i=0;i<actual.length;i++)same(actual[i],expected[i],`${where}[${i}]`,epsilon);
    return;
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object' && !Array.isArray(actual) && !Array.isArray(expected)) {
    for (const k of new Set([...Object.keys(actual),...Object.keys(expected)])) same(actual[k],expected[k],`${where}.${k}`,epsilon);
    return;
  }
  throw new Error(`${where}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}
export async function build(input: string, out: string, beforeFile?: string) {
  const rows: PackRow[] = [], flow: FlowRow[] = [], sealed: Record<string,any> = {};
  let before: any[] = [];
  try { before = (await readFile(beforeFile ?? join(out,'before_only.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(s => JSON.parse(s)); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  if(beforeFile && !before.length) throw new Error('Explicit before-only file is missing or empty');
  for (const [universe,suffix] of [['v1',''],['v2',''],['v1','b'],['v2','b']]) {
    const run = suffix ? 'post_hoc' : 'sealed', dir = join(input,`out_${universe}${suffix}`), s = await json(join(dir,'summary.json'));
    const baseline = await json(join(input,'naive/final',`${universe}${suffix}`,'baseline.json'));
    const truth = await json(join(input,'naive/truth',`${universe}${suffix}`,'counter_truth.json'));
    const naive = new Map(baseline.results.naive.map((r:any) => [`${r.wallet}/${r.event.id}`,r]));
    const counter = new Map(truth.results.map((r:any) => [r.event_id,r.price_usd]));
    let runRows: PackRow[] = [];
    for (const sw of s.wallets) {
      const w = await json(join(dir,'wallets',sw.wallet+'.json')), wr: PackRow[] = [];
      for(const field of ['status','exceptions_discovered','extraction_complete'])same(w[field],sw[field],`${run}/${universe}/${w.wallet}/${field}`);
      same(w.eval?.n??null,sw.heldout_n,`${run}/${universe}/${w.wallet}/heldout_n`);
      for (const r of w.eval?.results ?? []) {
        const n: any = naive.get(`${w.wallet}/${r.event.id}`);
        if (!n || !counter.has(r.event.id)) throw new Error('Missing matched baseline or counter truth row');
        const b = before.filter(b => b.event_id === r.event.id && (!b.run || b.run === run) && (!b.universe || b.universe === universe));
        if (b.some(x => x.price_usd !== b[0].price_usd)) throw new Error('Conflicting before-only results');
        if(b.some(x=>x.mint!==r.event.mint || x.event_time!==r.event.time || x.tx_hash!==r.event.tx_hash || x.price_usd!=null&&(!(x.price_usd>0)||!Number.isFinite(x.price_usd)))) throw new Error('Before-only result identity or price differs');
        const source = (r.market_evidence ?? []).map((e:any) => { const u = new URL(e.url); for(const k of [...u.searchParams.keys()]) if (/key|token|auth/i.test(k)) u.searchParams.delete(k); return u.pathname.replace(/^\/api\/v3/,'') + u.search; }).join(' | ');
        const row = { run, universe, wallet: w.wallet, mint: r.event.mint, event_id: r.event.id, tx_hash: r.event.tx_hash, event_time: r.event.time,
          kind: r.event.kind, amount: r.event.amount, counterparty: r.event.counterparty ?? '', cause_class: r.cause_class,
          agent_tier: r.tier.tier, agent_result_type: r.tier.result_type, agent_price_usd: r.tier.price_usd,
          agent_low_usd: r.tier.band?.[0] ?? null, agent_high_usd: r.tier.band?.[1] ?? null, refusal_cause: r.tier.cause ?? '',
          naive_price_usd: n.tier.result_type === 'point' ? n.tier.price_usd : null, market_truth_usd: r.market, market_trade_count: r.market_trade_count,
          market_truth_source: source, own_fill_usd: r.own_fill, onchain_fill_usd: counter.get(r.event.id),
          excluded_reason: r.cause_class === 'launch_window' ? 'launch_second' : r.market == null ? 'no_market_truth' : 'none',
          agent_before_only_price_usd: b[0]?.price_usd ?? null };
        wr.push({...row,...errors(row)});
      }
      const investigated = w.run?.rows ?? [], material = investigated.filter((r:any) => r.indicative_usd != null && r.indicative_usd >= s.material_threshold_usd);
      const counts: Record<string,number> = { wallets: 1, wallets_complete: ['complete','no_exceptions'].includes(w.status) ? 1 : 0,
        wallets_with_unknown_discovery: w.exceptions_discovered == null ? 1 : 0, exceptions_discovered: w.exceptions_discovered ?? 0,
        investigated: investigated.length, material_count: material.length,
        material_priced_tier_1_2: material.filter((r:any) => r.tier.result_type === 'point' && ['exact_trade','counter_leg','nearest_trades'].includes(r.tier.tier)).length,
        material_indicative_usd: material.reduce((n:number,r:any) => n + r.indicative_usd,0), ...heldoutFlow(wr) };
      for (const tier of Object.keys(s.by_tier)) counts[`by_tier.${tier}`] = investigated.filter((r:any) => r.tier.tier === tier).length;
      for (const cause of Object.keys(s.refusals_by_cause)) counts[`refusals_by_cause.${cause}`] = investigated.filter((r:any) => r.tier.result_type === 'refusal' && (r.tier.cause ?? 'evidence_unavailable') === cause).length;
      // Method constants and the separate ticker check are published flow metadata, not held-out observations.
      if(w.wallet===s.wallets[0].wallet) {
        counts['method.cap_per_wallet']=40; counts['method.material_threshold_usd']=s.material_threshold_usd;counts['method.tail_threshold_pct']=20;
        counts['method.blind_seconds']=2;counts['method.max_window_minutes']=Math.max(...TRADE_WINDOWS)/60;
        counts['method.from_date']=Number(s.window.from.replaceAll('-',''));counts['method.to_date']=Number(s.window.to.replaceAll('-',''));
        for(const c of s.kill_criterion.checks) counts[`method.threshold.${c.criterion}`]=c.threshold;
        if(run==='sealed'&&universe==='v1') {
          const triage=await json(join(root,'eval/batch_1205/triage.json'));
          for(const [i,a] of triage.arms.entries()) for(const k of ['rows','right','wrong','refused','coingecko_urls_per_row','model_cost_usd']) if(a[k]!=null) counts[`method.triage.${i}.${k}`]=a[k];
        }
      }
      for (const k of ['investigated','material_count','material_priced_tier_1_2','material_indicative_usd']) same(counts[k],sw[k],`${run}/${universe}/${w.wallet}/${k}`);
      for(const group of ['by_tier','refusals_by_cause'])same(Object.fromEntries(Object.entries(counts).filter(([k,v])=>k.startsWith(group+'.')&&(group==='by_tier'||v>0)).map(([k,v])=>[k.slice(group.length+1),v])),
        Object.fromEntries(Object.entries(sw[group]).map(([k,v])=>[k,v])),`${run}/${universe}/${w.wallet}/${group}`);
      for (const [metric,value] of Object.entries(counts)) flow.push({run,universe,wallet:w.wallet,metric,value});
      runRows.push(...wr);
    }
    rows.push(...runRows);
    const ff = flow.filter(f => f.run === run && f.universe === universe);
    for (const metric of [...new Set(ff.map(f => f.metric))]) flow.push({run,universe,wallet:'',metric,value:ff.filter(f => f.metric === metric).reduce((n,f) => n + f.value,0)});
    sealed[`${run}/${universe}`] = {summary:s,baseline:baseline.arms,counter:{rows:truth.rows,rows_with_truth:truth.rows_with_truth,arms:truth.arms}};
  }
  const summary = recompute(rows,flow);
  for (const [id,source] of Object.entries(sealed)) {
    const r = summary.runs[id],s=source.summary;
    for (const k of ['exceptions_discovered','wallets_with_unknown_discovery','investigated','material_count','material_priced_tier_1_2','material_indicative_usd']) same(r.flow[k],s[k],`${id}.${k}`);
    for (const k of ['by_tier','refusals_by_cause']) same(Object.fromEntries(Object.entries(r.flow).filter(([f]) => f.startsWith(k+'.')).map(([f,v]) => [f.slice(k.length+1),v])),s[k],`${id}.${k}`);
    same(r.heldout,s.heldout,`${id}.heldout`);
    same(r.baseline,source.baseline,`${id}.baseline`);
    const counter=source.counter;
    for(const k of ['rows','rows_with_truth'])same(r.counter[k],counter[k],`${id}.counter.${k}`);
    for(const arm of ['agent','naive']) {
      const a=r.unpaired.onchain[arm],s=counter.arms[arm].non_launch;
      same({n:a.n,p50:a.median,p90:a.p90,false_price_rate:a.share_gt_20},{n:s.n,p50:s.p50,p90:s.p90,false_price_rate:s.false_price_rate},`${id}.counter.${arm}`);
    }
  }
  const claims = makeClaims(summary, await readFile(join(root,'README.md'),'utf8'),await json(join(root,'web/runs/batch.json')));
  await mkdir(out,{recursive:true});
  await writeFile(join(out,'rows.csv'),csv(rows,rowColumns));
  await writeFile(join(out,'flow.csv'),csv(flow,['run','universe','wallet','metric','value']));
  await writeFile(join(out,'summary.json'),pretty(summary));
  await writeFile(join(out,'claims.json'),pretty(claims));
  await writeFile(join(out,'tables.md'),tables(summary,claims));
  await writeFile(join(out,'README.md'),packReadme);
  return summary;
}
function valueAt(value: any, path: string): any {
  if(value && Object.hasOwn(value,path)) return value[path];
  const dot=path.indexOf('.');
  return dot<0 ? value?.[path] : valueAt(value?.[path.slice(0,dot)],path.slice(dot+1));
}
export function claimValue(summary: any, formula: string) {
  const [id,expression,format,suffix = ''] = formula.split('|');
  const terms = expression.split('/'), get = (p:string) => valueAt(summary.runs[id],p);
  const value = terms.length === 2 ? get(terms[0]) / get(terms[1]) : get(expression);
  return formatValue(value,format,suffix,terms.length===2?terms.map(get):undefined);
}
function formatValue(value:any,format:string,suffix:string,terms?:number[]) {
  if(format==='count_pair') return terms?.map(v=>formatValue(v,'count','')).join(' / ') ?? '—';
  if(value==null||!Number.isFinite(value))return '—';
  if(format==='date') {const date=String(value);return `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}`;}
  if(format==='word')return ['Zero','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten'][value]??String(value);
  const num=(v:number)=>v.toLocaleString('en-US',{maximumSignificantDigits:4});
  const shown=format==='int'?String(value):format==='count'?value.toLocaleString('en-US',{maximumFractionDigits:0}):format==='num'?num(value):format==='pct'?num(value*100):format==='usd'?'$'+num(value):format.startsWith('pct:')?(value*100).toFixed(Number(format.slice(4))):value.toFixed(Number(format.slice(6)));
  return shown+suffix;
}
function screenValue(batch:any,id:string,path:string):any {
  const [run,universe]=id.split('/'),u=batch?.universes?.find(u=>u.id===universe),role=run==='sealed'?'sealed':'supplementary',s=u?.[role];
  if(!s)return undefined;
  if(path.startsWith('flow.method.triage.'))return valueAt(batch.triage,`arms.${path.slice('flow.method.triage.'.length)}`);
  if(path.startsWith('flow.method.threshold.'))return s.kill_criterion.checks.find(c=>c.criterion===path.slice('flow.method.threshold.'.length))?.threshold;
  if(path==='flow.method.cap_per_wallet')return 40;
  if(path==='flow.method.material_threshold_usd')return 1;
  if(path==='flow.method.from_date'||path==='flow.method.to_date')return Number(u.window[path.endsWith('from_date')?'from':'to'].replaceAll('-',''));
  if(path.startsWith('flow.')) {
    const key=path.slice(5),found=s.flow?.find(f=>f.metric===key);if(found)return found.value;
    if(key==='wallets')return s.wallets.length;
    if(key==='wallets_complete')return s.wallets.filter(w=>['complete','no_exceptions'].includes(w.status)).length;
    if(key==='wallets_with_unknown_discovery')return s.wallets.filter(w=>w.exceptions_discovered==null).length;
    if(key.startsWith('by_tier.')||key.startsWith('refusals_by_cause.'))return valueAt(s,key);
    return s.counts[key];
  }
  if(path.startsWith('baseline.'))return valueAt(u[role==='sealed'?'baseline':'supplementary_baseline'],`arms.${path.slice(9)}`);
  if(path.startsWith('counter.'))return valueAt(u[role==='sealed'?'counter':'supplementary_counter'],path.slice(8));
  if(path.startsWith('unpaired.')) {
    const [,truth,arm,field]=path.split('.'),key=field==='median'?'p50':field==='share_gt_20'?'false_price_rate':field;
    return truth==='onchain'?u[role==='sealed'?'counter':'supplementary_counter']?.arms[arm].non_launch[key]:u[role==='sealed'?'baseline':'supplementary_baseline']?.arms[arm].non_launch.market[key];
  }
  if(path.startsWith('per_wallet.')) {
    const [,wallet,,field]=path.split('.'),w=s.wallets.find(w=>w.wallet===wallet);return w?.[field==='heldout'?'heldout_n':field];
  }
  return valueAt(s,path);
}
export function makeClaims(summary: any, readme: string, methodData?:any) {
  const claims: any[] = [];
  const add = (id:string,run:string,path:string,format:string,shown?:string,suffix = '',surface = 'README') => {
    const formula = [run,path,format,suffix].join('|'), computed = claimValue(summary,formula),terms=path.split('/').map(p=>screenValue(methodData,run,p));
    const actual=methodData&&surface==='method'&&terms.every(v=>v!=null)?formatValue(terms.length===2?terms[0]/terms[1]:terms[0],format,suffix,terms):computed;
    const text = shown ?? actual;
    // README claims must also appear in README.md; method-screen claims are checked against the records only.
    const records_reproduce = text === computed, present = surface !== 'README' || readme.includes(text);
    claims.push({id,shown:text,formula,run,surface,computed,records_reproduce,reproduces:records_reproduce && present,
      ...(!records_reproduce ? { reason:'shown differs from records' } : !present ? { reason:'shown text absent from repo README.md' } : {})});
  };
  const a = 'sealed/v1', b = 'sealed/v2', c = 'post_hoc/v1';
  for(const [id,path,format,shown,suffix] of [
    ['wallets','flow.wallets','int','28',''],['market_n','heldout.non_launch.market.n','int','135',''],
    ['market_median','heldout.non_launch.market.p50','fixed:2','1.48%','%'],['material','flow.material_count','int','382',''],
    ['material_share','flow.material_priced_tier_1_2/flow.material_count','pct:1','95.5%','%'],
    ['paired_n','paired.market.n','int','106',''],['paired_agent_median','paired.market.agent.median','fixed:2','1.51%','%'],
    ['naive_median','paired.market.naive.median','fixed:1','11.7%','%'],
    ['agent_tail','paired.market.agent.share_gt_20','pct:2','0.94%','%'],['naive_tail','paired.market.naive.share_gt_20','pct:1','34.0%','%'],
    ['onchain_n','paired.onchain.n','int','145',''],['onchain_agent_median','paired.onchain.agent.median','fixed:2','3.10%','%'],
    ['onchain_agent_tail','paired.onchain.agent.share_gt_20','pct:1','7.6%','%'],
    ['onchain_naive_median','paired.onchain.naive.median','fixed:2','11.25%','%'],['onchain_naive_tail','paired.onchain.naive.share_gt_20','pct:1','37.9%','%']
  ]) add(`readme.v1.${id}`,a,path,format,shown,suffix);
  for(const [id,path,format,shown,suffix] of [
    ['wallets','flow.wallets','int','12',''],['material','flow.material_count','int','253',''],
    ['share','flow.material_priced_tier_1_2/flow.material_count','pct:1','84.2%','%'],
    ['median','heldout.non_launch.market.p50','fixed:2','2.14%','%'],['n','heldout.non_launch.market.n','int','104',''],
    ['paired_n','paired.market.n','int','75',''],['paired_agent','paired.market.agent.median','fixed:2','2.03%','%'],['naive','paired.market.naive.median','fixed:1','21.4%','%']
  ]) add(`readme.v2.${id}`,b,path,format,shown,suffix);
  for(const [id,path,format,shown,suffix] of [['complete','flow.wallets_complete','int','28',''],['material','flow.material_count','int','494',''],
    ['median','heldout.non_launch.market.p50','fixed:2','1.17%','%'],['n','heldout.non_launch.market.n','int','169','']]) add(`readme.post_hoc.${id}`,c,path,format,shown,suffix);
  add('readme.failed_wallets',a,'flow.wallets_with_unknown_discovery','word','Five');
  add('readme.window.from',a,'flow.method.from_date','date','2026-05-15');
  add('readme.window.to',a,'flow.method.to_date','date','2026-12-05');
  add('readme.blind_seconds',a,'flow.method.blind_seconds','int','2');
  add('readme.material_threshold',a,'flow.method.material_threshold_usd','usd','$1');
  add('readme.max_window_minutes',a,'flow.method.max_window_minutes','int','30');
  add('readme.post_hoc.total',c,'flow.wallets','int','28');
  for(const [run,s] of Object.entries(summary.runs) as [string,any][]) {
    for(const key of Object.keys(s.flow).filter(k=>k!=='material_indicative_usd'&&!k.startsWith('method.'))) add(`method.${run}.flow.${key}`,run,`flow.${key}`,'count',undefined,'','method');
    add(`method.${run}.primary`,run,'heldout.non_launch.market.p50','fixed:2',undefined,'%','method');
    add(`method.${run}.material_share`,run,'flow.material_priced_tier_1_2/flow.material_count','pct',undefined,'%','method');
    add(`method.${run}.complete`,run,'flow.wallets_complete/flow.wallets','count_pair',undefined,'','method');
    for(const key of Object.keys(s.flow).filter(k=>k.startsWith('method.'))) {
      const format=key.endsWith('_date')?'date':key.endsWith('share_min')?'pct':key.endsWith('coingecko_urls_per_row')?'num':key.endsWith('model_cost_usd')?'usd':'count';
      add(`method.${run}.${key}`,run,`flow.${key}`,format,undefined,key.endsWith('share_min')||key.includes('p50_max_pct')||key.endsWith('tail_threshold_pct')?'%':'','method');
    }
    // These are the tables actually visible on the method screen (point errors only).
    for(const group of Object.keys(s.heldout.per_cause).map(k=>`per_cause.${k}`)) {
      const p=`heldout.${group}`, h=valueAt(s,p);
      for(const field of ['n','priced','refused','range_only','market.n','market.p50','market.p90','own_fill.n','own_fill.p50','own_fill.p90']) {
        if(valueAt(h,field)!=null) add(`method.${run}.${p}.${field}`,run,`${p}.${field}`,/p50|p90/.test(field)?'num':'count',undefined,/p50|p90/.test(field)?'%':'','method');
      }
    }
    for(const arm of ['agent','naive']) for(const truth of ['market','onchain']) for(const field of ['n','median','p90','share_gt_20']) {
      add(`method.${run}.${truth}.${arm}.${field}`,run,`unpaired.${truth}.${arm}.${field}`,field==='n'?'count':field==='share_gt_20'?'pct':'num',undefined,field==='n'?'':'%','method');
      add(`method.${run}.paired.${truth}.${arm}.${field}`,run,`paired.${truth}.${arm}.${field}`,field==='n'?'int':field==='share_gt_20'?'pct:2':'fixed:2',undefined,field==='n'?'':'%','method');
    }
    for(const arm of ['agent','naive']) for(const group of ['non_launch','per_cause.normal']) {
      for(const field of ['n','priced','refusal_rate','coingecko_calls_per_row','market.p50','market.p90','market.false_price_rate']) {
        const path=`baseline.${arm}.${group}.${field}`,value=valueAt(s,path);if(value==null)continue;
        const rate=field.endsWith('rate'),pct=rate||/p50|p90/.test(field);
        add(`method.${run}.${path}`,run,path,rate?'pct':/n$|priced/.test(field)?'count':'num',undefined,pct?'%':'','method');
      }
    }
    for(const field of ['rows','rows_with_truth'])add(`method.${run}.counter.${field}`,run,`counter.${field}`,'count',undefined,'','method');
    for(const [wallet,w] of Object.entries(s.per_wallet) as [string,any][]) for(const field of ['exceptions_discovered','investigated','material_count','material_priced_tier_1_2','heldout']) {
      add(`method.${run}.${wallet}.${field}`,run,`per_wallet.${wallet}.flow.${field}`,'count',undefined,'','method');
    }
  }
  return claims;
}
export async function check(dir: string, readmeFile = join(root,'README.md')) {
  const rows = await readRows(join(dir,'rows.csv')), ff = parseCsv(await readFile(join(dir,'flow.csv'),'utf8'));
  const flow = ff.map(f => { const value = Number(f.value); if(!f.value || !Number.isFinite(value) || value<0) throw new Error('Invalid flow value'); return {...f,value} as FlowRow; });
  const actual = recompute(rows,flow), expected = await json(join(dir,'summary.json'));
  same(actual,expected,'summary',0);
  const claims = await json(join(dir,'claims.json')), readme = await readFile(readmeFile,'utf8');
  const differences: string[] = [],canonical=makeClaims(actual,readme);
  for(const c of claims) {
    const computed = claimValue(actual,c.formula), records = computed === c.shown, reproduces = records && (c.surface !== 'README' || readme.includes(c.shown));
    if(computed!==c.computed || records!==c.records_reproduce || reproduces!==c.reproduces) differences.push(`${c.id}: ${c.shown}; now ${computed}; reproduces=${reproduces}`);
    if(c.surface==='README'&&canonical.find(x=>x.id===c.id)?.shown!==c.shown) differences.push(`${c.id}: shown text changed`);
    if(c.reproduces && c.surface==='README' && !readme.includes(c.shown)) differences.push(`${c.id}: shown text absent from README.md`);
  }
  if(differences.length) throw new Error(differences.join('\n'));
  // Detect removed or substituted claims as well as edited values.
  const registry=(cs:any[])=>cs.map(({id,formula,run,surface})=>({id,formula,run,surface}));
  same(registry(claims),registry(canonical),'claims registry');
  return actual;
}
export function tables(summary: any, claims: any[]) {
  const lines = ['# Recomputed evaluation tables','','All errors are absolute percentages. Paired arms use identical non-launch rows. Unpaired headline denominators remain separate.',
    'Bootstrap: seed 1205, 2,000 cluster resamples; percentile 95% intervals of each arm’s median. A sampled cluster retains every row, including multiplicity.',''];
  const fmt = (v:any) => v == null ? '—' : Number(v).toFixed(4);
  for(const [id,s] of Object.entries(summary.runs) as [string,any][]) {
    lines.push(`## ${id}`,'','| Flow | Count |','|---|---:|',...Object.entries(s.flow).map(([k,v])=>`| ${k} | ${v} |`),'',
      '| Comparison | Truth | Arm | n | Median % | p90 % | p95 % | Max % | >20% share | Mint median 95% | Wallet median 95% |',
      '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for(const comparison of ['unpaired','paired']) for(const truth of ['market','onchain']) for(const arm of ['agent','naive']) {
      const a=s[comparison][truth][arm], ci=(k:string)=>a.bootstrap_median_95?`${fmt(a.bootstrap_median_95[k].low)}–${fmt(a.bootstrap_median_95[k].high)}`:'—';
      lines.push(`| ${comparison} | ${truth} | ${arm} | ${a.n} | ${fmt(a.median)} | ${fmt(a.p90)} | ${fmt(a.p95)} | ${fmt(a.max)} | ${fmt(a.share_gt_20)} | ${ci('mint')} | ${ci('wallet')} |`);
    }
    for(const group of ['per_cause','per_wallet']) {
      lines.push('',`### ${group}`,'','| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
      for(const [key,g] of Object.entries(s[group]) as [string,any][]) {
        const stats=(t:string,a:string)=>['median','p90','p95','max','share_gt_20'].map(k=>fmt(g.paired[t][a][k])).join(' / ');
        lines.push(`| ${key} | ${g.heldout.n} | ${g.heldout.priced} | ${g.heldout.refused} | ${g.heldout.range_only} | ${g.paired.market.n} | ${stats('market','agent')} | ${stats('market','naive')} | ${g.paired.onchain.n} | ${stats('onchain','agent')} | ${stats('onchain','naive')} |`);
      }
    }
  }
  lines.push('','## Claims needing reconciliation','','Arithmetic mismatches:',...claims.filter(c=>!c.records_reproduce).map(c=>`- ${c.id}: shown ${c.shown}; records ${c.computed}.`),'',
    'README claims whose text is missing from README.md:','',
    ...claims.filter(c=>c.records_reproduce&&!c.reproduces).map(c=>`- ${c.id}: ${c.shown} (${c.reason}).`));
  return lines.join('\n')+'\n';
}
const packReadme = `# Published evaluation pack

Recompute without an API key or raw responses:

\`node src/evalpack.ts --check eval/pack_1205\`

Rebuild from the private derived batch outputs: \`node src/evalpack.ts --build --input <batch directory> --out eval/pack_1205\`. Optional \`--before-only <before_only.jsonl>\`; otherwise joins before_only.jsonl in the output directory. Build validates every count and held-out summary against each saved summary.json. No raw API bodies are published. Four run partitions stay separate: sealed/v1, sealed/v2, post_hoc/v1, post_hoc/v2.

rows.csv has one row per wallet and held-out event per run. Empty numeric fields mean unavailable, never zero or an imputed price. Duplicate events across wallets remain wallet observations; runner evidence is reused by event id. Paired comparisons require both point estimates and the respective truth, and exclude launch_window. Missing market truth does not exclude onchain scoring. Range/refusal rows remain in the denominator funnel but have no point error. Unpaired scores preserve the original headlines. Own fill and onchain fill are different references.

Column dictionary:

- run, universe: sealed or post_hoc, and v1 traders/LPs or v2 airdrop recipients (universe version, not tier method version).
- wallet, mint, event_id, tx_hash, event_time, kind: public row identity; event_time is UTC ISO. amount and counterparty preserve legitimate held-out inputs for replay.
- cause_class: original held-out class; agent_tier, agent_result_type: saved decision (point, range, refusal).
- agent_price_usd: accepted point per token; agent_low_usd, agent_high_usd: range bounds. refusal_cause: named cause for refusal.
- naive_price_usd: token hourly closing price; market_truth_usd: median other trades within ±2 seconds, excluding own transaction; market_trade_count: supporting trades; market_truth_source: endpoint paths and queries with credential parameters removed.
- own_fill_usd: original wallet trade truth; onchain_fill_usd: independent balance-change fill, counter asset priced from coin history.
- excluded_reason: launch_second first, then no_market_truth, else none. Applies to market scoring only.
- agent_market_error_pct: abs(agent − market)/market ×100 (original eval arithmetic); naive_market_error_pct and *_onchain_error_pct: abs(price/truth −1) ×100 (baseline/counter arithmetic).
- agent_before_only_price_usd, agent_before_only_error_pct: optional runner point and market error; blank until a score exists. Before-only pairing uses rows where both estimates and market truth exist.

flow.csv is long-form: run, universe, wallet, metric, value. Empty wallet is the run total; other entries are wallet counts/sums. Wallet totals are checked against run totals. Unknown discovery contributes zero and is separately counted. Discovered → investigated (largest indicative values first, cap 40) → by_tier and refusals_by_cause → material_count (≥$1) → material_priced_tier_1_2. Indicative USD is sizing evidence, not a price. Heldout → launch_second_excluded → non_launch → priced/refused/range → with_market_truth (all outcomes) and each outcome with truth. The published counts cannot independently prove sort order or the discovery census without private source data.

method.* flow metrics preserve declared caps, thresholds and the separate ticker-identity table from the committed aggregate. Ticker counts, calls and cost are aggregate metadata, not held-out observations; this pack does not independently reconstruct the ticker experiment from raw cases.

summary.json is derived only from these two CSVs using src/eval.ts percentiles and summary functions. It contains original headlines, unpaired and paired tails, mint/wallet bootstrap intervals and per-cause/per-wallet tables. tables.md is its readable view. shares are fractions, errors and intervals are percentages. Bootstrap uses a seeded LCG (1205), 2,000 samples of clusters with replacement, and interpolated percentiles, retaining all observations in a sampled cluster.

claims.json records shown text, a formula (run|summary path, optionally ratio|format|suffix), computed value and reproduces. records_reproduce isolates arithmetic. README claims must also appear verbatim in the repo README.md; method-screen claims are checked against the records only. Check also detects removed claims and changed derived errors. Repo README.md is never rewritten. Calendar dates, hashes and method constants are identifiers/metadata, not measured outcomes.

Additional scores (coordinator runs with COINGECKO_API_KEY and SOLANA_RPC_URL exported):

\`COINGECKO_CALL_CAP=20000 node src/live_eval.ts --rows eval/pack_1205/rows.csv --out eval/before_only_1205 --record /tmp/sol8_tmp/before_record\`

\`COINGECKO_CALL_CAP=20000 node src/controls.ts --rows eval/pack_1205/rows.csv --out eval/controls_1205 --record /tmp/sol8_tmp/controls_record\`

Rerun either command to resume. --limit N limits newly scored event ids; replace --record with --fixtures to replay offline. Raw recording/cache files remain in the record directory; output JSONL/Markdown contains derived values only. Keep the recordings private. The before-only runner restricts trades and unit anchors to strictly before event minus two seconds, excludes own transaction, uses v2 checks and skips event candles/current untraded-pool prices. Historical availability of pool metadata/account configuration is not reconstructed. The control runner uses the existing ±3% point tolerance; x1.25 is the requested planted quote, not a change to that tolerance. Unavailable evidence stays unavailable.

Join a completed before-only run: \`node src/evalpack.ts --build --before-only eval/before_only_1205/before_only.jsonl\`, then rerun --check. Regenerate the method data with \`node src/pack.ts --batch eval/batch_1205/manifest.json --site web/runs\`.
`;
export async function main(args = process.argv.slice(2)) {
  const {values:v} = parseArgs({args,options:{build:{type:'boolean'},check:{type:'string'},input:{type:'string'},out:{type:'string'},'before-only':{type:'string'}}});
  if(Boolean(v.build)===Boolean(v.check)) throw new Error('Use --build or --check <dir>');
  return v.check ? check(v.check) : build(v.input ?? defaultInput,v.out ?? 'eval/pack_1205',v['before-only']);
}
if(process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().then(()=>console.log('Evaluation pack verified.')).catch(e=>{console.error(e.message);process.exitCode=1;});
