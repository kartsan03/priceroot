import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {main as pack} from '../src/pack.ts';
import {buildOutputs} from '../src/outputs.ts';
import {createApp} from '../src/server.ts';
import {renderDailyPicker, renderRun, runRoute} from '../web/app.js';
import {MEMO_PROGRAM, memoText, verifyDailySeal} from '../web/seal.js';
import {answer, event, tier, temp, wallet} from './helpers.ts';

const digest=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const read=async(file:string)=>JSON.parse(await readFile(file,'utf8'));
async function fixture(t:any, days=['2026-07-02']) {
  const dir=await temp(t), input=join(dir,'input'), site=join(dir,'site'), ledger:any[]=[];
  for(const day of days) {
    const to=new Date(Date.parse(day)+86_400_000).toISOString().slice(0,10), wallets:any={};
    for(const address of [wallet,'3'.repeat(32)]) {
      const rows=address===wallet?[
        {event:{...event,time:`${day}T12:00:00Z`},tier,decision:answer,trace:[]},
        {event:{...event,id:'refusal',time:`${day}T13:00:00Z`},tier:{...tier,tier:'could_not_determine',result_type:'refusal',price_usd:null},decision:{...answer,price_usd:null,escalate:true},trace:[]},
        {event:{...event,id:'range',time:`${day}T14:00:00Z`},tier:{...tier,tier:'candle_range',result_type:'range',price_usd:null,band:[1,3],mid_usd:2},decision:{...answer,price_usd:null,escalate:true},trace:[]},
      ]:[];
      const summary={wallet:address,from:day,to,discovered:address===wallet?1234:0,investigated:rows.length,coingecko_calls:address===wallet?2345:2,extraction_complete:true,warnings:[],remaining:[]};
      const files=buildOutputs({rows,summary} as any), hashes:any={};
      for(const [name,text] of Object.entries(files)) {
        hashes[name]=digest(text);
        if(name==='report.html')continue;
        const file=join(input,day,address,name);await mkdir(resolve(file,'..'),{recursive:true});await writeFile(file,text);
      }
      wallets[address]={files:hashes};
    }
    const file=join(input,day,'pack.json');
    await writeFile(file,JSON.stringify({day,method_commit:'abc1234',planner:'fixed',wallets},null,2)+'\n');
    ledger.push({kind:'run',file,signature:`signature-${day}`,fee_payer:'payer',confirmed_at:`${to}T01:00:00Z`});
  }
  const reseal=async()=>{
    for(const s of ledger){s.sha256=digest(await readFile(s.file));s.memo=memoText(s.kind,s.sha256);}
    await writeFile(join(input,'seals.json'),JSON.stringify(ledger));
  };
  await reseal();
  return {dir,input,site,ledger,reseal,day:days[0],args:['--daily',input,'--site',site]};
}

test('daily packer discovers days newest first, preserves exact packs and source hashes, and packs point/refusal totals',async t=>{
  const f=await fixture(t,['2026-07-01','2026-07-03','2026-07-02']), days=await pack(f.args);
  assert.deepEqual(days.map((d:any)=>d.day),['2026-07-03','2026-07-02','2026-07-01']);
  assert.deepEqual(await read(join(f.site,'daily.json')),days);
  assert.deepEqual((await readdir(f.site)).sort(),['daily','daily.json']);
  for(const d of days) {
    const source=await read(join(f.input,d.day,'pack.json'));
    assert.equal(d.method_commit,source.method_commit);assert.equal(d.planner,source.planner);
    assert.deepEqual(d.totals,{wallets:2,discovered:1234,investigated:3,priced:1,refused:1,coingecko_calls:2347});
    assert.equal(d.display.discovered,'1,234');assert.equal(d.display.coingecko_calls,'2,347');
    assert.deepEqual(await readFile(join(f.site,d.seal.file)),await readFile(join(f.input,d.day,'pack.json')));
    assert.equal(d.seal.sha256,digest(await readFile(join(f.site,d.seal.file))));
    for(const w of d.wallets) {
      const run=await read(join(f.site,w.file)), hashes=source.wallets[w.wallet].files;
      assert.equal(w.file,`daily/${d.day}-${w.wallet}.json`);
      assert.deepEqual(w.source_hashes,[hashes['summary.json'],hashes['investigations.json']]);
      assert.deepEqual(run.source_hashes,w.source_hashes);
      assert.equal(run.wallet,w.wallet);assert.equal(run.planner,'fixed');assert.equal(run.window.from,d.day);
      assert.equal(w.priced,run.counts.priced);assert.equal(w.refused,run.counts.could_not_determine);
      for(const k of ['discovered','investigated','coingecko_calls'])assert.equal(w[k],run.summary[k]);
      assert.equal(run.csv['events.csv'],await readFile(join(f.input,d.day,w.wallet,'events.csv'),'utf8'));
      assert.match(renderRun(run,null,[d.seal]),/Daily run seal/);
    }
  }
});

