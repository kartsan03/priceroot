export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const sealMemo = /unpriced:v1:(universe|run|recovery):([a-f0-9]{64})/;
const exactSealMemo = new RegExp(`^${sealMemo.source}$`);
export function memoText(kind, sha256) {
  if (!['universe', 'run', 'recovery'].includes(kind) || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid seal kind or SHA256');
  return `unpriced:v1:${kind}:${sha256}`;
}
// Shared with src/seal.ts: parsed memos are authoritative; log fallbacks require Memo invocation.
export function verifySeal(tx, sha256, ledger) {
  const expected = typeof sha256 === 'string' ? ledger && {...ledger,sha256} : sha256;
  if (!expected) return false;
  let memo;
  try {memo=memoText(expected.kind,expected.sha256);} catch {return false;}
  const result = tx?.result ?? tx;
  if (!result?.meta || result.meta.err !== null) return false;
  const message=result.transaction?.message, payer=message?.accountKeys?.[0];
  if ((typeof payer==='string' ? payer : payer?.pubkey) !== expected.fee_payer) return false;
  if (typeof payer==='object' && payer.signer !== true) return false;
  const instructions=(message?.instructions ?? []).filter(i=>i.programId===MEMO_PROGRAM);
  if (instructions.some(i=>typeof i.parsed==='string')) return instructions.some(i=>i.parsed===memo);
  let inMemo=false;
  for (const line of result.meta.logMessages ?? []) {
    if (/^Program \S+ invoke \[\d+\]$/.test(line)) inMemo=line===`Program ${MEMO_PROGRAM} invoke [1]`;
    if (inMemo && line===`Program log: Memo (len ${new TextEncoder().encode(memo).length}): ${JSON.stringify(memo)}`) return true;
    if (/^Program \S+ (success|failed)/.test(line)) inMemo=false;
  }
  return false;
}
export function changeOneDigit(bytes) {
  const copy = new Uint8Array(bytes), at = copy.findIndex(byte => byte >= 48 && byte <= 57);
  if (at < 0) throw new Error('No digit to change.');
  copy[at] = 48 + (copy[at] - 47) % 10;
  return copy;
}
// For one number: change its first significant digit, so 0.00005403 becomes 0.00006403, not 1.00005403.
export function changeSignificantDigit(bytes) {
  const copy = new Uint8Array(bytes), at = copy.findIndex(byte => byte >= 49 && byte <= 57);
  if (at < 0) return changeOneDigit(bytes);
  copy[at] = 48 + (copy[at] - 47) % 10;
  return copy;
}

// The tamper and Verify buttons of one sealed file, run one step at a time. Showing a copy (published or with one digit
// changed) and reading the Solana memo share a single queue, both buttons stay locked while any step is pending, and Verify
// restores the published copy before it reads the chain. A late digest can never land beside a verdict about another copy.
export function sealSteps({ show, verify, lock, unlock }) {
  let queue = Promise.resolve(), pending = 0, edited = false;
  const step = job => {
    pending++; lock();
    const run = queue.then(job);
    queue = run.catch(() => {});
    return run.finally(() => { if (--pending === 0) unlock(); });
  };
  return {
    reset: (...args) => step(async () => { edited = false; await show(false, ...args); }),
    tamper: () => step(async () => { const next = !edited; await show(next); edited = next; }),
    verify: () => step(async () => { if (edited) { await show(false); edited = false; } return verify(); }),
    get edited() { return edited; },
  };
}

export const sealFileUrl = seal => new URL(`runs/${seal.file.split('/').map(encodeURIComponent).join('/')}`,import.meta.url);
export const hex = digest => Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');

export async function checkSealBytes(seal, changed, fetcher=fetch) {
  const response=await fetcher(sealFileUrl(seal),{cache:'no-store'});
  if(!response.ok)throw new Error('Sealed file unavailable.');
  const bytes=new Uint8Array(await response.arrayBuffer());
  const original=hex(await crypto.subtle.digest('SHA-256',bytes));
  if(!changed || original!==seal.sha256)return {matches:original===seal.sha256,originalMatches:original===seal.sha256};
  const digest=hex(await crypto.subtle.digest('SHA-256',changeOneDigit(bytes)));
  return {matches:digest===seal.sha256,originalMatches:true};
}

export async function verifySavedSeal(seal, rpc, fetcher=fetch) {
  const response=await fetcher(sealFileUrl(seal),{cache:'no-store'});
  if (!response.ok) throw new Error('Sealed file unavailable.');
  const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
  const sha256=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
  if (sha256!==seal.sha256) return false;
  const tx=await fetcher(rpc,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransaction',params:[seal.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'}]}),
    signal:AbortSignal.timeout(20000)});
  if (!tx.ok) throw new Error('RPC unavailable.');
  const data=await tx.json();
  if (data.error || !data.result) throw new Error('Transaction unavailable.');
  return seal.memo===memoText(seal.kind,sha256) && verifySeal(data,{...seal,sha256});
}

