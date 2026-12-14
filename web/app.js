import {escape as e, words, short, count, usd, packRun} from './data.js';
import {verifySavedSeal, verifyDailySeal, laterSeals, checkSealBytes, sealedRowCheck, changeOneDigit, sealFileUrl, sha256Hex, sealSteps} from './seal.js';
import {RPC_URL, LIVE_SEALS} from './config.js';
import {label, tooltip} from './copy.js';
import {packCase, renderCase, renderCasePicker, renderCaseDrawer, refusalProofs, caseKoinlyFile} from './case.js';
import {paintSprites} from './pixel.js';
import {SAMPLE_ROWS, rowHash, rowRoute as sealedRowRoute, rowFile, renderSealedRow, rowNeedle, rowKoinly, tamperedText, renderSealView, renderRecovery, recoveryDigest, recoveryRow, recoveryKoinly, looksLikeSignature} from './inspect.js';
import {link, json, copyButton, figure, pill, bar, disclosure, tokenName, priceText, priceRaw, pricingMethod, verdict,
  validatorText, validatorSummary, confidence, drawerHeading, drawerPrice, drawerMetric, drawerSteps, evidenceBadges, evidenceList, traceLog, auditLog, developerAudit, runMcpSmoke, sealCheck, verdictPill, displayAmount, displayUsd, eventTime, studioHeader, appHeader, studioFooter, dataCredit, pairedBars, observeBars} from './presentation.js';

