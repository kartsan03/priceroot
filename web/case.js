import {escape as e, words, short, number, count, amount, usd, packedUsd, assertPublic} from './data.js';
import {label, tooltip} from './copy.js';
import {link, json, figure, pill, disclosure, tokenName, priceText, priceRaw, pricingMethod, verdict, validatorText,
  validatorSummary, confidence, drawerHeading, drawerPrice, drawerMetric, drawerSteps, evidenceBadges, evidenceList, traceLog, auditLog, developerAudit, sealCheck, verdictPill, displayAmount, displayUsd, eventTime, dataCredit, resultCard, resultDrawers} from './presentation.js';

const omitted = new Set(['raw_rows','rows','nearest','pages','data','attributes','trades','transfers','prices','ohlcv_list','messages','exchanges','evidence','evidence_urls','source_urls','tier']);
function compact(value) {
  if (Array.isArray(value)) return value.map(compact);
  if (!value || typeof value !== 'object') return typeof value==='string'&&value.startsWith('https://')?publicUrl(value):value;
  const out = {};
  for (const [key,item] of Object.entries(value)) {
    if (omitted.has(key) && !(key==='tier' && typeof item==='string')) continue;
    if (key==='pools' && Array.isArray(item)) {
      out.pool_count=item.length;
      // Pool inventories are summaries; identity candidates and their reserve/volume stay intact.
      if (item.some(p=>p && typeof p==='object')) out.pool_candidates=[...item].sort((a,b)=>(b.reserve_usd??0)-(a.reserve_usd??0)).slice(0,3).map(compact);
    } else out[key]=compact(item);
  }
  if ('reserve_usd' in out || 'volume_24h_usd' in out || 'median_usd' in out) out.display={reserve:packedUsd(out.reserve_usd),volume:packedUsd(out.volume_24h_usd),median:packedUsd(out.median_usd)};
  return out;
}
function publicUrl(value) {
  try {
    const url=new URL(value); if(url.protocol!=='https:')return '';
    url.username='';url.password='';url.hash='';
    for (const key of [...url.searchParams.keys()]) if (/key|token|secret|auth/i.test(key)) url.searchParams.delete(key);
    if (!/(^|\.)(coingecko\.com|solscan\.io|geckoterminal\.com)$/.test(url.hostname)) {url.pathname='/';url.search='';}
    return url.href;
  } catch {return '';}
}
function collectEvidence(source) {
  const found=[];
  function walk(value) {
    if (!value || typeof value!=='object')return;
    if (Array.isArray(value)){for(const item of value)walk(item);return;}
    if(value.source_url)found.push({url:value.source_url,fetched_at:value.source_fetched_at??null});
    for (const [key,item] of Object.entries(value)) {
      if(key==='evidence' && Array.isArray(item))found.push(...item);
      else if(key==='evidence_urls' && Array.isArray(item))found.push(...item.map(url=>({url,fetched_at:null})));
      else if(!['raw_rows','nearest','messages','exchanges'].includes(key))walk(item);
    }
  }
  walk(source);
  const items=found.map(item=>({url:publicUrl(item.url),fetched_at:item.fetched_at??null})).filter(item=>item.url);
  return [...new Map(items.filter(item=>item.fetched_at || !items.some(x=>x.url===item.url&&x.fetched_at)).map(item=>[`${item.url}\n${item.fetched_at}`,item])).values()]
    .map(item=>{const url=new URL(item.url);return {...item,endpoint:url.pathname+url.search};});
}
function summary(value,human=false) {
  if (!value || typeof value!=='object')return String(value??'—');
  const keys=['text','query','signature','mint','time','half','window_seconds','kind','status','ok','category','count','observed_count','median_usd','spread','max_offset_seconds','price_usd','low','high','mid_usd','multiplier','accepted','ambiguous','pool_count','pool_list_complete','skipped_scaled_units','verdict','ratio','cause'];
  const parts=keys.filter(k=>value[k]!=null && typeof value[k]!=='object').map(k=>{
    const v=value[k], isUsd=k.includes('usd')||(human&&['low','high'].includes(k));
    const formatted=typeof v==='number' ? (isUsd?(human?usd(v):packedUsd(v)):k.includes('count')?count(v):number(v)) : typeof v==='boolean' ? (v?'yes':'no') : ['mint','signature'].includes(k)?short(v):human?humanInput(v):v;
    return `${words(k)} · ${formatted}`;
  });
  if(value.request)parts.push(summary(value.request,human));
  if(value.candidates)parts.push(`${number(value.candidates.length)} candidates`);
  if(value.failed_checks?.length)parts.push(value.failed_checks.map(words).join(' · '));
  return (human?parts.slice(0,5):parts).join(' / ') || (value.message ? words(value.message.split(':')[0]) : '—');
}
export function primaryMetric(tier, naive) {
  const agent=tier.result_type==='point'?tier.price_usd:tier.result_type==='range'?tier.mid_usd??(tier.band?.[0]+tier.band?.[1])/2:null;
  const hasAgent=Number.isFinite(agent)&&agent>0, hasNaive=Number.isFinite(naive?.value_usd);
  if(hasAgent && hasNaive){const value=naive.value_usd/agent;return {kind:'ratio',value,text:`${number(value)}x`,scope:`naive vs agent${tier.result_type==='range'?' · range':''}`,problem:value>1.2||value<0.83};}
  if(hasAgent)return {kind:'price',value:agent,text:packedUsd(agent),scope:`priced; naive has none${tier.result_type==='range'?' · range':''}`,problem:false};
  return {kind:'cause',value:tier.cause??'evidence_unavailable',text:label('cause',tier.cause??'evidence_unavailable'),scope:hasNaive?'agent refusal · naive price':'agent refusal',problem:true};
}
// Minimum browser port of outputs.ts: decimal rates, formula-safe cells and CRLF rows.
export function caseKoinlyCsv(symbol, time, price) {
  if (!Number.isFinite(price) || price<=0) throw new Error('Invalid custom price');
  const [mantissa,exponent]=String(price).toLowerCase().split('e');
  let rate=mantissa;
  if(exponent) {
    const [integer,fraction='']=mantissa.split('.'), digits=integer+fraction, position=integer.length+Number(exponent);
    rate=position<=0?'0.'+'0'.repeat(-position)+digits:position>=digits.length?digits+'0'.repeat(position-digits.length):digits.slice(0,position)+'.'+digits.slice(position);
  }
  const cell=value=>{let s=String(value??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s;};
  const date=new Date(time).toISOString().slice(0,19).replace('T',' ');
  return {filename:`${String(symbol).replace(/[^A-Za-z0-9_-]/g,'_')}.csv`,content:[['Date','Rate'],[date,rate]].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'};
}
function packTask(source) {
  const request=source.parsed?.request, details=source.tier.details;
  if(source.tier.result_type!=='point' || details?.price_unit!=='UI')return null;
  const event=source.rows?.[0]?.event, time=event?.time??request?.time;
  const trace=source.trace??[],profile=trace.find(t=>t.tool==='token_profile')?.result;
  const context={symbol:profile?.symbol??event?.symbol??request?.ticker,mint:source.mint,time,unit:'per display unit',input_quote_usd:request?.price_usd??null,
    price_usd:source.tier.price_usd,display_price:`$${source.tier.price_usd>=1?source.tier.price_usd.toFixed(2):source.tier.price_usd}`};
  if(request?.kind!=='csv')return {context};
  const match=trace.find(t=>t.tool==='match_row')?.result;
  const near=trace.find(t=>t.tool==='trades_near'&&t.result.accepted&&t.result.median_usd===source.tier.price_usd)?.result;
  const scaled=trace.find(t=>t.tool==='scaled_amount_check')?.result;
  if(!match || !near || scaled?.status!=='ok')return {context};
  const groups=new Map();
  for(const row of near.raw_rows??[]) {
    const a=row.attributes;
    if(Date.parse(a.block_timestamp)!==Date.parse(time) || !Number.isFinite(a.reported_price_usd))continue;
    const key=a.pool_address, values=groups.get(key)??{pool:key,unit:a.reported_price_unit,prices:[]};
    values.prices.push(a.reported_price_usd);groups.set(key,values);
  }
  const pools=[...groups.values()].map(({prices,...pool})=>{
    prices.sort((a,b)=>a-b);const mid=(prices.length-1)/2,price=(prices[Math.floor(mid)]+prices[Math.ceil(mid)])/2;
    return {...pool,price_usd:price,display_price:packedUsd(price),unit:pool.unit==='raw'?'per raw unit':'per display unit'};
  });
  return {context,input:source.input,amount:request.amount,
    candidates:match.candidates.map(c=>({mint:c.mint,status:c.status,matches:c.trades.map(t=>({amount:t.amount,time:t.time,offset_seconds:t.offset_seconds}))})),
    pools,multiplier:scaled.multiplier,display_multiplier:scaled.multiplier.toFixed(9),multiplier_source:'Mint account read over Solana RPC',
    multiplier_evidence:collectEvidence(scaled),count:details.count,seconds:details.max_offset_seconds,pool_count:details.pools.length,
    koinly:caseKoinlyCsv(context.symbol,time,source.tier.price_usd)};
}
export function packCase(entry, source) {
  assertPublic(source);assertPublic(entry);
  const evidence=collectEvidence(source), refs=value=>collectEvidence(value).map(item=>evidence.findIndex(x=>x.url===item.url&&(x.fetched_at===item.fetched_at||!item.fetched_at))).filter(i=>i>=0);
  const tier={...compact(source.tier),tier:source.tier.tier,pool_units:compact(source.tier.details?.pool_units??[])};
  const models=source.model?.exchanges ?? [...(source.triage_model?.exchanges??[]),...(source.rows??[]).flatMap(r=>r.model?.exchanges??[])];
  const modelSteps=models.flatMap((exchange,index)=>{
    const reply=exchange.reply, calls=reply?.message?.tool_calls??[];
    const base={step:index+1,prompt_tokens:reply?.usage?.prompt_tokens??0,completion_tokens:reply?.usage?.completion_tokens??0,cost_usd:reply?.cost_usd??0,latency_ms:reply?.latency_ms??0,error:exchange.error??null};
    const usage=`${count(base.prompt_tokens+base.completion_tokens)} tokens · ${packedUsd(base.cost_usd)} · ${number(base.latency_ms)} ms`;
    if(!calls.length)return [{...base,tool:'reply',arguments:{},reason:reply?.message?.content??exchange.error??'',display:{usage,input:'—'}}];
    return calls.map(call=>{let args;try{args=JSON.parse(call.function.arguments);}catch{args={invalid_arguments:call.function.arguments};}
      return {...base,tool:call.function.name,arguments:compact(args),reason:args.reason??reply.message.content??'',display:{usage,input:summary(args)}};});
  });
  const validator=(source.rows??[]).flatMap(row=>(row.model?.validator_added_checks??[]).map(name=>({name,changed_outcome:row.model.agreement===false && name.startsWith('fetch_trades') && source.trace.some(t=>t.tool==='trades_near'&&t.input?.half===Number(name.split(':')[1])&&t.result?.accepted)})));
  // Match recorded model choices without inventing calls for cached tool results.
  const trace=(source.trace??[]).map((step,index)=>{
    const result=compact(step.result), input=compact(step.input);
    const model=step.tool==='planner'&&step.result?.message==='model tool choice'?modelSteps.find(s=>s.tool===step.result.tool&&s.reason===step.result.reason):null;
    const check=validator.find(c=>step.result?.message===`rule check added: ${c.name}`);
    return {step:index+1,tool:step.tool,input,result,evidence:refs(step.result),reason:model?.reason??step.input?.reason??null,
      ...(model?{model}:{}),...(check?{check}:{}),display:{input:summary(model?.arguments??input),result:summary(result)}};
  });
  const primary=primaryMetric(tier,entry.naive);
  const agent=tier.result_type==='point'?packedUsd(tier.price_usd):tier.result_type==='range'?`${tier.band.map(packedUsd).join(' – ')} range`:label('cause',tier.cause);
  const point=primary.kind==='price'?primary.value:tier.result_type==='point'?tier.price_usd:tier.mid_usd;
  const error=entry.truth?.value_usd>0&&Number.isFinite(point)?Math.abs(point/entry.truth.value_usd-1)*100:null;
  const times=evidence.map(x=>x.fetched_at).filter(Boolean).sort();
  const cg=evidence.filter(x=>new URL(x.url).hostname.endsWith('coingecko.com'));
  const totals=source.model?{prompt_tokens:source.model.prompt_tokens,completion_tokens:source.model.completion_tokens,cost_usd:source.model.cost_usd,latency_ms:source.model.latency_ms}:null;
  const task=packTask(source);
  const candidates=Array.isArray(source.candidates)&&source.candidates.length?compact(source.candidates):undefined;
  const result={id:entry.id,label:entry.label,kind:entry.kind,planner:entry.planner,input:entry.input??source.input,
    wallet:source.wallet??null,mint:source.mint??null,time:source.rows?.[0]?.event.time??source.parsed?.request?.time??null,
    tier,quote:source.quote?compact(source.quote):source.parsed?.request?.kind==='quote'?{verdict:'could_not_determine',ratio:null,quote_source:null}:null,
    ...(candidates?{candidates}:{}),
    trace,validator,model_steps:modelSteps,totals,evidence,naive:entry.naive??null,truth:entry.truth??null,note:entry.note??null,
    ...(task?{task}:{}),primary,agent_error_percent:error,coingecko_calls:cg.length,coingecko_call_basis:'Distinct CoinGecko fetches recorded in evidence; shared coin-list requests and cache hits without evidence are not counted.',
    fetched:{from:times[0]??null,to:times.at(-1)??null},
    display:{agent,naive:packedUsd(entry.naive?.value_usd),truth:packedUsd(entry.truth?.value_usd),error:error==null?'—':`${number(error)}%`,
      tokens:totals?count((totals.prompt_tokens??0)+(totals.completion_tokens??0)):'—',cost:packedUsd(totals?.cost_usd),
      quote_ratio:source.quote?.ratio==null?words(source.quote?.verdict??'could_not_determine'):`${number(source.quote.ratio)}x`}};
  assertPublic(result);
  publicCaseJson(result);
  return result;
}
export function publicCaseJson(value) {
  assertPublic(value);
  // Sandisk's public coin ID contains this substring. JSON escaping preserves that ID
  // and its evidence URL exactly while keeping the literal credential marker absent.
  const text=JSON.stringify(value).replace(/sk-/gi,s=>s.slice(0,2)+'\\u002d');
  if (/x-cg-pro-api-key|Bearer|sk-/i.test(text)) throw new Error('Credential marker in public data');
  if(new TextEncoder().encode(text+'\n').length>150_000)throw new Error(`Packed case ${value.id} exceeds 150 KB`);
  return text+'\n';
}

function humanInput(value) {
  return String(value??'').replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g,time=>eventTime(time.replace(' ','T').replace(/Z?$/,'Z')))
    .replace(/https?:\/\/[^\s]+/g,'[evidence link]')
    .replace(/[1-9A-HJ-NP-Za-km-z]{21,}/g,short)
    .replace(/\$(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi,(_,n)=>usd(n))
    .replace(/(?<![\w$.,])\d+(?:\.\d{6,})|(?<![\w$.,])\d{7,}(?![\w.])/g,n=>amount(n));
}
const caseTime=value=>value?.replace('T',' ').replace(/(?:\.\d+)?Z$/,' UTC');
const poolLink=pool=>link(`https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool)}`,`${short(pool)} ↗`);
const casePrice=tier=>tier.result_type==='refusal'?label('cause',tier.cause):priceText(tier);
function renderCandidates(items) {
  if(!items?.length)return '';
  return disclosure('Candidates and available liquidity',items.map(c=>`<div class="candidate">
    <span>${e(humanInput(c.symbol??c.name??'Candidate'))} <code>${e(short(c.mint??c.address))}</code></span>
    ${c.reserve_usd==null?'':`<small title="${e(c.reserve_usd)}">${usd(c.reserve_usd)} reserve</small>`}
    ${c.volume_24h_usd==null?'':`<small title="${e(c.volume_24h_usd)}">${usd(c.volume_24h_usd)} volume</small>`}</div>`).join(''));
}
export function tryMintInput(input, mint) {
  const s=String(input??'').trim();
  const quote=s.match(/^(\S+)(\s+at\s+\$.*)$/i);
  if(quote)return `${mint}${quote[2]}`;
  return mint;
}
function renderAmbiguousPicks(c) {
  if(c?.tier?.cause!=='ambiguous_input')return '';
  const raw=c.candidates?.length?c.candidates:c.trace?.find(t=>t.tool==='resolve_ticker')?.result?.candidates;
  const items=(raw??[]).filter(x=>x?.mint).sort((a,b)=>(b.reserve_usd??-1)-(a.reserve_usd??-1)).slice(0,5);
  if(!items.length)return '';
  return `<div class="candidate-picks" aria-label="Candidate mints"><p class="candidate-picks-head">Multiple tokens match that ticker. Pick a mint to check it:</p><div class="candidate-picks-list">${items.map(item=>{
    const sym=item.symbol??item.name??'Token', res=item.reserve_usd!=null?` · ${item.display?.reserve??usd(item.reserve_usd)} reserve`:'';
    const next=tryMintInput(c.input,item.mint);
    return `<button type="button" class="rc-btn" data-try-input="${e(next)}" title="${e(item.mint)}">${e(sym)} · <span class="mono">${e(short(item.mint))}</span>${e(res)} — check this one</button>`;
  }).join('')}</div></div>`;
}

const poolDrillCases={
  ai_idle_pool:{
    label:'Thin pool',
    gate:'Trade depth below the floor',
    reason:'The quoted pool looked funded but had no trading volume in 24 hours. Every window had zero qualifying trades for this mint, below the three-trade floor for a point price.',
    decision:'PriceRoot refused to guess. Reason: thin market, fewer than three real trades.'
  },
  llm_ticker_quote:{
    label:'Same-symbol lookalike',
    gate:'Unverified mint mismatch',
    reason:'Two distinct mints used the SNDK ticker. The ticker could refer to the wrong token, so the model could not establish which mint the quote meant.',
    decision:'The model stopped at identity resolution and returned Ambiguous input without estimating a price.'
  }
};

// Method page: the two recorded refusal traps as cards, each linking to its step-by-step replay.
export const refusalProofs=()=>`<div class="mx-proofs">${Object.entries(poolDrillCases).map(([id,x])=>`<article class="mx-proof">
  <div class="mx-proof-top"><span class="rc-mark" aria-hidden="true"><span class="px" data-px="stop"></span></span><div><p class="rc-eyebrow">${e(x.label)}</p><h3>${e(x.gate)}</h3></div><span class="mx-pill" data-status="refused">Refused</span></div>
  <p>${e(x.reason)}</p><p class="mx-proof-decision">${e(x.decision)}</p>
  <a class="rc-link mx-link-start" href="#/case/${id}">Replay this refusal <span aria-hidden="true">↗</span></a></article>`).join('')}</div>`;

export function renderPoolDrill(c,finished=true) {
  const scenario=c&&poolDrillCases[c.id];
  return `<section class="app-section" id="pool-drill" aria-labelledby="pool-drill-title">
    <h2 class="section-title" id="pool-drill-title">Why it refused</h2>
    <nav class="case-actions" aria-label="Refusal scenarios">${Object.entries(poolDrillCases).map(([id,{label}])=>
      `<a href="#/case/${id}"${c?.id===id?' aria-current="page"':''}>${label} ↗</a>`).join('')}</nav>
    ${scenario&&finished?`<p><strong>${scenario.gate}</strong> · ${scenario.reason} ${scenario.decision}</p>`:
      `<p>${scenario?'Step through the recorded checks to reach the refusal.':'Choose a recorded case to see the liquidity or mint check stop the price estimate.'}</p>`}
  </section>`;
}

export function renderCasePicker(catalog,current) {
  return `<nav class="case-picker" aria-label="Recorded cases">${catalog.map(c=>`<a href="#/case/${e(c.id)}" ${c.id===current?'aria-current="page"':''}><span>${e(humanInput(c.label))}</span><span class="meta">${e(words(c.kind))}</span></a>`).join('')}</nav>`;
}
const caseTone=tier=>tier.result_type==='refusal'?'refused':tier.result_type==='range'?'range':'priced';
const caseVerdict=tier=>tier.result_type==='refusal'?'Refused':tier.result_type==='range'?'Range':'Recovered';
export const caseSymbol=c=>c?.task?.context.symbol??c?.trace.find(t=>t.tool==='token_profile')?.result?.symbol??c?.trace.find(t=>t.tool==='parse_input')?.result?.request?.ticker??null;
// A Koinly custom-price row exists only for a single recovered rate.
export function caseKoinlyFile(c) {
  if(c?.task?.koinly)return c.task.koinly;
  if(c?.tier.result_type!=='point' || !c.time)return null;
  try {return caseKoinlyCsv(caseSymbol(c)??'token',c.time,c.tier.price_usd);} catch {return null;}
}
// Recorded cases replay saved responses; only daily runs carry a Solana seal, so the card says which one this is.
const recordedProof=c=>`<div class="rc-proof" data-state="recorded">
  <span class="rc-proof-mark" aria-hidden="true"><span class="px" data-px="receipt"></span></span>
  <span class="rc-proof-text"><span class="rc-proof-label">Recorded evidence</span><span class="rc-proof-value">${c.fetched?.to?`fetched ${e(eventTime(c.fetched.to))}`:'replayed from saved responses'}</span></span>
  <a class="rc-proof-link" href="#/seal">Sealed runs →</a></div>`;
function caseFacts(c) {
  const facts=[], p=c.primary;
  if(c.naive)facts.push(['Naive estimate',`${e(usd(c.naive.value_usd))}${p.kind==='ratio'?` <small>${e(p.text)} the recovered ${c.tier.result_type==='range'?'midpoint':'price'}</small>`:''}`]);
  if(c.quote)facts.push(['Quote check',`${e(words(c.quote.verdict))}${c.quote.ratio!=null?` <small title="${e(c.quote.ratio)}">${e(c.display.quote_ratio)}</small>`:''}`]);
  if(c.tier.result_type!=='refusal')facts.push(['Method',e(label('tier',c.tier.tier))]);
  facts.push(['Evidence',`${e(count(c.coingecko_calls))} CoinGecko ${c.coingecko_calls===1?'call':'calls'}`]);
  return facts.slice(0,3);
}
const caseActions=(koinly=false)=>`${koinly?'<button type="button" class="rc-btn dark" data-case-koinly title="Koinly: Settings → Custom prices → choose the token → upload. One token per file.">Koinly CSV</button>':''}<button type="button" class="rc-btn" data-case-details>Case details ↗</button>`;
export function renderTask(c,includeAudit=true) {
  const t=c.task;if(!t?.koinly)return '';
  return `<section class="case-metrics rc-wrap" aria-label="Missing trade price task">${resultCard({
    mark:'tag',eyebrow:`Recorded case · ${e(eventTime(t.context.time))}`,title:'Recover a missing<br>trade price.',
    name:`A ${e(t.context.symbol)} row the tax tool left at $0`,tone:'priced',verdictText:'Recovered',
    figure:{value:e(displayUsd(t.context.price_usd)),raw:t.context.price_usd,unit:`per ${e(t.context.symbol)}`},
    why:`Median of ${e(t.count)} trades within ${e(t.seconds)} s across ${e(t.pool_count)} pools. The row matched its mint by amount and time, and every pool price was put in the same unit first.`,
    facts:[...(c.naive?[['Naive estimate',`${e(usd(c.naive.value_usd))} <small>${e(c.primary.text)} the recovered price</small>`]]:[]),
      ['Amount',`${e(amount(t.amount))} ${e(t.context.symbol)}`],['Evidence',`${e(count(c.coingecko_calls))} CoinGecko ${c.coingecko_calls===1?'call':'calls'}`]].slice(0,3),
    proof:recordedProof(c),actions:caseActions(true)})}</section>
    ${includeAudit?developerAudit(taskAudit(c)):''}`;
}
function taskAudit(c){
  const t=c.task;
  if(!t?.koinly)return '';
  return `<div class="task-technical"><div class="task-input"><span class="meta">Tax-tool input · price missing</span><code>${e(t.input)}</code></div>
    <div class="task-identity"><span class="meta">Ticker → mint · ${e(t.context.symbol)}</span>${t.candidates.map(candidate=>`<div class="task-candidate${candidate.status==='matched'?' matched':''}"><code>${e(candidate.mint)}</code><span>${candidate.status==='matched'?'Amount and time match':e(words(candidate.status))}</span></div>`).join('')}</div>
    <div><span class="meta">Display multiplier</span> <span title="${e(t.multiplier)}">${amount(t.multiplier)} · ${e(t.multiplier_source)}</span> ${t.multiplier_evidence.length?evidenceBadges(t.multiplier_evidence):''}</div>
    <div class="scroll"><table class="task-pools"><caption>Pools at the event second · ${e(caseTime(t.context.time))}</caption><thead><tr><th>Pool</th><th>Price unit</th><th>Median price (USD)</th></tr></thead><tbody>${t.pools.map(pool=>`<tr><td class="mono">${poolLink(pool.pool)}</td><td>${e(pool.unit)}</td><td title="${e(pool.price_usd)}">${usd(pool.price_usd)}</td></tr>`).join('')}</tbody></table></div>
    ${c.naive?`<div class="recovery-baseline"><span>${figure(usd(c.naive.value_usd),c.naive.value_usd,'naive price')} · ${e(c.primary.text)} the recovered price</span><small>Naive mixes per-raw-unit and per-display-unit pools</small></div>`:''}
    ${c.truth?`<div class="task-reference"><span>${figure(usd(c.truth.value_usd),c.truth.value_usd,'reference price')} · reference coin price</span><small>${e(humanInput(c.truth.source))}</small></div>`:''}
    </div>`;
}
export function renderCase(c,visible=c?.trace.length??0) {
  if(!c)return '<p class="empty">No recorded case available.</p>';
  const steps=c.trace.slice(0,visible), context=c.task?.context, refused=c.tier.result_type==='refusal', koinly=caseKoinlyFile(c);
  const card=c.task?.koinly?renderTask(c,false):`<section class="case-metrics rc-wrap" aria-label="Case result">${resultCard({
    mark:refused?'stop':'tag',eyebrow:`${c.id==='try'?'Your input':'Recorded case'}${c.time?` · ${e(eventTime(c.time))}`:''}`,
    title:e(humanInput(c.label)),tone:caseTone(c.tier),verdictText:caseVerdict(c.tier),
    figure:refused?{value:'No price',unit:e(label('cause',c.tier.cause))}:{value:e(casePrice(c.tier)),raw:priceRaw(c.tier),unit:e(context?.unit??'USD')},
    why:e(verdict(c.tier)),
    extra:`${context?`<div class="scaled-context"><span>${e(context.symbol)} · ${e(eventTime(context.time))}</span>${context.input_quote_usd!=null?`<span>Input quote · <span title="${e(context.input_quote_usd)}">${e(displayUsd(context.input_quote_usd))}</span></span>`:''}</div>`:''}${renderAmbiguousPicks(c)}`,
    facts:caseFacts(c),proof:recordedProof(c),actions:caseActions(false)})}</section>`;
  const replay=`${Object.hasOwn(poolDrillCases,c.id)?renderPoolDrill(c,visible>=c.trace.length):''}
    <div class="replay-head"><div><strong>Replay the investigation</strong><span class="meta">${e(c.planner)} planner · ${c.id==='try'?'live':'recorded'}</span></div>
      <div class="replay"><button type="button" data-next title="Step-by-step replay (Space or right arrow)">Next</button><button type="button" data-all>All</button></div></div>
    <ol class="case-trace" aria-label="Recorded tool trace">${steps.map(t=>{
      const title=words(t.tool==='planner'&&t.result.tool?t.result.tool:t.tool);
      const result=summary(t.result,true);
      return `<li class="case-step"><span class="step-number">${e(t.step)}</span><div><strong>${e(title)}</strong>
        ${t.check?`<small>${pill(t.check.changed_outcome?'Validator changed the result':'Validator check',t.check.changed_outcome)}</small>`:''}</div>
        <div>${result==='—'?'':`<span>${e(result)}</span>`}${renderCandidates(t.result?.candidates??t.result?.pool_candidates)}${t.evidence.length?`<details class="trace-evidence"><summary class="meta">Sources</summary>${evidenceBadges(t.evidence.map(i=>c.evidence[i]))}</details>`:''}</div></li>`;
    }).join('')}</ol>
    ${visible>=c.trace.length?disclosure('Evidence URLs',evidenceList(c.evidence)):''}`;
  const audit=`${context?.time?`<p class="meta">Event time · ${e(caseTime(context.time))}</p>`:''}
      <p class="case-input"><span class="meta">Input</span> ${e(c.input)}</p>
      ${taskAudit(c)}
      ${c.truth?`<div class="task-reference"><span class="meta">Reference price</span> ${figure(usd(c.truth.value_usd),c.truth.value_usd,'reference price')} <small>${e(c.display.error)} agent error</small></div>`:''}
      ${c.totals?`<p class="meta">${e(c.display.tokens)} model tokens · <span title="${e(c.totals.cost_usd)}">${usd(c.totals.cost_usd)}</span></p>`:''}
      ${c.tier.pool_units.length?disclosure('Pool units · reported price and unit',`<div class="scroll"><table class="units"><caption>Pool units</caption><thead><tr><th scope="col">Pool</th><th scope="col">Unit</th><th scope="col">Median (USD)</th></tr></thead><tbody>${c.tier.pool_units.map(u=>`<tr><th scope="row" class="mono">${poolLink(u.pool)}</th><td>${e(u.unit)}</td><td title="${e(u.median_usd)}">${usd(u.median_usd)}</td></tr>`).join('')}</tbody></table></div>`):''}
      ${c.model_steps.length?disclosure('Model steps · tool choices and usage',c.model_steps.map(s=>`<div class="model-step"><span>${e(s.step)} · ${e(words(s.tool))}</span><span>${e(summary(s.arguments,true))}</span><span class="meta">${count(s.prompt_tokens+s.completion_tokens)} tokens · ${usd(s.cost_usd)} · ${number(s.latency_ms)} ms</span></div>`).join('')):''}
      <pre class="rc-json">${json({input:c.input,tier:c.tier})}</pre>`;
  const csv=koinly?`<p class="rc-note">One row for Koinly’s custom prices: the event second and the recovered rate. Settings → Custom prices → choose the token → upload.</p>
      ${c.task?.koinly?`<pre class="rc-csv">${e(koinly.content)}</pre>`:''}
      <button type="button" class="rc-btn dark" data-case-koinly>Download ${e(koinly.filename)}</button>`
    :`<p class="rc-note">${refused?'No Koinly row. A refused price stays flagged for review instead of becoming a number.':'No Koinly row. A range is not a single rate, so it stays flagged for review.'}</p>`;
  // A recovered task already carries the Koinly button on its card; the drawer is only for cases without one.
  return `${card}${resultDrawers([
    {id:'case-replay',title:'Evidence',note:'trace, pools and sources',body:replay,cls:'replay-log'},
    {id:'case-audit',title:'Audit JSON',note:'full precision',body:audit},
    c.task?.koinly?null:{id:'case-koinly',title:'Koinly CSV',note:koinly?koinly.filename:'no row',body:csv}])}`;
}
export function renderCaseDrawer(c,seal=null) {
  const {tier,trace,evidence,model_steps,validator:added=[],...record}=c;
  const request=trace.find(t=>t.tool==='parse_input')?.result.request;
  const profile=trace.find(t=>t.tool==='token_profile')?.result;
  const classification=trace.find(t=>t.tool==='classify_transaction')?.result;
  const match=trace.find(t=>t.tool==='match_row')?.result;
  const agreement=trace.find(t=>typeof t.result?.agreement==='boolean')?.result.agreement;
  const memo=trace.some(t=>t.tool==='planner'&&t.result?.message?.startsWith('memo replaced'));
  const checkInfo=validatorSummary(added.map(check=>check.name),memo?true:undefined);
  const validator=validatorText(agreement,c.planner);
  const token=c.task?.context.symbol??profile?.symbol??request?.ticker;
  const classified=classification?.category?`${words(classification.category)}${classification.escalate!=null?` · review ${classification.escalate?'yes':'no'}`:''}`:
    match?.candidates?.some(candidate=>candidate.status==='matched')?'Matched the token by amount and time':request?.kind?`${words(request.kind)} input`:'Recorded input';
  const pricing=tier.result_type==='refusal'?`Refused${tier.cause?` · ${label('cause',tier.cause)}`:''}`:pricingMethod(tier);
  const reference=c.truth?.value_usd, quote=c.task?.context.input_quote_usd??request?.price_usd, quantity=c.task?.amount??request?.amount;
  const drill=Object.hasOwn(poolDrillCases,c.id)?poolDrillCases[c.id]:null;
  return `${drawerHeading(token||c.mint?tokenName(token,c.mint):humanInput(c.label),tier,c.time?eventTime(c.time):'Case investigation')}
    ${drawerPrice(tier)}
    <p class="rule">${e(verdict(tier))}</p>
    <div class="drawer-metrics">
      ${quote!=null?drawerMetric('Input quote (USD)',figure(displayUsd(quote),quote,'input quote'),c.quote?words(c.quote.verdict):'','blue'):
        reference!=null?drawerMetric('Reference price (USD)',figure(displayUsd(reference),reference,'reference price'),humanInput(c.truth.source),'blue'):
        quantity!=null?drawerMetric('Amount',`<span title="${e(quantity)}">${e(displayAmount(quantity))}</span>`,'Tokens','blue'):''}
      ${drawerMetric('Outcome',e(label('tier',tier.tier)),confidence(tier))}
      ${drawerMetric('Validator',agreement===false?pill(validator,true):e(validator),agreement===false?`Rules chose ${label('tier',tier.tier).toLowerCase()}`:'')}
    </div>
    ${drawerSteps(drill?[['Classified',classified],[drill.gate,drill.reason],['Refused',drill.decision]]:
      [['Classified',classified],['Priced',pricing],['Validator',checkInfo||validator]])}
    <h3>Evidence sources</h3>${evidenceBadges(evidence,request?.signature)}
    ${sealCheck(seal,'Try the integrity check on the published evaluation file.')}
    ${auditLog(c.coingecko_calls??0,trace,`
      <h3>Reason</h3><p>${e(tier.reason)}</p>
      <h3>Evidence URLs</h3>${evidenceList(evidence)}
      <h3>Tool trace</h3>${traceLog(trace)}
      ${model_steps.length?`<details class="audit-section"><summary>Recorded model steps</summary><pre>${json(model_steps)}</pre></details>`:''}
      <details class="audit-section"><summary>Full-precision case record</summary><pre>${json({...record,tier,validator:added})}</pre></details>
    `)}`;
}
