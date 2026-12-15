import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, mkdtemp, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {main as pack} from '../src/pack.ts';
import {renderFresh, renderLaterSeals} from '../web/app.js';
import {laterSeals, MEMO_PROGRAM, memoText, verifySavedSeal} from '../web/seal.js';
import {LIVE_SEALS, RPC_URL} from '../web/config.js';

const read=async(file:string)=>JSON.parse(await readFile(file,'utf8'));
async function fixture(t:any) {
  await mkdir('/tmp/sol9_tmp',{recursive:true});
  const dir=await mkdtemp('/tmp/sol9_tmp/fresh-');t.after(()=>rm(dir,{recursive:true,force:true}));
  const ledger=await readFile('eval/fresh/ledger.jsonl','utf8'),seals=await read('eval/fresh/seals.json');
  await writeFile(join(dir,'ledger.jsonl'),ledger);await writeFile(join(dir,'seals.json'),JSON.stringify(seals));
  return {dir,ledger:ledger.trim().split('\n').map(line=>JSON.parse(line)),seals,site:join(dir,'site'),args:['--fresh',dir,'--site',join(dir,'site')]};
}
const leaves=(v:any):string[]=>v&&typeof v==='object'?Object.values(v).flatMap(leaves):[String(v)];
const visible=(html:string)=>html.replace(/<[^>]*>/g,' ').replace(/&[^;]+;/g,' ').replace(/\s+/g,' ');
test('fresh packer derives only ledger rows, preserves both rules per day, matches seals and writes fresh.json',async t=>{
  const f=await fixture(t),result=await pack(f.args);
  assert.deepEqual(await readdir(f.site),['fresh.json']);assert.deepEqual(await read(join(f.site,'fresh.json')),result);
  for(const row of f.ledger) {
    const packed=result.find((d:any)=>d.day===row.day&&d.rule===row.rule);
    const {seals,display,...values}=packed;assert.deepEqual(values,row);
    assert.deepEqual(seals.map((s:any)=>s.signature),[row.universe_seal,row.run_seal]);
    assert.equal(display.investigated,row.investigated.toLocaleString('en-US'));
  }
  assert.equal(result.length,f.ledger.length);assert.equal(result[0].rule,'fresh-r4');
  assert.equal(result[0].day,'2026-12-13');assert.equal(result[0].wallets_complete,48);
  assert.equal(result[0].paired_n,408);assert.equal(result[0].display.paired_n,'408');
  const dec10=result.find((d:any)=>d.day==='2026-12-10');
  assert.equal(dec10.paired_n,0);
  assert.equal(dec10.display.paired_n,'443');
  assert.match(renderFresh(result), /443 rows · replayed baseline/);
  assert.deepEqual(result,await read('web/runs/fresh.json'));
  const html=renderFresh(result),values=leaves(result);
  assert.match(html,/Fresh wallets, picked by the job/);
  // Day labels are the packed day and rule, written out ("Dec 8, 2026 (Run 3)"); every other number must come from the pack.
  assert.ok(visible(html).includes('Dec 8, 2026 (Run 3)'));assert.ok(visible(html).includes('Dec 5, 2026 (Run 1)'));
  for(const n of visible(html).replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}(?: \(Run \d+\))?/g,'').match(/\d[\d,]*(?:\.\d+)?/g)??[])assert.ok(values.some(v=>v.includes(n)),`Unbacked fresh number ${n}`);
  for(const row of f.ledger)for(const kind of ['universe','run'])assert.ok(html.includes(`https://solscan.io/tx/${row[`${kind}_seal`]}`));
  const changed=structuredClone(result);changed[0].display.investigated='98,765';assert.match(renderFresh(changed),/98,765/);
  changed[0].rule='<script>bad</script>';assert.doesNotMatch(renderFresh(changed),/<script>/);
  assert.match(renderFresh([]),/No fresh-wallet days packed/);
});
test('fresh packer refuses missing or mismatched seals and credentials before publication and reserves its output slug',async t=>{
  const f=await fixture(t);
  await writeFile(join(f.dir,'seals.json'),'[]');await assert.rejects(pack(f.args),/Missing matching fresh seal/);
  await assert.rejects(readdir(f.site),{code:'ENOENT'});
  f.seals[0].sha256='0'.repeat(64);await writeFile(join(f.dir,'seals.json'),JSON.stringify(f.seals));
  await assert.rejects(pack(f.args),/Missing matching fresh seal/);
  await writeFile(join(f.dir,'ledger.jsonl'),'{"rule":"Bearer secret"}');await assert.rejects(pack(f.args),/Credential marker/);
  await assert.rejects(pack([...f.args,'--daily','unused']),/Use one/);
  await assert.rejects(pack(['--run','unused','--id','fresh','--site',f.site]),/slug/);
});

