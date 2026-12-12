import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { csv, parseCsv, rowColumns, errors, heldoutFlow, recompute, check, makeClaims, build, main } from '../src/evalpack.ts';
import type { PackRow, FlowRow } from '../src/evalpack.ts';
import { batchSummary } from '../src/batch.ts';
import { baselineSummary } from '../src/eval.ts';

export async function scratch(t:any) {
  await mkdir('/tmp/sol8_tmp',{recursive:true});const dir=await mkdtemp('/tmp/sol8_tmp/test-');t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
export function packRow(id='one',patch:PackRow={}):PackRow {
  const r={...Object.fromEntries(rowColumns.map(k=>[k,null])),run:'sealed',universe:'v1',wallet:'wallet',mint:'mint',event_id:id,
    tx_hash:'tx-'+id,event_time:'2026-06-01T12:00:00Z',kind:'swap',amount:'1',counterparty:'pool',cause_class:'normal',
    agent_tier:'nearest_trades',agent_result_type:'point',agent_price_usd:1,naive_price_usd:2,market_truth_usd:1,onchain_fill_usd:1,
    own_fill_usd:1,market_trade_count:3,market_truth_source:'/trades/range',refusal_cause:'',agent_before_only_price_usd:null,...patch};
  r.excluded_reason=r.cause_class==='launch_window'?'launch_second':r.market_truth_usd==null?'no_market_truth':'none';return {...r,...errors(r)};
}
export function packFlow(rows:PackRow[]):FlowRow[] {
  const records:FlowRow[]=[];
  for(const w of [...new Set(rows.map(r=>r.wallet))]) {
    const rr=rows.filter(r=>r.wallet===w),metrics={wallets:1,wallets_complete:1,wallets_with_unknown_discovery:0,exceptions_discovered:3,investigated:2,
      'by_tier.nearest_trades':1,'by_tier.could_not_determine':1,'refusals_by_cause.thin_evidence':1,material_count:1,material_priced_tier_1_2:1,material_indicative_usd:2,...heldoutFlow(rr)};
    for(const [metric,value] of Object.entries(metrics))records.push({run:'sealed',universe:'v1',wallet:w,metric,value});
  }
  for(const metric of [...new Set(records.map(r=>r.metric))])records.push({run:'sealed',universe:'v1',wallet:'',metric,value:records.filter(r=>r.wallet&&r.metric===metric).reduce((n,r)=>n+r.value,0)});
  return records;
}
const write=async(file:string,v:any)=>writeFile(file,JSON.stringify(v,null,2)+'\n');
async function handmade(t:any) {
  const dir=await scratch(t),rows=[packRow(),packRow('missing-naive',{naive_price_usd:null}),packRow('launch',{cause_class:'launch_window',agent_price_usd:null,agent_result_type:'refusal'}),
    packRow('onchain-only',{market_truth_usd:null,agent_price_usd:1.5,naive_price_usd:1.25}),packRow('no-counter',{onchain_fill_usd:null})],flow=packFlow(rows),s=recompute(rows,flow),readme=join(dir,'repo.md');
  await writeFile(readme,'28 135 1.48% 382 95.5% 11.7% 0.74% 34.0% 192 2.82% 5.7% 152 11.6% 40.8% 12 253 84.2% 2.14% 104 21.4% 494 1.17% 169 5');
  await writeFile(join(dir,'rows.csv'),csv(rows,rowColumns));await writeFile(join(dir,'flow.csv'),csv(flow,['run','universe','wallet','metric','value']));
  await write(join(dir,'summary.json'),s);await write(join(dir,'claims.json'),makeClaims(s,await readFile(readme,'utf8')));
  return {dir,rows,flow,s,readme};
}
test('evaluation CSV preserves quoted newlines, commas, missing prices and zero errors',()=>{
  const records=[{a:'comma, quote" and\nnewline',b:null,c:0}];assert.deepEqual(parseCsv(csv(records,['a','b','c'])),[{a:records[0].a,b:'',c:'0'}]);
  assert.throws(()=>parseCsv('a,b\n"broken'),/Unclosed/);assert.throws(()=>parseCsv('a,b\n1\n'),/column count/);
});
test('handmade pack matches denominators, separate truths and deterministic clustered median intervals',async t=>{
  const f=await handmade(t),s=f.s.runs['sealed/v1'];assert.equal(s.heldout.overall.n,5);assert.equal(s.flow.launch_second_excluded,1);
  assert.equal(s.paired.market.n,2);assert.equal(s.paired.onchain.n,2);assert.equal(s.paired.market.agent.median,0);assert.equal(s.paired.market.naive.share_gt_20,1);
  assert.equal(s.paired.onchain.agent.median,25);assert.equal(s.paired.onchain.naive.median,62.5);
  assert.equal(s.paired.onchain.agent.p90,45);assert.equal(s.paired.onchain.agent.p95,47.5);assert.equal(s.paired.onchain.agent.max,50);assert.equal(s.paired.onchain.agent.share_gt_20,.5);
  assert.deepEqual(s.paired.market.agent.bootstrap_median_95.mint,{clusters:1,low:0,high:0});assert.deepEqual(recompute(f.rows,f.flow),f.s);
  assert.deepEqual(await check(f.dir,f.readme),f.s);
});
test('pack check rejects changed errors, summary, claims, missing README text and contradictory flow',async t=>{
  const f=await handmade(t);const bad=structuredClone(f.rows);bad[0].agent_market_error_pct=2;assert.throws(()=>recompute(bad,f.flow),/error_pct differs/);
  const flow=structuredClone(f.flow);flow.find(r=>!r.wallet&&r.metric==='heldout')!.value++;assert.throws(()=>recompute(f.rows,flow),/flow heldout/);
  const duplicate=[...f.rows,f.rows[0]];assert.throws(()=>recompute(duplicate,f.flow),/Duplicate row/);
  const altered=structuredClone(f.s);altered.runs['sealed/v1'].paired.market.n++;await write(join(f.dir,'summary.json'),altered);await assert.rejects(check(f.dir,f.readme),/summary/);
  await write(join(f.dir,'summary.json'),f.s);const claims=makeClaims(f.s,await readFile(f.readme,'utf8'));claims[0].shown='wrong';await write(join(f.dir,'claims.json'),claims);await assert.rejects(check(f.dir,f.readme),/readme.v1.wallets/);
  // A README claim that reproduces from the records must also stay in README.md; method-screen claims do not need to.
  await check('eval/pack_1205','README.md');await writeFile(f.readme,'');await assert.rejects(check('eval/pack_1205',f.readme),/reproduces=false/);
});
test('pack joins optional before-only observations and recomputes their errors',async t=>{
  const f=await handmade(t),rows=structuredClone(f.rows);rows[0].agent_before_only_price_usd=1.1;Object.assign(rows[0],errors(rows[0]));
  const s=recompute(rows,f.flow);assert.equal(s.runs['sealed/v1'].before_only.paired_n,1);assert.ok(Math.abs(s.runs['sealed/v1'].before_only.before_only.median!-10)<1e-10);
});
test('build validates every run against its saved summary, joins before-only evidence, and is byte deterministic',async t=>{
  const dir=await scratch(t),out=join(dir,'pack'),input=join(dir,'batch'),e={id:'one',mint:'mint',time:'2026-06-01T12:00:00Z',tx_hash:'tx-one',kind:'swap',amount:'1',counterparty:'pool'};
  const tier={tier:'nearest_trades',result_type:'point',price_usd:1,context:[]},r={wallet:'wallet',event:e,tier,market:1,own_fill:1,market_error_percent:0,own_fill_error_percent:0,cause_class:'normal',market_trade_count:3,market_evidence:[]};
  const w:any={wallet:'wallet',status:'complete',collection_scope:'full',extraction_complete:true,exceptions_discovered:1,errors:[],run:{rows:[{event:e,tier,indicative_usd:1}]},eval:{n:1,results:[r]}};
  const u:any={name:'handmade',method:{repo_commit:'test'},material_threshold_usd:1,window:{from:'2026-06-01',to:'2026-06-02'},kill_criterion:{heldout_market_p50_max_pct_non_launch:10,heldout_n_min:1,material_exceptions_min:1,priced_tier_1_2_share_min:.5}};
  const arm=(rows:any[],agent=false)=>{const stats=(rr:any[])=>({...baselineSummary(rr),coingecko_calls_per_row:agent?null:1});return {...stats(rows),non_launch:stats(rows),per_cause:{normal:stats(rows)}};};
  for(const name of ['v1','v2','v1b','v2b']) {
    await mkdir(join(input,'out_'+name,'wallets'),{recursive:true});await write(join(input,'out_'+name,'wallets/wallet.json'),w);await write(join(input,'out_'+name,'summary.json'),batchSummary(u,'hash',[w],'live'));
    const agent={...r,coingecko_calls:0},naive={...r,coingecko_calls:1,tier:{...tier,price_usd:2},market_error_percent:100,own_fill_error_percent:100};
    await mkdir(join(input,'naive/final',name),{recursive:true});await write(join(input,'naive/final',name,'baseline.json'),{results:{agent:[agent],naive:[naive]},arms:{agent:arm([agent],true),naive:arm([naive])}});
    await mkdir(join(input,'naive/truth',name),{recursive:true});await write(join(input,'naive/truth',name,'counter_truth.json'),{rows:1,rows_with_truth:1,
      arms:{agent:{non_launch:{n:1,p50:0,p90:0,false_price_rate:0}},naive:{non_launch:{n:1,p50:100,p90:100,false_price_rate:1}}},results:[{event_id:'one',price_usd:1}]});
  }
  const before=join(dir,'before.jsonl');await writeFile(before,JSON.stringify({event_id:'one',mint:'mint',event_time:e.time,tx_hash:e.tx_hash,price_usd:1.2})+'\n');
  const s=await build(input,out,before);assert.ok(Math.abs(s.runs['sealed/v1'].before_only.before_only.median!-20)<1e-10);await check(out);
  const files=['rows.csv','flow.csv','summary.json','claims.json','tables.md','README.md'],bytes=await Promise.all(files.map(f=>readFile(join(out,f),'utf8')));
  await build(input,out,before);assert.deepEqual(await Promise.all(files.map(f=>readFile(join(out,f),'utf8'))),bytes);
  const file=join(input,'out_v1/summary.json'),bad=JSON.parse(await readFile(file,'utf8'));bad.investigated++;await write(file,bad);await assert.rejects(build(input,out),/investigated/);
});
test('committed evaluation pack passes the public CLI check without raw batch data or keys',async()=>{
  const s=await main(['--check','eval/pack_1205']);assert.equal(s.runs['sealed/v1'].heldout.non_launch.market.n,135);
});