test('daily packer refuses altered summary and investigation bytes before publishing',async t=>{
  const f=await fixture(t);
  for(const name of ['summary.json','investigations.json']) {
    const file=join(f.input,f.day,wallet,name), original=await readFile(file);
    await writeFile(file,Buffer.concat([original,Buffer.from('\n')]));
    await assert.rejects(pack(f.args),/Daily file digest mismatch/);
    await assert.rejects(readdir(f.site),{code:'ENOENT'});await writeFile(file,original);
  }
});

test('daily packer refuses missing seals, changed pack bytes, and a mismatched ledger file',async t=>{
  const f=await fixture(t), ledgerFile=join(f.input,'seals.json');
  await writeFile(ledgerFile,'[]');await assert.rejects(pack(f.args),/Missing matching daily seal/);
  await f.reseal();await writeFile(f.ledger[0].file,(await readFile(f.ledger[0].file,'utf8'))+'\n');
  await assert.rejects(pack(f.args),/Missing matching daily seal/);
  await f.reseal();const wrong=join(f.dir,'wrong.json');await writeFile(wrong,'{}');f.ledger[0].file=wrong;
  await writeFile(ledgerFile,JSON.stringify(f.ledger));await assert.rejects(pack(f.args),/Sealed file digest mismatch/);
  await assert.rejects(readdir(f.site),{code:'ENOENT'});
});