const known={fee_payer:'payer',signature:'packed',slot:100,kind:'run',sha256:'a'.repeat(64)};
const transaction=(memo:string,payer=known.fee_payer)=>({blockTime:1796549400,meta:{err:null},transaction:{message:{accountKeys:[{pubkey:payer,signer:true}],instructions:[{programId:MEMO_PROGRAM,parsed:memo}]}}});
test('later seals uses the configured RPC, reads at most eight new transactions, skips other memos and unreadable transactions, and de-duplicates every packed ledger',async()=>{
  assert.equal(LIVE_SEALS,true);assert.equal(RPC_URL,'/api/seal-rpc');
  const ledgers=[known,{...known,signature:'daily'},{...known,signature:'fresh'},{...known,signature:'batch'}],calls:any[]=[];
  const recent=[...ledgers.map(s=>({...s,slot:101})),{signature:'old',slot:99},{signature:'failed',slot:101,err:{failure:true}},
    {signature:'other-memo',slot:160,memo:'[5] hello'},...Array.from({length:25},(_,i)=>({signature:`new-${i}`,slot:150-i})),{signature:'new-0',slot:150}];
  const fetcher=async(url:any,options:any)=>{
    assert.equal(url,RPC_URL);assert.ok(options.signal instanceof AbortSignal);
    const body=JSON.parse(options.body);calls.push(body);
    if(body.method==='getSignaturesForAddress') {assert.deepEqual(body.params,['payer',{limit:100,commitment:'confirmed'}]);return Response.json({result:recent});}
    assert.equal(body.method,'getTransaction');assert.deepEqual(body.params[1],{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'});
    if(body.params[0]==='new-3')return new Response('rate limited',{status:429});
    return Response.json({result:transaction(memoText(body.params[0]==='new-0'?'universe':'run','b'.repeat(64)))});
  };
  const result=await laterSeals(ledgers,RPC_URL,true,fetcher,async()=>{});
  assert.equal(calls.length,9);assert.equal(result.seals.length,7);assert.equal(result.note,'');
  assert.ok(!calls.some(c=>c.params[0]==='other-memo'));assert.ok(!result.seals.some(s=>s.signature==='new-3'));
  assert.equal(result.seals[0].kind,'universe');assert.equal(result.seals[0].time,new Date(1796549400*1000).toISOString());
  assert.deepEqual(calls.slice(1).map(c=>c.params[0]),Array.from({length:8},(_,i)=>`new-${i}`));
  const html=renderLaterSeals(result);assert.match(html,/Sealed after this page was built/);assert.match(html,/bbbbbbbbbbbb/);
  for(const s of result.seals)assert.ok(html.includes(`https://solscan.io/tx/${s.signature}`));
  assert.equal(renderLaterSeals({seals:[],note:''}),'');
});
test('later seals accepts authentic memo logs and rejects wrong payers, failed transactions, unrelated memos and spoofed logs',async()=>{
  const txs=[transaction(memoText('run','c'.repeat(64)),'attacker'),transaction('other:memo'),transaction(memoText('run','d'.repeat(64))),transaction('ignored'),transaction('ignored')];
  txs[2].meta.err={} as any;
  const memo=memoText('universe','e'.repeat(64));
  for(const i of [3,4]) {
    txs[i].transaction.message.instructions=[];
    (txs[i].meta as any).logMessages=[`Program ${i===3?MEMO_PROGRAM:'attacker'} invoke [1]`,`Program log: Memo (len ${memo.length}): ${JSON.stringify(memo)}`,`Program ${MEMO_PROGRAM} success`];
  }
  const result=await laterSeals([known],RPC_URL,true,async(_url:any,options:any)=>{
    const {method,params}=JSON.parse(options.body);
    return Response.json({result:method==='getSignaturesForAddress'?txs.map((_,i)=>({signature:String(i),slot:101})):txs[Number(params[0])]});
  });
  assert.deepEqual(result.seals.map((s:any)=>s.signature),['3']);
});
test('later seals filters, parses, renders and verifies recovery memos',async()=>{
  const body = '{"recovered":true}', bytes = new TextEncoder().encode(body);
  const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const memo = `unpriced:v1:recovery:${sha256}`, tx = transaction(memo), calls: string[] = [];
  const later = await laterSeals([known], RPC_URL, true, async (_url, options) => {
    const { method, params } = JSON.parse(options.body);
    if (method === 'getSignaturesForAddress') return Response.json({ result: [
      { signature: 'unrelated', slot: 102, memo: 'other:memo' },
      { signature: 'resumed', slot: 101, memo: '[85] ' + memo },
    ] });
    calls.push(params[0]);
    return Response.json({ result: tx });
  });
  assert.deepEqual(calls, ['resumed']);
  const [recovery] = later.seals;
  assert.equal(recovery.kind, 'recovery');
  assert.equal(recovery.sha256, sha256);
  assert.match(renderLaterSeals(later), /<strong>recovery<\/strong>/);
  const seal = { ...recovery, memo, file: 'recovery.json' };
  const fetcher = async (_url, options) => options.method === 'POST' ? Response.json({ result: tx }) : new Response(body);
  assert.equal(await verifySavedSeal(seal, RPC_URL, fetcher), true);
  tx.transaction.message.instructions[0].parsed = memoText('run', sha256);
  assert.equal(await verifySavedSeal(seal, RPC_URL, fetcher), false);
});
test('later seal failure or timeout renders one quiet note; switch off makes no request',async()=>{
  for(const fetcher of [async()=>new Response('',{status:503}),async()=>Response.json({error:{message:'unavailable'}}),async()=>{throw new Error('dropped');},async()=>{throw new DOMException('Timed out','TimeoutError');}]) {
    const result=await laterSeals([known],RPC_URL,true,fetcher);
    assert.deepEqual(result,{seals:[],note:'Later seals unavailable.'});
    assert.equal(renderLaterSeals(result),'<p class="seal-note">Later seals unavailable.</p>');
  }
  let calls=0;
  assert.deepEqual(await laterSeals([known],RPC_URL,false,async()=>{calls++;throw new Error('Must not fetch');}),{seals:[],note:''});
  assert.equal(calls,0);
});
