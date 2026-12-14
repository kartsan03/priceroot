import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {main as pack} from '../src/pack.ts';
import {packCase, publicCaseJson, primaryMetric, renderCase, renderCasePicker, renderCaseDrawer, renderTask, caseKoinlyCsv, tryMintInput} from '../web/case.js';
import {koinlyCsv} from '../src/outputs.ts';
import {packBaseline, usd, packedUsd, amount, number, escape as escapeHtml} from '../web/data.js';
import {renderBaseline, renderMethod, renderRow} from '../web/app.js';
import {copy} from '../web/copy.js';
import {temp} from './helpers.ts';

const read=async(name:string)=>JSON.parse(await readFile(new URL(`../web/${name}`,import.meta.url),'utf8'));
const catalog=await read('cases/index.json');
const cases=await Promise.all(catalog.map((c:any)=>read(`cases/${c.id}.json`)));
const at='2026-12-04T17:00:00Z';
const evidence={url:'https://pro-api.coingecko.com/api/v3/onchain/test?from=1',fetched_at:at};
function fixture() {
  return {input:'Mint at $800',wallet:null,mint:'Mint',tier:{tier:'nearest_trades',result_type:'point',price_usd:100,confidence:0.9,context:['scaled_amount'],reason:'A recorded rule.',
      evidence:[evidence],evidence_urls:[evidence.url],details:{pool_units:[{pool:'Pool',unit:'raw',median_usd:800,divisor:8}]}},
    trace:[{tool:'trades_near',input:{mint:'Mint',half:60},result:{count:5,observed_count:200,median_usd:100,spread:1.02,accepted:true,evidence:[evidence],
      raw_rows:[{attributes:{price_to_in_usd:999}}],nearest:[{attributes:{price_to_in_usd:999}}],pages:[{raw:'page'}]}}],
    rows:[],quote:{verdict:'inconsistent',ratio:8,quote_source:{kind:'scaled_unit',multiplier:8,evidence:[evidence]}},messages:[{content:'private prompt'}]};
}
const entry={id:'example',label:'Example',kind:'scaled_units',planner:'fixed',input:'Mint at $800',naive:{value_usd:800,how:'All trades',endpoint:'/onchain/test'},truth:{value_usd:100,source:'Recorded reference'},note:null};
async function manifest(t:any, entries:any[]=[entry], results:any[]=[fixture()]) {
  const dir=await temp(t),file=join(dir,'cases','manifest.json'),site=join(dir,'public');
  await mkdir(join(dir,'cases'),{recursive:true});
  for(let i=0;i<entries.length;i++)await writeFile(join(dir,'cases',`${entries[i].id}.json`),JSON.stringify(results[i]));
  await writeFile(file,JSON.stringify({cases:entries.map(x=>({...x,result:`cases/${x.id}.json`}))}));
  return {site,file,args:['--cases',file,'--site',site]};
}
function leaves(value:any):string[]{return value&&typeof value==='object'?Object.values(value).flatMap(leaves):[String(value)];}
const visible=(html:string)=>html.replace(/<[^>]*>/g,' ').replace(/&[^;]+;/g,' ').replace(/\s+/g,' ');
const shownValues=(value:any)=>leaves(value).flatMap(v=>v.trim()&&Number.isFinite(Number(v))?[v,usd(v),amount(v),number(v)]:[v]);

