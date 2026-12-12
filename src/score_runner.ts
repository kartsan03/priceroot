import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { envNumber } from './cli.ts';
import { FixtureClient, FixtureMiss } from './fixtures.ts';
import { CallCapError, HttpClient, redact } from './http.ts';
import type { DataClient } from './http.ts';
import type { Event, Tier } from './types.ts';
import { readRows } from './evalpack.ts';
import type { PackRow } from './evalpack.ts';

export const rowEvent = (r: PackRow): Event => ({ id:r.event_id,kind:r.kind,time:r.event_time,mint:r.mint,symbol:r.mint,amount:r.amount,
  counterparty:r.counterparty || null,tx_hash:r.tx_hash });
export const unavailable = (error: unknown): Tier => ({ tier:'could_not_determine',result_type:'refusal',price_usd:null,cause:'evidence_unavailable',
  context:[],confidence:0,evidence:[],evidence_urls:[],reason:error instanceof FixtureMiss ? 'Recorded evidence missing.' : 'Evidence request failed.' });
export async function scoringRun(name: string, args: string[], score: (row:PackRow,http:DataClient)=>Promise<any[]>,
  markdown: (results:any[],rows:PackRow[],stopped:boolean)=>string, eligible: (row:PackRow)=>boolean = ()=>true, deps: {client?:DataClient} = {}) {
  const {values:v} = parseArgs({args,options:{rows:{type:'string'},out:{type:'string'},record:{type:'string'},fixtures:{type:'string'},limit:{type:'string'}}});
  if(!v.rows || !v.out || Boolean(v.record) === Boolean(v.fixtures)) throw new Error('Use --rows <rows.csv> --out <dir> and exactly one of --record <dir> or --fixtures <dir>');
  const limit = v.limit == null ? Infinity : Number(v.limit);
  if(limit !== Infinity && (!Number.isInteger(limit) || limit < 1)) throw new Error('Invalid --limit');
  const rows = (await readRows(v.rows)).filter(eligible), unique = new Map<string,PackRow>();
  for(const row of rows) {
    const old = unique.get(row.event_id);
    if(old && ['mint','event_time','tx_hash'].some(k=>old[k]!==row[k])) throw new Error('Conflicting event identity');
    unique.set(row.event_id,old ?? row);
  }
  await mkdir(v.out,{recursive:true});
  const file=join(v.out,`${name}.jsonl`), results:any[]=[];
  try { const text=await readFile(file,'utf8'); if(text && !text.endsWith('\n')) throw new Error('Incomplete JSONL tail; remove the partial last line before resuming');
    results.push(...text.split('\n').filter(Boolean).map(s=>JSON.parse(s))); }
  catch(e) { if(e.code!=='ENOENT') throw e; }
  if(results.some(r=>!unique.has(r.event_id))) throw new Error('Saved results contain events outside the input selection');
  for(const id of new Set(results.map(r=>r.event_id))) {
    const saved=results.filter(r=>r.event_id===id),row=unique.get(id)!;
    if(saved.some(r=>r.mint!==row.mint || r.event_time!==row.event_time || r.tx_hash!==row.tx_hash)) throw new Error('Saved result identity differs from input');
    if(name==='controls' ? saved.length!==6 || new Set(saved.map(r=>r.control)).size!==6 : saved.length!==1) throw new Error('Incomplete or duplicate saved event; remove it before resuming');
  }
  const done=new Set(results.map(r=>r.event_id));
  const http=deps.client ?? (v.fixtures ? new FixtureClient(v.fixtures) : new HttpClient({recordDir:v.record,cacheDir:join(v.record!,'cache'),callCap:envNumber('COINGECKO_CALL_CAP',400)}));
  let count=0,stopped=false;
  for(const row of unique.values()) {
    if(done.has(row.event_id)) continue;
    if(count>=limit) break;
    try {
      const output=await score(row,http);
      if(!output.length || output.some(r=>r.event_id!==row.event_id)) throw new Error('Invalid scorer output');
      await appendFile(file,redact(output.map(r=>JSON.stringify(r)).join('\n'))+'\n'); results.push(...output);count++;
    } catch(e) { if(!(e instanceof CallCapError)) throw e; stopped=true;break; }
  }
  // Even an empty/capped run has an appendable output file.
  await appendFile(file,'');
  await writeFile(join(v.out,`${name}.md`),markdown(results,rows,stopped));
  return {results,rows,stopped};
}
