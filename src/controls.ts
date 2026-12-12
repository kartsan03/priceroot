import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { defensiblePrice } from './mcp.ts';
import { quoteVerdict } from './tools/recovery.ts';
import { CallCapError } from './http.ts';
import type { DataClient } from './http.ts';
import type { PackRow } from './evalpack.ts';
import { scoringRun, unavailable } from './score_runner.ts';

export const controls=[['real_fill',1],['display_x8',8],['display_div8',1/8],['pool_x3',3],['pool_div3',1/3],['near_x1_25',1.25]] as const;
export const eligible=(r:PackRow)=>r.run==='sealed'&&r.cause_class!=='launch_window'&&r.agent_result_type==='point'&&r.agent_price_usd>0&&r.own_fill_usd>0;
export async function controlQuotes(row:PackRow,http:DataClient) {
  let tier;
  try { tier=await defensiblePrice({mint:row.mint,time:row.event_time},{client:()=>http,excludeTx:row.tx_hash}); }
  catch(e) { if(e instanceof CallCapError) throw e; tier=unavailable(e); }
  // defensiblePrice translates request failures to named refusals; caps remain resumable, not completed observations.
  if(tier.cause==='evidence_unavailable' && /call cap reached/.test(tier.reason)) throw new CallCapError();
  return controls.map(([control,multiplier])=>{
    const quote=row.own_fill_usd*multiplier,v=quoteVerdict(quote,tier);
    return {event_id:row.event_id,mint:row.mint,event_time:row.event_time,tx_hash:row.tx_hash,control,multiplier,quote_usd:quote,
      verdict:v.verdict,ratio:v.ratio,quote_source:v.quote_source,evidence_unavailable:tier.cause==='evidence_unavailable',evidence_result_type:tier.result_type};
  });
}
export function controlSummary(results:any[],rows:PackRow[]) {
  const ids=new Map<string,Set<string>>();
  for(const r of rows) {const key=`${r.run}/${r.universe}`,set=ids.get(key)??new Set<string>();set.add(r.event_id);ids.set(key,set);}
  return Object.fromEntries([...ids].map(([id,events])=>[id,Object.fromEntries(controls.map(([control])=>{
    const rr=results.filter(r=>events.has(r.event_id)&&r.control===control),available=rr.filter(r=>!r.evidence_unavailable),determined=available.filter(r=>r.verdict!=='could_not_determine');
    const counts=Object.fromEntries(['consistent','inconsistent','could_not_determine'].map(v=>[v,available.filter(r=>r.verdict===v).length]));
    return [control,{n:rr.length,evidence_unavailable:rr.length-available.length,available:available.length,determined:determined.length,...counts,
      flagged_rate:determined.length?determined.filter(r=>r.verdict==='inconsistent').length/determined.length:null}];
  }))]));
}
export function controlsMarkdown(results:any[],rows:PackRow[],stopped=false) {
  return ['# Control quotes','',`Call cap reached: ${stopped}. Six quotes share one evidence computation per event, own transaction excluded.`,
    'Real fill: false-flag rate. Planted quotes: flagged rate. Rates use determined verdicts; unavailable evidence and other undetermined verdicts are separate and never filled. Source attribution is limited to sources available to quoteVerdict (including scaled-unit evidence).','',
    '| Run | Control | n | Evidence unavailable | Consistent | Inconsistent | Undetermined | Flagged rate |',
    '|---|---|---:|---:|---:|---:|---:|---:|',...Object.entries(controlSummary(results,rows)).flatMap(([id,cs]:[string,any])=>Object.entries(cs).map(([c,s]:[string,any])=>
      `| ${id} | ${c} | ${s.n} | ${s.evidence_unavailable} | ${s.consistent} | ${s.inconsistent} | ${s.could_not_determine} | ${s.flagged_rate==null?'—':(s.flagged_rate*100).toFixed(2)+'%'} |`)),''].join('\n');
}
export const main=(args=process.argv.slice(2),deps:{client?:DataClient}={})=>scoringRun('controls',args,controlQuotes,controlsMarkdown,eligible,deps);
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().then(r=>console.log(`Scored ${r.results.length} quotes.`)).catch(e=>{console.error(e.message);process.exitCode=1;});