test('case packer writes compact cases and an ordered primary-metric index without raw trades or pages',async t=>{
  const f=await manifest(t),result=await pack(f.args),packed=JSON.parse(await readFile(join(f.site,'example.json'),'utf8'));
  assert.deepEqual(result,[packed]);assert.deepEqual(packed.primary,{kind:'ratio',value:8,text:'8x',scope:'naive vs agent',problem:true});
  assert.equal(packed.tier.price_usd,100);assert.equal(packed.tier.pool_units[0].median_usd,800);
  assert.equal(packed.trace[0].result.count,5);assert.equal(packed.trace[0].result.observed_count,200);
  assert.deepEqual(packed.evidence,[{...evidence,endpoint:'/api/v3/onchain/test?from=1'}]);
  assert.deepEqual(packed.trace[0].evidence,[0]);assert.equal(packed.coingecko_calls,1);
  assert.equal(packed.quote.quote_source.kind,'scaled_unit');assert.equal(packed.agent_error_percent,0);
  assert.deepEqual(packed.naive,entry.naive);assert.deepEqual(packed.truth,entry.truth);
  assert.doesNotMatch(JSON.stringify(packed),/raw_rows|nearest"|pages"|private prompt|price_to_in_usd/);
  const index=JSON.parse(await readFile(join(f.site,'index.json'),'utf8'));
  assert.deepEqual(index,[{id:entry.id,label:entry.label,kind:entry.kind,planner:entry.planner,primary:packed.primary}]);
});
test('case publication is atomic on size or credential failure, including markers in discarded raw content',async t=>{
  for(const marker of ['x-cg-pro-api-key','Bearer','bearer','sk-test-key']) {
    const bad=fixture();bad.messages=[{content:marker}];
    const f=await manifest(t,[entry,{...entry,id:'bad'}],[fixture(),bad]);
    await assert.rejects(pack(f.args),/Credential marker/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
  }
  const f=await manifest(t,[{...entry,note:'x'.repeat(150_000)}]);
  await assert.rejects(pack(f.args),/150 KB/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
  for(const id of ['index','../escape','Bad slug']) {
    const f=await manifest(t);await writeFile(f.file,JSON.stringify({cases:[{...entry,id,result:'example.json'}]}));
    await assert.rejects(pack(f.args),/slug/);
  }
});
test('all shipped cases fit the byte limit and contain no literal credential markers or raw trade payloads',async()=>{
  assert.equal(cases.length,9);assert.equal(cases[0].id,'sndk_csv_row');
  for(const c of cases){
    const bytes=await readFile(new URL(`../web/cases/${c.id}.json`,import.meta.url));
    assert.ok(bytes.length<=150_000,c.id);assert.doesNotMatch(bytes.toString(),/x-cg-pro-api-key|Bearer|sk-/i);
    assert.doesNotMatch(bytes.toString(),/"(?:raw_rows|nearest|pages|attributes|exchanges)":/);
    assert.deepEqual(JSON.parse(publicCaseJson(c)),c);
    assert.deepEqual(catalog.find((x:any)=>x.id===c.id).primary,c.primary);
    for(const t of c.trace)for(const i of t.evidence)assert.ok(c.evidence[i]);
  }
  const mixed=cases.find((c:any)=>c.id==='sndk_mixed');
  assert.ok(mixed.evidence.some((x:any)=>x.url.includes('/sandisk-backpack-securities/')),'Escaped public coin ID must decode without changing evidence URLs');
});
test('primary rules a through d hold on every recorded case, including a range midpoint',()=>{
  const kinds:any={sndk_csv_row:'ratio',sndk_mixed:'ratio',sndk_raw_quote:'ratio',butthole_idle_pool:'ratio',ai_idle_pool:'cause',ket_premay:'price',fcsc_launch:'ratio',ghmx_not_indexed:'cause',llm_csv_ticker:'price',llm_ticker_quote:'cause'};
  for(const c of cases){
    assert.equal(c.primary.kind,kinds[c.id],c.id);assert.deepEqual(primaryMetric(c.tier,c.naive),c.primary);
    if(c.primary.kind==='ratio')assert.equal(c.primary.value,c.naive.value_usd/(c.tier.result_type==='range'?c.tier.mid_usd:c.tier.price_usd));
    if(c.primary.kind==='cause')assert.equal(c.primary.value,c.tier.cause);
    if(c.primary.kind==='price')assert.equal(c.primary.value,c.tier.price_usd);
  }
  assert.ok(!catalog.some((c:any)=>/butthole/i.test(c.id+c.label)),'the showcase keeps to professional token names');
  for(const ratio of [0.83,1,1.2])assert.equal(primaryMetric({result_type:'point',price_usd:1},{value_usd:ratio}).problem,false);
  for(const ratio of [0.82,1.21])assert.equal(primaryMetric({result_type:'point',price_usd:1},{value_usd:ratio}).problem,true);
  assert.equal(primaryMetric({result_type:'range',band:[2,4]},null).value,3);
});
test('every visible number in every rendered case exists in its packed JSON',()=>{
  for(const c of cases){
    const values=shownValues(c),text=visible(renderCase(c));
    for(const n of text.match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)??[])assert.ok(values.some(v=>v.includes(n)),`${c.id}: unbacked visible number ${n}`);
  }
});
test('missing-price task packs identity matches and event-second pool prices from recorded evidence; every task number is packed',async()=>{
  const c=cases[0],task=c.task;
  assert.equal(task.input,c.input);assert.equal(task.context.price_usd,c.tier.price_usd);
  assert.equal(task.count,c.tier.details.count);assert.equal(task.seconds,c.tier.details.max_offset_seconds);assert.equal(task.pool_count,c.tier.details.pool_count);
  assert.equal(task.candidates.filter((c:any)=>c.status==='matched').length,1);
  assert.deepEqual(task.candidates.map((c:any)=>({mint:c.mint,status:c.status})),c.trace.find((t:any)=>t.tool==='match_row').result.candidates.map((c:any)=>({mint:c.mint,status:c.status})));
  assert.equal(task.candidates[0].matches[0].amount,Number(task.amount));assert.equal(Date.parse(task.candidates[0].matches[0].time),Date.parse(c.time));
  assert.equal(task.multiplier,c.trace.find((t:any)=>t.tool==='scaled_amount_check').result.multiplier);
  const source=fixture() as any;
  source.parsed={request:{kind:'csv',time:at,ticker:'TEST',amount:'2'}};source.input=`${at},TEST,2`;
  source.tier.details={price_unit:'UI',count:3,max_offset_seconds:1,pools:['RawPool','DisplayPool']};
  const raw=(pool:string,time:string,price:number,unit:string)=>({attributes:{pool_address:pool,block_timestamp:time,reported_price_usd:price,reported_price_unit:unit}});
  const near=source.trace[0].result;near.accepted=true;near.median_usd=100;
  near.raw_rows=[raw('RawPool',at,800,'raw'),raw('RawPool',at,808,'raw'),raw('DisplayPool',at,100,'UI'),raw('OtherSecond','2026-12-04T16:59:59Z',900,'raw')];
  source.trace.push({tool:'match_row',result:{candidates:[{mint:'Mint',status:'matched',trades:[{amount:2,time:at,offset_seconds:0}]}]}},
    {tool:'scaled_amount_check',result:{status:'ok',multiplier:8,evidence:[evidence]}});
  const synthetic=packCase({...entry,input:source.input},source).task;
  assert.equal(synthetic.input,source.input);assert.equal(synthetic.count,3);assert.equal(synthetic.pool_count,2);
  assert.deepEqual(synthetic.pools,[{pool:'RawPool',unit:'per raw unit',price_usd:804,display_price:'$804'},{pool:'DisplayPool',unit:'per display unit',price_usd:100,display_price:'$100'}]);
  const live=packCase({id:'try',label:'Your input',planner:'fixed',input:source.input},source);
  assert.match(renderCase(live),/Koinly CSV/);assert.doesNotMatch(renderCase(live),/reference coin price|Naive mixes/);
  const html=renderTask(c),values=shownValues(c);
  for(const n of visible(html).match(/\d[\d,]*(?:\.\d+)?/g)??[])assert.ok(values.some(v=>v.includes(n)),`Unbacked task number ${n}`);
  for(const label of ['Recover a missing<br>trade price','price missing','Ticker → mint','Mint account read over Solana RPC','Naive mixes per-raw-unit and per-display-unit pools','reference coin price','Koinly CSV'])assert.ok(html.includes(label));
  const changed=structuredClone(c);changed.task.input='2030-01-02 03:04:05,TEST,123.45';changed.task.context.price_usd=321.987;changed.task.count=17;
  const rendered=renderTask(changed);assert.ok(rendered.includes(changed.task.input));assert.match(rendered,/\$321\.99/);assert.match(rendered,/Median of 17 trades/);assert.doesNotMatch(rendered,/100\.152858666398<|Median of 5 trades/);
  assert.doesNotMatch(renderTask({...c,task:{...task,input:'<img src=x>'}}),/<img/);
});
test('case Koinly CSV matches output cell and decimal rules, keeps UTC and full rate, and uses the token filename',()=>{
  const c=cases[0],file=c.task.koinly;
  assert.equal(file.filename,'SNDK.csv');assert.equal(file.content,'Date,Rate\r\n2026-12-04 15:10:57,100.152858666398\r\n');
  for(const price of [c.tier.price_usd,1e-8,1e22]) {
    const time='2026-12-04T17:10:57+02:00';
    const expected=koinlyCsv([{event:{time},tier:{tier:'nearest_trades',result_type:'point'},decision:{escalate:false,price_usd:price}}] as any);
    assert.equal(caseKoinlyCsv('SNDK',time,price).content,expected);
  }
  assert.equal(caseKoinlyCsv('../bad,\nname',c.time,1).filename,'___bad__name.csv');
  for(const price of [NaN,Infinity,0,-1])assert.throws(()=>caseKoinlyCsv('SNDK',c.time,price),/Invalid custom price/);
});
test('scaled quote context names the token, event, unit, input quote and recovered rate beside the ratio; model cases are recorded',()=>{
  for(const id of ['sndk_mixed','sndk_raw_quote']) {
    const c=cases.find((c:any)=>c.id===id),context=c.task.context,html=renderCase(c,0);
    assert.equal(context.symbol,'SNDK');assert.ok(context.input_quote_usd>0);
    for(const value of [context.symbol,context.time.replace('T',' ').replace('.000Z',' UTC'),context.unit,usd(context.input_quote_usd),usd(context.price_usd),c.primary.text])assert.ok(html.includes(String(value)));
    assert.ok(html.indexOf('scaled-context')<html.indexOf('data-next'));
  }
  for(const c of cases.filter((c:any)=>c.id.startsWith('llm_')))assert.match(renderCase(c),/llm planner · recorded/);
});
test('case renderers preserve evidence, pool units, model reasons, validator changes and full precision',()=>{
  for(const c of cases){
    const html=renderCase(c),drawer=renderCaseDrawer(c),[human,audit]=drawer.split('<details class="audit-log">');
    assert.ok(html.includes(c.primary.kind==='price'?usd(c.primary.value):c.primary.text));
    assert.doesNotMatch(human,/<pre>|\/api\/v3\//);
    assert.ok(audit.includes(String(c.tier.price_usd??c.tier.mid_usd??c.tier.cause)));
    assert.equal((renderCase(c,1).match(/<li class="case-step">/g)??[]).length,1);
    if(c.tier.pool_units.length){assert.match(html,/Pool units/);for(const unit of c.tier.pool_units)assert.ok(html.includes(unit.pool));}
    for(const item of c.evidence){
      assert.ok(audit.includes(escapeHtml(item.url)));
      assert.ok(audit.includes(item.fetched_at??'Not recorded'));
    }
    if(c.model_steps.length)assert.ok(audit.includes(escapeHtml(JSON.stringify(c.model_steps,null,2))));
  }
  const llm=cases.find((c:any)=>c.id==='llm_csv_ticker');
  assert.equal(llm.display.tokens,(llm.totals.prompt_tokens+llm.totals.completion_tokens).toLocaleString('en-US'));
  assert.deepEqual(llm.validator.filter((x:any)=>x.changed_outcome).map((x:any)=>x.name),['fetch_trades:1800']);
  assert.match(renderCase(llm),/class="pill problem">Validator changed the result/);
  assert.match(renderCasePicker(catalog,llm.id),/aria-current="page"/);
  assert.match(renderCase(null),/No recorded case available/);
});
test('case inputs, reasons and candidate labels are escaped; RPC host paths and key query parameters are removed',()=>{
  const raw=fixture() as any;raw.tier.evidence.push({url:'https://rpc.example/v2/host-secret?api-key=host-key',fetched_at:at});
  raw.trace[0].result.candidates=[{symbol:'<img src=x>',mint:'Mint',reserve_usd:12345.6789,volume_24h_usd:9876.54321}];
  const c=packCase({...entry,label:'<script>bad</script>',input:'<svg onload=bad>'},raw);
  assert.doesNotMatch(renderCase(c),/<script>|<svg|<img/);assert.doesNotMatch(JSON.stringify(c),/host-secret|host-key|api-key/);
  assert.ok(c.evidence.some((x:any)=>x.url==='https://rpc.example/'));
  assert.equal(c.trace[0].result.candidates[0].display.reserve,packedUsd(12345.6789));
});
function baselineSource() {
  const normal={n:10,priced:8,refused:2,range_only:0,refusal_rate:0.2,coingecko_calls_per_row:1.5,market:{n:8,p50:2.345678,p90:18.765432,evaluated:8,false_prices:1,false_price_rate:0.125}};
  const arm={n:15,results:[{secret:'raw result'}],per_cause:{normal,launch_window:{n:3,market:{p50:999}},pre_coverage:{n:2}}};
  return {from:'2026-11-04',to:'2026-12-04',arms:{naive:arm,v1:arm,v2:arm},truth:'Shared truths',coingecko_call_basis:'Tool requests'};
}
test('baseline packer publishes normal summaries and launch/pre-coverage counts, never per-row or launch errors',async t=>{
  const dir=await temp(t),file=join(dir,'eval.json'),site=join(dir,'public');
  const input=baselineSource();await writeFile(file,JSON.stringify(input));
  const result=await pack(['--baseline',file,'--site',site]);
  assert.deepEqual(result,packBaseline(input));assert.deepEqual(await readdir(site),['baseline.json']);
  assert.deepEqual(JSON.parse(await readFile(join(site,'baseline.json'),'utf8')),result);
  assert.equal(result.arms.v2.normal.market.p90,input.arms.v2.per_cause.normal.market.p90);
  assert.equal(result.launch_rows,3);assert.equal(result.pre_coverage_rows,2);
  assert.doesNotMatch(JSON.stringify(result),/raw result|results|999|"v1"/);
  for(const marker of ['Bearer','x-cg-pro-api-key','sk-secret']){
    input.truth=marker;await writeFile(file,JSON.stringify(input));
    await assert.rejects(pack(['--baseline',file,'--site',join(dir,'bad')]),/Credential marker/);
    await assert.rejects(readdir(join(dir,'bad')),{code:'ENOENT'});
  }
});
test('method comparison uses shipped v2 normal rows, explains excluded windows and renders one universe hash',async()=>{
  const b=await read('runs/baseline.json'),m=await read('runs/eval.json'),s=await read('runs/seals.json'),html=renderMethod(m,s,b);
  assert.equal(b.arms.v2.normal.n,31);assert.equal(b.arms.v2.normal.priced,30);assert.equal(b.arms.naive.normal.priced,25);
  assert.match(html,/naive \(token hour close\)/);assert.match(html,/v1 and v2 have identical price outcomes/);
  assert.ok(html.includes(b.arms.v2.normal.display.calls));assert.match(html,/no single market price exists/);
  const [human,audit]=html.split('<summary>Full seal record</summary>');
  assert.equal(visible(human).includes(m.universe.sha256),false,'The full hash is hidden from the human view');
  assert.equal(audit.split(m.universe.sha256).length-1,2,'The full record contains the seal hash and memo');
  assert.match(renderBaseline(null),/No baseline comparison saved/);
});
test('run cards have grouped amounts, rounded prices, one mint and a separate category review flag',async()=>{
  const run=await read('runs/ghmx.json');
  const row=run.investigations.find((r:any)=>r.decision.escalate&&r.tier.result_type==='point');
  const html=renderRow(row);
  assert.match(html,/<div class="event-category">[\s\S]*?Tax category needs review[\s\S]*?<\/div>/);
  assert.equal(visible(html).split(row.event.mint.slice(0,7)).length-1,1);
  assert.match(html,/1\.948M tokens/);assert.ok(html.includes(usd(row.tier.price_usd)));
  for(const c of cases)assert.ok(copy.tier[c.tier.tier]);
  for(const group of Object.values(copy))for(const [,tip] of Object.values(group) as string[][])assert.doesNotMatch(tip,/\n/);
});
test('ambiguous ticker refusals render candidate mint buttons that rewrite quote inputs',()=>{
  const mintA='SNDKbwMUp8g6nS56K9P3r8w7xY4z1Q2r3S4t5U6v7W8h', mintB='8t5C4AWDp8g6nS56K9P3r8w7xY4z1Q2r3S4t5U6v7W8h';
  assert.equal(tryMintInput('SNDK at $829', mintA), `${mintA} at $829`);
  assert.equal(tryMintInput('SNDK at $829 on 2026-12-04T17:00:00Z', mintA), `${mintA} at $829 on 2026-12-04T17:00:00Z`);
  assert.equal(tryMintInput('SNDK', mintA), mintA);
  const packed=packCase({id:'try',label:'Your input',kind:'live',planner:'fixed',input:'SNDK at $829'},{
    input:'SNDK at $829',parsed:{ok:true,request:{kind:'quote',ticker:'SNDK',price_usd:829,time:'2026-12-04T17:00:00Z'}},
    rows:[],wallet:null,mint:null,trace:[],messages:[],
    candidates:[{mint:mintB,symbol:'SNDK',reserve_usd:5000},{mint:mintA,symbol:'SNDK',reserve_usd:257000}],
    tier:{tier:'could_not_determine',result_type:'refusal',price_usd:null,confidence:0,cause:'ambiguous_input',context:[],evidence:[],evidence_urls:[],reason:'Could not determine: ambiguous_input.'},
  });
  const html=renderCase(packed);
  assert.match(html,/Multiple tokens match that ticker/);
  assert.ok(html.includes(`data-try-input="${mintA} at $829"`));
  assert.ok(html.indexOf(mintA) < html.indexOf(mintB), 'highest-reserve candidate comes first');
});
