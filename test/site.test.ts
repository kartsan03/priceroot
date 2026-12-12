import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {main as pack} from '../src/pack.ts';
import {packRun, packMethod, assertPublic, usd, amount, escape as escapeHtml} from '../web/data.js';
import {displayAmount} from '../web/presentation.js';
import {renderRow, renderRun, renderMethod, renderDrawer} from '../web/app.js';
import {verifySeal as cliVerify} from '../src/seal.ts';
import {MEMO_PROGRAM, memoText, verifySeal, verifySavedSeal} from '../web/seal.js';
import {createApp} from '../src/server.ts';
import {temp} from './helpers.ts';

const read=async (name:string)=>JSON.parse(await readFile(new URL(`../web/runs/${name}`,import.meta.url),'utf8'));
const saved=await read('ghmx.json'), method=await read('eval.json'), seals=await read('seals.json'), batch=await read('batch.json');
async function source(t:any) {
  const dir=await temp(t), run=join(dir,'run'), site=join(dir,'site');await mkdir(join(run,'koinly'),{recursive:true});
  await writeFile(join(run,'summary.json'),JSON.stringify(saved.summary));
  await writeFile(join(run,'investigations.json'),JSON.stringify(saved.investigations));
  for(const [name,text] of Object.entries(saved.csv))await writeFile(join(run,name),String(text));
  return {dir,run,site,args:['--run',run,'--id','example','--label','Example','--site',site]};
}