// Section heading in the landing style: a short title and one plain line under it.
const sectionHead=(title,lede='',side='')=>`<div class="mx-head"><div><h2 class="mx-title">${title}</h2>${lede?`<p class="mx-lede">${lede}</p>`:''}</div>${side}</div>`;
const drawer=(id,title,note,body)=>`<details class="rc-drawer" id="${e(id)}"><summary><span class="rc-drawer-title">${e(title)}</span>${note?`<span class="rc-drawer-note">${e(note)}</span>`:''}</summary><div class="rc-drawer-body">${body}</div></details>`;
const TITLES={case:'Price Checker',row:'Price Checker',recover:'Recovered Swap',seal:'Verify Proof',method:'How It Works',run:'Daily Runs'};
const detail=(label,value)=>`<div class="detail-row"><span class="muted">${e(label)}</span><span>${e(value)}</span></div>`;
export function runRoute(hash) {
  if(hash==='#/run')return {day:null,wallet:null};
  const match=/^#\/run\/daily\/(\d{4}-\d{2}-\d{2})\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(hash);
  return match && Number.isFinite(Date.parse(match[1])) && new Date(match[1]).toISOString().slice(0,10)===match[1] ? {day:match[1],wallet:match[2]} : null;
}
export function renderDailyPicker(days, expanded=null, selected=null, view='all') {
  const ordered=[...days].sort((a,b)=>b.day.localeCompare(a.day));
  const metrics=['discovered','investigated','priced','coingecko_calls'];
  const cells=display=>metrics.map(k=>`<td class="numeric">${e(display[k])}</td>`).join('');
  const wallet=(d,w)=>`<a class="mono" title="${e(w.wallet)}" href="#/run/daily/${e(d.day)}/${e(w.wallet)}" ${selected?.day===d.day&&selected.wallet===w.wallet?'aria-current="page"':''}>${e(short(w.wallet))}</a>`;
  if(!ordered.length)return '';
  const report=disclosure('Daily run table · every wallet and API call count',`<div class="scroll"><table class="daily-runs"><caption>Daily runs</caption><thead><tr>${['Day · wallet','Wallets','Rows found','Investigated','Priced','CoinGecko calls'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead>
    ${ordered.map(d=>`<tbody><tr><th scope="row">${e(d.day)}</th><td class="numeric">${e(d.display.wallets)}</td>${cells(d.display)}</tr>${d.wallets.map(w=>`<tr><th scope="row">${wallet(d,w)}</th><td></td>${cells(w.display)}</tr>`).join('')}</tbody>`).join('')}</table></div>`);
  if(view==='audit')return report;
  return `<section class="daily-cards"><h2 class="section-title">Daily runs</h2>${ordered.map(d=>`<div class="ledger-card">
    <button type="button" data-day="${e(d.day)}" aria-expanded="${expanded===d.day}" aria-controls="wallets-${e(d.day)}">${e(d.day)}</button><span>${e(d.display.wallets)} wallets · ${e(d.display.priced)} priced / ${e(d.display.investigated)} investigated</span>
    <ul id="wallets-${e(d.day)}" ${expanded===d.day?'':'hidden'}>${d.wallets.map(w=>`<li>${wallet(d,w)} <small>${e(w.display.priced)} priced / ${e(w.display.investigated)} investigated</small></li>`).join('')}</ul></div>`).join('')}
    ${view==='all'?developerAudit(report):''}</section>`;
}
export function renderFresh(days,view='all') {
  if(!days.length)return view==='audit'?'':'<p class="empty">No fresh-wallet days packed.</p>';
  const rule=d=>e(String(d.rule).replace(/^fresh-/,''));
  const when=d=>{const [y,m,day]=String(d.day).slice(0,10).split('-').map(Number),n=/^fresh-r(\d+)$/.exec(d.rule)?.[1];return e(`${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1]} ${day}, ${y}${n?` (Run ${n})`:''}`);};
  const seals=d=>d.seals.map(s=>link(`https://solscan.io/tx/${encodeURIComponent(s.signature)}`,s.kind==='universe'?'Wallet list ↗':'Run seal ↗')).join(' · ');
  const report=disclosure('Fresh-wallet table · coverage, matched errors and timing',`<div class="scroll"><table class="fresh-runs"><caption>Fresh wallets, picked by the job</caption><thead><tr>${['Day','Rule','Wallets complete / picked','Rows investigated','Material priced / material','Held-out with market price','Paired median error · agent / naive (n)','Seconds per row','Seals'].map(title=>`<th scope="col">${title}</th>`).join('')}</tr></thead><tbody>${days.map(({display:p,...d})=>`<tr><th scope="row">${e(d.day)}</th><td title="${e(d.rule)}">${rule(d)}</td><td>${e(p.wallets_complete)} / ${e(p.wallets_picked)}</td><td>${e(p.investigated)}</td><td>${e(p.material_priced_tier_1_2)} / ${e(p.material)}</td><td>${e(p.heldout_market_n)}</td><td>${e(p.paired_agent)} / ${e(p.paired_naive)} (${e(p.paired_n)})${d.recovered_comparison?' · replayed baseline':''}</td><td>${e(p.seconds_per_row)}</td><td>${seals(d)}</td></tr>`).join('')}</tbody></table></div>`);
  if(view==='audit')return report;
  return `<section class="app-section"><h2 class="section-title">Fresh wallets, picked by the job</h2><div class="ledger-list">${days.map(({display:p,...d})=>`<article class="ledger-card"><div><strong>${when(d)}</strong><small>${e(p.wallets_complete)} / ${e(p.wallets_picked)} wallets complete</small></div><div><span>${e(p.investigated)} rows investigated</span><small>${e(p.material_priced_tier_1_2)} / ${e(p.material)} rows worth $1+ priced from trades</small></div><div><span>${e(p.paired_agent)} agent · ${e(p.paired_naive)} naive</span><small>Median error · same ${e(p.paired_n)} rows${d.recovered_comparison?' · replayed baseline':''}</small></div><span>${seals(d)}</span></article>`).join('')}</div>
    ${view==='all'?developerAudit(report):''}</section>`;
}
export function renderLaterSeals(result) {
  if(result.note)return `<p class="seal-note">${e(result.note)}</p>`;
  if(!result.seals.length)return '';
  return `<section class="app-section"><h2 class="section-title">Sealed after this page was built</h2><div class="ledger-list">${result.seals.map(s=>`<article class="ledger-card"><strong>${e(s.kind)}</strong><span class="meta">${e(s.time.slice(0,10))}</span>${developerAudit(`<code>${e(s.sha256)}</code> ${copyButton(s.sha256,'SHA-256')} ${link(`https://solscan.io/tx/${encodeURIComponent(s.signature)}`,'Solscan ↗')}`)}</article>`).join('')}</div></section>`;
}
export function renderRow(row) {
  const {event,tier,decision}=row;
  const time=eventTime(event.time);
  const causes=[tier.cause,...(tier.context ?? [])].filter(Boolean);
  const cause=causes.map(c=>`<span title="${e(tooltip('cause',c))}">${e(label('cause',c))}</span>`).join(' · ');
  const name=tokenName(event.symbol,event.mint), agreement=row.model?.agreement;
  const value=row.value_usd??row.indicative_usd,price=decision.price_usd??tier.price_usd;
  return `<li class="event-card" data-row="${e(event.id)}">
    <div class="event-identity"><button type="button" class="row-open" data-open="${e(event.id)}" aria-haspopup="dialog" aria-controls="drawer" aria-expanded="false" aria-label="${e(`Open ${name}, ${time}, ${label('tier',tier.tier)}`)}">${e(name)} <span aria-hidden="true">↗</span></button><time datetime="${e(event.time)}" class="meta">${e(time)}</time></div>
    <div class="event-category"><span>${e(label('category',decision.category))}</span><small title="${e(event.amount)}">${e(displayAmount(event.amount))} tokens${decision.escalate?' · ' : ''}${decision.escalate?'<span>Tax category needs review</span>':''}</small></div>
    <div class="event-outcome">${verdictPill(tier)}${cause?`<small>${cause}</small>`:''}</div>
    <div class="event-price"><span class="meta">Price</span>${figure(priceText(tier,price),priceRaw(tier,price),'price')}</div>
    <div class="event-value"><span class="meta">${row.value_usd==null&&value!=null?'Indicative value':'Value'}</span>${figure(displayUsd(value),value,'value')}</div>
    <div class="event-validator">${pill(validatorText(agreement),agreement===false)}</div></li>`;
}
const secondary=(number,label)=>`<div class="metric"><span class="number">${e(number)}</span>${e(label)}</div>`;
export function renderSeals(seals) {
  if(!seals.length)return '';
  return `<div class="seal-list">${seals.map(s=>sealCheck(s,'Compare the published file with its recorded Solana memo.',s.label??(s.kind==='universe'?'Predeclared universe':'Run seal'))).join('')}</div>`;
}
const sealRecords=seals=>seals.map(seal=>disclosure('Full seal record',`<p>${link(`https://solscan.io/tx/${encodeURIComponent(seal.signature)}`,'View memo on Solscan ↗')}</p><pre>${json(seal)}</pre>`)).join('');
// Recorded model runs: what the model proposed next to what the rules decided, per row. Read from the packed run only.
export function modelVsRules(run,{audit=true}={}) {
  const rows=run.investigations.filter(r=>r.model?.proposed_outcome);
  if(!rows.length)return '';
  const out=o=>o.result_type==='refusal' ? `Refused${o.cause?` · ${label('cause',o.cause)}`:''}` : `${label('tier',o.tier)} · ${priceText(o)}`;
  const overrides=rows.filter(r=>r.model.agreement===false).length;
  const cards=[...rows].sort((a,b)=>Number(a.model.agreement)-Number(b.model.agreement)).map(r=>{
    const m=r.model,over=m.agreement===false;
    return `<article class="proposal-card${over?' override':''}"><div><strong>${e(tokenName(r.event.symbol,r.event.mint))}</strong> ${pill(validatorText(m.agreement,'llm'),over)}</div>
      <div>${over?`<span class="meta">Model proposed</span> ${e(out(m.proposed_outcome))}`:''}</div><div><span class="meta">${over?'Rules chose':'Agreed result'}</span> ${e(out(r.tier))}</div></article>`;
  }).join('');
  const table=`<div class="scroll"><table class="model-rules"><caption>Model proposal vs final result · ${count(rows.length)} rows · ${e(run.model_name ?? 'recorded model')}</caption><thead><tr>${['Time (UTC)','Model proposed','Final (rules)','Checks the validator added','Memo'].map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>{
    const m=r.model;
    return `<tr><td>${e(r.display.time)}</td><td title="${e(priceRaw(m.proposed_outcome))}">${e(out(m.proposed_outcome))}</td><td title="${e(priceRaw(r.tier))}">${e(out(r.tier))}</td><td>${e(m.validator_added_checks?.join(' · ') || 'None')}</td><td>${m.memo_replaced ? 'Replaced by the rule template' : 'Kept'}</td></tr>`;
  }).join('')}</tbody></table></div>`;
  const report=disclosure('Full comparison · proposals, checks and memo decisions',table);
  if(audit==='table')return report;
  return `<section class="mx-section">${sectionHead('Model proposal and final result','What the model suggested next to what the rules decided.',`<span class="meta">${count(overrides)} of ${count(rows.length)} overridden</span>`)}<div class="proposal-list">${cards}</div>${audit?developerAudit(report):''}</section>`;
}
export function koinlyName(run,name) {
  if(!name.startsWith('koinly/'))return name.replaceAll('/','-');
  const mint=name.slice(7,-4),r=run.investigations.find(x=>x.event.mint===mint);
  const token=String(r?.event.symbol&&r.event.symbol.length<=12?r.event.symbol:mint.slice(0,8)).replace(/[^A-Za-z0-9_-]/g,'');
  return `koinly-${(run.wallet??run.id).slice(0,8)}-${token}.csv`;
}
export function renderRun(run,method,seals=[],filter='all',archive='') {
  const rows=run.investigations.filter(r=>filter==='all' || (filter==='point' ? r.tier.result_type==='point' : r.tier.tier===filter));
  const {summary:s,counts:c}=run;
  const start=Date.parse(run.window.from), end=Date.parse(run.window.to);
  const heldout=method?.universes?.find(u=>u.id==='v1')?.sealed;
  // Complete only when the history was read to the end and no found row was left past the investigation cap.
  const left=Array.isArray(s.remaining)?s.remaining.length:Math.max(0,s.discovered-s.investigated),done=s.extraction_complete&&!left;
  const progress=left?`Partial · ${count(s.investigated)} of ${count(s.discovered)} investigated`:done?'Run complete':'Partial run';
  // A streamed live result is computed for the visitor and never published, so it is labelled live and borrows no seal.
  const live=run.id==='live',stopped='The scan stopped early, so undiscovered $0 rows may remain in this window.';
  const proportion=(name,n,tone,show=true)=>`<div class="run-stat"><span class="meta">${name}</span>${show?`<strong>${count(n)}</strong>`:''}${bar(n,s.investigated,tone)}</div>`;
  const filters=[['all','All rows',s.investigated],['point','Priced',c.priced],['exact_trade','Exact trade',c.exact_trade],['nearest_trades','Nearest trades',c.nearest_trades],['candle_range','Range only',c.candle_range],['could_not_determine','Refused',c.could_not_determine]];
  const hero=`<section class="rc-wrap mx-hero" aria-label="Run results"><article class="rc" data-tone="${done?'priced':'range'}">
    <header class="rc-head"><span class="rc-mark" aria-hidden="true"><span class="px" data-px="lens"></span></span>
      <div class="rc-id"><p class="rc-eyebrow">${live?'Live run':'Daily runs'} · ${e(run.window.from)} – ${e(run.window.to)}</p><h1 class="rc-title">Wallet ${e(run.wallet?`${run.wallet.slice(0,4)}…${run.wallet.slice(-4)}`:run.label)} · ${live?'Live run':'Saved Run'}</h1><p class="rc-name">${left?`${count(s.investigated)} of ${count(s.discovered)} investigated · ${count(left)} left`:done?'Every $0 row in this wallet, priced or refused':stopped}</p></div>
      <span class="rc-verdict" data-tone="${done?'priced':'range'}">${progress}</span></header>
    <div class="rc-figure"><span class="rc-value">${count(c.priced)} of ${count(s.investigated)}</span><span class="rc-unit">rows priced</span></div>
    <p class="rc-why">Each row either gets a price backed by trades or a refusal with its cause. Price and category review are separate decisions.</p>
    <div class="run-stats">${proportion('Priced',c.priced,'positive')}${proportion('Refused',c.could_not_determine,'negative')}</div>
    <p class="rc-credit">${dataCredit()}</p>
    <div class="rc-actions"><a class="rc-link mx-link-start" href="#investigate-card" data-jump="investigate-card">Investigate your own wallet ↓</a>${heldout||method?.overall?'<a class="rc-link" href="#/method/v1">How it is scored ↗</a>':''}</div>
  </article></section>`;
  return `${hero}<div class="mx-body">
    <section class="mx-section" id="run-rows">${sectionHead('Every row it checked',`Times in UTC. Open a row to see the trades behind its price.`)}
    <div class="mx-panel">
    <div class="timeline" role="group" aria-label="Investigated events in the window">${run.investigations.map(r=>{
      const position=end>start?Math.max(0,Math.min(100,(Date.parse(r.event.time)-start)/(end-start)*100)):0;
      const title=`${eventTime(r.event.time)} · ${tokenName(r.event.symbol,r.event.mint)} · ${label('tier',r.tier.tier)}`;
      return `<button type="button" class="dot ${r.tier.result_type}" style="--position:${position}%" data-open="${e(r.event.id)}" title="${e(title)}" aria-label="${e(title)}"></button>`;
    }).join('')}</div><div class="timeline-labels"><span>${e(run.window.from)}</span><span>${e(run.window.to)} · exclusive</span></div>
    <ul class="timeline-legend" aria-label="Dot colours"><li><span class="dot point" aria-hidden="true"></span>Priced</li><li><span class="dot range" aria-hidden="true"></span>Price range</li><li><span class="dot refusal" aria-hidden="true"></span>Refused</li><li class="meta">Each dot is one row, placed by time. Click it to open the row.</li></ul>
    <div class="row-filters" role="group" aria-label="Filter by outcome">${filters.map(([id,text,n])=>`<button type="button" data-filter="${id}" aria-pressed="${filter===id}">${text} <span>${count(n)}</span></button>`).join('')}</div>
    ${rows.length ? `<ul class="events" aria-label="Rows sorted by time">${rows.map(renderRow).join('')}</ul>` : `<p class="empty">${run.investigations.length ? 'No rows in this filter.' : !s.extraction_complete ? stopped : s.discovered ? 'No rows investigated in this window.' : 'No $0 rows in this window.'}</p>`}
    <nav class="downloads" aria-label="Downloads">${Object.keys(run.csv).filter(n=>n.startsWith('koinly/')).map(n=>{const mint=n.slice(7,-4),r=run.investigations.find(x=>x.event.mint===mint),token=r?tokenName(r.event.symbol,mint):short(mint);return `<button type="button" data-download="${e(n)}" title="${e(`Koinly CSV for wallet ${run.wallet??''} · ${token} · accepted point prices only`)}">Koinly CSV · <span class="mono">${e(short(run.wallet??mint))}</span> · ${e(token)}</button>`;}).join('') || '<span class="muted" title="No accepted point prices for Koinly">Koinly CSV · unavailable</span>'}
    ${run.csv['events.csv'] ? '<button type="button" data-download="events.csv">Generic CSV</button>' : ''}<button type="button" data-download="evidence">Evidence JSON</button></nav></div></section>
    ${modelVsRules(run,{audit:false})}
    <section class="mx-section" id="run-seals">${sectionHead('Proof on Solana',live?'Only published runs are sealed on mainnet. This result was computed live and has no published file to hash.':'Hash the published file in your browser and compare it with the memo written on mainnet.')}${(live?'':renderSeals(seals))||'<p class="meta">No seal was published for this run.</p>'}</section>
    <section class="mx-section" id="run-audit">${developerAudit(`
      <div class="run-meta"><span>${run.planner==='llm'?'Planned by a model':'Planned by fixed rules'}</span><span>Model · ${e(run.model_name??'Not recorded')}</span><span>${count(run.totals.tokens)} model tokens</span><span>${progress}</span>${s.warnings.map(w=>`<span>${e(w)}</span>`).join('')}</div>
      <p>${count(s.discovered)} rows found · ${count(s.coingecko_calls)} CoinGecko calls · ${figure(usd(run.totals.cost_usd),run.totals.cost_usd,'model cost')} model cost</p>
      ${heldout||method?.overall?`<p><a href="#/method/v1">Sealed batch · ${e(heldout?.display.primary??method.overall.display.market_p50)} held-out median error</a></p>`:''}
      ${modelVsRules(run,{audit:'table'})}${live?'':sealRecords(seals)}${archive}
    `)}</section></div>`;
}
export function renderBaseline(baseline) {
  if(!baseline)return '<p class="empty">No baseline comparison saved.</p>';
  const batch=!!baseline.arms.agent;
  return (batch?['normal','non_launch']:['normal']).map(cause=>`<div class="scroll"><table class="baseline"><caption>Baseline · ${cause==='non_launch'?'all non-launch rows':'normal'}</caption><thead><tr>${['Method','Rows','Priced','Refusal %','Market error p50 / p90','False-price %','CoinGecko calls / row'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${['naive',batch?'agent':'v2'].map(key=>{
    const arm=baseline.arms[key],s=batch?(cause==='normal'?arm.per_cause.normal:arm.non_launch):arm.normal,d=s.display;
    return `<tr><th scope="row" tabindex="0" title="${!batch&&key==='v2'?'Uses v2; v1 and v2 have identical price outcomes and errors on these rows.':e(baseline.truth)}">${key==='naive'?'naive (token hour close)':'agent'}</th><td>${e(count(s.n))}</td><td>${e(count(s.priced))}</td><td tabindex="0" title="${e(s.refusal_rate)}">${e(d.refusal)}</td><td tabindex="0" title="${e(s.market.p50)} / ${e(s.market.p90)}">${e(d.p50)} / ${e(d.p90)}</td><td tabindex="0" title="Absolute market error above twenty percent; denominator is priced rows with market truth. ${e(s.market.false_price_rate)}">${e(d.false_price)}</td><td tabindex="0" title="${e(baseline.call_basis)} · ${e(s.coingecko_calls_per_row)}">${e(d.calls)}</td></tr>`;
  }).join('')}</tbody></table></div>`).join('')+`<div class="limits"><span tabindex="0" title="The deployer’s own buy moves the price many times over within the launch second; no single market price exists, so no market error is computed there.">${e(batch?baseline.display.launch_rows:baseline.launch_rows)} launch-window rows · no single market price · error not computed</span>${batch?'':`<span>${e(baseline.pre_coverage_rows)} pre-coverage rows</span>`}</div>`;
}
function renderCauses(perCause,batch=false) {
  return `<div class="scroll"><table><caption title="Percentages for point prices only">Held-out error by cause</caption><thead><tr>${['Cause','n','Priced','Refused','Range only','Own fill n','Own fill p50','Own fill p90','Market n','Market p50','Market p90'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>
    ${Object.entries(perCause).map(([cause,s])=>{
      const group=batch&&cause==='pool_not_in_index'?'batch_cause':'cause',d=s.display;
      const cells=[[s.n,batch?d.n:s.n],[s.priced,batch?d.priced:s.priced],[s.refused,batch?d.refused:s.refused],[s.range_only,batch?d.range_only:s.range_only],
        [s.own_fill.n,batch?d.own_n:s.own_fill.n],[s.own_fill.p50,d.own_p50],[s.own_fill.p90,d.own_p90],[s.market.n,batch?d.market_n:s.market.n],[s.market.p50,d.market_p50],[s.market.p90,d.market_p90]];
      return `<tr><th scope="row" tabindex="0" title="${e(tooltip(group,cause))}">${e(label(group,cause))}</th>${cells.map(([full,value])=>`<td tabindex="0" title="${e(full)}">${e(value)}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table></div>`;
}
function renderCounter(c) {
  if(!c)return '';
  return `<div class="scroll"><table class="counter"><caption tabindex="0" title="${e(c.truth)}. It does not use CoinGecko onchain token trades or prices. Own fill includes the wallet's own price impact.">Independent check · own fill from onchain balances · all non-launch rows</caption><thead><tr>${['Method','Rows with truth','Error p50 / p90','False-price %'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${['naive','agent'].map(k=>{
    const g=c.arms[k].non_launch,d=g.display;
    return `<tr><th scope="row">${k==='naive'?'naive (token hour close)':'agent'}</th><td>${e(d.n)}</td><td tabindex="0" title="${e(g.p50)} / ${e(g.p90)}">${e(d.p50)} / ${e(d.p90)}</td><td tabindex="0" title="Absolute error against own fill above twenty percent. ${e(g.false_price_rate)}">${e(d.false_price)}</td></tr>`;
  }).join('')}</tbody></table></div><div class="limits"><span>${e(c.display.rows_with_truth)} of ${e(c.display.rows)} held-out rows have a two-leg onchain fill</span></div>`;
}
export const methodUniverseId=hash=>/^#\/method(?:\/([^/]+))?$/.exec(hash)?.[1]??(hash==='#/method'?'v1':null);
function renderFlow(u) {
  if(!u.sealed.flow)return '';
  const labels={wallets:'Wallets',wallets_complete:'Wallets complete',wallets_with_unknown_discovery:'Wallets with unknown discovery',
    exceptions_discovered:'Exceptions discovered',investigated:`Investigated · largest first, cap ${u.sealed.investigation_cap_display} rows per wallet`,material_count:`Material investigated rows · ≥ $${u.sealed.material_threshold_display}`,
    material_priced_tier_1_2:'Material priced at tier 1–2',heldout:'Held-out rows',launch_second_excluded:'Launch-second rows excluded',non_launch:'Non-launch rows',
    non_launch_priced:'Non-launch · point',non_launch_refused:'Non-launch · refused',non_launch_range:'Non-launch · range',
    with_market_truth:'Non-launch · with market truth (all outcomes)',priced_with_market_truth:'Point · with market truth',
    refused_with_market_truth:'Refused · with market truth',range_with_market_truth:'Range · with market truth'};
  return `<div class="scroll"><table><caption>Reconciled flow · investigation and held-out denominators</caption><thead><tr><th scope="col">Stage</th><th scope="col">Sealed run</th><th scope="col">After retry</th></tr></thead><tbody>${u.sealed.flow.map(f=>{
    const other=u.supplementary.flow.find(x=>x.metric===f.metric),label=labels[f.metric]??(f.metric.startsWith('by_tier.')?'Investigated · ': 'Investigated refusals · ')+words(f.metric.split('.').at(-1));
    return `<tr><th scope="row">${e(label)}</th><td>${e(f.shown)}</td><td>${e(other?.shown??'—')}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function renderPaired(u) {
  if(!u.sealed.paired)return '';
  return `<div class="scroll"><table><caption>Paired comparison · identical non-launch rows with both point estimates and truth</caption><thead><tr>${['Run','Truth','Method','Matched n','Median error','p90 error','More than 20% off'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${['sealed','supplementary'].flatMap(role=>['market','onchain'].flatMap(truth=>['agent','naive'].map(arm=>{
    const s=u[role].paired[truth],d=s[arm].display;
    return `<tr><th scope="row">${role==='sealed'?'Sealed run':'After retry'}</th><td>${truth==='market'?'Market':'Onchain fill'}</td><td>${arm}</td><td>${e(s.display_n)}</td><td>${e(d.median)}</td><td>${e(d.p90)}</td><td>${e(d.share_gt_20)}</td></tr>`;
  }))).join('')}</tbody></table></div>`;
}
// Plain one-line meaning of each predeclared check, for readers who never ran an evaluation.
const checkMeaning=(criterion,s)=>({
  heldout_market_p50_max_pct_non_launch:'How far the typical price lands from the real market price, on trades it never saw.',
  heldout_n_min:'Enough unseen trades with a real market price to make the comparison count.',
  material_exceptions_min:`Enough rows worth $${s.material_threshold_display??'1'} or more to test on.`,
  priced_tier_1_2_share_min:'Share of those rows priced straight from trades rather than a price range.',
  'every wallet complete':'Every wallet’s history was read to the end without stopping.',
})[criterion]??'';
// Plain card titles; the audit label stays underneath for anyone matching it to the sealed JSON.
const checkPlain={heldout_market_p50_max_pct_non_launch:'Typical price error',heldout_n_min:'Enough test trades',material_exceptions_min:'Enough $0 rows to test',priced_tier_1_2_share_min:'Priced from trades','every wallet complete':'Every wallet finished'};
const passMark=text=>String(text).replace(/<=/g,'≤').replace(/>=/g,'≥');
// Six plain steps, shown first on How it works.
const ROW_FLOW=[
  ['Find the $0 rows','Read the wallet’s history and list every row your tax tool left at $0.'],
  ['Pin the exact second','Take the transaction’s block time, to the second, in UTC.'],
  ['Pull the nearby trades','Fetch the token’s pools and the trades around that second from CoinGecko and GeckoTerminal.'],
  ['Price it from trades','Use the wallet’s own fill when the swap shows it, otherwise the median of other wallets’ trades at that moment.'],
  ['Refuse when unsure','A thin market, an unknown token or a launch-second spike gets no guess, only the reason.'],
  ['Seal and export','Write the file’s SHA-256 to a Solana memo and hand you a Koinly-ready CSV.'],
];
export function renderBatchMethod(batch,id='v1',pooled=null,daily=null) {
  const u=batch?.universes.find(u=>u.id===id);
  const picker=`<nav class="mx-picker" aria-label="Wallet group">${(batch?.universes??[]).map(u=>`<button type="button" data-universe="${e(u.id)}" aria-pressed="${u.id===id}">${e(u.label)}</button>`).join('')}</nav>`;
  if(!u)return picker+'<p class="empty">Batch universe unavailable.</p>';
  const s=u.sealed,d=s.display,checks=[...s.kill_criterion.checks].sort((a,b)=>(b.criterion==='every wallet complete')-(a.criterion==='every wallet complete'));
  const status=w=>`<span tabindex="0" class="${['error','partial'].includes(w.status)?'problem':''}" title="${e(w.errors.map(x=>`${x.stage}: ${x.message}`).join('\n')||words(w.status))}">${e(words(w.status))}</span>`;
  const own=s.paired?.market,pair=pooled?.pooled??own,bars=pairedBars(pair);
  // Hero: what the score means, then the one number that matters.
  const facts=pair?.agent?.display?[['Rows compared',e(pair.display_n)],['Wallets',e(pooled?pooled.pooled.wallets:u.display.wallet_count)],['More than 20% off',`${e(pair.agent.display.share_gt_20)} <small>hourly close ${e(pair.naive.display.share_gt_20)}</small>`]]:[];
  const flow=`<section class="rc-wrap mx-hero mx-flow-wrap" aria-label="How PriceRoot prices a row"><article class="rc" data-tone="priced">
    <header class="rc-head"><span class="rc-mark" aria-hidden="true"><span class="px" data-px="lens"></span></span>
      <div class="rc-id"><p class="rc-eyebrow">How it works</p><h1 class="rc-title">How PriceRoot prices a row</h1><p class="rc-name">From a $0 row in your tax tool to a price you can check yourself</p></div></header>
    <ol class="mx-flow">${ROW_FLOW.map(([title,text])=>`<li><strong>${title}</strong><span>${text}</span></li>`).join('')}</ol>
  </article></section>`;
  const hero=`${flow}<section class="rc-wrap mx-hero mx-score" aria-label="How PriceRoot is scored"><article class="rc" data-tone="sealed">
    <header class="rc-head"><span class="rc-mark" aria-hidden="true"><span class="px" data-px="seal"></span></span>
      <div class="rc-id"><p class="rc-eyebrow">Benchmark</p><h2 class="rc-title">How PriceRoot is scored</h2><p class="rc-name">${pooled?'Every sealed run, pooled row by row':`${e(u.label)} · sealed batch`}</p></div>
      <span class="rc-verdict" data-tone="sealed">Sealed</span></header>
    ${pair?.agent?.display?`<div class="rc-figure"><span class="rc-value">${e(pair.agent.display.median)}</span><span class="rc-unit">median error · the hourly close is off by ${e(pair.naive.display.median)}</span></div>`:''}
    <p class="rc-why">PriceRoot is scored against the market price at the event second: the median of other wallets’ trades at that moment, with the wallet’s own transaction left out. The wallets are fixed and sealed on Solana before any price is looked up.</p>
    <ol class="mx-steps">
      <li><strong>Seal the wallet list</strong><span>Written to Solana first, so nobody can pick easy wallets afterwards.</span></li>
      <li><strong>Price every $0 row</strong><span>A price backed by trades, or a refusal that names its cause.</span></li>
      <li><strong>Compare on the same rows</strong><span>PriceRoot and the hourly close, against the real market price.</span></li>
    </ol>
    ${facts.length?`<dl class="rc-facts">${facts.map(([t,v])=>`<div><dt>${t}</dt><dd>${v}</dd></div>`).join('')}</dl>`:''}
    ${pooled?`<p class="wallet-key mono">wallet counts · this sealed batch: ${e(u.display.wallet_count)} wallets fixed before the run · benchmark: ${e(pooled.pooled.wallets)} wallets across ${e(pooled.sources.length)} sealed runs${daily?` · daily proof: ${e(daily)} watchlist wallets`:''}</p>`:''}
  </article></section>`;
  const sources=pooled?drawer('method-sources',`Where the ${pooled.pooled.display_n} rows come from`,`${pooled.sources.length} sealed runs`,`<p class="rc-note">${e(pooled.basis)}</p>
    <ul class="mx-sources">${pooled.sources.map(x=>`<li><span>${e(x.label)}</span><span class="mono">${e(x.display.n)} rows</span><span class="mono">${e(x.display.agent_median)} vs ${e(x.display.naive_median)}</span>${x.run_seal?link(`https://solscan.io/tx/${encodeURIComponent(x.run_seal)}`,'Seal ↗'):''}</li>`).join('')}</ul>
    <p class="rc-note">The hourly close on the fresh-wallet days was scored after each run, on the same rows. Launch-second rows are left out: no single market price exists there.</p>`):'';
  const compare=`<section class="mx-section" id="method-compare">${sectionHead('PriceRoot vs the hourly close',bars?`The same ${e(pair.display_n)} matched rows, priced both ways. A shorter bar is better.`:'Matched comparison unavailable.')}
    ${bars?`<div class="mx-bars">${bars}</div>`:''}${sources}</section>`;
  // Checks: one card each, with a plain status pill. Failing values keep the problem accent.
  const value=(c,role)=>c?`<div class="mx-val"><span>${role}</span><strong title="${e(c.actual)}"${c.pass?'':' class="problem"'}>${e(c.display.actual)}</strong></div>`:'';
  const cards=checks.map(c=>{
    const again=u.supplementary.kill_criterion.checks.find(x=>x.criterion===c.criterion);
    const state=c.pass?'passed':again?.pass?'retried':'missed';
    const wallets=c.criterion==='every wallet complete';
    const reason=state==='passed'?'':`${e(c.display.actual)}${wallets?' wallets':''} on the first pass; ${e(again?.display.actual??'—')} after a retry${state==='missed'?`, still short of ${e(c.display.threshold)}`:''}`;
    return `<article class="mx-check" data-status="${state}">
      <div class="mx-check-top"><h3 title="${e(`${label('check',c.criterion)} · ${tooltip('check',c.criterion)}`)}">${e(checkPlain[c.criterion]??label('check',c.criterion))}</h3><span class="mx-pill" data-status="${state}">${state==='passed'?'Passed':state==='retried'?'Retried':'Not met'}</span></div>
      <p class="mx-check-what">${e(checkMeaning(c.criterion,s))}</p>
      ${reason?`<p class="mx-check-why">${reason}</p>`:''}
      <div class="mx-vals">${value(c,'Sealed run')}${value(again,'After retry')}<div class="mx-val"><span>Pass mark</span><strong>${e(passMark(c.display.threshold))}</strong></div></div>
    </article>`;
  }).join('');
  const stalled=s.wallets.filter(w=>['error','partial'].includes(w.status)).length,finished=u.supplementary.wallets.filter(w=>!['error','partial'].includes(w.status)).length;
  const retry=`<article class="mx-check mx-retry" data-status="note">
      <div class="mx-check-top"><h3>Retry note</h3><span class="mx-pill" data-status="note">Note</span></div>
      <p class="mx-check-what">${stalled?`${e(count(stalled))} ${stalled===1?'wallet':'wallets'} stalled on 0-token spam transfers. After skipping 0-amount transfers, ${e(count(finished))} / ${e(u.display.wallet_count)} finished.`:'No wallet needed a retry.'} Every other wallet is the sealed result, unchanged.</p>
    </article>`;
  const checksSection=`<section class="mx-section" id="method-checks">${sectionHead('Checks set before the run',`The ${e(u.display.wallet_count)} wallets were fixed before any data was collected, and these pass marks were written down with them.`,picker)}
    <div class="mx-coverage">
      <div><span>Median error</span><strong title="${e(s.heldout.non_launch.market.p50)}">${e(d.primary)}</strong><small>on ${e(s.heldout.non_launch.display.market_n)} unseen trades that had a real market price</small></div>
      <div><span>Priced from trades</span><strong>${e(d.material_priced_tier_1_2)} of ${e(d.material_count)}</strong><small>${e(d.material_priced_share)} of investigated rows worth $${e(s.material_threshold_display??'1')} or more</small>${bar(s.counts.material_priced_tier_1_2,s.counts.material_count,'positive')}</div>
      <div><span>Refused</span><strong>${e(d.refused)} of ${e(d.investigated)}</strong><small>rows refused, any size, each with its cause</small></div>
    </div>
    <div class="mx-checks">${cards}${retry}</div></section>`;
  const proof=`<section class="mx-section" id="pool-drill">${sectionHead('Watch it refuse','Two recorded traps where a price would have looked fine. Replay each one and see the check that stops it.')}${refusalProofs()}</section>`;
  const records=`<section class="mx-section" id="method-records">${sectionHead('Evaluation records','Every table behind the numbers above, and the Solana seals you can check yourself.')}
    <div class="mx-drawers">
    ${drawer('method-seals','Solana seals','Wallet list, sealed run, retry',`${renderSeals(u.seals)}${sealRecords(u.seals)}`)}
    ${drawer('method-tables','Evaluation tables','Flow, paired rows, causes, baselines',`
      <p class="rc-note">${e(batch.supplementary_note)}</p>
      ${s.flow?disclosure('Reconciled flow · investigation and held-out counts',renderFlow(u)):''}
      ${s.paired?disclosure('Paired comparison · matching rows for both runs',renderPaired(u)):''}
      ${disclosure('Held-out error by cause · price outcomes and error',renderCauses(s.heldout.per_cause,true))}
      ${disclosure('Baseline tables · hourly close and agent on non-launch rows',renderBaseline(u.baseline))}
      ${u.counter?disclosure('Independent check · transaction fill prices',renderCounter(u.counter)):''}`)}
    ${drawer('method-wallets','Wallet tables',`${u.display.wallet_count} wallets · ticker identity`,`
      <div class="scroll"><table class="wallets"><caption>Wallets · sealed run</caption><thead><tr>${['Wallet','Status','Discovered','Investigated','Worth $1+','Priced from trades','Unseen trades','Status after retry'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${s.wallets.map(w=>{
        const supplementary=u.supplementary.wallets.find(x=>x.wallet===w.wallet),rerun=JSON.stringify(w)!==JSON.stringify(supplementary);
        return `<tr><th scope="row" class="mono" tabindex="0" title="${e(w.wallet)}">${e(short(w.wallet))}</th><td>${status(w)}</td>${['exceptions_discovered','investigated','material_count','material_priced_tier_1_2','heldout_n'].map(k=>`<td>${e(w.display[k])}</td>`).join('')}<td>${rerun&&supplementary?status(supplementary):'—'}</td></tr>`;
      }).join('')}</tbody></table></div>
      <div class="scroll"><table class="triage"><caption>Ticker identity</caption><thead><tr>${['Arm','Right','Wrong','Refused','CoinGecko URLs / row','Model cost (USD)'].map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${batch.triage.arms.map(a=>`<tr><th scope="row">${e(a.arm)}</th><td>${e(a.display.right)}</td><td><span class="${a.wrong>0?'problem':''}">${e(a.display.wrong)}</span></td><td>${e(a.display.refused)}</td><td tabindex="0" title="${e(a.coingecko_urls_per_row)}">${e(a.display.urls)}</td><td tabindex="0" title="${e(a.model_cost_usd)}">${e(a.display.cost)}</td></tr>`).join('')}</tbody></table></div><p class="rc-note">${e(batch.triage.input)}</p>
      <p class="rc-note">Coverage starts around ${e(u.coverage_start)}. Transaction fill prices include the wallet’s price impact. Row counts vary by cause.</p>
      <p class="rc-note">Method commit · <span class="mono">${e(u.method_commit)}</span></p>`)}
    </div></section>`;
  return `<div class="batch-method">${hero}<div class="mx-body">${compare}${checksSection}${proof}${records}</div></div>`;
}
export function renderMethod(method,seals=[],baseline=null,daily=null) {
  if(method?.universes)return renderBatchMethod(method,typeof seals==='string'?seals:'v1',baseline?.pooled?baseline:null,daily);
  if (!method) return '<p class="empty">No held-out evaluation saved.</p>';
  const {overall:o,window:w}=method;
  return `<section class="metrics" aria-label="Held-out results"><div><h1 class="primary">${e(o.display.market_p50)}</h1>
    <div class="meta">Held-out median error · market price at the event second</div>
    <div class="meta">${e(o.n)} rows · ${e(w.from)} – ${e(w.to)} · ${e(method.wallet_count)} wallets · estimate blind to trades within ±${e(method.blind_seconds)} s</div>
    <div class="meta" title="Saved fixture sample; the universe seal below attests to the separate predeclaration, not this evaluation output">${e(method.mode)} · ${e(o.market.n)} market-comparable point rows</div></div><div class="secondary">
    ${secondary(o.display.own_p50,'Own-fill median error')}${secondary(method.refused_share,'Refused share')}${secondary(method.launch_refused,'Launch-window refusals')}</div></section>
    ${renderSeals(seals)}
    ${developerAudit(`${disclosure('Held-out error by cause · price outcomes and error',renderCauses(method.per_cause))}
    ${disclosure('Baseline table · hourly close and agent',renderBaseline(baseline))}<div class="limits">Coverage from ~${e(method.coverage_start)} · own fill includes wallet price impact · small n per cause</div>
    <div class="run-meta"><span>Commit · <span class="mono">${e(method.universe.commit)}</span></span></div>
    ${sealRecords(seals)}`)}`;
}
export function renderDrawer(row,seal=null,sealCaption='Try the integrity check on the published evaluation file.') {
  const {event,tier,decision,classification,model,evidence=[],steps=[],memo}=row;
  const price=decision.price_usd??tier.price_usd, value=row.value_usd??row.indicative_usd;
  const effectiveTier={...tier,cause:tier.cause??decision.cause};
  const validator=validatorText(model?.agreement,model?'llm':'fixed');
  const checks=validatorSummary(model?.validator_added_checks??[],model?.memo_replaced);
  const hasTransfer=Boolean(event.tx_hash);
  const pricing=tier.result_type==='refusal'?`Refused${effectiveTier.cause?` · ${label('cause',effectiveTier.cause)}`:''}`:pricingMethod(tier,hasTransfer);
  const {exchanges,...modelFields}=model??{};
  return `${drawerHeading(tokenName(event.symbol,event.mint),tier,eventTime(event.time))}
    ${drawerPrice({...tier,price_usd:price})}
    <p class="rule">${e(verdict(effectiveTier,{price,hasTransfer}))}</p>
    <div class="drawer-metrics">
      ${drawerMetric(row.value_usd==null&&value!=null?'Indicative value (USD)':'Value (USD)',figure(displayUsd(value),value,'value'),`${displayAmount(event.amount)} tokens`,'blue')}
      ${drawerMetric('Outcome',e(label('tier',tier.tier)),confidence(tier))}
      ${drawerMetric('Validator',model?.agreement===false?pill(validator,true):e(validator),model?.agreement===false?`Rules chose ${label('tier',tier.tier).toLowerCase()}`:'')}
    </div>
    ${drawerSteps([
      ['Classified',`${label('category',decision.category)}${decision.escalate?' · tax category needs review':''}`],
      ['Priced',pricing],
      ['Validator',checks||validator],
    ])}
    <h3>Evidence sources</h3>${evidenceBadges(evidence,event.tx_hash)}
    ${sealCheck(seal,sealCaption)}
    ${auditLog(row.coingecko_calls??0,steps,`
      <h3>Reason and memo</h3>${detail('Tier reason',tier.reason)}${decision.reason?detail('Decision reason',decision.reason):''}${memo?detail('Memo',memo):''}
      <h3>Evidence URLs</h3><p class="meta">The call count covers CoinGecko calls for this row. The evidence can also include shared fetches and Solscan.</p>
      ${row.price_evidence_url?link(row.price_evidence_url,'Open the recorded price source ↗'):''}${event.tx_hash?link(`https://solscan.io/tx/${encodeURIComponent(event.tx_hash)}`,'Open transaction ↗'):''}${evidenceList(evidence)}
      <h3>Category evidence</h3><pre>${json(classification??{})}</pre>
      <h3>Tool trace</h3>${traceLog(steps)}
      <h3>Validator</h3>${detail('Model agreement',validator)}${detail('Added checks',model?.validator_added_checks?.join(' · ')||'None')}${detail('Memo guard',model?model.memo_replaced?'Replaced':'Passed':'Fixed planner')}
      <pre>${json(modelFields)}</pre>${exchanges?`<details class="audit-section"><summary>Model exchanges</summary><pre>${json(exchanges)}</pre></details>`:''}
      <h3>Full-precision numbers</h3>${detail('Price (USD)',priceRaw(tier,price)??'—')}${detail('Value (USD)',value??'—')}${detail('Amount',event.amount)}
      <details class="audit-section"><summary>Event and decision JSON</summary><pre>${json({event,tier,decision,value_usd:row.value_usd,indicative_usd:row.indicative_usd,price_evidence_url:row.price_evidence_url})}</pre></details>
    `)}`;
}

async function boot() {
  const $=id=>document.getElementById(id);
  const state={run:null,method:null,pooled:null,seals:[],fresh:[],later:{seals:[],note:''},filter:'all',catalog:[],dailyCatalog:[],daily:null,expandedDay:null,runMessage:'No saved runs.',loading:0,caseCatalog:[],currentCase:null,cases:new Map(),caseLoading:0,visible:0,row:null,rowRoute:null,rowMessage:'Loading the sealed row.',recovery:null};
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  let charts;
  studioFooter();
  const sealsForChecks=()=>[...state.seals,...(state.method?.universes.flatMap(u=>u.seals)??[]),...state.dailyCatalog.map(d=>d.seal),...state.fresh.flatMap(d=>d.seals)];
  const drawerSeal=()=>state.daily?.seal??state.method?.universes.find(u=>u.id==='v1')?.seals.find(seal=>seal.label==='Sealed run')??state.seals[0];
  const fetchJson=async url=>{const r=await fetch(url);if(!r.ok)throw new Error('Saved data unavailable.');return r.json();};
  const status=text=>{$('status').hidden=!text;$('status').textContent=text;};
  // Only seals published for the run on screen; a streamed live result has none, so it never inherits the benchmark universe seal.
  const relevantSeals=()=>state.run?.id==='live' ? [] : state.daily ? [state.daily.seal] : state.seals.filter(s=>s.kind==='universe' ? s.sha256===state.method?.universes.find(u=>u.id==='v1')?.universe_sha256 : state.run?.source_hashes?.includes(s.sha256));
  function header(view) {
    const r=view==='run'?state.run:view==='case'?state.currentCase:null, address=r?.wallet??r?.mint;
    const fetchedTime=value=>value?value.replace('T',' ').replace(/:\d{2}(?:\.\d+)?Z$/,' UTC'):'Not recorded';
    $('header').innerHTML=appHeader(['case','row','recover','run'].includes(view)?'case':view==='seal'?'seal':view==='method'?'method':null);
    $('toolbar-context').innerHTML=`<span class="eyebrow">${view==='run'?'Wallet investigation':view==='method'?'Evaluation':'Case files'}</span>${r&&address?`<span class="toolbar-address"><span class="mono" title="${e(address)}">${e(short(address))}</span>${copyButton(address,'address')}</span>`:''}${r?.fetched?.to?`<span class="header-asof" title="${e(r.fetched.to)}">Evidence as of ${e(fetchedTime(r.fetched.to))}</span>`:''}`;
  }
  const view=()=>methodUniverseId(location.hash)!==null?'method':/^#\/run(?:\/|$)/.test(location.hash)?'run':location.hash==='#/seal'?'seal':
    sealedRowRoute(location.hash)?'row':location.hash==='#/recover'&&state.recovery?'recover':'case';
  function dailyPicker() {$('daily-picker').innerHTML=renderDailyPicker(state.dailyCatalog,state.expandedDay,state.daily&&{day:state.daily.day,wallet:state.run?.wallet},'cards');}
  let shownRoute;
  function render() {
    const current=view(),focusedUniverse=document.activeElement?.dataset.universe;
    if ($('drawer').open) $('drawer').close();
    header(current);
    $('case-controls').hidden=!['case','row'].includes(current);
    $('case-ask').hidden=!['case','row','recover'].includes(current);
    document.title=`${TITLES[current]??'Price Checker'} · PriceRoot`;
    placeOwn(current);
    document.querySelector('.toolbar').hidden=current!=='run';
    for(const chip of document.querySelectorAll('.chips .chip'))chip.getAttribute('href')===location.hash?chip.setAttribute('aria-current','page'):chip.removeAttribute('aria-current');
    $('run-ledgers').hidden=current!=='run';
    renderLedgers();
    document.querySelector('.wallet-input').hidden=current!=='run';
    document.querySelector('.picker').hidden=current!=='run';
    const screen=$('screen'), loading=current==='run' && !state.run && state.runMessage==='Loading saved run.';
    screen.innerHTML=current==='method' ? renderMethod(state.method,methodUniverseId(location.hash),state.pooled,state.dailyCatalog?.[0]?.wallets?.length??null) : current==='case' ? renderCase(state.currentCase,state.visible) :
      current==='seal' ? renderSealView(state.dailyCatalog,location.origin??'',[['Open a sealed row',rowHash(SAMPLE_ROWS.swap)]]) :
      current==='row' ? (state.row ? renderSealedRow(state.row,state.rowRoute,state.dailyCatalog.find(d=>d.day===state.rowRoute.day)?.seal) : `<p class="empty${state.rowMessage.startsWith('Loading')?' loading':''}">${e(state.rowMessage)}</p>`) :
      current==='recover' ? renderRecovery(state.recovery) : state.run ? renderRun(state.run,state.method,relevantSeals(),state.filter,renderDailyPicker(state.dailyCatalog,null,null,'audit')+renderFresh(state.fresh,'audit')) : `<p class="empty${loading?' loading':''}">${e(state.runMessage)}</p>`;
    charts?.disconnect();
    charts=observeBars(screen);
    paintSprites(screen);
    if(current==='row'&&state.row)checkRow(false);
    if(current==='seal')packSteps.reset().catch(()=>{});
    if(current==='recover')checkRecovery(false);
    if(!loading && shownRoute!==location.hash){
      shownRoute=location.hash;
      screen.classList.remove('screen-enter');
      if(!reduced.matches){void screen.offsetWidth;screen.classList.add('screen-enter');}
    }
    dailyPicker();
    $('case-picker').innerHTML=renderCasePicker(state.caseCatalog,state.currentCase?.id);
    if(current==='method'&&focusedUniverse)Array.from(screen.querySelectorAll('[data-universe]')).find(button=>button.dataset.universe===methodUniverseId(location.hash))?.focus();
  }
  async function route() {
    const request=++state.caseLoading;
    ++state.loading;
    if(view()==='run') {
      const parsed=runRoute(location.hash), daily=state.dailyCatalog.find(d=>d.day===parsed?.day);
      const entry=parsed?.day ? daily?.wallets.find(w=>w.wallet===parsed.wallet) : parsed ? state.catalog[0] : null;
      if(!entry){state.run=null;state.daily=null;state.runMessage='Saved run unavailable. Choose another run.';render();return;}
      await loadRun(parsed.day?entry.file:`${entry.id}.json`,parsed.day?daily:null);
      return;
    }
    if(view()==='row'){
      const where=sealedRowRoute(location.hash);
      state.row=null;state.rowRoute=where;state.rowMessage='Loading the sealed row.';render();
      try {
        const rows=await fetchJson(rowFile(where));
        if(request!==state.caseLoading)return;
        if(!rows[where.index])throw new Error('Missing row');
        state.row=rows[where.index];render();
      } catch {if(request!==state.caseLoading)return;state.rowMessage='That sealed row is not published on this site. Pick a sample case.';render();}
      return;
    }
    if(view()!=='case'){render();return;}
    const id=location.hash.match(/^#\/case\/([^/]+)$/)?.[1]??state.caseCatalog[0]?.id;
    if(id===state.currentCase?.id){render();return;}
    try {
      if(!id || !state.caseCatalog.some(c=>c.id===id))throw new Error('Unknown case');
      const c=state.cases.get(id)??await fetchJson(`cases/${encodeURIComponent(id)}.json`);
      if(request!==state.caseLoading || view()!=='case')return;
      state.cases.set(id,c);state.currentCase=c;state.visible=c.trace.length;render();
    } catch {state.currentCase=null;render();$('screen').innerHTML='<p class="empty">Recorded case unavailable. Choose another case.</p>';}
  }
  function replay(all=false) {
    if(!state.currentCase || view()!=='case')return;
    const total=state.currentCase.trace.length;
    // Starts fully shown; Next restarts the step-by-step replay once every step is visible.
    state.visible=all?total:state.visible>=total?Math.min(1,total):state.visible+1;
    const focused=document.activeElement?.dataset;
    render();
    const log=$('screen').querySelector('.replay-log');if(log)log.open=true;
    if(focused?.next!==undefined)(document.querySelector('[data-next]:not(:disabled)')??document.querySelector('[data-all]'))?.focus();
    else if(focused?.all!==undefined)document.querySelector('[data-all]')?.focus();
  }
  reduced.addEventListener('change',()=>{if(reduced.matches)replay(true);});
  async function loadRun(file,daily=null) {
    const request=++state.loading;
    state.run=null;state.daily=null;state.runMessage='Loading saved run.';status('');render();
    try {
      const run=await fetchJson(`runs/${file}`);
      if(request!==state.loading)return;
      state.run=run;state.daily=daily;state.filter='all';$('wallet').value=run.wallet;$('from').value=run.window.from;$('to').value=run.window.to;
      $('run-picker').value=daily?'':run.id;
      if(daily)state.expandedDay=daily.day;
      render();
    } catch {if(request!==state.loading)return;state.runMessage='Saved run unavailable. Choose another run.';render();}
  }
  // Sealed row: hash its run file against the pack listing; the tamper button edits one digit of the shown value.
  let rowCheckId=0;
  const proofParts=()=>{const proof=$('screen').querySelector('#row-proof');return proof&&{proof,badge:proof.querySelector('[data-badge]'),digest:proof.querySelector('[data-digest]'),
    button:proof.querySelector('[data-row-tamper],[data-recovery-tamper]'),target:$('screen').querySelector('[data-received]')??$('screen').querySelector('.rc-value')};};
  function showProof(parts,{digest,match,title,changed,shown}){
    const verdict=match?'match':'mismatch';
    parts.digest.textContent=`${digest.slice(0,8)}…${digest.slice(-7)}`;parts.digest.title=digest;
    parts.proof.dataset.state=verdict;parts.badge.dataset.state=verdict;parts.badge.textContent=match&&!changed?'verified':verdict;parts.badge.title=title;
    const target=parts.target;target.dataset.original??=target.textContent;
    if(changed){target.textContent=shown;target.dataset.state='mismatch';}else{target.textContent=target.dataset.original;delete target.dataset.state;}
    // A receipt with no number on its card renders no tamper button; its digest and badge still settle.
    if(parts.button){parts.button.setAttribute('aria-pressed',String(changed));parts.button.textContent=changed?'Undo the change':'Change one digit';}
  }
  async function checkRow(changed){
    const where=state.rowRoute,row=state.row,parts=proofParts(),id=++rowCheckId;
    if(!where||!row||!parts)return;
    parts.button.disabled=true;
    try {
      const result=await sealedRowCheck({day:where.day,wallet:where.wallet,needle:rowNeedle(row)},undefined,changed);
      if(id!==rowCheckId)return;
      showProof(parts,{digest:result.digest,match:result.match,changed,shown:changed?tamperedText(row,result.value):'',
        title:result.match?`The pack lists this digest for the wallet, and the pack matches its Solana memo.`:result.packOk?`The pack lists ${result.expected?.slice(0,8)}… for this wallet; this copy no longer matches.`:'The pack does not match its Solana memo.'});
    } catch {if(id!==rowCheckId)return;parts.badge.dataset.state='error';parts.badge.textContent='unavailable';parts.digest.textContent='sealed file unavailable';}
    finally {parts.button.disabled=false;}
  }
  async function checkRecovery(changed){
    const recovery=state.recovery,parts=proofParts(),id=++rowCheckId;
    if(!recovery||!parts)return;
    try {
      const {digest,value}=await recoveryDigest(recovery,changed);
      if(id!==rowCheckId)return;
      showProof(parts,{digest,match:digest===recovery.sha256,changed,shown:changed?tamperedText(recoveryRow(recovery),value):'',
        title:digest===recovery.sha256?'Matches the SHA-256 the server issued with this receipt.':'This copy no longer matches the issued SHA-256.'});
    } catch {parts.badge.dataset.state='error';parts.badge.textContent='unavailable';}
  }
  // Newest sealed pack: recompute its SHA-256 here, edit one digit, or read the memo on Solana.
  let packBytes=null;
  const packParts=()=>{const root=$('screen').querySelector('[data-pack]');return root&&{out:root.querySelector('[data-pack-digest]'),tamper:root.querySelector('[data-pack-tamper]'),verify:root.querySelector('[data-pack-verify]'),status:root.querySelector('[data-pack-status]')};};
  async function hashPack(changed){
    const seal=state.dailyCatalog[0]?.seal,parts=packParts();
    if(!seal||!parts)return;
    const {out,tamper:button,status}=parts;
    try {
      packBytes??=await fetch(sealFileUrl(seal),{cache:'no-store'}).then(async response=>{if(!response.ok)throw new Error('Sealed file unavailable.');return new Uint8Array(await response.arrayBuffer());});
      const digest=await sha256Hex(changed?changeOneDigit(packBytes):packBytes);
      out.textContent=digest;out.dataset.state=digest===seal.sha256?'match':'mismatch';
      button.setAttribute('aria-pressed',String(changed));button.textContent=changed?'Undo the change':'Change one digit';
      status.dataset.state=digest===seal.sha256?'match':'mismatch';
      status.textContent=changed?'One digit changed in your copy: its SHA-256 no longer matches the memo.':digest===seal.sha256?'Your copy matches the SHA-256 in the memo.':'Your copy does not match the memo.';
    } catch(error) {out.textContent=error.message;out.dataset.state='error';throw error;}
  }
  // Change one digit and Verify on Solana run one step at a time with both buttons locked; Verify restores the published copy first.
  const packSteps=sealSteps({show:hashPack,
    lock:()=>{const parts=packParts();if(parts)parts.tamper.disabled=parts.verify.disabled=true;},
    unlock:()=>{const parts=packParts();if(parts)parts.tamper.disabled=parts.verify.disabled=false;},
    async verify(){
      const seal=state.dailyCatalog[0]?.seal,status=packParts()?.status;
      if(!seal||!status)return;
      status.removeAttribute('data-state');status.textContent='Reading the memo on Solana mainnet…';
      try {const ok=await verifySavedSeal(seal,RPC_URL);status.dataset.state=ok?'match':'mismatch';status.textContent=ok?'Verified · the file and the Solana memo match':'Seal mismatch';}
      catch(error){status.dataset.state='error';status.textContent=error.message;}
    }});
  const download=({filename,content})=>{
    const url=URL.createObjectURL(new Blob([content],{type:'text/csv'}));
    const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  let opener;
  function showDrawer(html) {
    const drawer=$('drawer');drawer.innerHTML=html+'<div class="sr-only" id="drawer-copy-status" role="status"></div>';drawer.showModal();drawer.scrollTop=0;$('close-drawer').onclick=()=>drawer.close();
  }
  function openRow(id) {
    const row=state.run?.investigations.find(r=>r.event.id===id);if(!row)return;
    opener=document.activeElement;
    for (const button of document.querySelectorAll('.row-open'))button.setAttribute('aria-expanded',String(button.dataset.open===id));
    showDrawer(renderDrawer(row,state.run.id==='live'?null:drawerSeal(),state.daily?'Try the integrity check on the daily pack that contains this run.':undefined));
  }
  $('drawer').addEventListener('close',()=>{for(const button of document.querySelectorAll('.row-open'))button.setAttribute('aria-expanded','false');opener?.focus();});
  async function copyValue(button) {
    const original=button.title;
    let message='Copied';
    try {await navigator.clipboard.writeText(button.dataset.copy);} catch {message='Copy unavailable';}
    button.textContent=message;
    ($('drawer-copy-status')??$('copy-status')).textContent=message;
    button.setAttribute('aria-label',`${message} · ${original}`);
    setTimeout(()=>{button.textContent='Copy';button.setAttribute('aria-label',original);},1400);
  }
  async function checkSeal(target) {
    const card=target.closest('.verification'),out=card.querySelector('output');
    const verify=card.querySelector('[data-verify]'),tamper=card.querySelector('[data-tamper]');
    const seal=sealsForChecks().find(s=>s.signature===verify.dataset.verify);
    if(!seal)return;
    const daily=view()==='run'&&state.daily?.seal.signature===seal.signature;
    const changed=target===tamper&&tamper.getAttribute('aria-pressed')!=='true';
    verify.disabled=tamper.disabled=true;
    out.textContent=target===verify?'Checking the file and memo…':'Comparing file digests…';
    out.removeAttribute('data-state');
    try{
      if(target===verify){
        const result=daily?await verifyDailySeal(seal,state.run,RPC_URL):await verifySavedSeal(seal,RPC_URL);
        const match=daily?result.startsWith('Verified:'):result;
        out.textContent=daily?result:match?'Verified · file and memo match':'Seal mismatch';
        out.dataset.state=match?'match':'mismatch';
        tamper.setAttribute('aria-pressed','false');
        tamper.textContent='Change one digit';
      }else{
        const result=await checkSealBytes(seal,changed);
        if(!result.originalMatches)throw new Error('The saved file differs from the seal.');
        tamper.setAttribute('aria-pressed',String(changed));
        tamper.textContent=changed?'Undo the change':'Change one digit';
        out.textContent=result.matches?'Original file matches the recorded digest':'Edited file fails the recorded digest';
        out.dataset.state=result.matches?'match':'mismatch';
      }
    }catch(error){out.textContent=error.message;out.dataset.state='mismatch';}
    finally{verify.disabled=tamper.disabled=false;}
  }
  for(const id of ['drawer','run-ledgers','toolbar-context'])$(id).addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(button?.dataset.copy!==undefined)copyValue(button);
    if(button?.matches('[data-verify],[data-tamper]'))checkSeal(button);
    if(button?.hasAttribute('data-mcp-smoke'))runMcpSmoke(button);
  });
  $('screen').addEventListener('click',async event=>{
    const jump=event.target.closest('a[data-jump]');
    if(jump?.dataset?.jump){event.preventDefault?.();document.getElementById(jump.dataset.jump)?.scrollIntoView({behavior:'smooth',block:'start'});document.getElementById('wallet')?.focus({preventScroll:true});return;}
    if(event.target.closest('a'))return;
    const target=event.target.closest('button');if(!target)return;
    if(target.dataset.copy!==undefined){await copyValue(target);return;}
    if(target.dataset.universe)location.hash=`#/method/${target.dataset.universe}`;
    if(target.hasAttribute('data-next'))replay();
    if(target.hasAttribute('data-all'))replay(true);
    if(target.hasAttribute('data-row-tamper')){checkRow(target.getAttribute('aria-pressed')!=='true');return;}
    if(target.hasAttribute('data-recovery-tamper')){checkRecovery(target.getAttribute('aria-pressed')!=='true');return;}
    if(target.hasAttribute('data-pack-tamper')){packSteps.tamper().catch(()=>{});return;}
    if(target.hasAttribute('data-pack-verify')){packSteps.verify().catch(()=>{});return;}
    if(target.hasAttribute('data-koinly')){const file=view()==='row'?rowKoinly(state.row):recoveryKoinly(state.recovery);if(file)download(file);return;}
    if(target.hasAttribute('data-case-koinly')){const file=caseKoinlyFile(state.currentCase);if(file)download(file);}
    if(target.hasAttribute('data-case-details') && state.currentCase){opener=target;showDrawer(renderCaseDrawer(state.currentCase,drawerSeal()));}
    if(target.dataset.tryInput){$('ask-text').value=target.dataset.tryInput;submitAsk();return;}
    if(target.dataset.open)openRow(target.dataset.open);
    if(target.dataset.filter){state.filter=target.dataset.filter;const active=state.filter;render();document.querySelector(`[data-filter="${active}"]`)?.focus();}
    if(target.dataset.download) {
      const name=target.dataset.download, content=name==='evidence' ? JSON.stringify(state.run,null,2) : state.run.csv[name];
      const url=URL.createObjectURL(new Blob([content],{type:name==='evidence' ? 'application/json' : 'text/csv'}));
      const a=document.createElement('a');a.href=url;a.download=name==='evidence' ? `${state.run.id}-evidence.json` : koinlyName(state.run,name);a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    if(target.dataset.verify||target.dataset.tamper)await checkSeal(target);
  });
  const showTheme=dark=>{$('theme').textContent=dark?'light':'dark';$('theme').setAttribute('aria-label',`Toggle ${dark?'light':'dark'} theme`);$('theme').setAttribute('aria-pressed',String(dark));};
  function toggleTheme(){const dark=document.documentElement.classList.toggle('dark');showTheme(dark);try{localStorage.setItem('theme',dark?'dark':'light');}catch{}}
  showTheme(Boolean(document.documentElement.classList.contains?.('dark')));
  $('theme').onclick=toggleTheme;
  document.addEventListener('keydown',event=>{
    if(event.target.closest('input,textarea,select,[contenteditable=true]'))return;
    if(event.key==='t'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();toggleTheme();}
    if(event.key==='Escape'&&$('drawer').open)$('drawer').close();
    if(!event.ctrlKey&&!event.metaKey&&!event.altKey&&!$('drawer').open&&view()==='case'&&(event.key==='ArrowRight'||event.key===' '&&!event.target.closest('button,a,summary'))){event.preventDefault();replay();}
  });
  window.addEventListener('hashchange',route);
  $('run-picker').onchange=()=>{const id=$('run-picker').value;if(!state.catalog.some(r=>r.id===id))return;history.replaceState(null,'','#/run');$('run-menu').open=false;loadRun(`${encodeURIComponent(id)}.json`);};
  $('daily-picker').addEventListener('click',event=>{
    const button=event.target.closest('button[data-day]');
    if(button){state.expandedDay=state.expandedDay===button.dataset.day?null:button.dataset.day;dailyPicker();document.querySelector(`[data-day="${button.dataset.day}"]`)?.focus();}
    if(event.target.closest('a'))$('run-menu').open=false;
  });
  $('connect').onclick=async()=>{
    const provider=window.phantom?.solana ?? window.solana;
    if(!provider){status('No Solana wallet available. Paste an address.');return;}
    try {const result=await provider.connect();$('wallet').value=(result.publicKey ?? provider.publicKey).toString();status('');}catch{status('Wallet connection cancelled.');}
  };
  const askStatus=text=>{$('ask-status').textContent=text;$('ask-status').hidden=!text;};
  // The landing composer links here with ?ask=; prefill and run it once boot finishes so no unrelated case flashes first.
  const asked=new URLSearchParams(location.search).get('ask')?.trim()??'';
  if(asked){$('ask-text').value=asked.slice(0,500);$('case-ask').hidden=false;}
  // Own model key: provider pills, preset models (or a custom name), and a base URL for a local OpenAI-compatible server.
  const OWN={openai:{name:'OpenAI',models:['gpt-6-luna','gpt-5.6-sol','gpt-5.6-luna'],key:'sk-…'},anthropic:{name:'Anthropic',models:['claude-sonnet-5-5','claude-opus-5-5','claude-haiku-5-5'],key:'sk-ant-…'},
    gemini:{name:'Gemini',models:['gemini-3.8-flash','gemini-4-carbon','gemini-4-hydrogen'],key:'AIza…'},local:{name:'local',models:['qwen3:8b','llama3.3'],key:'Optional'}};
  const CUSTOM='__custom';
  const ownProvider=()=>OWN[$('ask-provider').value]?$('ask-provider').value:'openai';
  const onLocalhost=/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname??'');
  // Wallet runs send only x-openai-key, so on #/run the selector offers OpenAI alone; the checker keeps all four.
  let walletOnly=false;
  function syncModel(){
    const custom=$('ask-model-pick').value===CUSTOM;
    $('ask-model').hidden=!custom;
    if(!custom)$('ask-model').value=$('ask-model-pick').value;
    return custom;
  }
  function pickProvider(id,focus=false){
    const p=OWN[id]?id:'openai',radios=[...document.querySelectorAll('.own-providers [data-provider]')];
    // A key typed for one provider is never sent to another: changing provider, by click or keyboard, empties the field.
    if($('ask-provider').value!==p)$('ask-key').value='';
    $('ask-provider').value=p;
    radios.forEach((radio,i)=>{const on=radio.dataset.provider===p;radio.setAttribute('aria-checked',String(on));radio.tabIndex=on?0:-1;if(on){radio.parentElement?.style.setProperty('--i',String(i));if(focus)radio.focus();}});
    $('ask-model-pick').innerHTML=OWN[p].models.map(m=>`<option value="${e(m)}">${e(m)}</option>`).join('')+`<option value="${CUSTOM}">Custom model…</option>`;
    $('ask-model').value='';syncModel();
    $('ask-key').placeholder=OWN[p].key;
    $('ask-key-label').textContent=p==='local'?'API key · optional':'API key';
    $('own-url').hidden=$('own-local').hidden=p!=='local';
    $('own-local').textContent=onLocalhost?'Your server runs on this machine, so this page can reach it: Ollama, LM Studio or any OpenAI-compatible URL ending in /v1.'
      :'This hosted site cannot reach your computer. Use a public https endpoint here, or run a local clone (npm run web) to use a model on your machine.';
  }
  // One model-key disclosure: under the ask bar on the checker, under the wallet form on #/run, absent elsewhere.
  function placeOwn(current){
    const own=$('own'),run=current==='run',host=run?$('own-run-slot'):$('case-ask');
    own.hidden=!['case','row','recover','run'].includes(current);
    walletOnly=run;
    for(const radio of document.querySelectorAll('.own-providers [data-provider]'))radio.disabled=run&&radio.dataset.provider!=='openai';
    if(run&&ownProvider()!=='openai')pickProvider('openai');
    $('own-toggle-note').textContent=run?'(optional — OpenAI key supported for wallet runs)':'(optional — free tier uses our hosted planner)';
    if(own.parentElement===host||!host.insertBefore)return;
    if(run)host.appendChild(own);else host.insertBefore(own,$('ask-status'));
  }
  function setOwn(open){
    $('own-toggle').setAttribute('aria-expanded',String(open));
    $('own-panel').dataset.open=String(open);
    $('own-inner').inert=!open;
  }
  $('own-toggle').onclick=()=>setOwn($('own-toggle').getAttribute('aria-expanded')!=='true');
  for(const radio of document.querySelectorAll('.own-providers [data-provider]')){
    radio.addEventListener('click',()=>pickProvider(radio.dataset.provider));
    radio.addEventListener('keydown',event=>{
      const ids=walletOnly?['openai']:Object.keys(OWN),step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
      if(!step)return;event.preventDefault();
      pickProvider(ids[(ids.indexOf(ownProvider())+step+ids.length)%ids.length],true);
    });
  }
  $('ask-model-pick').onchange=()=>{if(syncModel())$('ask-model').focus();};
  pickProvider('openai');
  const askErrorText=(raw,fallback='Investigation unavailable. Check the input or try again.')=>{
    if(/COINGECKO_API_KEY|has no CoinGecko key/i.test(String(raw??'')))return 'This server has no CoinGecko key; the hosted site does.';
    return fallback;
  };
  async function submitAsk(event) {
    event?.preventDefault();
    const provider=ownProvider(),base=provider==='local'?$('ask-base').value.trim():'';
    let key=$('ask-key').value.trim(),model=$('ask-model').value.trim();
    const own=Boolean(key||base);
    if(own&&provider==='local'){
      let url=null;try{url=new URL(base);}catch{}
      if(!url||!['http:','https:'].includes(url.protocol)){askStatus('Enter the base URL of your OpenAI-compatible server, such as http://localhost:11434/v1.');$('ask-base').focus();return;}
    }
    if(own&&!model){askStatus(`Set a model for your ${OWN[provider].name} key.`);($('ask-model').hidden?$('ask-model-pick'):$('ask-model')).focus();return;}
    const text=$('ask-text').value.trim();if(!text){askStatus('Enter a transaction, mint, CSV row or quote.');return;}
    const requestId=++state.caseLoading,planner=own?'llm':'fixed';
    if(!own&&looksLikeSignature(text)){
      $('ask-submit').disabled=true;askStatus('Reading the transaction on Solana mainnet.');
      try {
        const response=await fetch('/api/recover',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
        const body=await response.json().catch(()=>({}));
        if(requestId!==state.caseLoading)return;
        if(!response.ok||body.error||!body.tier){askStatus(askErrorText(body.error,body.error??'Recovery unavailable. Try a sample case.'));return;}
        state.recovery=body;history.replaceState(null,'','#/recover');render();askStatus('');
      } catch {if(requestId===state.caseLoading)askStatus('Recovery unavailable. Try a sample case.');}
      finally {$('ask-submit').disabled=false;}
      return;
    }
    const headers={'content-type':'application/json'};if(key)headers['x-model-key']=key;
    // The key leaves the page only in this request's header; the field is emptied before the response arrives.
    $('ask-key').value='';$('ask-submit').disabled=true;askStatus(own?`Investigating with your ${OWN[provider].name} model.`:'Investigating input.');
    try {
      const pending=fetch('/api/ask',{method:'POST',headers,body:JSON.stringify({text,planner,...(own?{model,provider,...(base?{base_url:base}:{})}:{})})});
      key='';delete headers['x-model-key'];
      const response=await pending,body=await response.json().catch(()=>({}));
      if(!response.ok || body.error)throw new Error(body.error||'Failed');
      const c=packCase({id:'try',label:'Your input',kind:'live',planner,input:text},body);
      if(requestId!==state.caseLoading)return;
      state.currentCase=c;state.visible=c.trace.length;
      // Keep the live result in memory; keys and requests never enter storage or the URL.
      history.replaceState(null,'','#/case/try');render();askStatus('');
    } catch(error) {
      if(requestId!==state.caseLoading)return;
      const message=askErrorText(error?.message);
      state.currentCase=null;render();$('screen').innerHTML=`<p class="empty">${e(message)}</p>`;askStatus('');
    } finally {key='';model='';$('ask-submit').disabled=false;}
  }
  $('ask-form').onsubmit=submitAsk;
  $('wallet-form').onsubmit=async event=>{
    event.preventDefault();
    let key=$('ask-key').value.trim(), model=$('ask-model').value.trim();
    if(key&&ownProvider()!=='openai'){status('Wallet runs take an OpenAI key. Pick OpenAI, or clear the key to use the hosted planner.');return;}
    if(key&&!model){status('Set a model for your OpenAI key.');($('ask-model').hidden?$('ask-model-pick'):$('ask-model')).focus();return;}
    if(!key)model='';
    const wallet=$('wallet').value.trim(), from=$('from').value, to=$('to').value;
    const saved=state.catalog.find(r=>r.wallet===wallet&&r.window.from===from&&r.window.to===to);
    if(saved&&!key){history.replaceState(null,'','#/run');await loadRun(`${encodeURIComponent(saved.id)}.json`);status('');return;}
    $('ask-key').value='';$('investigate').disabled=true;status('Investigating wallet.');
    ++state.loading;
    try {
      const headers={'content-type':'application/json'};if(key)headers['x-openai-key']=key;
      const request=fetch('/api/run',{method:'POST',headers,body:JSON.stringify({wallet,from,to,...(key?{model}:{})})});
      key='';delete headers['x-openai-key'];
      const response=await request;if(!response.ok||!response.body)throw new Error('Live runs are paused; showing saved runs.');
      let complete=false;
      const consume=line=>{
        if(!line.trim())return;const msg=JSON.parse(line);
        if(msg.type==='error')throw new Error(msg.message);
        if(msg.type==='extraction')status(`Fetching · ${msg.fetched} records · ${msg.calls} API calls`);
        if(msg.type==='complete'){
          const csv=Object.fromEntries(Object.entries(msg.files).filter(([n])=>n.endsWith('.csv')));
          state.run=packRun({id:'live',label:'Live run',summary:msg.summary,investigations:JSON.parse(msg.files['investigations.json']),csv,model_name:model||null});
          state.daily=null;state.filter='all';complete=true;
        }
      };
      const reader=response.body.getReader(), decoder=new TextDecoder();let pending='';
      try {while(true){const {value,done}=await reader.read();pending+=decoder.decode(value,{stream:!done});const lines=pending.split('\n');pending=lines.pop();for(const line of lines)consume(line);if(done)break;}consume(pending);}
      finally{await reader.cancel();}
      if(!complete)throw new Error('The run ended before completion.');
      history.replaceState(null,'','#/run');render();status('');
    } catch(error){status(error.message);}
    finally{key='';model='';$('investigate').disabled=false;}
  };
  const initial=await Promise.allSettled([fetchJson('runs/index.json'),fetchJson('runs/batch.json'),fetchJson('runs/seals.json'),fetchJson('cases/index.json'),fetchJson('runs/daily.json'),fetchJson('runs/fresh.json'),fetchJson('runs/eval_pooled.json')]);
  state.catalog=initial[0].status==='fulfilled'?initial[0].value:[];
  state.method=initial[1].status==='fulfilled'?initial[1].value:null;
  state.seals=initial[2].status==='fulfilled'?initial[2].value:[];
  state.caseCatalog=initial[3].status==='fulfilled'?initial[3].value:[];
  state.dailyCatalog=initial[4].status==='fulfilled'?initial[4].value:[];
  state.fresh=initial[5].status==='fulfilled'?initial[5].value:[];
  state.pooled=initial[6].status==='fulfilled'?initial[6].value:null;
  if(!location.hash||location.hash==='#'||location.hash==='#/')history.replaceState(null,'',rowHash(SAMPLE_ROWS.swap));
  const latest=state.dailyCatalog[0];
  if(latest)$('chip-seal-text').textContent=`Verify daily proof (${latest.wallets.length} wallets)`;
  paintSprites(document);
  $('run-picker').innerHTML=state.catalog.map(r=>`<option value="${e(r.id)}">${e(r.label)}</option>`).join('');
  $('run-picker').disabled=!state.catalog.length;
  function renderLedgers(){
    $('run-ledgers').innerHTML=renderFresh(state.fresh,'cards')+renderLaterSeals(state.later)+
      (LIVE_SEALS?`<button class="ledger-refresh" type="button" data-later>Look for newer seals</button>`:'');
  }
  $('run-ledgers').addEventListener('click',async event=>{
    const button=event.target.closest('[data-later]');
    if(!button)return;
    button.disabled=true;
    state.later=await laterSeals(sealsForChecks(),RPC_URL,LIVE_SEALS);
    renderLedgers();
    $('run-ledgers').querySelector('[data-later]')?.focus();
  });
  if(asked){
    history.replaceState(null,'','#/case/try');
    render();
    $('screen').innerHTML='<p class="empty loading">Investigating your input…</p>';
    await submitAsk();
  }else{
    await route();
    const requestedRow=new URL(location.href).searchParams.get('row');
    if(view()==='run'&&requestedRow){
      const row=state.run?.investigations.find(r=>r.event.symbol===requestedRow);
      if(row)openRow(row.event.id);
    }
  }
}
if(typeof document!=='undefined')boot().catch(()=>{document.getElementById('screen').innerHTML='<p class="empty">Saved data unavailable.</p>';});
