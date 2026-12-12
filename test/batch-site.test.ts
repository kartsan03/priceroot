import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, readdir} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {createHash} from 'node:crypto';
import {main as pack} from '../src/pack.ts';
import {packBatchSummary, packBatchBaseline} from '../web/data.js';
import {renderMethod, renderRun, methodUniverseId} from '../web/app.js';
import {verifySavedSeal, MEMO_PROGRAM} from '../web/seal.js';
import {temp} from './helpers.ts';

const manifestFile=resolve('eval/batch_1205/manifest.json');
const read=async(file:string)=>JSON.parse(await readFile(file,'utf8'));
const manifest=await read(manifestFile), batch=await read('web/runs/batch.json');
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const leaves=(v:any):string[]=>v&&typeof v==='object'?Object.values(v).flatMap(leaves):[String(v)];
const text=(html:string)=>html.replace(/<[^>]*>/g,' ').replace(/&[^;]+;/g,' ').replace(/\s+/g,' ');
async function fixture(t:any) {
  const dir=await temp(t),file=join(dir,'manifest.json'),site=join(dir,'site'),input=structuredClone(manifest);
  for(const u of input.universes)for(const k of ['sealed','supplementary','baseline','supplementary_baseline','counter','supplementary_counter'])u[k]=resolve('eval/batch_1205',u[k]);
  input.triage=resolve('eval/batch_1205',input.triage);
  input.seals=input.seals.map((f:string)=>resolve('eval/batch_1205',f));
  const save=()=>writeFile(file,JSON.stringify(input));await save();
  return {dir,file,site,input,save,args:['--batch',file,'--site',site]};
}
test('batch packer publishes real universe metadata, both summaries, baselines, triage and exact sealed bytes',async t=>{
  const f=await fixture(t),result=await pack(f.args);
  assert.deepEqual(result,batch);
  assert.deepEqual(await read(join(f.site,'batch.json')),result);
  const files=await readdir(f.site);assert.equal(files.length,7);
  let bytes=0;for(const name of files)bytes+=(await readFile(join(f.site,name))).length;
  assert.ok(bytes<=300_000);
  assert.doesNotMatch(JSON.stringify(result),/"results"|x-cg-pro-api-key|Bearer|sk-/i);
  for(const [i,u] of result.universes.entries()) {
    const entry=manifest.universes[i],source=await read(resolve('eval/batch_1205',entry.sealed));
    assert.equal(u.id,entry.id);assert.equal(u.label,entry.label);assert.equal(u.wallet_count,source.wallets.length);
    assert.equal(u.method_commit,source.method_commit);assert.deepEqual(u.window,source.window);
    assert.equal(u.sealed.counts.exceptions_discovered,source.exceptions_discovered);
    assert.equal(u.sealed.counts.investigated,source.investigated);
    assert.equal(u.sealed.counts.material_count,source.material_count);
    assert.equal(u.sealed.counts.material_priced_tier_1_2,source.material_priced_tier_1_2);
    assert.equal(u.sealed.counts.material_indicative_usd,source.material_indicative_usd);
    assert.match(u.sealed.indicative_label,/Indicative USD/);
    assert.deepEqual(u.sealed.by_tier,source.by_tier);assert.deepEqual(u.sealed.refusals_by_cause,source.refusals_by_cause);
    assert.equal(u.sealed.heldout.non_launch.market.p50,source.heldout.non_launch.market.p50);
    assert.equal(u.baseline.arms.naive.non_launch.market.p50,(await read(resolve('eval/batch_1205',entry.baseline))).arms.naive.non_launch.market.p50);
    assert.equal(u.supplementary_baseline.post_hoc,true);assert.equal(u.supplementary.post_hoc,true);
    for(const key of ['sealed','supplementary']) {
      const original=await readFile(resolve('eval/batch_1205',entry[key])),saved=await readFile(join(f.site,`sealed-${u[key].sha256}.json`));
      assert.deepEqual(saved,original);assert.equal(digest(saved),u[key].sha256);
      const s=await read(resolve('eval/batch_1205',entry[key]));
      assert.deepEqual(u[key].kill_criterion.checks.slice(0,-1).map(({display,...c}:any)=>c),s.kill_criterion.checks);
      const complete=s.wallets.filter((w:any)=>['complete','no_exceptions'].includes(w.status)).length;
      const check=u[key].kill_criterion.checks.at(-1);
      assert.equal(check.criterion,'every wallet complete');assert.equal(check.actual,`${complete} / ${s.wallets.length}`);assert.equal(check.pass,s.complete);
      for(const [j,w] of u[key].wallets.entries())for(const k of ['wallet','status','exceptions_discovered','investigated','material_count','material_priced_tier_1_2','heldout_n','errors'])assert.deepEqual(w[k],s.wallets[j][k]);
    }
    assert.deepEqual(u.seals.map((s:any)=>s.role),['universe','sealed','supplementary']);
    for(const seal of u.seals)assert.equal(digest(await readFile(join(f.site,seal.file))),seal.sha256);
  }
  assert.deepEqual(result.triage.arms.map(({display,...a}:any)=>a),(await read('eval/batch_1205/triage.json')).arms);
});
test('batch summaries discard per-row results even when passed complete baseline output',async()=>{
  const summary=await read('eval/batch_1205/v1_sealed.json'),baseline=await read('eval/batch_1205/baseline_v1.json');
  summary.results=[{raw:'ROW SENTINEL'}];summary.heldout.results=summary.results;
  baseline.results={naive:summary.results,agent:summary.results};
  baseline.arms.naive.results=summary.results;baseline.arms.agent.per_cause.normal.results=summary.results;
  baseline.arms.agent.market.results=summary.results;
  assert.doesNotMatch(JSON.stringify([packBatchSummary(summary,'a'.repeat(64)),packBatchBaseline(baseline)]),/ROW SENTINEL|"results"/);
});
test('batch packer rejects credential substrings and oversize output before creating a site',async t=>{
  const f=await fixture(t);
  for(const marker of ['x-cg-pro-api-key','Bearer','sk-secret','desk-token']) {
    f.input.universes[0].label=marker;await f.save();
    await assert.rejects(pack(f.args),/Credential marker/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
  }
  f.input.universes[0].label='Safe';f.input.supplementary_note='x'.repeat(300_001);await f.save();
  await assert.rejects(pack(f.args),/exceeds 300 KB/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
});
test('batch packer refuses altered run-seal digests and changed source bytes',async t=>{
  const f=await fixture(t),ledger=await read(f.input.seals[1]),ledgerFile=join(f.dir,'run-seals.json');
  ledger[0].sha256='0'.repeat(64);await writeFile(ledgerFile,JSON.stringify(ledger));f.input.seals[1]=ledgerFile;await f.save();
  await assert.rejects(pack(f.args),/digest mismatch/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
  f.input.seals[1]=resolve('eval/batch_1205/seals_run.json');
  const source=join(f.dir,'changed.json');await writeFile(source,(await readFile(f.input.universes[0].sealed,'utf8'))+'\n');
  f.input.universes[0].sealed=source;await f.save();
  await assert.rejects(pack(f.args),/matching run seal/);await assert.rejects(readdir(f.site),{code:'ENOENT'});
});
test('batch packer refuses a baseline for different rows and conflicting modes',async t=>{
  const f=await fixture(t);f.input.universes[0].baseline=f.input.universes[0].supplementary_baseline;await f.save();
  await assert.rejects(pack(f.args),/Baseline run mismatch/);
  await assert.rejects(pack([...f.args,'--eval','unused']),/Use one/);
  await assert.rejects(pack(['--run','unused','--id','batch','--site',f.site]),/slug/);
});
test('both method routes and the default render the sealed universe primary with packed numbers only',()=>{
  assert.equal(methodUniverseId('#/method'),'v1');assert.equal(methodUniverseId('#/method/v1'),'v1');assert.equal(methodUniverseId('#/method/v2'),'v2');
  assert.equal(methodUniverseId('#/run'),null);assert.equal(methodUniverseId('#/case/method'),null);
  const values=leaves(batch);
  for(const u of batch.universes) {
    const html=renderMethod(batch,u.id),visible=text(html.replace(/<pre>[\s\S]*?<\/pre>/g,''));
    assert.ok(html.includes(`<strong title="${u.sealed.heldout.non_launch.market.p50}">${u.sealed.display.primary}</strong>`));
    assert.match(html,new RegExp(`data-universe="${u.id}" aria-pressed="true"`));
    assert.match(visible,/PriceRoot is scored against the market price at the event second/);
    assert.match(visible,/How PriceRoot prices a row/);
    assert.ok(visible.includes(`${u.sealed.heldout.non_launch.display.market_n} unseen trades that had a real market price`));
    assert.ok(visible.includes(`${u.display.wallet_count} wallets were fixed before any data was collected`));
    for(const key of ['material_count','material_priced_tier_1_2','material_priced_share','refused'])assert.ok(visible.includes(u.sealed.display[key]));
    assert.ok(visible.includes(u.baseline.arms.naive.non_launch.display.p50));
    assert.ok(html.includes(batch.supplementary_note));assert.ok(html.includes(batch.triage.input));
    assert.match(html,/Pool not on first page/);assert.match(html,/these rows&#39; pools are on later pages/);
    assert.match(html,/Baseline · normal/);assert.match(html,/Baseline · all non-launch rows/);
    assert.equal((html.match(/data-verify=/g)??[]).length,3);assert.match(html,/Supplementary rerun \(post-hoc\)/);
    for(const n of visible.match(/\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?/gi)??[])assert.ok(values.some(v=>v.includes(n)),`Unbacked visible number ${n}`);
    for(const w of u.sealed.wallets)assert.ok(html.includes(`title="${w.wallet}"`));
    assert.ok(html.includes(`title="${u.sealed.heldout.per_cause.normal.market.p50}"`));
    assert.ok(html.includes(`title="${u.baseline.arms.naive.per_cause.normal.market.p50} / ${u.baseline.arms.naive.per_cause.normal.market.p90}"`));
  }
  assert.equal(renderMethod(batch),renderMethod(batch,'v1'));
  assert.match(renderMethod(batch,'unknown'),/Batch universe unavailable/);
});
test('method accents occur only on failing check cells, error/partial statuses and nonzero wrong counts',()=>{
  for(const u of batch.universes) {
    const html=renderMethod(batch,u.id),failures=[...u.sealed.kill_criterion.checks,...u.supplementary.kill_criterion.checks].filter((c:any)=>!c.pass).length;
    const wallets=u.sealed.wallets.filter((w:any)=>['error','partial'].includes(w.status)).length;
    const reruns=u.supplementary.wallets.filter((w:any)=>JSON.stringify(w)!==JSON.stringify(u.sealed.wallets.find((s:any)=>s.wallet===w.wallet))&&['error','partial'].includes(w.status)).length;
    const wrong=batch.triage.arms.filter((a:any)=>a.wrong>0).length;
    assert.equal((html.match(/class="problem"/g)??[]).length,failures+wallets+reruns+wrong);
    assert.doesNotMatch(html,/<td class="problem"[^>]*>[^<]* · pass/);
    assert.ok(html.includes('extraction: Malformed receipt'));
  }
  const clean=structuredClone(batch);
  for(const u of clean.universes)for(const key of ['sealed','supplementary']) {
    for(const c of u[key].kill_criterion.checks)c.pass=true;
    for(const w of u[key].wallets)w.status='complete';
  }
  for(const a of clean.triage.arms)a.wrong=0;
  assert.doesNotMatch(renderMethod(clean),/class="problem"/);
  clean.universes[0].sealed.kill_criterion.checks[0].pass=false;
  clean.universes[0].sealed.wallets[0].status='partial';clean.triage.arms[0].wrong=1;
  assert.equal((renderMethod(clean).match(/class="problem"/g)??[]).length,3);
});
test('method renderers use changed packed values, escape text, and keep the run link on sealed v1',async()=>{
  const changed=structuredClone(batch),u=changed.universes[0];u.sealed.display.primary='87.65%';u.sealed.display.material_count='10,203';
  u.label='<img src=x>';changed.triage.input='<script>bad</script>';
  const html=renderMethod(changed);assert.match(html,/87.65%/);assert.match(html,/10,203/);assert.doesNotMatch(html,/<img|<script>/);
  const run=await read('web/runs/ghmx.json'),rendered=renderRun(run,batch);
  assert.ok(rendered.includes(`href="#/method/v1">Sealed batch · ${batch.universes[0].sealed.display.primary} held-out median error`));
  const app=await readFile('web/app.js','utf8');assert.doesNotMatch(app,/fetchJson\('runs\/(eval|universe_v1|baseline)\.json'\)/);
});
test('Verify hashes each shipped batch seal file and checks the corresponding memo transaction',async()=>{
  for(const u of batch.universes)for(const seal of u.seals) {
    const bytes=await readFile(join('web/runs',seal.file));let calls=0;
    const tx={meta:{err:null},transaction:{message:{accountKeys:[{pubkey:seal.fee_payer,signer:true}],instructions:[{programId:MEMO_PROGRAM,parsed:seal.memo}]}}};
    const fetcher=async(url:any,options:any)=>{
      calls++;if(calls===1){assert.ok(String(url).endsWith(seal.file));return new Response(bytes);}
      const rpc=JSON.parse(options.body);assert.equal(rpc.params[0],seal.signature);assert.equal(rpc.params[1].maxSupportedTransactionVersion,1);
      return Response.json({result:tx});
    };
    assert.equal(await verifySavedSeal(seal,'https://rpc.invalid',fetcher),true);assert.equal(calls,2);
    assert.equal(await verifySavedSeal(seal,'https://rpc.invalid',async()=>new Response(Buffer.concat([bytes,Buffer.from('\n')]))),false);
  }
});
test('independent own-fill check is packed per run and shown for the sealed run; a mismatched truth file is refused',async t=>{
  for(const u of batch.universes){
    const source=await read(resolve('eval/batch_1205',manifest.universes.find((m:any)=>m.id===u.id).counter));
    assert.equal(u.counter.arms.agent.non_launch.n,source.arms.agent.non_launch.n);
    assert.equal(u.supplementary_counter.post_hoc,true);
    const html=text(renderMethod(batch,u.id));
    assert.match(html,/Independent check/);
    assert.ok(html.includes(u.counter.arms.agent.non_launch.display.p50));
    assert.ok(html.includes(u.counter.arms.naive.non_launch.display.false_price));
  }
  const f=await fixture(t);f.input.universes[0].counter=f.input.universes[0].supplementary_counter;await f.save();
  await assert.rejects(()=>pack(f.args),/Counter truth run mismatch/);
});

test('recorded model run shows each model proposal next to the rules result; the overridden one is marked', async () => {
  const {modelVsRules} = await import('../web/app.js');
  const run = JSON.parse(await (await import('node:fs/promises')).readFile('web/runs/ghmx.json', 'utf8'));
  const html = modelVsRules(run);
  assert.equal((html.match(/<tr><td>/g) ?? []).length, 5);
  assert.equal((html.match(/class="proposal-card override"/g) ?? []).length, 1);
  assert.match(html, /Model proposed<\/span> Nearest trades · \$0\.00000682[\s\S]*?Rules chose<\/span> Exact trade · \$0\.00000473/);
  assert.match(html, /<details class="disclosure[^"]*"><summary>Full comparison · proposals, checks and memo decisions/);
  assert.equal((html.match(/Replaced by the rule template/g) ?? []).length, 4);
  assert.match(html, /fetch_candles · check_pools · fetch_trades:60 · fetch_trades:300/);
  assert.equal(modelVsRules({investigations: [{tier: {}, display: {}}]}), '');
});

test('Method comparison bars only use the paired market rows and label each arm with the same n',()=>{
  for(const u of batch.universes){
    const result=u.sealed.paired.market,html=renderMethod(batch,u.id);
    const charts=[...html.matchAll(/<div class="paired-comparison"[^>]*><h3>[^<]+<\/h3>((?:<div class="paired-arm"[\s\S]*?<\/div>){2})<\/div>/g)];
    assert.equal(charts.length,2);
    for(const [i,chart] of charts.entries()){
      const measure=i===0?'median':'share_gt_20';
      assert.deepEqual([...chart[1].matchAll(/data-n="(\d+)"/g)].map(m=>Number(m[1])),[result.n,result.n]);
      assert.equal((chart[1].match(new RegExp(`n = ${result.display_n}<`,'g'))??[]).length,2);
      assert.ok(chart[1].includes(result.agent.display[measure]));
      assert.ok(chart[1].includes(result.naive.display[measure]));
    }
    assert.match(html,new RegExp(`${u.sealed.heldout.non_launch.display.market_n} unseen trades that had a real market price`));
  }
  const mismatched=structuredClone(batch);
  mismatched.universes[0].sealed.paired.market.naive.n--;
  assert.doesNotMatch(renderMethod(mismatched),/class="paired-comparison"/);
});
