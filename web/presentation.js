import {escape as e, short, count, number, usd, amount} from './data.js';
import {label, tooltip} from './copy.js';
import {sprite} from './pixel.js';

const safeUrl=url=>{try {return new URL(url).protocol==='https:' ? url : '#';} catch {return '#';}};
export const link=(url,text,cls='')=>`<a class="${cls}" href="${e(safeUrl(url))}" target="_blank" rel="noreferrer">${e(text)}</a>`;
export const json=value=>e(JSON.stringify(value,null,2));
export const copyButton=(value,name)=>value==null?'':`<button type="button" class="copy-button" data-copy="${e(value)}" aria-label="Copy ${e(name)}" title="Copy ${e(name)}">Copy</button>`;
export const figure=(shown,raw,name)=>`<span class="figure"><span class="figure-number"${raw==null?'':` title="${e(raw)}"`}>${e(shown)}</span>${copyButton(raw,name)}</span>`;
export const verdictPill=tier=>`<span class="verdict-pill ${tier.result_type==='refusal'?'refused':tier.tier==='nearest_trades'?'nearest':'priced'}">${e(tier.result_type==='refusal'?'Refused':label('tier',tier.tier))}</span>`;
export const pill=(text,problem=false)=>`<span class="${problem?'pill problem':'pill'}">${e(text)}</span>`;
export const bar=(value,max=1,tone='')=>`<span class="proportion ${tone}" aria-hidden="true"><span style="--share:${max>0 && Number.isFinite(value)?Math.min(1,Math.max(0,value/max)):0}"></span></span>`;
export const disclosure=(summary,body,cls='')=>`<details class="disclosure ${cls}"><summary>${e(summary)}</summary>${body}</details>`;
export const tokenName=(symbol,mint)=>symbol && symbol!==mint ? short(symbol) : short(mint) || 'Unknown token';

