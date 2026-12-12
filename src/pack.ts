import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { assertPublic, packRun, packMethod, packBaseline, packBatchSummary, packBatchBaseline, packTriage, packCounterTruth, count, number } from '../web/data.js';
import { packCase, publicCaseJson } from '../web/case.js';
import { check as checkEvalPack } from './evalpack.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function optional(file: string) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({args, options:Object.fromEntries(['run','model','model-name','id','label','site','eval','seals','cases','baseline','batch','daily','fresh'].map(k=>[k,{type:'string' as const}]))});
  if ([v.run,v.eval,v.seals,v.cases,v.baseline,v.batch,v.daily,v.fresh].filter(Boolean).length !== 1 || !v.site) throw new Error('Use one of --run, --eval, --seals, --cases, --baseline, --batch, --daily, --fresh, and --site');
  if ((v.run || v.eval) && (!v.id || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(v.id) || ['index','seals','universe_v1','baseline','batch','daily','fresh'].includes(v.id) || v.run && v.id==='eval')) throw new Error('Set a non-reserved slug with --id');
  const readPublic = async (file: string) => {const bytes=await readFile(file); assertPublic(bytes.toString('utf8')); return bytes;};
  const writes = new Map<string, string | Uint8Array>();
  let result: any;
  if (v.fresh) {
    const ledger=(await readPublic(join(v.fresh,'ledger.jsonl'))).toString('utf8').split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line));
    const seals=JSON.parse((await readPublic(join(v.fresh,'seals.json'))).toString('utf8'));
    if(!Array.isArray(seals))throw new Error('Expected seal ledger array');
    result=ledger.map(row=>{
      const matched=['universe','run'].map(kind=>{
        const seal=seals.find(s=>s.kind===kind && s.signature===row[`${kind}_seal`] && s.sha256===row[kind==='universe'?'universe_sha256':'summary_sha256']);
        if(!seal)throw new Error('Missing matching fresh seal');
        return seal;
      });
      const display=Object.fromEntries(['wallets_complete','wallets_picked','investigated','material','material_priced_tier_1_2','heldout_market_n','paired_n'].map(key=>[key,count(row[key])]));
      const comparison = row.recovered_comparison ?? row;
      if (row.recovered_comparison && (row.paired_n !== 0 || comparison.summary_sha256 !== row.summary_sha256 ||
          comparison.day !== row.day || comparison.paired_n > row.heldout_market_n)) throw new Error('Invalid baseline recovery');
      display.paired_n = count(comparison.paired_n);
      const percent=(n:number|null)=>n==null?'—':`${number(n)}%`;
      return {...row,seals:matched,display:{...display,paired_agent:percent(comparison.paired_agent_p50),paired_naive:percent(comparison.paired_naive_p50),seconds_per_row:row.seconds_per_investigated_row==null?'—':number(row.seconds_per_investigated_row)}};
    }).sort((a,b)=>b.day.localeCompare(a.day)||b.rule.localeCompare(a.rule));
    writes.set('fresh.json',JSON.stringify(result,null,2)+'\n');
  } else if (v.daily) {
    const ledger=JSON.parse((await readPublic(join(v.daily,'seals.json'))).toString('utf8'));
    if (!Array.isArray(ledger)) throw new Error('Expected seal ledger array');
    const days=(await readdir(v.daily,{withFileTypes:true})).filter(d=>d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name)).map(d=>d.name).sort().reverse();
    const display=(stats:Record<string,number>)=>Object.fromEntries(Object.entries(stats).map(([k,n])=>[k,count(n)]));
    result=[];
    for (const day of days) {
      const bytes=await readPublic(join(v.daily,day,'pack.json')), sha256=hash(bytes), source=JSON.parse(bytes.toString('utf8'));
      if (source.day!==day || !source.wallets || typeof source.method_commit!=='string' || source.planner!=='fixed') throw new Error('Expected daily pack metadata');
      const seal=ledger.find(s=>s.kind==='run' && s.sha256===sha256);
      if (!seal) throw new Error('Missing matching daily seal');
      if (hash(await readPublic(resolve(root,seal.file)))!==sha256) throw new Error('Sealed file digest mismatch');
      const packFile=`daily/pack-${day}.json`;
      writes.set(packFile,bytes);
      const wallets=[];
      for (const [wallet,entry] of Object.entries(source.wallets) as [string,any][]) {
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new Error('Invalid daily wallet');
        const files=new Map<string,Buffer>();
        for (const [name,digest] of Object.entries(entry.files)) {
          if (name==='report.html') continue; // Reports are deliberately omitted from the scheduled inputs.
          if (!/^(summary\.json|investigations\.json|escalations\.json|events\.csv|koinly\/[A-Za-z0-9]{1,64}\.csv)$/.test(name)) throw new Error('Unsafe daily filename');
          const content=await readPublic(join(v.daily,day,wallet,name));
          if (/x-cg-pro-api-key|Bearer|sk-/i.test(content.toString('utf8'))) throw new Error('Credential marker in public data');
          if (hash(content)!==digest) throw new Error(`Daily file digest mismatch: ${wallet}/${name}`);
          files.set(name,content);
        }
        if (!files.has('summary.json') || !files.has('investigations.json')) throw new Error('Missing daily run file hashes');
        const summary=JSON.parse(files.get('summary.json')!.toString('utf8'));
        if (summary.wallet!==wallet || summary.from!==day) throw new Error('Daily run scope mismatch');
        const file=`daily/${day}-${wallet}.json`, source_hashes=[entry.files['summary.json'],entry.files['investigations.json']];
        const run=packRun({id:`${day}-${wallet}`,label:`${day} · ${wallet}`,summary,
          investigations:JSON.parse(files.get('investigations.json')!.toString('utf8')),
          csv:Object.fromEntries([...files].filter(([n])=>n.endsWith('.csv')).map(([n,b])=>[n,b.toString('utf8')]))});
        writes.set(file,JSON.stringify({...run,source_hashes})+'\n');
        const stats={discovered:summary.discovered,investigated:summary.investigated,priced:run.counts.priced,
          refused:run.counts.could_not_determine,coingecko_calls:summary.coingecko_calls};
        wallets.push({wallet,...stats,file,source_hashes,display:display(stats)});
      }
      const totals=wallets.reduce((sum,w)=>{
        for (const key of ['discovered','investigated','priced','refused','coingecko_calls']) sum[key]+=w[key];
        return sum;
      },{wallets:wallets.length,discovered:0,investigated:0,priced:0,refused:0,coingecko_calls:0} as Record<string,number>);
      result.push({day,method_commit:source.method_commit,planner:source.planner,
        seal:{...seal,source_file:seal.file,file:packFile,label:'Daily run seal'},wallets,totals,display:display(totals)});
    }
    writes.set('daily.json',JSON.stringify(result,null,2)+'\n');
  } else if (v.batch) {
    const manifest=JSON.parse((await readPublic(v.batch)).toString('utf8'));
    if (!Array.isArray(manifest.universes) || !Array.isArray(manifest.seals)) throw new Error('Expected batch manifest');
    const local=(file:string)=>resolve(dirname(v.batch!),file);
    const readJson=async(file:string)=>JSON.parse((await readPublic(local(file))).toString('utf8'));
    const ledgers=(await Promise.all(manifest.seals.map(readJson))).flat();
    // Validate ledger files before matching by digest, so a tampered digest cannot silently hide a run seal.
    const sealedFiles=new Map<string,Uint8Array>();
    for (const seal of ledgers) {
      const bytes=await readPublic(resolve(root,seal.file));
      if (hash(bytes)!==seal.sha256) throw new Error('Sealed file digest mismatch');
      sealedFiles.set(seal.sha256,bytes);
    }
    const universes=[], ids=new Set();
    for (const entry of manifest.universes) {
      if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(entry.id) || ids.has(entry.id)) throw new Error('Expected unique universe slug');
      ids.add(entry.id);
      const sources:any={}, runs:any={}, seals:any[]=[];
      for (const key of ['sealed','supplementary']) {
        const bytes=await readPublic(local(entry[key])), sha256=hash(bytes), source=JSON.parse(bytes.toString('utf8'));
        sources[key]=source;
        runs[key]={...packBatchSummary(source,sha256),post_hoc:key==='supplementary'};
        const matches=ledgers.filter(s=>s.kind==='run' && s.sha256===sha256);
        if (!matches.length) throw new Error('Missing matching run seal');
        const file=`sealed-${sha256}.json`;
        writes.set(file,bytes);
        seals.push(...matches.map(s=>({...s,source_file:s.file,file,role:key,
          label:key==='sealed'?'Sealed run':'Supplementary rerun (post-hoc)'})));
      }
      const source=sources.sealed, supplementary=sources.supplementary;
      if (source.universe_sha256!==supplementary.universe_sha256 || source.method_commit!==supplementary.method_commit ||
        JSON.stringify(source.window)!==JSON.stringify(supplementary.window) ||
        JSON.stringify(source.wallets.map((w:any)=>w.wallet))!==JSON.stringify(supplementary.wallets.map((w:any)=>w.wallet))) throw new Error('Run universe mismatch');
      for (const seal of ledgers.filter(s=>s.kind==='universe' && s.sha256===source.universe_sha256)) {
        const file=`sealed-${seal.sha256}.json`;writes.set(file,sealedFiles.get(seal.sha256)!);
        seals.unshift({...seal,source_file:seal.file,file,role:'universe'});
      }
      if (!seals.some(s=>s.kind==='universe')) throw new Error('Missing matching universe seal');
      const universe=JSON.parse(Buffer.from(sealedFiles.get(source.universe_sha256)!).toString('utf8'));
      const baseline=await readJson(entry.baseline), supplementaryBaseline=await readJson(entry.supplementary_baseline);
      if (baseline.held_out_rows_of!==basename(entry.sealed) || supplementaryBaseline.held_out_rows_of!==basename(entry.supplementary)) throw new Error('Baseline run mismatch');
      const counter=await readJson(entry.counter), supplementaryCounter=await readJson(entry.supplementary_counter);
      if (counter.held_out_rows_of!==basename(entry.sealed) || supplementaryCounter.held_out_rows_of!==basename(entry.supplementary)) throw new Error('Counter truth run mismatch');
      universes.push({id:entry.id,label:entry.label,wallet_count:source.wallets.length,window:source.window,
        method_commit:source.method_commit,universe_sha256:source.universe_sha256,coverage_start:universe.method.COVERAGE_START.slice(0,7),...runs,
        baseline:packBatchBaseline(baseline),supplementary_baseline:{...packBatchBaseline(supplementaryBaseline),post_hoc:true},
        counter:packCounterTruth(counter),supplementary_counter:{...packCounterTruth(supplementaryCounter),post_hoc:true},seals,
        display:{wallet_count:count(source.wallets.length)}});
    }
    const evaluation=await checkEvalPack(join(root,'eval/pack_1205'));
    for (const u of universes) {
      for (const [role,run] of [['sealed','sealed'],['supplementary','post_hoc']]) {
        const evaluated=evaluation.runs[`${run}/${u.id}`];
        if (!evaluated) throw new Error('Evaluation pack run missing');
        for (const key of ['exceptions_discovered','investigated','material_count','material_priced_tier_1_2']) {
          if (evaluated.flow[key]!==u[role].counts[key]) throw new Error('Evaluation pack flow differs from sealed summary');
        }
        const countDisplay=(value:number)=>count(value);
        const order=['wallets','wallets_complete','wallets_with_unknown_discovery','exceptions_discovered','investigated',
          ...Object.keys(evaluated.flow).filter(k=>k.startsWith('by_tier.')),...Object.keys(evaluated.flow).filter(k=>k.startsWith('refusals_by_cause.')),
          'material_count','material_priced_tier_1_2','heldout','launch_second_excluded','non_launch','non_launch_priced','non_launch_refused','non_launch_range',
          'with_market_truth','priced_with_market_truth','refused_with_market_truth','range_with_market_truth'];
        u[role].flow=order.map(metric=>({metric,value:evaluated.flow[metric],shown:countDisplay(evaluated.flow[metric])}));
        u[role].investigation_cap_display=count(evaluated.flow['method.cap_per_wallet']);
        u[role].material_threshold_display=count(evaluated.flow['method.material_threshold_usd']);
        u[role].paired=Object.fromEntries(['market','onchain'].map(truth=>[truth,{
          n:evaluated.paired[truth].n,display_n:count(evaluated.paired[truth].n),
          ...Object.fromEntries(['agent','naive'].map(arm=>{
            const s=evaluated.paired[truth][arm],pct=(v:number|null)=>v==null?'—':`${v.toFixed(2)}%`;
            return [arm,{n:s.n,median:s.median,p90:s.p90,share_gt_20:s.share_gt_20,
              display:{median:pct(s.median),p90:pct(s.p90),share_gt_20:pct(s.share_gt_20==null?null:s.share_gt_20*100)}}];
          }))
        }]));
      }
    }
    result={universes,supplementary_note:manifest.supplementary_note,triage:packTriage(await readJson(manifest.triage))};
    writes.set('batch.json',JSON.stringify(result,null,2)+'\n');
  } else if (v.cases) {
    const manifest=JSON.parse((await readPublic(v.cases)).toString('utf8'));
    if (!Array.isArray(manifest.cases)) throw new Error('Expected cases manifest');
    result=[];
    const ids=new Set();
    for (const entry of manifest.cases) {
      if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(entry.id) || entry.id==='index' || ids.has(entry.id)) throw new Error('Expected unique non-reserved case slug');
      ids.add(entry.id);
      const local=resolve(dirname(v.cases),entry.result);
      const text=await optional(local) ?? (await readPublic(resolve(dirname(v.cases),'..',entry.result))).toString('utf8');
      assertPublic(text);
      const packed=packCase(entry,JSON.parse(text));result.push(packed);
      writes.set(`${entry.id}.json`,publicCaseJson(packed));
    }
    writes.set('index.json',JSON.stringify(result.map(({id,label,kind,planner,primary}:any)=>({id,label,kind,planner,primary})))+'\n');
  } else if (v.baseline) {
    result=packBaseline(JSON.parse((await readPublic(v.baseline)).toString('utf8')));
    writes.set('baseline.json',JSON.stringify(result,null,2)+'\n');
  } else if (v.run) {
    const summaryBytes = await readPublic(join(v.run,'summary.json')), rowBytes = await readPublic(join(v.run,'investigations.json'));
    const modelText = v.model ? (await readPublic(v.model)).toString('utf8') : await optional(join(v.run,'model.json'));
    if (modelText) assertPublic(modelText);
    const csv: Record<string,string> = {};
    for (const name of await readdir(v.run)) if (name.endsWith('.csv')) csv[name]=(await readPublic(join(v.run,name))).toString('utf8');
    try { for (const name of await readdir(join(v.run,'koinly'))) if (name.endsWith('.csv')) csv[`koinly/${name}`]=(await readPublic(join(v.run,'koinly',name))).toString('utf8'); }
    catch(error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    result = packRun({id:v.id, label:v.label ?? v.id, summary:JSON.parse(summaryBytes.toString('utf8')),
      investigations:JSON.parse(rowBytes.toString('utf8')), csv, models:modelText ? JSON.parse(modelText) : {}, model_name:v['model-name']});
    result.source_hashes = [hash(summaryBytes),hash(rowBytes)];
    const old = await optional(join(v.site,'index.json'));
    if (old) assertPublic(old);
    const index = old ? JSON.parse(old) : [];
    const {id,label,wallet,window,planner,counts,summary} = result;
    const entry = {id,label,wallet,window,planner,counts,discovered:summary.discovered,investigated:summary.investigated};
    writes.set('index.json',JSON.stringify([...index.filter((r:any)=>r.id!==id),entry],null,2)+'\n');
  } else if (v.eval) {
    const universeBytes = await readPublic(join(root,'eval/predeclared/universe_v1.json'));
    result = packMethod(JSON.parse((await readPublic(v.eval)).toString('utf8')),JSON.parse(universeBytes.toString('utf8')),hash(universeBytes));
    writes.set('universe_v1.json',universeBytes);
  } else {
    const ledger = JSON.parse((await readPublic(v.seals!)).toString('utf8'));
    if (!Array.isArray(ledger)) throw new Error('Expected seal ledger array');
    result = [];
    for (const seal of ledger) {
      const bytes = await readPublic(resolve(root,seal.file));
      if (hash(bytes) !== seal.sha256) throw new Error('Sealed file digest mismatch');
      const file = seal.kind === 'universe' ? basename(seal.file) : `sealed-${seal.sha256}.json`;
      if (['index.json','eval.json','seals.json'].includes(file) || !file.endsWith('.json')) throw new Error('Unsafe sealed filename');
      writes.set(file,bytes); result.push({...seal,source_file:seal.file,file});
    }
  }
  assertPublic(result);
  if (!v.cases && !v.baseline && !v.batch && !v.daily && !v.fresh) writes.set(v.seals ? 'seals.json' : `${v.id}.json`,JSON.stringify(result,null,2)+'\n');
  for (const content of writes.values()) assertPublic(typeof content === 'string' ? content : Buffer.from(content).toString('utf8'));
  if (v.batch || v.daily) {
    const contents=[...writes.values()];
    if (contents.some(content=>/x-cg-pro-api-key|Bearer|sk-/i.test(Buffer.from(content).toString('utf8')))) throw new Error('Credential marker in public data');
    if (v.daily ? contents.some(content=>Buffer.byteLength(content)>2_000_000) : contents.reduce((n,content)=>n+Buffer.byteLength(content),0)>300_000) throw new Error(v.daily?'Packed daily output exceeds 2 MB':'Packed batch exceeds 300 KB');
  }
  await mkdir(v.site,{recursive:true});
  for (const [file,content] of writes) {await mkdir(dirname(join(v.site,file)),{recursive:true});await writeFile(join(v.site,file),content);}
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(()=>console.log('Packed public data.')).catch(error=>{console.error(error.message);process.exitCode=1;});
}