test('daily packer rejects credential substrings in metadata and source outputs before publishing',async t=>{
  const f=await fixture(t), file=f.ledger[0].file, source=await read(file);
  for(const marker of ['x-cg-pro-api-key','Bearer','bearer','sk-secret','desk-token']) {
    await writeFile(file,JSON.stringify({...source,method_commit:marker}));await f.reseal();
    await assert.rejects(pack(f.args),/Credential marker/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
  }
  await writeFile(file,JSON.stringify(source));await f.reseal();
  for(const name of ['summary.json','investigations.json','events.csv','escalations.json']) {
    const path=join(f.input,f.day,wallet,name), original=await readFile(path);
    await writeFile(path,'desk-token');await assert.rejects(pack(f.args),/Credential marker/);await writeFile(path,original);
  }
});

test('daily packer enforces the 2 MB limit on complete output files before publishing',async t=>{
  const f=await fixture(t), file=f.ledger[0].file, source=await read(file);
  const path=join(f.input,f.day,wallet,'summary.json'), summary=await read(path);
  const text=JSON.stringify({...summary,warnings:['x'.repeat(2_000_001)]});
  await writeFile(path,text);source.wallets[wallet].files['summary.json']=digest(text);
  await writeFile(file,JSON.stringify(source));await f.reseal();
  await assert.rejects(pack(f.args),/exceeds 2 MB/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
});

test('daily packer rejects unsafe filenames, missing hashes, scope mismatch and conflicting modes',async t=>{
  const f=await fixture(t), file=f.ledger[0].file, source=await read(file);
  for(const patch of [
    (s:any)=>{s.wallets[wallet].files['../summary.json']='0'.repeat(64);},
    (s:any)=>{delete s.wallets[wallet].files['summary.json'];},
    (s:any)=>{s.day='2026-07-10';},
  ]) {
    const changed=structuredClone(source);patch(changed);await writeFile(file,JSON.stringify(changed));await f.reseal();
    await assert.rejects(pack(f.args),/Unsafe daily filename|Missing daily run file hashes|Expected daily pack metadata/);
  }
  await assert.rejects(pack([...f.args,'--run','unused']),/Use one/);
  await assert.rejects(pack(['--run','unused','--id','daily','--site',f.site]),/slug/);
});

const leaves=(v:any):string[]=>v&&typeof v==='object'?Object.values(v).flatMap(leaves):[String(v)];
const text=(html:string)=>html.replace(/<[^>]*>/g,' ').replace(/&[^;]+;/g,' ').replace(/\s+/g,' ');
test('daily picker renders packed numbers only, sorts days newest first and supplies keyboard controls and wallet routes',async t=>{
  const f=await fixture(t,['2026-07-01','2026-07-03','2026-07-02']), days=await pack(f.args);
  const html=renderDailyPicker([...days].reverse(),'2026-07-03',{day:'2026-07-03',wallet}), values=leaves(days);
  assert.deepEqual([...html.matchAll(/data-day="([^"]+)"/g)].map(m=>m[1]),['2026-07-03','2026-07-02','2026-07-01']);
  for(const n of text(html).match(/\d[\d,]*(?:\.\d+)?/g)??[])assert.ok(values.some(v=>v.includes(n)),`Unbacked visible number ${n}`);
  assert.match(html,/data-day="2026-07-03" aria-expanded="true" aria-controls="wallets-2026-07-03"/);
  assert.match(html,/id="wallets-2026-07-01" hidden/);assert.match(html,/aria-current="page"/);
  for(const d of days)for(const w of d.wallets)assert.ok(html.includes(`href="#/run/daily/${d.day}/${w.wallet}"`));
  const changed=structuredClone(days);changed[0].display.discovered='98,765';
  assert.match(renderDailyPicker(changed),/98,765/);changed[0].day='<script>bad</script>';
  assert.doesNotMatch(renderDailyPicker(changed),/<script>/);
});

test('run routes parse the default and wallet-day route and reject invalid dates, addresses and extra segments',()=>{
  assert.deepEqual(runRoute('#/run'),{day:null,wallet:null});
  assert.deepEqual(runRoute(`#/run/daily/2026-12-04/${wallet}`),{day:'2026-12-04',wallet});
  for(const hash of ['#/case','#/method',`#/run/daily/2026-02-30/${wallet}`,`#/run/daily/2026-13-01/${wallet}`,'#/run/daily/2026-12-04/bad',`#/run/daily/2026-12-04/${wallet}/extra`])assert.equal(runRoute(hash),null);
});

test('daily Verify checks memo, exact pack bytes, wallet and both source hashes in order with a fake RPC',async t=>{
  const f=await fixture(t), [day]=await pack(f.args), run=await read(join(f.site,day.wallets[0].file));
  const bytes=await readFile(join(f.site,day.seal.file));let txMemo=day.seal.memo, packBytes=bytes, calls:string[]=[];
  const fetcher=async(url:any,options:any)=>{
    if(url==='https://rpc.invalid') {
      calls.push('rpc');const body=JSON.parse(options.body);assert.equal(body.method,'getTransaction');
      assert.deepEqual(body.params,[day.seal.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'}]);
      return Response.json({result:{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:day.seal.fee_payer,signer:true}],instructions:[{programId:MEMO_PROGRAM,parsed:txMemo}]}}}});
    }
    calls.push('pack');assert.ok(String(url).endsWith(`/runs/${day.seal.file}`));assert.equal(options.cache,'no-store');return new Response(packBytes);
  };
  const verify=(r=run)=>verifyDailySeal(day.seal,r,'https://rpc.invalid',fetcher);
  const scoped='Verified: memo and sealed pack match, and the pack lists this run’s file hashes. The rows shown are not rehashed.';
  assert.equal(await verify(),scoped);assert.deepEqual(calls,['rpc','pack']);
  // A price changed in the in-memory display copy is outside what this check hashes, so the message never claims the run files match.
  const tampered=structuredClone(run),priced=tampered.investigations.find((r:any)=>r.tier.price_usd!=null);
  if(priced)priced.tier.price_usd*=10;
  assert.equal(await verify(tampered),scoped);assert.doesNotMatch(scoped,/run files match/);
  calls=[];txMemo='wrong';packBytes=Buffer.concat([bytes,Buffer.from('\n')]);
  assert.equal(await verify(),'Memo mismatch');assert.deepEqual(calls,['rpc']);
  txMemo=day.seal.memo;calls=[];assert.equal(await verify(),'Pack mismatch');assert.deepEqual(calls,['rpc','pack']);
  packBytes=bytes;
  for(const source_hashes of [[],[run.source_hashes[0]],['0'.repeat(64),run.source_hashes[1]],[run.source_hashes[0],'0'.repeat(64)],run.source_hashes.toReversed()]) {
    assert.equal(await verify({...run,source_hashes}),'Run files missing from pack');
  }
  assert.equal(await verify({...run,wallet:'4'.repeat(32)}),'Run files missing from pack');
  assert.equal(await verify({...run,window:{...run.window,from:'2026-07-01'}}),'Run files missing from pack');
  await assert.rejects(verifyDailySeal(day.seal,run,'https://rpc.invalid',async()=>new Response('',{status:503})),/RPC unavailable/);
});

async function request(path:string,method='GET') {
  const server=createApp();let finish:(value:any)=>void;
  const done=new Promise(resolve=>{finish=resolve;});
  const req=Readable.from([]) as any;req.url=path;req.method=method;req.headers={};
  const res:any={status:0,headers:{},headersSent:false,text:Buffer.alloc(0),
    writeHead(status:number,headers={}){this.status=status;this.headers=headers;this.headersSent=true;return this;},
    end(value?:any){if(value)this.text=Buffer.from(value);finish(this);return this;}};
  server.emit('request',req,res);return done as Promise<any>;
}
test('shipped daily data matches the real inputs and the static server serves every nested daily output',async()=>{
  const days=await read('web/runs/daily.json');assert.ok(days.length);
  const dirs=(await readdir('eval/sched',{withFileTypes:true})).filter(d=>d.isDirectory()&&/^\d{4}-\d{2}-\d{2}$/.test(d.name)).map(d=>d.name).sort().reverse();
  assert.deepEqual(days.map((d:any)=>d.day),dirs);
  for(const d of days) {
    const source=await read(`eval/sched/${d.day}/pack.json`);
    assert.deepEqual(d.wallets.map((w:any)=>w.wallet).sort(),Object.keys(source.wallets).sort());
    for(const file of [d.seal.file,...d.wallets.map((w:any)=>w.file)]) {
      const response=await request(`/runs/${file}`);assert.equal(response.status,200);assert.match(response.headers['content-type'],/^application\/json/);
      assert.deepEqual(response.text,await readFile(join('web/runs',file)));
      assert.ok(response.text.length<=2_000_000);
      assert.equal((await request(`/runs/${file}`,'HEAD')).text.length,0);
    }
    assert.deepEqual(await readFile(join('web/runs',d.seal.file)),await readFile(`eval/sched/${d.day}/pack.json`));
    for(const w of d.wallets) {
      const run=await read(join('web/runs',w.file));
      for(const [i,name] of ['summary.json','investigations.json'].entries())assert.equal(run.source_hashes[i],digest(await readFile(`eval/sched/${d.day}/${w.wallet}/${name}`)));
      assert.match(renderRun(run,null,[d.seal]),/data-verify=/);
    }
  }
});
test('the landing teaser times come from the recorded runs, and its link names the watchlist run it opens',async()=>{
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  const [daily,fresh]=await Promise.all(['daily.json','fresh.json'].map(file=>read(new URL(`../web/runs/${file}`,import.meta.url).pathname)));
  const ledger=(await readFile(new URL('../eval/runs/ledger.jsonl',import.meta.url),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const newest=daily[0],latest=fresh[0],hhmm=(iso:string)=>iso.slice(11,16);
  const started=ledger.find(entry=>entry.artifact_sha256===newest.seal.sha256).started_utc;
  const universe=latest.seals.find((seal:any)=>seal.kind==='universe');
  assert.equal(universe.signature,latest.universe_seal);
  const row=(name:string,count:string,time:string)=>new RegExp(`<strong>${name}</strong><small>${count} wallets, sealed</small></span><time>${time} UTC</time>`);
  assert.match(html,row('Watchlist',`${newest.wallets.length}/${newest.wallets.length}`,hhmm(started)));
  // The fresh row shows the run its counts come from: its wallet list was sealed when that run started.
  assert.match(html,row('Fresh wallets',`${latest.wallets_complete}/${latest.wallets_picked}`,hhmm(universe.confirmed_at)));
  assert.match(html,new RegExp(`<strong>Run seal</strong><small>pack\\.json on mainnet</small></span><time>${hhmm(newest.seal.confirmed_at)} UTC</time>`));
  const link=html.match(/<a class="arrow-link" href="app\.html#\/run\/daily\/([0-9-]+)\/([1-9A-HJ-NP-Za-km-z]+)">([^<]+)</);
  assert.ok(link);assert.equal(link[1],newest.day);assert.ok(newest.wallets.some((w:any)=>w.wallet===link[2]));
  assert.equal(link[3].trim(),'see the latest watchlist run');assert.doesNotMatch(html,/see the latest run\b/);
});
