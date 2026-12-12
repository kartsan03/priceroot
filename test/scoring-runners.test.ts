import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { trades_near } from '../src/tools/market.ts';
import { createDataTools } from '../src/tools/index.ts';
import { resolveTierV2 } from '../src/tiers_v2.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { CallCapError, HttpClient } from '../src/http.ts';
import { beforeOnly, beforeSummary, main as liveMain } from '../src/live_eval.ts';
import { controlQuotes, controlSummary, eligible, main as controlsMain } from '../src/controls.ts';
import { priceTool, quoteTool, defensiblePrice } from '../src/mcp.ts';
import { csv, rowColumns } from '../src/evalpack.ts';
import { scratch,packRow } from './evalpack.test.ts';
import { trade, event, time, fixtureDir, recorded, extraction, env, json } from './helpers.ts';

const mint='So11111111111111111111111111111111111111112';
const row=()=>packRow('one',{mint,agent_price_usd:2,naive_price_usd:2,market_truth_usd:2,own_fill_usd:2,tx_hash:'own'});
function synthetic(offsets=[-3,-4,-5,0,1,2],prices?:number[]) {
  const paths:string[]=[];let calls=0;
  const rows=offsets.map((offset,i)=>trade('r'+i,{to_token_address:mint,price_to_in_usd:prices?.[i]??2,block_timestamp:new Date(Date.parse(time)+offset*1000).toISOString()}));
  rows.push(trade('own',{to_token_address:mint,price_to_in_usd:200,tx_hash:'own'}));
  const cg=async(path:string)=>{calls++;paths.push(path);if(path==='/coins/list')return [];
    if(path.endsWith('/info'))return {data:{attributes:{address:mint}}};
    if(path.endsWith('/pools'))return {data:[{id:'solana_Pool',attributes:{address:'Pool',pool_created_at:'2026-05-01T00:00:00Z'}}]};
    if(path.endsWith('/trades/range'))return {data:rows};
    if(path.includes('/ohlcv/'))return {data:{attributes:{ohlcv_list:[]}}};throw new Error('Unexpected request');};
  const rpc=async()=>({result:{value:{owner:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',data:{parsed:{type:'mint',info:{}}}}}});
  const http:any={get calls(){return calls;},cg,rpc,evidence:new Map()};return {http,paths,rows};
}
test('one-sided trades strictly exclude boundary, future, own transaction and keep the nearest-five count/spread checks',async()=>{
  const s=synthetic([-3,-4,-5,-2,0,3,-61]);const n=await trades_near(s.http,mint,time,'own',60,2,undefined,3,true);
  assert.equal(n.count,3);assert.equal(n.accepted,true);assert.ok(n.raw_rows.every((r:any)=>Date.parse(r.attributes.block_timestamp)<Date.parse(time)-2000&&r.attributes.tx_hash!=='own'));
  const few=synthetic([-3,-4,-2,3]);assert.equal((await trades_near(few.http,mint,time,'own',60,2,undefined,3,true)).accepted,false);
  const spread=synthetic([-3,-4,-5],[1,2,3]);assert.equal((await trades_near(spread.http,mint,time,'own',60,2,undefined,3,true)).accepted,false);
});
test('before-only runner widens to 300 and 1800 seconds, never falls back to event candles or own fill',async()=>{
  for(const offsets of [[-90,-100,-110],[-400,-500,-600]]) {
    const s=synthetic(offsets),result=(await beforeOnly(row(),s.http))[0];assert.equal(result.price_usd,2);assert.equal(result.details.half_width_seconds,offsets[0]===-90?300:1800);
    assert.ok(!s.paths.some(p=>p.includes('/ohlcv/')));assert.equal(result.result_type,'point');
  }
  const s=synthetic([3,4,5]);const refused=(await beforeOnly(row(),s.http))[0];assert.equal(refused.result_type,'refusal');assert.equal(refused.price_usd,null);
});
test('v2 default and explicit beforeOnly=false remain identical on every existing recorded fixture',async()=>{
  for(const r of recorded) {
    const run=async(explicit:boolean)=>{const http=new FixtureClient(fixtureDir),coins=await http.cg('/coins/list',{include_platform:true}),trace:any[]=[];
      const tools=createDataTools(http,r.wallet,r.event,extraction({coins,trades:r.wallet_trades}),trace,undefined,0,'v2',explicit?false:undefined);
      try { return {tier:await resolveTierV2(r.event,r.wallet_trades,tools,explicit?{beforeOnly:false}:{}),trace}; }
      catch(e) { return {error:e.message,trace}; }
    };assert.deepEqual(await run(false),await run(true));
  }
});
test('control quotes use one evidence computation, exclude own tx, and flag all five planted prices',async()=>{
  const s=synthetic(),results=await controlQuotes(row(),s.http);assert.equal(results.length,6);assert.equal(results[0].verdict,'consistent');
  assert.ok(results.slice(1).every(r=>r.verdict==='inconsistent'));assert.deepEqual(results.map(r=>r.ratio),[1,8,1/8,3,1/3,1.25]);
  assert.equal(s.paths.filter(p=>p==='/coins/list').length,1);assert.equal(s.paths.filter(p=>p.endsWith('/trades/range')).length,1);
  const summary:any=controlSummary(results,[row()]);assert.equal(summary['sealed/v1'].real_fill.flagged_rate,0);
  assert.equal(summary['sealed/v1'].display_x8.flagged_rate,1);
  assert.equal(eligible({...row(),run:'post_hoc'}),false);assert.equal(eligible({...row(),cause_class:'launch_window'}),false);
  assert.deepEqual(Object.keys(priceTool.inputSchema.properties),['mint','time']);assert.deepEqual(Object.keys(quoteTool.inputSchema.properties),['mint','time','price_usd']);
});
test('MCP internal exclusion changes only internal evidence selection; public schemas stay unchanged',async()=>{
  const s=synthetic();const price=await defensiblePrice({mint,time},{client:()=>s.http,excludeTx:'own'});assert.equal(price.price_usd,2);
  assert.ok(!price.evidence_urls.some(u=>u.includes('tx/own')));
});
test('missing fixtures and capped requests never become a synthetic flag or a completed capped event',async()=>{
  const f=new FixtureClient(fixtureDir),r=(await controlQuotes(row(),f));assert.ok(r.every(r=>r.evidence_unavailable&&r.verdict==='could_not_determine'));
  const summary:any=controlSummary(r,[row()]);assert.equal(summary['sealed/v1'].real_fill.flagged_rate,null);assert.equal(summary['sealed/v1'].real_fill.evidence_unavailable,1);
  const cap:any={calls:0,cg:async()=>{throw new CallCapError();},rpc:async()=>{throw new CallCapError();}};
  await assert.rejects(beforeOnly(row(),cap),CallCapError);await assert.rejects(controlQuotes(row(),cap),CallCapError);
});
test('both scoring CLIs append and resume by event id, preserve unavailable evidence, and join paired summaries',async t=>{
  const dir=await scratch(t),rows=[row(),{...row(),run:'post_hoc'},{...row(),event_id:'two',tx_hash:'two'}],file=join(dir,'rows.csv');
  await writeFile(file,csv(rows,rowColumns));
  const live=['--rows',file,'--out',join(dir,'before'),'--fixtures',fixtureDir,'--limit','1'];const s=synthetic();
  const one=await liveMain(live,{client:s.http});assert.equal(one.results.length,1);
  const two=await liveMain(live,{client:s.http});assert.equal(two.results.length,2);
  const before=await readFile(join(dir,'before/before_only.jsonl'),'utf8');await liveMain(live,{client:{...s.http,cg:async()=>{throw new Error('resume fetched');}}});
  assert.equal(await readFile(join(dir,'before/before_only.jsonl'),'utf8'),before);
  const summary:any=beforeSummary(two.results,rows);assert.equal(summary['sealed/v1'].paired.n,2);assert.equal(summary['post_hoc/v1'].paired.n,1);
  const controls=['--rows',file,'--out',join(dir,'controls'),'--fixtures',fixtureDir];const result=await controlsMain(controls,{client:s.http});assert.equal(result.results.length,12);
  const text=await readFile(join(dir,'controls/controls.jsonl'),'utf8');await controlsMain(controls,{client:s.http});assert.equal(await readFile(join(dir,'controls/controls.jsonl'),'utf8'),text);
  assert.match(await readFile(join(dir,'controls/controls.md'),'utf8'),/false-flag rate/);
});
test('cap stop writes no completed event and can resume both runners with the same rows',async t=>{
  const dir=await scratch(t),file=join(dir,'rows.csv');await writeFile(file,csv([row()],rowColumns));
  for(const [name,main] of [['before_only',liveMain],['controls',controlsMain]] as const) {
    const args=['--rows',file,'--out',join(dir,name),'--fixtures',fixtureDir];const cap:any={calls:0,cg:async()=>{throw new CallCapError();},rpc:async()=>({})};
    const a=await main(args,{client:cap});assert.equal(a.stopped,true);assert.equal(a.results.length,0);assert.equal(await readFile(join(dir,name,`${name}.jsonl`),'utf8'),'');
    const b=await main(args,{client:synthetic().http});assert.ok(b.results.length>0);
  }
});
test('fake-fetch recording replays both scoring paths through FixtureClient with no network',async t=>{
  const dir=await scratch(t);env(t,'COINGECKO_API_KEY');env(t,'SOLANA_RPC_URL','https://rpc.invalid');const source=synthetic();
  const http=new HttpClient({cacheDir:join(dir,'cache'),recordDir:join(dir,'record'),now:()=>Date.parse('2026-12-06T00:00:00Z'),sleep:async()=>{},fetch:async(url,init)=>{
    if(init?.body)return json(await source.http.rpc());const p=new URL(String(url));return json(await source.http.cg(p.pathname.replace('/api/v3','')));
  }});
  const live=await beforeOnly(row(),http),controls=await controlQuotes(row(),http),replay=new FixtureClient(join(dir,'record'));
  assert.deepEqual(await beforeOnly(row(),replay),live);assert.deepEqual(await controlQuotes(row(),replay),controls);
});
test('method screen renders reconciled counts and paired rows from pack data with the original failure first',async()=>{
  const {renderMethod}=await import('../web/app.js'),batch=JSON.parse(await readFile('web/runs/batch.json','utf8'));
  for(const u of batch.universes) {
    const html=renderMethod(batch,u.id);assert.match(html,/Reconciled flow/);assert.match(html,/Paired comparison/);
    assert.ok(html.indexOf('Every wallet complete')<html.indexOf('Market median error'));
    for(const role of ['sealed','supplementary'])for(const truth of ['market','onchain']) {
      const p=u[role].paired[truth];assert.ok(html.includes(p.display_n));assert.ok(html.includes(p.agent.display.median));assert.ok(html.includes(p.naive.display.p90));
    }
    const changed=structuredClone(batch),selected=changed.universes.find(x=>x.id===u.id);selected.sealed.flow[0].shown='NEW FLOW';selected.sealed.paired.market.agent.display.median='NEW PAIR';
    const rendered=renderMethod(changed,u.id);assert.match(rendered,/NEW FLOW/);assert.match(rendered,/NEW PAIR/);
    assert.ok(html.indexOf('Wallets complete')<html.indexOf('Exceptions discovered'));
  }
});
test('before-only scaling cannot use a future coin anchor or current prices of untraded pools',async()=>{
  const s=synthetic([-3,-4,-5],[16,16,16]),cg=s.http.cg,at=Date.parse(time)/1000;
  s.http.rpc=async()=>({result:{value:{owner:'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',data:{parsed:{type:'mint',info:{extensions:[{extension:'scaledUiAmountConfig',state:{authority:null,multiplier:'8'}}]}}}}}});
  s.http.cg=async(path:string,params:any)=>{
    if(path.endsWith('/info'))return {data:{attributes:{address:mint,coingecko_coin_id:'coin'}}};
    if(path.endsWith('/market_chart/range')) {assert.equal(params.to,at-2);return {prices:[[(at-2)*1000,2],[(at+1)*1000,2]]};}
    if(path.endsWith('/pools'))return {data:[{id:'solana_Pool',attributes:{address:'Pool',pool_created_at:'2026-05-01T00:00:00Z',base_token_price_usd:'16'},relationships:{base_token:{data:{id:'solana_'+mint}}}},
      {id:'solana_Untraded',attributes:{address:'Untraded',pool_created_at:'2026-05-01T00:00:00Z',base_token_price_usd:'2'},relationships:{base_token:{data:{id:'solana_'+mint}}}}]};
    return cg(path,params);
  };
  const result=(await beforeOnly(row(),s.http))[0];assert.equal(result.price_usd,null);assert.equal(result.refusal_cause,'scaled_unit_ambiguous');
});
test('every numeric method table cell has a claim in the published registry',async()=>{
  const {renderMethod}=await import('../web/app.js'),batch=JSON.parse(await readFile('web/runs/batch.json','utf8')),claims=JSON.parse(await readFile('eval/pack_1205/claims.json','utf8'));
  for(const u of batch.universes)for(const match of renderMethod(batch,u.id).matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)) {
    const text=match[1].replace(/<[^>]*>/g,' ');for(const n of text.match(/\d[\d,]*(?:\.\d+)?%?/g)??[])assert.ok(claims.some(c=>c.shown.includes(n)),`Missing claim: ${n}`);
  }
});
test('COINGECKO_CALL_CAP=0 stops the live clients without fetching and keeps both JSONL files resumable',async t=>{
  const dir=await scratch(t),file=join(dir,'rows.csv');env(t,'COINGECKO_CALL_CAP','0');await writeFile(file,csv([row()],rowColumns));
  for(const [name,main] of [['before_only',liveMain],['controls',controlsMain]] as const) {
    const result=await main(['--rows',file,'--out',join(dir,name),'--record',join(dir,name+'-record')]);assert.equal(result.stopped,true);assert.equal(result.results.length,0);
  }
});
test('resume rejects duplicate or partially written completed events',async t=>{
  const dir=await scratch(t),file=join(dir,'rows.csv'),out=join(dir,'controls');await writeFile(file,csv([row()],rowColumns));
  const args=['--rows',file,'--out',out,'--fixtures',fixtureDir];await controlsMain(args,{client:synthetic().http});
  const path=join(out,'controls.jsonl'),text=await readFile(path,'utf8');await writeFile(path,text.split('\n').slice(0,3).join('\n')+'\n');
  await assert.rejects(controlsMain(args,{client:synthetic().http}),/Incomplete or duplicate/);
  await writeFile(path,text.slice(0,-2));await assert.rejects(controlsMain(args,{client:synthetic().http}),/Incomplete JSONL tail/);
});