test('packer publishes all run evidence, CSVs, exchanges, counts and exact totals; index upsert is idempotent',async t=>{
  const f=await source(t);const result=await pack(f.args);
  assert.deepEqual(result.counts,saved.counts);assert.deepEqual(result.totals,saved.totals);
  assert.deepEqual(result.csv,saved.csv);assert.equal(result.planner,'llm');assert.equal(result.model_name,null);
  assert.deepEqual(result.window,saved.window);assert.equal(result.wallet,saved.wallet);
  assert.ok(result.investigations.every((r:any)=>r.evidence.every((e:any)=>Object.hasOwn(e,'fetched_at'))));
  assert.deepEqual(result.investigations[0].model.exchanges,saved.investigations[0].model.exchanges);
  await pack([...f.args,'--model-name','explicit-model']);
  assert.equal(JSON.parse(await readFile(join(f.site,'example.json'),'utf8')).model_name,'explicit-model');
  const index=JSON.parse(await readFile(join(f.site,'index.json'),'utf8'));assert.equal(index.length,1);
  assert.equal(index[0].counts.priced,saved.counts.priced);
});
test('packer optional external model file attaches exchanges without inventing model identity',async t=>{
  const f=await source(t), rows=structuredClone(saved.investigations), models:any={};
  for(const r of rows){models[r.model.event_id]=r.model.exchanges;r.model.exchanges=[];}
  await writeFile(join(f.run,'investigations.json'),JSON.stringify(rows));
  const file=join(f.dir,'models.json');await writeFile(file,JSON.stringify(models));
  const result=await pack([...f.args,'--model',file]);
  assert.deepEqual(result.investigations.map((r:any)=>r.model.exchanges),saved.investigations.map((r:any)=>r.model.exchanges));
});
test('packer rejects credential markers in rows, CSVs and model records before publishing',async t=>{
  const f=await source(t);
  for(const marker of ['x-cg-pro-api-key','Bearer','bearer']) {
    assert.throws(()=>assertPublic({nested:marker}),/Credential marker/);
    await writeFile(join(f.run,'events.csv'),marker);
    await assert.rejects(pack(f.args),/Credential marker/);
  }
  await assert.rejects(readdir(f.site),{code:'ENOENT'});
  await writeFile(join(f.run,'events.csv'),saved.csv['events.csv']);
  await writeFile(join(f.dir,'model.json'),'"Bearer secret"');
  await assert.rejects(pack([...f.args,'--model',join(f.dir,'model.json')]),/Credential marker/);
  await writeFile(join(f.run,'investigations.json'),'[{"memo":"x-cg-pro-api-key"}]');
  await assert.rejects(pack(f.args),/Credential marker/);
});
test('packer rejects unsafe/reserved ids and updates separate run entries',async t=>{
  const f=await source(t);
  for(const id of ['../oops','index','seals','universe_v1','Bad slug'])await assert.rejects(pack(['--run',f.run,'--id',id,'--site',f.site]),/slug/);
  await pack(f.args);await pack(['--run',f.run,'--id','other','--site',f.site]);
  assert.equal(JSON.parse(await readFile(join(f.site,'index.json'),'utf8')).length,2);
});
test('eval and batch summaries pack the same held-out truths, scope and cause counts',async t=>{
  const f=await source(t), file=join(f.dir,'eval.json');await writeFile(file,JSON.stringify(method.source));
  const result=await pack(['--eval',file,'--id','eval','--site',f.site]);
  assert.deepEqual(result,method);
  const bytes=await readFile(new URL('../eval/predeclared/universe_v1.json',import.meta.url));
  assert.deepEqual(await readFile(join(f.site,'universe_v1.json')),bytes);
  const universe=JSON.parse(bytes.toString());
  const batch={heldout:{overall:method.source.overall,per_cause:method.source.per_cause},window:method.window,wallets:method.source.wallets,mode:'fixtures'};
  const packed=packMethod(batch,universe,method.universe.sha256);
  assert.deepEqual(packed.overall,method.overall);assert.deepEqual(packed.per_cause,method.per_cause);assert.equal(packed.wallet_count,method.wallet_count);
});
test('seal packer copies exact predeclared bytes and fails on a digest mismatch',async t=>{
  const dir=await temp(t),file=join(dir,'seals.json'),site=join(dir,'site');
  const ledger=seals.map(({source_file,file,...s}:any)=>({...s,file:source_file}));
  await writeFile(file,JSON.stringify(ledger));
  const result=await pack(['--seals',file,'--site',site]);assert.deepEqual(result,seals);
  const bytes=await readFile(join(site,'universe_v1.json'));
  assert.deepEqual(bytes,await readFile(new URL('../eval/predeclared/universe_v1.json',import.meta.url)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),seals[0].sha256);
  ledger[0].sha256='0'.repeat(64);await writeFile(file,JSON.stringify(ledger));
  await assert.rejects(pack(['--seals',file,'--site',site]),/digest mismatch/);
});
test('CLI and browser seal verifier share one function with adversarial parsed/log parity',()=>{
  assert.equal(cliVerify,verifySeal);
  const seal=seals[0], memo=memoText(seal.kind,seal.sha256);
  const base={meta:{err:null,logMessages:[] as string[]},transaction:{message:{accountKeys:[{pubkey:seal.fee_payer,signer:true}],instructions:[{programId:MEMO_PROGRAM,parsed:memo}]}}};
  const cases:[any,any,boolean][]=[[base,seal,true],[{result:base},seal,true],[base,{...seal,kind:'run'},false],[base,{...seal,fee_payer:'wrong'},false]];
  const failed=structuredClone(base);failed.meta.err={} as any;cases.push([failed,seal,false]);
  const unsigned=structuredClone(base);unsigned.transaction.message.accountKeys[0].signer=false;cases.push([unsigned,seal,false]);
  const logged=structuredClone(base);logged.transaction.message.instructions=[];
  logged.meta.logMessages=[`Program ${MEMO_PROGRAM} invoke [1]`,`Program log: Memo (len ${new TextEncoder().encode(memo).length}): ${JSON.stringify(memo)}`,`Program ${MEMO_PROGRAM} success`];cases.push([logged,seal,true]);
  const spoof=structuredClone(logged);spoof.meta.logMessages[0]='Program attacker invoke [1]';cases.push([spoof,seal,false]);
  const parsedWrong=structuredClone(logged);parsedWrong.transaction.message.instructions=[{programId:MEMO_PROGRAM,parsed:'wrong'}];cases.push([parsedWrong,seal,false]);
  for(const [tx,record,expected] of cases){assert.equal(cliVerify(tx,record),expected);assert.equal(verifySeal(tx,record),expected);}
});
test('browser Verify hashes exact fetched bytes, checks RPC version, memo kind, payer and transaction',async()=>{
  const seal=seals[0],bytes=await readFile(new URL('../web/runs/universe_v1.json',import.meta.url));let calls=0;
  const tx={meta:{err:null},transaction:{message:{accountKeys:[{pubkey:seal.fee_payer,signer:true}],instructions:[{programId:MEMO_PROGRAM,parsed:seal.memo}]}}};
  const fetcher=async(url:any,options:any)=>{
    calls++;
    if(calls%2===1){assert.match(String(url),/runs\/universe_v1.json$/);assert.equal(options.cache,'no-store');return new Response(bytes);}
    assert.equal(url,'https://rpc.invalid');const body=JSON.parse(options.body);assert.equal(body.method,'getTransaction');
    assert.deepEqual(body.params,[seal.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'}]);
    return Response.json({result:tx});
  };
  assert.equal(await verifySavedSeal(seal,'https://rpc.invalid',fetcher),true);
  tx.transaction.message.accountKeys[0].signer=false;
  assert.equal(await verifySavedSeal(seal,'https://rpc.invalid',fetcher),false);
  let badCalls=0;assert.equal(await verifySavedSeal(seal,'https://rpc.invalid',async()=>{badCalls++;return new Response(Buffer.concat([bytes,Buffer.from('\n')]));}),false);assert.equal(badCalls,1);
  await assert.rejects(verifySavedSeal(seal,'https://rpc.invalid',async()=>new Response('',{status:503})),/unavailable/);
});
test('sample row cards format only recorded numbers and retain exact prices and values for copying',()=>{
  for(const row of saved.investigations){
    const html=renderRow(row),price=row.decision.price_usd,value=row.value_usd??row.indicative_usd;
    assert.ok(html.includes(`title="${row.event.amount}">${displayAmount(row.event.amount)} tokens`));
    if(price!=null){
      assert.equal(row.value_usd,Number(row.event.amount)*price);
      assert.ok(html.includes(`title="${price}">${usd(price)}</span>`));
      assert.ok(html.includes(`data-copy="${price}"`));
    }
    if(value!=null){
      assert.ok(html.includes(`title="${value}">${usd(value)}</span>`));
      assert.ok(html.includes(`data-copy="${value}"`));
    }
  }
});
test('pure renderers cover time ordering, filters, refused/range/indicative states and escape untrusted text',()=>{
  const html=renderRun(saved,method,seals);assert.match(html,/Data|rows priced/);assert.match(html,/Koinly CSV/);
  assert.equal((html.match(/class="event-card" data-row=/g)??[]).length,saved.investigations.length);
  const refused=renderRun(saved,method,[], 'could_not_determine');assert.equal((refused.match(/class="event-card" data-row=/g)??[]).length,saved.counts.could_not_determine);
  const rows=structuredClone(saved.investigations);rows[0].event.symbol='<img src=x onerror=alert(1)>';rows[0].tier.result_type='range';rows[0].tier.tier='candle_range';rows[0].tier.band=[1.25,2.5];rows[0].decision.price_usd=null;rows[0].indicative_usd=9.75;
  const range=packRun({id:'range',label:'Range',summary:saved.summary,investigations:rows});
  const row=renderRow(range.investigations[0]);assert.match(row,/\$1\.25 – \$2\.50/);assert.match(row,/Indicative value[\s\S]*\$9\.75/);assert.ok(!row.includes('<img'));
  const drawer=renderDrawer(saved.investigations.find((r:any)=>r.model.memo_replaced));
  for(const label of ['Category evidence','Tool trace','Reason','Added checks','Memo guard','Replaced','Model exchanges'])assert.ok(drawer.includes(label));
  const m=renderMethod(method,seals);assert.ok(m.includes(method.overall.display.market_p50));assert.ok(m.includes(method.universe.sha256));assert.match(m,/Own fill p90/);
});
test('human USD and token amounts use fixed decimals or significant digits without exponent notation',()=>{
  assert.equal(usd(0.000053940332202936724),'$0.0000539');
  assert.equal(usd(0.005987376874525977),'$0.00599');
  assert.equal(usd(100.152858666398),'$100.15');
  assert.equal(usd(1234.5),'$1,234.50');
  assert.equal(usd(1e-10),'$0.0000000001');
  assert.equal(usd(null),'—');
  assert.equal(displayAmount(1948045.513358),'1.948M');
  assert.equal(displayAmount(36989754.181),'36.99M');
  assert.equal(amount('111.0'),'111');
  assert.equal(amount(1948045.513358),'1,948,045.51'); assert.equal(amount(36989754.181),'36,989,754.18'); // whole units never rounded away
  assert.equal(amount('0.000052345678'),'0.0000523457');
});
test('RNLD exposes a structured verdict and keeps every endpoint and trace step in a closed audit log',()=>{
  const row=saved.investigations.find(r=>r.event.symbol==='RNLD');
  const html=renderDrawer(row);
  assert.equal((html.match(/<details class="audit-log">/g)??[]).length,1);
  const [human,audit]=html.split('<details class="audit-log">');
  assert.match(human,/median of 5 trades within 914 s of the transfer, with this transaction excluded/);
  for(const badge of ['Wallet transfers','Token info','Pool list · 1 page','Pool trades · 3','Solscan tx'])assert.ok(human.includes(badge));
  const shown=human.replace(/<[^>]*>/g,' ');
  assert.doesNotMatch(shown,/\/api\/v3\/|[1-9A-HJ-NP-Za-km-z]{21,}/);
  for(const n of shown.match(/\d[\d,]*(?:\.\d+)?/g)??[]){
    assert.ok(n.replace(/[,.]/g,'').replace(/^0+/,'').length<=6,`Too many significant digits in ${n}`);
  }
  assert.doesNotMatch(human,/<pre\b|href=[^\s>]*\/api\/v3\//);
  assert.match(audit,new RegExp(`^<summary>Developer audit log · ${row.coingecko_calls} API calls · ${row.steps.length} steps · raw JSON`));
  assert.doesNotMatch(audit,/<details\b[^>]*\sopen\b/);
  for(const item of row.evidence){assert.ok(audit.includes(escapeHtml(item.url)));assert.ok(audit.includes(item.fetched_at));}
  for(const step of row.steps)assert.ok(audit.includes(`<pre>${escapeHtml(JSON.stringify(step,null,2))}</pre>`));
  assert.ok(audit.includes(escapeHtml(row.tier.reason)));
  assert.ok(audit.includes(escapeHtml(row.memo)));
});
async function request(path:string,method='GET',body?:unknown) {
  const server=createApp();let finish:(value:any)=>void;
  const done=new Promise(resolve=>{finish=resolve;});
  const req=Readable.from(body==null?[]:[JSON.stringify(body)]) as any;req.url=path;req.method=method;req.headers={};
  const res:any={status:0,headers:{} as any,headersSent:false,destroyed:false,text:Buffer.alloc(0),
    setHeader(k:string,v:string){this.headers[k]=v;},
    writeHead(status:number,headers={}){this.status=status;Object.assign(this.headers,headers);this.headersSent=true;return this;},
    write(value:any){this.text=Buffer.concat([this.text,Buffer.from(value)]);return true;},
    end(value?:any){if(value)this.write(value);finish(this);return this;}};
  server.emit('request',req,res);return done as Promise<any>;
}
test('local server serves every page asset with correct MIME types and confines static paths',async()=>{
  for(const [path,type] of [['/','text/html'],['/index.html','text/html'],['/app.js','text/javascript'],['/data.js','text/javascript'],['/case.js','text/javascript'],['/copy.js','text/javascript'],['/seal.js','text/javascript'],['/config.js','text/javascript'],['/style.css','text/css'],['/cases/index.json','application/json'],['/cases/sndk_mixed.json','application/json'],['/cases/sndk_csv_row.json','application/json'],['/runs/fresh.json','application/json'],['/runs/baseline.json','application/json'],['/runs/index.json','application/json'],['/runs/ghmx.json','application/json'],['/fonts/SpaceGrotesk-Variable.woff2','font/woff2'],['/fonts/OFL-SpaceMono.txt','text/plain']]){
    const r=await request(path);assert.equal(r.status,200,path);assert.ok(r.headers['content-type'].startsWith(type),path);assert.ok(r.text.length);assert.equal(r.headers['x-content-type-options'],'nosniff');
  }
  for(const file of ['batch.json',...new Set(batch.universes.flatMap((u:any)=>u.seals.map((s:any)=>s.file)))]) {
    const r=await request(`/runs/${file}`);assert.equal(r.status,200);assert.match(r.headers['content-type'],/^application\/json/);
    assert.deepEqual(r.text,await readFile(new URL(`../web/runs/${file}`,import.meta.url)));
  }
  assert.equal((await request('/app.js?v=sample')).status,200);
  const head=await request('/runs/index.json','HEAD');assert.equal(head.status,200);assert.equal(head.text.length,0);
  for(const path of ['/absent','/.git/config','/%2e%2e%2fpackage.json','/src/seal.ts'])assert.equal((await request(path)).status,404,path);
  assert.equal((await request('/%xx')).status,400);assert.equal((await request('/','POST')).status,405);
});
test('local server serves both studio pages, the browser verifier, and the bundled fonts',async()=>{
  assert.match((await request('/')).text.toString(),/id="headline-number"/);
  assert.match((await request('/app.html')).text.toString(),/src="app.js"/);
  const assets = [
    ['/app.html','text/html'], ['/shell.css','text/css'], ['/tokens.css','text/css'], ['/shell.js','text/javascript'], ['/receipt.js','text/javascript'],
    ['/fonts/AtkinsonHyperlegibleNext-Variable.ttf','application/octet-stream'], ['/fonts/GeistMono-Variable.woff2','font/woff2'],
    ['/fonts/OFL-AtkinsonHyperlegibleNext.txt','text/plain'], ['/runs/mcp_check_quote_sndk.json','application/json'],
  ];
  for(const [path,type] of assets) {
    const r=await request(path);assert.equal(r.status,200,path);assert.ok(r.headers['content-type'].startsWith(type),path);
    assert.ok(r.text.length);assert.equal(r.headers['x-content-type-options'],'nosniff');
  }
  for (const width of [1280,1920,3840]) assert.equal((await request(`/art/hero-bierstadt-${width}.jpg`)).status,404);
});
test('local server routes both APIs, including the complete offline NDJSON run',async()=>{
  assert.equal((await request('/api/run')).status,405);assert.equal((await request('/api/mcp')).status,405);
  const m=await request('/api/mcp','POST',{jsonrpc:'2.0',id:1,method:'initialize',params:{}});assert.equal(m.status,200);assert.equal(JSON.parse(m.text.toString()).id,1);
  const run=await request('/api/run','POST',{demo:true});assert.equal(run.status,200);assert.match(run.headers['content-type'],/ndjson/);
  const last=JSON.parse(run.text.toString().trim().split('\n').at(-1));assert.equal(last.type,'complete');
  const live=packRun({id:'live',label:'Live',summary:last.summary,investigations:JSON.parse(last.files['investigations.json']),csv:Object.fromEntries(Object.entries(last.files).filter(([n])=>n.endsWith('.csv')))});
  assert.equal(live.planner,'fixed');assert.equal(live.model_name,null);assert.ok(renderRun(live,method).includes('rows priced'));
});