export async function verifyDailySeal(seal, run, rpc, fetcher=fetch) {
  const tx=await fetcher(rpc,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransaction',params:[seal.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'}]}),
    signal:AbortSignal.timeout(20000)});
  if (!tx.ok) throw new Error('RPC unavailable.');
  const data=await tx.json();
  if (data.error || !data.result) throw new Error('Transaction unavailable.');
  if (seal.memo!==memoText(seal.kind,seal.sha256) || !verifySeal(data,seal)) return 'Memo mismatch';
  const response=await fetcher(new URL(`runs/${seal.file}`,import.meta.url),{cache:'no-store'});
  if (!response.ok) throw new Error('Pack unavailable.');
  const bytes=await response.arrayBuffer(), digest=await crypto.subtle.digest('SHA-256',bytes);
  const sha256=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
  if (sha256!==seal.sha256) return 'Pack mismatch';
  const pack=JSON.parse(new TextDecoder().decode(bytes)), files=pack.wallets?.[run.wallet]?.files;
  if (pack.day!==run.window.from || run.source_hashes?.length!==2 ||
    !['summary.json','investigations.json'].every((name,i)=>typeof files?.[name]==='string' && files[name]===run.source_hashes[i])) return 'Run files missing from pack';
  // Only the memo, the pack bytes and the hashes this run lists were checked; the rows on screen are a display copy, not rehashed.
  return 'Verified: memo and sealed pack match, and the pack lists this run’s file hashes. The rows shown are not rehashed.';
}

export async function laterSeals(seals, rpc, enabled, fetcher=fetch, sleep=ms=>new Promise(r=>setTimeout(r,ms))) {
  if(!enabled)return {seals:[],note:''};
  try {
    const payers=[...new Set(seals.map(s=>s.fee_payer).filter(Boolean))];
    if(payers.length!==1)throw new Error('Seal payer unavailable');
    const payer=payers[0], known=new Set(seals.map(s=>s.signature)), signal=AbortSignal.timeout(10000);
    const latestSlot=Math.max(...seals.map(s=>s.slot??0));
    const call=async(method,params)=>{
      const response=await fetcher(rpc,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal});
      if(!response.ok)throw new Error('RPC unavailable');
      const data=await response.json();if(data.error || data.result==null)throw new Error('RPC unavailable');
      return data.result;
    };
    const signatures=await call('getSignaturesForAddress',[payer,{limit:100,commitment:'confirmed'}]);
    if(!Array.isArray(signatures))throw new Error('Signatures unavailable');
    const recent=signatures.filter(s=>{
      if(!s.signature || known.has(s.signature) || s.err || s.slot<=latestSlot)return false;
      // The signature list carries each memo: skip other transactions before reading any (public RPC rate limits).
      if(typeof s.memo==='string' && !sealMemo.test(s.memo))return false;
      known.add(s.signature);return true;
    }).slice(0,8);
    const found=[];
    for(const [index,entry] of recent.entries()) {
      if(index && sleep)await sleep(300);
      let tx;
      try { tx=await call('getTransaction',[entry.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'confirmed'}]); }
      catch { continue; } // one unreadable transaction does not hide the others
      const instructions=tx.transaction?.message?.instructions??[];
      const parsed=instructions.filter(i=>i.programId===MEMO_PROGRAM&&typeof i.parsed==='string').map(i=>i.parsed);
      const memos=parsed.length?parsed:(tx.meta?.logMessages??[]).flatMap(line=>{
        const match=/^Program log: Memo \(len \d+\): (".*")$/.exec(line);
        if(!match)return [];try{return [JSON.parse(match[1])];}catch{return [];}
      });
      for(const memo of new Set(memos)) {
        const match=exactSealMemo.exec(memo);
        if(!match)continue;
        const seal={kind:match[1],sha256:match[2],fee_payer:payer};
        if(!verifySeal(tx,seal))continue;
        const time=tx.blockTime??entry.blockTime;
        found.push({...seal,signature:entry.signature,time:time==null?'Not recorded':new Date(time*1000).toISOString()});
      }
    }
    return {seals:found,note:''};
  } catch {return {seals:[],note:'Later seals unavailable.'};}
}

// Change the first significant digit of one field's value inside a file, the way the receipt's "Change one digit" does.
export function changeField(bytes, needle) {
  const pattern = new TextEncoder().encode(needle);
  let at = -1;
  search: for (let i = 0; i <= bytes.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) if (bytes[i + j] !== pattern[j]) continue search;
    at = i;
    break;
  }
  if (at < 0) throw new Error('Field not found.');
  const start = at + new TextEncoder().encode(needle.slice(0, needle.indexOf(':') + 1)).length, end = at + pattern.length;
  const field = changeSignificantDigit(bytes.subarray(start, end)), copy = new Uint8Array(bytes);
  copy.set(field, start);
  return { bytes: copy, value: new TextDecoder().decode(field).replace(/[\s"]/g, '') };
}

const sealedBytes = new Map();
const readSealed = path => {
  if (!sealedBytes.has(path)) sealedBytes.set(path, fetch(new URL(path, import.meta.url), { cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error('Sealed file unavailable.');
    return new Uint8Array(await response.arrayBuffer());
  }).catch(error => { sealedBytes.delete(path); throw error; }));
  return sealedBytes.get(path);
};
const sha256 = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
export const sha256Hex = sha256;
// One shown row against its seal: the row's run file must hash to the digest the sealed pack lists for that wallet,
// and the pack must hash to the digest written in the Solana memo (recorded in daily.json).
export async function sealedRowCheck({ day, wallet, needle }, read = readSealed, changed = false) {
  const days = JSON.parse(new TextDecoder().decode(await read('runs/daily.json')));
  const seal = days.find(entry => entry.day === day)?.seal;
  if (!seal) throw new Error('That run is not sealed.');
  const packBytes = await read(`runs/${seal.file}`), packOk = await sha256(packBytes) === seal.sha256;
  const expected = JSON.parse(new TextDecoder().decode(packBytes)).wallets?.[wallet]?.files?.['investigations.json'];
  let bytes = await read(`runs/sealed/${day}/${wallet}/investigations.json`), value;
  if (changed) ({ bytes, value } = changeField(bytes, needle));
  const digest = await sha256(bytes);
  return { digest, expected, pack: seal.sha256, packOk, match: packOk && digest === expected, value };
}
