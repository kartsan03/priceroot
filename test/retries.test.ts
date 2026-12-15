import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {HttpClient, HttpError, CallCapError} from '../src/http.ts';
import {main as batch} from '../src/batch.ts';
import {env, json, wallet} from './helpers.ts';

async function temporary(t:any) {
  await mkdir('/tmp/sol9_tmp',{recursive:true});const dir=await mkdtemp('/tmp/sol9_tmp/retries-');
  t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
test('HTTP retry counters count actual retried CG and RPC requests, excluding first attempts, caches and other clients',async t=>{
  env(t,'COINGECKO_API_KEY');const primary=env(t,'SOLANA_RPC_URL','https://rpc.invalid');
  const cacheDir=await temporary(t);let now=0,calls=0;
  const endpoints: string[]=[];
  const http=new HttpClient({cacheDir,now:()=>now,sleep:async ms=>{now+=ms;},fetch:async(url,init)=>{
    if(init?.method==='POST')endpoints.push(String(url));
    calls++;if(calls===1)return json({},429);if(calls===2)return json({},503);if(calls===3)throw new Error('dropped');
    if(calls===5)return json({},500);return json({result:{ok:true}});
  }});
  assert.equal(http.retries,0);await http.cg('/retry');assert.equal(http.retries,3);assert.equal(http.calls,4);
  assert.deepEqual(await http.rpc('signature'),{result:{ok:true}});assert.equal(http.retries,4);assert.equal(calls,6);assert.equal(http.calls,4);
  assert.deepEqual(endpoints,[primary,'https://api.mainnet-beta.solana.com']);
  await http.cg('/retry');await http.rpc('signature');assert.equal(http.retries,4);assert.equal(calls,6);
  const warm=new HttpClient({cacheDir,now:()=>now,fetch:async()=>{throw new Error('Must hit cache');}});
  await warm.cg('/retry');assert.equal(warm.retries,0);assert.equal(warm.calls,0);assert.equal(http.retries,4);
});
test('HTTP exhausted retries, non-retryable errors and call caps retain existing behavior and count only attempts made',async t=>{
  env(t,'COINGECKO_API_KEY');const dir=await temporary(t);
  for(const status of [429,503,0]) {
    const http=new HttpClient({cacheDir:join(dir,String(status)),sleep:async()=>{},fetch:async()=>{if(!status)throw new Error('dropped');return json({},status);}});
    await assert.rejects(http.cg('/fail'),status?HttpError:/Upstream connection failed/);assert.equal(http.calls,4);assert.equal(http.retries,3);
  }
  const missing=new HttpClient({cacheDir:dir,sleep:async()=>{},fetch:async()=>json({},404)});
  await assert.rejects(missing.cg('/missing'),HttpError);assert.equal(missing.retries,0);assert.equal(missing.calls,1);
  const capped=new HttpClient({cacheDir:dir,callCap:1,sleep:async()=>{},fetch:async()=>json({},429)});
  await assert.rejects(capped.cg('/cap'),CallCapError);assert.equal(capped.retries,0);assert.equal(capped.calls,1);
});
test('batch saves per-wallet HTTP retries, sums them, preserves saved wallet bytes on resume and retains counts on errors',async t=>{
  env(t,'COINGECKO_API_KEY');const dir=await temporary(t),file=join(dir,'universe.json'),out=join(dir,'out');
  const universe=JSON.parse(await readFile('eval/predeclared/universe_v1.json','utf8'));
  Object.assign(universe,{wallets:[wallet,'3'.repeat(32)].map(wallet=>({wallet})),window:{from:'2026-06-01',to:'2026-06-02'}});
  await writeFile(file,JSON.stringify(universe));const args=['--universe',file,'--out',out];let clients=0;
  const summary=await batch(args,{client:()=>{
    const index=++clients;let calls=0;
    return new HttpClient({cacheDir:join(dir,`cache-${index}`),sleep:async()=>{},fetch:async url=>{
      calls++;if(calls===1)return json({},429);if(index===2&&calls===2)throw new Error('dropped');
      return json(String(url).includes('/coins/list')?[]:{data:[]});
    }});
  }});
  assert.equal(summary.http_retries,3);assert.deepEqual(summary.wallets.map(w=>w.http_retries),[1,2]);
  const files=universe.wallets.map((w:any)=>join(out,'wallets',w.wallet+'.json')),bytes=await Promise.all(files.map((f:string)=>readFile(f)));
  for(const [i,raw] of bytes.entries())assert.equal(JSON.parse(raw.toString()).http_retries,i+1);
  const resumed=await batch(args,{client:()=>{throw new Error('Resume must not create clients');}});assert.equal(resumed.http_retries,3);
  for(const [i,f] of files.entries())assert.deepEqual(await readFile(f),bytes[i]);
  const legacy=JSON.parse(bytes[0].toString());delete legacy.http_retries;
  await writeFile(files[0],JSON.stringify(legacy));const old=await readFile(files[0]);
  const mixed=await batch(args,{client:()=>{throw new Error('Resume must not create clients');}});
  assert.equal(mixed.http_retries,2);assert.equal(mixed.wallets[0].http_retries,0);assert.deepEqual(await readFile(files[0]),old);
  const failed=await batch(['--universe',file,'--out',join(dir,'failed')],{client:()=>new HttpClient({cacheDir:dir,sleep:async()=>{},fetch:async()=>json({},503)})});
  assert.equal(failed.http_retries,6);assert.ok(failed.wallets.every(w=>w.status==='error'&&w.http_retries===3));
});
