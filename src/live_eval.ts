import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createDataTools } from './tools/index.ts';
import { resolveTierV2 } from './tiers_v2.ts';
import { CallCapError } from './http.ts';
import type { DataClient } from './http.ts';
import { errorStats, priceError } from './evalpack.ts';
import type { PackRow } from './evalpack.ts';
import { rowEvent, scoringRun, unavailable } from './score_runner.ts';

export async function beforeOnly(row: PackRow, http: DataClient) {
  const event=rowEvent(row), trace:any[]=[];
  let tier;
  try {
    const coins=await http.cg('/coins/list',{include_platform:'true'},86_400_000);
    const extraction={events:[],trades:[],transfers:[],coins,complete:true,warnings:[],from:event.time,to:event.time};
    const tools=createDataTools(http,row.wallet,event,extraction,trace,event.tx_hash,2,'v2',true);
    tier=await resolveTierV2(event,[],tools,{skipExact:true,skipCounter:true,beforeOnly:true});
  } catch(e) { if(e instanceof CallCapError) throw e; tier=unavailable(e); }
  return [{event_id:row.event_id,mint:row.mint,event_time:row.event_time,tx_hash:row.tx_hash,
    result_type:tier.result_type,tier:tier.tier,price_usd:tier.result_type==='point'?tier.price_usd:null,
    refusal_cause:tier.cause??null,evidence_unavailable:tier.cause==='evidence_unavailable',
    evidence:tier.evidence,details:tier.details??null}];
}
export function beforeSummary(results:any[],rows:PackRow[]) {
  const byId=new Map(results.map(r=>[r.event_id,r]));
  return Object.fromEntries([...new Set(rows.map(r=>`${r.run}/${r.universe}`))].map(id=>{
    const group=rows.filter(r=>`${r.run}/${r.universe}`===id), scored=group.filter(r=>byId.has(r.event_id)), non=scored.filter(r=>r.cause_class!=='launch_window');
    const evaluated=non.map(r=>({row:r,price:byId.get(r.event_id)})), paired=evaluated.filter(({row:r,price:p})=>p.price_usd!=null&&r.agent_market_error_pct!=null&&r.market_truth_usd!=null);
    return [id,{n:group.length,scored:scored.length,launch_excluded:scored.length-non.length,
      priced:evaluated.filter(x=>x.price.result_type==='point').length,refused:evaluated.filter(x=>x.price.result_type==='refusal').length,range:evaluated.filter(x=>x.price.result_type==='range').length,
      before_only:errorStats(evaluated.flatMap(({row:r,price:p})=>{const e=priceError(p.price_usd,r.market_truth_usd);return e==null?[]:[e];})),
      paired:{n:paired.length,before_only:errorStats(paired.map(({row:r,price:p})=>priceError(p.price_usd,r.market_truth_usd)!)),two_sided:errorStats(paired.map(x=>x.row.agent_market_error_pct))}}];
  }));
}
export function beforeMarkdown(results:any[],rows:PackRow[],stopped=false) {
  const s=beforeSummary(results,rows),fmt=(v:any)=>v==null?'—':Number(v).toFixed(4);
  return ['# Before-only evaluation','',`Call cap reached: ${stopped}. Resume with the same command; completed event ids are reused.`,
    'Nearest trades: 60, 300, 1800 seconds before the event; strictly before event −2 seconds, own transaction excluded. v2 evidence/unit checks; minimum 3 of nearest 5, max/min ≤1.5. No event candle fallback. Pool metadata and historical account configuration are available at scoring time, so this is a trade-time restriction, not a reconstruction of historical API availability.',
    'Counts and errors below exclude launch rows; n is the full selected held-out denominator. Missing truth remains missing. Each run stays separate.','',
    '| Run | n | Scored | Launch excluded | Priced | Refused | Range | Comparison | Arm | Truth n | Median % | p90 % | >20% share |',
    '|---|---:|---:|---:|---:|---:|---:|---|---|---:|---:|---:|---:|',
    ...Object.entries(s).flatMap(([id,g]:[string,any])=>[['all','before_only',g.before_only],['paired','before_only',g.paired.before_only],['paired','two_sided',g.paired.two_sided]].map(([c,a,v]:any)=>
      `| ${id} | ${g.n} | ${g.scored} | ${g.launch_excluded} | ${g.priced} | ${g.refused} | ${g.range} | ${c} | ${a} | ${v.n} | ${fmt(v.median)} | ${fmt(v.p90)} | ${fmt(v.share_gt_20)} |`)),''].join('\n');
}
export const main=(args=process.argv.slice(2),deps:{client?:DataClient}={})=>scoringRun('before_only',args,beforeOnly,beforeMarkdown,()=>true,deps);
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().then(r=>console.log(`Scored ${r.results.length} events.`)).catch(e=>{console.error(e.message);process.exitCode=1;});