const utcClock=new Intl.DateTimeFormat('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'UTC'});
export function eventTime(value) {
  const time=Date.parse(value);
  return Number.isFinite(time)?`${utcClock.format(time)} UTC`:'Time unavailable';
}
const compactNumber=new Intl.NumberFormat('en-US',{notation:'compact',maximumSignificantDigits:4});
const tooManyDigits=text=>text.replace(/[^0-9]/g,'').replace(/^0+/,'').length>6;
export const displayAmount=value=>{
  const shown=amount(value);
  return tooManyDigits(shown)?compactNumber.format(value):shown;
};
export const displayUsd=value=>{
  const shown=usd(value);
  return tooManyDigits(shown)?`${Number(value)<0?'−':''}$${compactNumber.format(Math.abs(value))}`:shown;
};

export function priceText(tier,price=tier.price_usd) {
  if(tier.result_type==='range' && tier.band?.length)return `${tier.band.map(displayUsd).join(' – ')}`;
  return tier.result_type==='point'?displayUsd(price):'—';
}
export function priceRaw(tier,price=tier.price_usd) {
  return tier.result_type==='range'?tier.band?.join(' – '):tier.result_type==='point'?price:null;
}
export function pricingMethod(tier,hasTransfer=false) {
  const d=tier.details??{};
  switch(tier.tier) {
    case 'exact_trade': return 'the trade in the same transaction';
    case 'counter_leg': return 'what changed hands on the other side of the transaction';
    case 'nearest_trades': return `the median of ${d.count==null?'nearby trades':`${count(d.count)} trades`}${d.max_offset_seconds==null?'':` within ${number(d.max_offset_seconds)} s${hasTransfer?' of the transfer':' of the event'}`}`;
    case 'candle_range': return `the low and high of the ${['hour','minute','day'].includes(d.interval)?`${d.interval}-long `:''}price candle covering the event`;
    default: return '';
  }
}
export function verdict(tier,{price=tier.price_usd,hasTransfer=false}={}) {
  const method=pricingMethod(tier,hasTransfer),shown=priceText(tier,price);
  if(tier.result_type==='refusal') {
    const cause=tooltip('cause',tier.cause);
    if(tier.cause==='not_indexed')return 'I couldn’t price this row because the token was missing from the index.';
    return cause? `I couldn’t give a price because ${cause[0].toLowerCase()+cause.slice(1)}` : 'I couldn’t determine a price from the available evidence.';
  }
  const source=method?` from ${method}`:'';
  if(tier.result_type==='range')return `I found a price range${shown==='—'?'':` of ${shown}`}${source}.`;
  return `I priced this${shown==='—'?'':` at ${shown}${tier.details?.price_unit==='UI'?' per display unit':''}`}${source}${hasTransfer&&tier.tier==='nearest_trades'?', with this transaction excluded':''}.`;
}
export function validatorText(agreement,planner='fixed') {
  return agreement===true?'Model matched':agreement===false?'Model overridden':planner==='llm'?'Model result':'Fixed rules';
}
export function validatorSummary(checks,memoReplaced) {
  const known={fetch_candles:'price candles',check_pools:'pool coverage',fetch_trades:'nearby trades',counter_leg:'other side of the transaction'};
  const names=[...new Set(checks.map(check=>known[check.split(':')[0]]))].filter(Boolean);
  return [
    checks.length?`Added ${count(checks.length)} ${checks.length===1?'check':'checks'}${names.length?` (${names.join(', ')})`:''}`:'',
    memoReplaced===true?'Replaced the memo':memoReplaced===false?'Kept the memo':'',
  ].filter(Boolean).join(' · ');
}
export const confidence=tier=>Number.isFinite(tier.confidence)&&tier.result_type!=='refusal'?`${number(tier.confidence*100)}% confidence`:'';
export const drawerHeading=(title,tier,caption='')=>`<div class="drawer-heading"><div>${caption?`<p class="meta">${e(caption)}</p>`:''}<div class="drawer-title-line"><h2 id="drawer-title">${e(title)}</h2>${verdictPill(tier)}</div></div><button type="button" id="close-drawer" autofocus>Close</button></div>`;
export const drawerMetric=(title,body,note='',tone='')=>`<div class="drawer-metric ${tone}"><div class="meta">${e(title)}</div><div class="drawer-metric-value">${body}</div>${note?`<small>${e(note)}</small>`:''}</div>`;
export const drawerPrice=tier=>tier.result_type==='refusal'?'':`<div class="drawer-price">${figure(priceText(tier),priceRaw(tier),'price')}<span class="meta">USD${tier.details?.price_unit==='UI'?' per display unit':''}</span></div>`;
export const developerAudit=body=>`<details class="audit-log"><summary>Developer audit log</summary><div class="audit-body">${body}</div></details>`;
const mcpSmokeRequest={jsonrpc:'2.0',id:1,method:'tools/list'};
export const mcpSmokeCard=()=>`<details class="mcp-smoke">
  <summary>MCP JSON-RPC smoke request</summary>
  <p><code>POST /api/mcp</code></p>
  <code class="mcp-request">${e(JSON.stringify(mcpSmokeRequest))}</code>
  <p>Lists tool schemas without calling a pricing tool.</p>
  <button type="button" class="mcp-run" data-mcp-smoke>Run smoke check</button>
  <output role="status"></output>
</details>`;
export async function runMcpSmoke(button) {
  const output=button.parentElement.querySelector('output');
  button.disabled=true;
  output.textContent='Checking tool discovery…';
  try {
    const response=await fetch('/api/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(mcpSmokeRequest),signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw new Error('HTTP error');
    const result=await response.json();
    const tools=['defensible_price','check_quote'];
    if(result.jsonrpc!=='2.0'||result.id!==mcpSmokeRequest.id||result.error||!Array.isArray(result.result?.tools)||
      !tools.every(name=>result.result.tools.some(tool=>tool?.name===name&&tool.inputSchema?.type==='object'))) {
      throw new Error('Unexpected tool list');
    }
    output.textContent=`HTTP ${response.status} · ${tools.join(' · ')}`;
  } catch {
    output.textContent='Could not confirm tool discovery.';
  } finally {button.disabled=false;}
}
export const sealCheck=(seal,caption,heading='Solana tamper check')=>seal?`<article class="seal-check">
  <div class="seal-check-heading"><span class="eyebrow">Solana mainnet</span><h3>${e(heading)}</h3><p>${e(caption)}</p></div>
  <div class="verification"><button type="button" data-verify="${e(seal.signature)}">Verify seal</button>
    <button type="button" data-tamper="${e(seal.signature)}" aria-pressed="false">Change one digit</button>
    <output role="status" aria-live="polite">Ready to check</output></div>
    ${heading==='Solana tamper check'?mcpSmokeCard():''}</article>`:'';
export const drawerSteps=steps=>`<ol class="drawer-steps" aria-label="Decision in three steps">${steps.map(([title,text])=>`<li><strong>${e(title)}</strong><span>${e(text)}</span></li>`).join('')}</ol>`;

function evidenceKind(path) {
  if(/\/wallets\/[^/]+\/transfers$/.test(path))return 'Wallet transfers';
  if(/\/wallets\/[^/]+\/trades$/.test(path))return 'Wallet trades';
  if(/\/tokens\/[^/]+(?:\/info)?$/.test(path))return 'Token info';
  if(/\/search\/pools$/.test(path))return 'Pool search';
  if(/\/tokens\/[^/]+\/pools$/.test(path))return 'Pool list';
  if(/\/trades(?:\/|$)/.test(path))return 'Pool trades';
  if(/\/ohlcv(?:\/|$)/.test(path))return 'Price candles';
  if(/\/coins\/list$/.test(path))return 'Coin list';
  if(/\/coins\/[^/]+\/(?:market_chart|history)(?:\/|$)/.test(path))return 'Coin price history';
  if(/\/(?:token|account)\/[^/]+$/.test(path))return 'Mint account';
  return 'Other evidence';
}
export function evidenceBadges(evidence,signature) {
  const groups=new Map(),poolListUrls=new Set();
  let transaction=Boolean(signature),poolPage=false;
  for(const item of evidence) {
    let url;
    try {url=new URL(item.url);} catch {continue;}
    const path=url.pathname;
    const tx=url.hostname==='solscan.io' && path.startsWith('/tx/');
    const pool=path.match(/\/(?:networks\/)?solana\/pools\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:\/|$)/)?.[1];
    if(tx){transaction=true;continue;}
    if(pool && url.hostname.endsWith('geckoterminal.com')){poolPage=true;continue;}
    const kind=evidenceKind(path),group=groups.get(kind)??{n:0};
    if(kind==='Pool list'){
      const page=`${path}?page=${url.searchParams.get('page')??'1'}`;
      if(poolListUrls.has(page))continue;
      poolListUrls.add(page);
    }
    group.n++;
    groups.set(kind,group);
  }
  const badges=[...groups].map(([kind,{n}])=>{
    const caption=kind==='Pool list'?`Pool list · ${count(n)} ${n===1?'page':'pages'}`:`${kind}${n>1?` · ${count(n)}`:''}`;
    return pill(caption);
  });
  if(poolPage)badges.push(pill('Pool page'));
  if(transaction)badges.push(pill('Solscan tx'));
  return badges.length?`<div class="evidence-badges">${badges.join('')}</div>`:'<p class="meta">No evidence recorded.</p>';
}
export const evidenceList=items=>items.map(item=>`<div class="evidence-row">${link(item.url,item.url)}<small>Fetched · ${e(item.fetched_at??'Not recorded')}</small></div>`).join('') || '<p class="meta">No evidence recorded.</p>';
export const traceLog=steps=>steps.map(t=>`<details class="trace-step"><summary>${e(t.step)} · ${e(t.tool==='planner'?(t.result?.tool??'Validator'):t.tool)}${t.tool==='planner'&&t.result?.message?` · ${e(t.result.message)}`:''}</summary><pre>${json(t)}</pre></details>`).join('');
export const auditLog=(apiCalls,steps,body)=>`<details class="audit-log"><summary>Developer audit log · ${count(apiCalls)} API ${apiCalls===1?'call':'calls'} · ${count(steps.length)} ${steps.length===1?'step':'steps'} · raw JSON</summary><div class="audit-body">${body}</div></details>`;

const githubUrl='https://github.com/kartsan03/priceroot';
const NAV=[['overview','./','overview'],['case','app.html','price checker'],['seal','app.html#/seal','verify proof'],['method','app.html#/method','how it works']];
export const themeToggle=()=>`<button type="button" class="theme-toggle" id="theme" title="Toggle theme (t)" aria-label="Toggle dark theme" aria-pressed="false">dark</button>`;
export function studioHeader(active='overview') {
  const links=NAV;
  const icon=`<span class="app-icon" aria-hidden="true"><span class="px" data-px="tag" data-mono="#ffffff">${sprite('tag',{mono:'#ffffff'})}</span></span>`;
  return `<a class="wordmark" href="./" aria-label="PriceRoot home">${icon}priceroot</a>
    <nav class="studio-nav" aria-label="Main">${links.map(([id,url,name])=>`<a href="${url}" id="${id}-link"${id===active?' aria-current="page"':''}>${name}</a>`).join('')}
    ${themeToggle()}<a class="nav-pill" href="${githubUrl}">github</a></nav>
    <details class="nav-menu"><summary aria-label="Menu"><span></span></summary><div class="nav-sheet">
      ${links.map(([,url,name])=>`<a href="${url}">${name}</a>`).join('')}<a href="app.html#/run">daily runs</a><a href="${githubUrl}">github</a></div></details>`;
}

// The app header: brand, four destinations, and the theme switch (kept static in app.html so it survives re-renders).
export function appHeader(active) {
  const links=NAV;
  const icon=`<span class="app-icon" aria-hidden="true"><span class="px" data-px="tag" data-mono="#ffffff">${sprite('tag',{mono:'#ffffff'})}</span></span>`;
  return `<a class="wordmark" href="./" aria-label="PriceRoot home">${icon}priceroot</a>
    <nav class="studio-nav app-nav" aria-label="Main">${links.map(([id,url,name])=>`<a href="${url}" id="${id}-link"${id===active?' aria-current="page"':''}>${name}</a>`).join('')}</nav>
    <a class="nav-pill app-github" href="${githubUrl}">github</a>
    <details class="nav-menu"><summary aria-label="Menu"><span></span></summary><div class="nav-sheet">
      ${links.map(([,url,name])=>`<a href="${url}">${name}</a>`).join('')}<a href="app.html#/run">daily runs</a><a href="${githubUrl}">github</a></div></details>`;
}

// One calm result: what happened, one figure, why, three facts, the data credit and the proof. Callers pass escaped HTML.
// The token mark is a placeholder painted after render, so rendered cases carry no inline SVG.
export function resultCard({mark='tag',eyebrow='',title,titleTag='h1',name='',tone,verdictText,figure=null,why='',extra='',facts=[],proof='',actions=''}) {
  return `<article class="rc" data-tone="${e(tone)}">
    <header class="rc-head">
      <span class="rc-mark" aria-hidden="true"><span class="px" data-px="${e(mark)}"></span></span>
      <div class="rc-id">${eyebrow?`<p class="rc-eyebrow">${eyebrow}</p>`:''}<${titleTag} class="rc-title">${title}</${titleTag}>${name?`<p class="rc-name">${name}</p>`:''}</div>
      <span class="rc-verdict" data-tone="${e(tone)}">${e(verdictText)}</span>
    </header>
    ${figure?`<div class="rc-figure"><span class="rc-value" data-figure${figure.raw!=null?` title="${e(figure.raw)}"`:''}>${figure.value}</span>${figure.unit?`<span class="rc-unit">${figure.unit}</span>`:''}</div>`:''}
    ${why?`<p class="rc-why">${why}</p>`:''}
    ${extra}
    ${facts.length?`<dl class="rc-facts">${facts.map(([term,value])=>`<div><dt>${e(term)}</dt><dd>${value}</dd></div>`).join('')}</dl>`:''}
    <p class="rc-credit">${dataCredit()}</p>
    ${proof}
    ${actions?`<div class="rc-actions">${actions}</div>`:''}
  </article>`;
}
// The raw layers sit behind closed drawers under the card.
export const resultDrawers=drawers=>`<div class="rc-drawers">${drawers.filter(Boolean).map(({id,title,note='',body,cls=''})=>
  `<details class="rc-drawer ${cls}" id="${e(id)}"><summary><span class="rc-drawer-title">${e(title)}</span>${note?`<span class="rc-drawer-note">${e(note)}</span>`:''}</summary><div class="rc-drawer-body">${body}</div></details>`).join('')}</div>`;

// Inline attribution for every place that shows market data.
export const dataCredit=()=>`<a class="data-credit" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data provided by CoinGecko</a><span class="data-also"><span class="credit-dot" aria-hidden="true">·</span> pools via <a href="https://www.geckoterminal.com/" target="_blank" rel="noreferrer">GeckoTerminal</a></span>`;
export function placeCredits(root=document) {
  for(const node of root.querySelectorAll('[data-credit]'))node.outerHTML=dataCredit();
}

export function studioFooter() {
  const footer=document.querySelector('.ascii-footer');
  const col=(title,items)=>`<div class="foot-col"><h2>${title}</h2><ul>${items.map(([href,text])=>`<li><a href="${href}">${text}</a></li>`).join('')}</ul></div>`;
  footer.innerHTML=`<div class="foot">
    <div class="foot-brand"><a class="wordmark" href="./"><span class="app-icon" aria-hidden="true"><span class="px">${sprite('tag',{mono:'#ffffff'})}</span></span>priceroot</a>
      <p>solana token prices at the second they moved, or a clear refusal. published runs sealed on mainnet; live quotes and recoveries get a SHA-256 receipt.</p>
      <a class="data-credit" href="https://www.coingecko.com/en/api" rel="noreferrer">Data provided by CoinGecko</a></div>
    ${col('product',[['./#demo','live demo'],['app.html#/case','price checker'],['app.html#/run','daily runs'],['app.html#/method','how it works']])}
    ${col('proof',[['app.html#/seal','verify a proof'],['app.html#/case/ai_idle_pool','a refusal'],['./#benchmarks','benchmark'],['app.html#/run','fresh wallets']])}
    ${col('data',[['https://www.coingecko.com/en/api','coingecko api'],['https://www.geckoterminal.com/','geckoterminal'],['https://solscan.io/','solscan'],['app.html#/method','how it decides']])}
    ${col('studio',[[githubUrl,'source'],[`${githubUrl}#readme`,'readme'],['https://youtu.be/_-z64BaKc1o','81s demo'],['https://cryptobebra.xyz','cryptobebra.xyz'],['https://cryptobebra.xyz/privacy','privacy'],['https://cryptobebra.xyz/terms','terms']])}
    <p class="colophon">made at cryptobebra studio. market data from the coingecko api and geckoterminal; seals on solana mainnet.</p>
  </div>`;
}

export const bayer=(x,y)=>[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5][(y&3)*4+(x&3)]/16;
const motion=()=>matchMedia('(prefers-reduced-motion: reduce)');
const fract=value=>value-Math.floor(value);
const random=seed=>fract(Math.sin(seed*127.1+311.7)*43758.5453);
const spring=(t,strength=7)=>t>=1?0:Math.sin(t*11)*Math.exp(-strength*t);
export function canvasScene(canvas,draw,{continuous=false}={}) {
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const reduced=motion();
  let width=0,height=0,frame=0,visible=false,burst=null,elapsed=0,previous=0;
  let pointer=null;
  function paint(now) {
    frame=0;
    if(!canvas.isConnected){observer.disconnect();resize.disconnect();return;}
    if(!width||!height)return;
    elapsed+=previous&&!reduced.matches?Math.min(50,now-previous):0;
    previous=now;
    const age=burst?(now-burst.time)/950:1;
    if(age>=1){burst=null;delete canvas.dataset.motion;}
    draw(ctx,width,height,elapsed,pointer,burst,reduced.matches?0:spring(Math.max(0,age),3.7));
    if((continuous&&visible&&!reduced.matches)||burst)queue();
  }
  function queue() { if(!frame)frame=requestAnimationFrame(paint); }
  const resize=new ResizeObserver(([entry])=>{
    ({width,height}=entry.contentRect);
    const scale=Math.min(2,window.devicePixelRatio||1);
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx.setTransform(scale,0,0,scale,0,0);queue();
  });
  const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)queue();});
  resize.observe(canvas);observer.observe(canvas);
  const local=event=>{
    const rect=canvas.getBoundingClientRect();
    return {x:event.clientX-rect.left,y:event.clientY-rect.top};
  };
  canvas.addEventListener('pointermove',event=>{pointer=local(event);queue();});
  canvas.addEventListener('pointerleave',()=>{pointer=null;queue();});
  return {
    render:queue,
    burst(origin) {
      if(!reduced.matches){burst={...(origin??{x:width/2,y:height/2}),time:performance.now()};canvas.dataset.motion='burst';}
      queue();
    },
  };
}

export function observeBars(root) {
  const charts=root.querySelectorAll('.paired-comparison, .run-stats');
  if(!charts.length || typeof IntersectionObserver==='undefined')return null;
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){entry.target.classList.add('in-view');observer.unobserve(entry.target);}
  },{threshold:.18});
  charts.forEach(chart=>observer.observe(chart));
  return observer;
}

export function pairedBars(pair,keys=['median','share_gt_20']) {
  if(!(pair?.n>0)||pair.agent?.n!==pair.n||pair.naive?.n!==pair.n)return '';
  const measures=[['Median error','median'],['Rows more than 20% off','share_gt_20']].filter(([,key])=>
    keys.includes(key)&&['agent','naive'].every(arm=>Number.isFinite(pair[arm][key])&&pair[arm].display?.[key]));
  return measures.map(([name,key])=>{
    const max=Math.max(pair.agent[key],pair.naive[key]);
    return `<div class="paired-comparison" aria-label="${name}, same ${e(pair.display_n)} rows"><h3>${name}</h3>${['agent','naive'].map(arm=>`<div class="paired-arm" data-n="${e(pair.n)}"><span>${arm==='agent'?'PriceRoot':'Hourly close'} <small>n = ${e(pair.display_n)}</small></span><strong>${e(pair[arm].display[key])}</strong>${bar(pair[arm][key],max,arm==='agent'?'positive':'neutral')}</div>`).join('')}</div>`;
  }).join('');
}
