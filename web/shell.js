import { caseKoinlyCsv } from './case.js';
import { RPC_URL } from './config.js';
import { short, words, number } from './data.js';
import { label } from './copy.js';
import { bayer, canvasScene, displayUsd, mcpSmokeCard, observeBars, pairedBars, placeCredits, runMcpSmoke, studioFooter, studioHeader } from './presentation.js';
import { paintScenes, paintSprites } from './pixel.js';
import { valuationDecision } from './valuation.js';
import { verifyReceipt } from './receipt.js';
import { changeOneDigit, hex, sealFileUrl, sealedRowCheck, sealSteps, verifySavedSeal } from './seal.js';
export { changeOneDigit, changeField, sealedRowCheck } from './seal.js';

const getJson = async path => {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error('Saved data unavailable.');
  return response.json();
};
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
function utcMinute(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unavailable';
}

export function recordedAnswerLabel(receipt) {
  return `Recorded answer · evidence fetched ${utcMinute(receipt?.evidence_cutoff)} · replayed ${utcMinute(receipt?.issued_at)}`;
}

export function pairedHeadline(batch) {
  const { agent, naive, display_n: rows } = batch.universes.find(universe => universe.id === 'v1').sealed.paired.market;
  return `${agent.display.median} vs ${naive.median.toFixed(1)}% baseline · median error, same ${rows} held-out rows`;
}

export function rowReplay(record) {
  const { task, trace, tier, display, naive, primary, label } = record;
  const { candidates } = trace.find(step => step.tool === 'resolve_ticker').result;
  const scale = trace.find(step => step.tool === 'scaled_amount_check').result;
  return {
    missingPrice: label.match(/\$\d+(?:\.\d+)?/)?.[0],
    row: task.input,
    candidates: candidates.map(({ mint }) => ({ mint, match: task.candidates.find(candidate => candidate.mint === mint)?.matches[0] })),
    multiplier: task.multiplier === scale.multiplier ? task.display_multiplier : String(scale.multiplier),
    scaleSource: task.multiplier_source,
    pools: ['per raw unit', 'per display unit'].map(unit => task.pools.find(pool => pool.unit === unit)),
    displayPrice: task.context.display_price,
    priceUnit: task.context.unit,
    naivePrice: display.naive,
    naiveMethod: naive.how,
    ratio: primary.text,
    csv: caseKoinlyCsv(task.context.symbol, task.context.time, tier.price_usd),
  };
}

export function readQuoteResponse(message) {
  const entry = message?.result?.content?.find(item => item.type === 'text');
  if (message?.error || message?.result?.isError || !entry) throw new Error('The server could not check the quote.');
  const result = JSON.parse(entry.text);
  if (!result || typeof result.verdict !== 'string') throw new Error('The server returned an invalid answer.');
  return result;
}

export function changeReceiptDigit(receipt) {
  const copy = structuredClone(receipt), decision = copy.decision;
  const field = Number.isFinite(decision?.price_usd) ? [decision, 'price_usd'] : [copy.question, 'quoted_price_usd'];
  const text = new TextDecoder().decode(changeOneDigit(new TextEncoder().encode(String(field[0][field[1]]))));
  field[0][field[1]] = Number(text);
  return copy;
}

export function createLiveQuoteRunner(fetcher = fetch, deadline = () => AbortSignal.timeout(30_000)) {
  let remaining = 3, pending = false;
  return {
    get disabled() { return pending || remaining === 0; },
    get capped() { return remaining === 0; },
    async run(args) {
      if (pending) return { state: 'busy' };
      if (!remaining) return { state: 'capped' };
      remaining--;
      pending = true;
      const signal = deadline();
      try {
        const response = await fetcher('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_quote', arguments: args } }), signal });
        if (response.status !== 200) return { state: 'http', code: response.status };
        try { return { state: 'done', result: readQuoteResponse(await response.json()) }; }
        catch (error) { return signal.aborted ? { state: 'timeout' } : { state: 'invalid', reason: error instanceof SyntaxError ? 'The response could not be read.' : error.message }; }
      } catch {
        return { state: signal.aborted ? 'timeout' : 'network' };
      } finally {
        pending = false;
      }
    },
  };
}

function initShell() {
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const put = (selector, text) => { const node = $(selector); if (node) node.textContent = text; };
  const status = (selector, state, text) => {
    const node = $(selector);
    node.dataset.state = state;
    node.textContent = text;
  };
  const choiceText = (button, text) => { (button.querySelector('.choice-text') ?? button).textContent = text; };

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  document.documentElement.classList.add('js');
  $('#header').innerHTML = studioHeader('home');
  studioFooter();
  placeCredits();
  paintSprites();
  paintScenes();
  $('#proof-mcp').innerHTML = mcpSmokeCard();
  $('#proof-mcp').querySelector('[data-mcp-smoke]').onclick = event => runMcpSmoke(event.currentTarget);

  initConnect();
  // The same theme switch as the app; the choice carries across pages.
  const theme = $('#theme');
  const showTheme = dark => { theme.textContent = dark ? 'light' : 'dark'; theme.setAttribute('aria-pressed', String(dark)); theme.setAttribute('aria-label', `Toggle ${dark ? 'light' : 'dark'} theme`); };
  showTheme(document.documentElement.classList.contains('dark'));
  theme.addEventListener('click', () => {
    const dark = document.documentElement.classList.toggle('dark');
    showTheme(dark);
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch {}
  });

  // Inspector: a segmented switch picks one receipt; the hero menu and the end button jump to one.
  const inspector = $('#inspector'), modeBar = $('.modes'), modeTabs = $$('.modes [role="tab"]'), modePanels = $$('[data-mode-panel]');
  const placeModes = () => {
    const on = modeTabs.find(tab => tab.getAttribute('aria-selected') === 'true');
    if (!on) return;
    modeBar.style.setProperty('--x', `${on.offsetLeft}px`);
    modeBar.style.setProperty('--w', `${on.offsetWidth}px`);
  };
  function select(mode, { focus = false, scroll = false } = {}) {
    if (!modeTabs.some(tab => tab.dataset.mode === mode)) return;
    inspector.dataset.mode = mode;
    for (const tab of modeTabs) {
      const on = tab.dataset.mode === mode;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      if (on && focus) tab.focus();
    }
    for (const panel of modePanels) panel.hidden = panel.dataset.modePanel !== mode;
    placeModes();
    if (scroll) $('#demo').scrollIntoView({ behavior: reduce.matches ? 'auto' : 'smooth', block: 'start' });
  }
  for (const tab of modeTabs) {
    tab.addEventListener('click', () => select(tab.dataset.mode));
    tab.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      select(modeTabs[(modeTabs.indexOf(tab) + step + modeTabs.length) % modeTabs.length].dataset.mode, { focus: true });
    });
  }
  addEventListener('resize', placeModes);
  document.fonts?.ready.then(placeModes);
  placeModes();
  const splitMenu = $('.split-menu');
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-goto]');
    if (target) {
      event.preventDefault();
      if (splitMenu) splitMenu.open = false;
      select(target.dataset.goto, { scroll: true });
      return;
    }
    for (const menu of document.querySelectorAll('details.split-menu[open], details.nav-menu[open]')) if (!menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    for (const menu of document.querySelectorAll('details.split-menu[open], details.nav-menu[open]')) menu.open = false;
  });
  const fromHash = () => {
    const id = location.hash.slice(1);
    if (modeTabs.some(tab => tab.dataset.mode === id)) { select(id); $('#demo').scrollIntoView({ block: 'start' }); }
  };
  addEventListener('hashchange', fromHash);
  fromHash();
  // The own-case input hands the text to the app, which prefills it and waits for the visitor to send.
  for (const form of $$('#hero-ask')) form.addEventListener('submit', event => {
    event.preventDefault();
    const text = form.querySelector('input').value.trim();
    location.href = text ? `app.html?ask=${encodeURIComponent(text.slice(0, 500))}#/case` : 'app.html#/case';
  });

  for (const toggle of $$('.toggle')) toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));

  // Tape: the marquee can be paused.
  const tapeButton = $('#tape-pause');
  tapeButton.addEventListener('click', () => {
    const paused = $('#tape').classList.toggle('paused');
    tapeButton.setAttribute('aria-pressed', String(paused));
    tapeButton.textContent = paused ? 'play the tape' : 'pause the tape';
  });

  // Benchmark toggle: median error or share of rows more than 20% off.
  const seg = $('.seg'), segButtons = [...seg.querySelectorAll('button')];
  function placeIndicator() {
    const on = segButtons.find(button => button.getAttribute('aria-pressed') === 'true');
    const width = seg.clientWidth - 4;
    seg.style.setProperty('--l', `${on.offsetLeft - 4}px`);
    seg.style.setProperty('--r', `${width - on.offsetLeft - on.offsetWidth}px`);
  }
  function showMetric(metric) {
    for (const button of segButtons) button.setAttribute('aria-pressed', String(button.dataset.metric === metric));
    for (const node of $$('.plan [data-median]')) {
      const next = node.dataset[metric];
      if (node.textContent === next) continue;
      node.textContent = next;
      if (node.classList.contains('fig')) { node.classList.remove('swap'); void node.offsetWidth; node.classList.add('swap'); }
    }
    placeIndicator();
  }
  for (const button of segButtons) button.addEventListener('click', () => showMetric(button.dataset.metric));
  addEventListener('resize', placeIndicator);
  document.fonts?.ready.then(placeIndicator);
  placeIndicator();
  for (const link of $$('[data-open-more]')) link.addEventListener('click', event => {
    event.preventDefault();
    const more = $('#bench-more');
    more.open = true;
    more.scrollIntoView({ behavior: reduce.matches ? 'auto' : 'smooth', block: 'center' });
  });

  initEvidenceScope();

  const callbacks = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) play(entry.target);
  }, { threshold: 0.25 });
  function play(block) {
    if (!callbacks.has(block)) return;
    observer.unobserve(block);
    block.classList.remove('playing');
    if (!reduce.matches) {
      void block.offsetWidth;
      block.classList.add('playing');
    }
    callbacks.get(block)?.();
  }
  function register(block, onPlay = null) {
    callbacks.set(block, onPlay);
    observer.observe(block);
  }
  // The headline and the benchmark cards use every sealed run pooled row by row (runs/eval_pooled.json).
  getJson('runs/eval_pooled.json').then(({ pooled }) => {
    const comparison = pairedBars(pooled);
    if (!comparison) return;
    put('#headline-number', `${pooled.agent.display.median} median error`);
    const agent = $('[data-fig="agent"]'), naive = $('[data-fig="naive"]');
    agent.dataset.median = pooled.agent.display.median;
    agent.dataset.share = pooled.agent.display.share_gt_20;
    naive.dataset.median = pooled.naive.display.median;
    naive.dataset.share = pooled.naive.display.share_gt_20;
    showMetric(segButtons.find(button => button.getAttribute('aria-pressed') === 'true').dataset.metric);
    $('#home-comparison').innerHTML = comparison;
    observeBars($('#home-comparison'));
  }).catch(() => {});
  getJson('runs/batch.json').then(batch => {
    const seals = batch.universes.flatMap(universe => universe.seals);
    return getJson('runs/daily.json').then(daily => [...seals, ...daily.map(day => ({ ...day.seal, run: day }))]).catch(() => seals);
  }).catch(() => getJson('runs/seals.json')).then(seals => {
    const latest = [...seals].filter(seal=>seal.file).sort((a,b)=>(b.slot??0)-(a.slot??0))[0];
    if(latest) initLandingSeal(latest);
  }).catch(() => put('#seal [data-loading]', 'The seal ledger is unavailable.'));

  // Receipt seal strips: hash the row's run file here and look its digest up in the sealed pack.
  const shortHash = digest => `${digest.slice(0, 8)}…${digest.slice(-7)}`;
  const shown = (panel, value) => panel.dataset.show === 'price' ? money.format(Number(value))
    : `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number(value))} ${panel.querySelector('.token-id strong').textContent}`;
  for (const panel of $$('[data-mode-panel][data-needle]')) {
    const badge = panel.querySelector('.seal-badge'), tamper = panel.querySelector('.seal-tamper');
    const digestNode = panel.querySelector('[data-digest]'), figure = panel.querySelector('[data-figure]'), original = figure.textContent;
    const row = { day: panel.dataset.day, wallet: panel.dataset.wallet, needle: panel.dataset.needle };
    const mark = (state, text) => { badge.dataset.state = state; badge.textContent = text; };
    let checked = null;
    async function show(changed) {
      const result = await sealedRowCheck(row, undefined, changed);
      digestNode.textContent = shortHash(result.digest);
      digestNode.dataset.state = result.match ? 'match' : 'mismatch';
      figure.textContent = changed ? shown(panel, result.value) : original;
      figure.dataset.state = changed ? 'mismatch' : '';
      mark(result.match ? 'match' : 'mismatch', result.match ? (changed ? 'match' : 'verified') : 'mismatch');
      badge.title = result.match ? `Listed in the sealed pack ${shortHash(result.pack)}, whose SHA-256 is in a Solana memo.` : 'This digest is not the one listed in the sealed pack.';
      tamper.setAttribute('aria-pressed', String(changed));
      choiceText(tamper, changed ? 'Undo the change' : 'Change one digit');
      tamper.disabled = false;
    }
    const check = () => checked ??= show(false).catch(() => { checked = null; mark('error', 'unavailable'); });
    tamper.addEventListener('click', () => show(tamper.getAttribute('aria-pressed') !== 'true').catch(() => mark('error', 'unavailable')));
    register(panel, check);
    check(); // The badge settles on load, not when the panel scrolls into view.
  }

  function initLandingSeal(seal) {
    const button = $('#verify-seal'), tx = $('#seal-transaction'), hash = $('#seal-hash');
    const name = seal.file.split('/').pop(), slot = Number.isFinite(seal.slot) ? seal.slot.toLocaleString('en-US') : null;
    put('#seal-file', seal.file);
    put('#seal-memo', seal.memo);
    put('#seal-time', utcMinute(seal.confirmed_at));
    put('#seal-slot', seal.slot ?? '—');
    put('#seal-expected', seal.sha256);
    const run = seal.run, sum = key => run.wallets.reduce((total, wallet) => total + (wallet[key] ?? 0), 0);
    put('#seal-name', name);
    put('#seal-intro', run ? `${run.wallets.length} of ${run.wallets.length} wallets · ${sum('priced')} rows priced · ${sum('refused')} refused`
      : `${seal.label ?? 'Run seal'}${slot ? ` · slot ${slot}` : ''}`);
    put('#seal-when', ` · ${utcMinute(seal.confirmed_at)}`);
    tx.href = 'https://solscan.io/tx/' + encodeURIComponent(seal.signature);
    tx.hidden = false;
    $('#seal [data-loading]').hidden = true;
    button.disabled = false;
    const tamper = $('#tamper-seal');
    let sealBytes = null;
    const sealFile = async () => {
      if (sealBytes) return sealBytes;
      const file = await fetch(sealFileUrl(seal), { cache: 'no-store' });
      if (!file.ok) throw new Error('Sealed file unavailable.');
      return sealBytes = new Uint8Array(await file.arrayBuffer());
    };
    // Hash the sealed file as published, or with one digit changed: the changed digest no longer matches the memo.
    // The first hash (when the card scrolls into view) animates and keeps the status line; later ones report in it.
    async function showCopy(on, first = false) {
      const animation = first && !reduce.matches ? new Promise(resolve => setTimeout(resolve, 740)) : null;
      if (first) {
        hash.classList.add('hashing');
        delete hash.dataset.state;
        tamper.setAttribute('aria-pressed', 'false');
        choiceText(tamper, 'Change one digit');
        hash.textContent = 'Computing digest';
      }
      try {
        const bytes = await sealFile(), digest = hex(await crypto.subtle.digest('SHA-256', on ? changeOneDigit(bytes) : bytes));
        await animation;
        hash.textContent = digest;
        hash.dataset.state = digest === seal.sha256 ? 'match' : 'mismatch';
        tamper.setAttribute('aria-pressed', String(on));
        choiceText(tamper, on ? 'Undo the change' : 'Change one digit');
        if (!first) status('#seal-status', hash.dataset.state, on
          ? 'One digit changed in the file. Its SHA-256 no longer matches the memo.'
          : 'Back to the sealed file. Its SHA-256 matches the memo again.');
      } catch (error) {
        if (!first) throw error;
        hash.textContent = 'File digest unavailable';
        hash.dataset.state = 'error';
      } finally {
        hash.classList.remove('hashing');
      }
    }
    // One step at a time with both buttons locked; Verify restores the published copy before it reads the memo.
    const steps = sealSteps({ show: showCopy,
      lock: () => { button.disabled = tamper.disabled = true; },
      unlock: () => { button.disabled = false; tamper.disabled = !['match', 'mismatch'].includes(hash.dataset.state); },
      async verify() {
        status('#seal-status', 'pending', 'Checking the file and Solana memo…');
        const match = await verifySavedSeal(seal, RPC_URL);
        status('#seal-status', match ? 'match' : 'mismatch', match
          ? 'Verified. The file and the memo match.'
          : 'Mismatch. The file digest or transaction memo differs from the ledger.');
      } });
    button.addEventListener('click', () => steps.verify().catch(error => status('#seal-status', 'error', `Could not verify. ${error.message}`)));
    tamper.addEventListener('click', () => steps.tamper().catch(error => status('#seal-status', 'error', `Could not hash the file. ${error.message}`)));
    hash.textContent = 'Ready to hash';
    register($('#seal'), () => steps.reset(true));
  }

  const live = createLiveQuoteRunner();
  const liveButton = $('#run-live');
  let displayedQuote;
  // Change and Undo reuse the same quote. Only the newest digest may update its status.
  let receiptCheck = 0;
  const receiptTamper = $('#tamper-receipt');
  let request;
  const cases = $$('.quote-cases button');
  async function verifyDisplayed(receipt, changed = false) {
    const check = ++receiptCheck;
    status('#agent-action', 'pending', 'Checking the receipt before adding a row…');
    status('#receipt-status', 'pending', 'Checking the receipt in your browser…');
    try {
      const verification = await verifyReceipt(receipt);
      if (receiptCheck !== check) return;
      if (!verification.ok || !request) {
        status('#agent-action', 'reject', 'Reject · No valuation added.');
        status('#receipt-status', 'mismatch', changed ? 'One digit changed in the receipt. Its SHA-256 no longer matches.'
          : !request ? 'Request unavailable.' : 'Receipt missing or invalid.');
        return;
      }
      const result = valuationDecision(request, receipt);
      const messages = {
        hold: 'Hold · Quote conflicts with the market. No row added.',
        reject: result.reason === 'different request' ? 'Reject · Receipt belongs to a different request.'
          : 'Reject · Point evidence conflicts with the verdict.',
        review: result.reason === 'pre_coverage' ? 'Review · Before coverage. No row added.' : 'Review · No usable point price. No row added.',
        accept: result.row && 'Accept · Add one valuation at ' + money.format(result.row.usdPerDisplayUnit) + ' per display unit.',
      };
      status('#agent-action', result.action, messages[result.action]);
      if (result.action === 'reject') status('#receipt-status', 'mismatch', result.reason === 'different request'
        ? 'Receipt does not match the selected request.' : 'Conflicting evidence. No valuation added.');
      else status('#receipt-status', 'match', 'Receipt verified in your browser');
    } catch {
      if (receiptCheck !== check) return;
      status('#agent-action', 'reject', 'Verification unavailable · No valuation added.');
      status('#receipt-status', 'error', 'Browser verification unavailable');
    }
  }
  receiptTamper.addEventListener('click', () => {
    const base = displayedQuote, on = receiptTamper.getAttribute('aria-pressed') !== 'true';
    if (!base?.receipt) return;
    const receipt = on ? changeReceiptDigit(base.receipt) : base.receipt;
    const price = receipt.decision?.price_usd;
    if (Number.isFinite(price)) put('#quote-price', money.format(price));
    else put('#quote-input', requestLabel(receipt.question.quoted_price_usd));
    $('#quote-price').dataset.state = on ? 'mismatch' : '';
    receiptTamper.setAttribute('aria-pressed', String(on));
    choiceText(receiptTamper, on ? 'Undo the change' : 'Change one digit');
    verifyDisplayed(receipt, on);
  });
  function requestLabel(price) {
    return 'SNDK · ' + money.format(price) + ' · ' + utcMinute(request.time);
  }
  async function showQuote(result, mode) {
    displayedQuote = result;
    put('#quote-input', requestLabel(request.price_usd));
    $('#quote-input').hidden = false;
    receiptTamper.setAttribute('aria-pressed', 'false');
    choiceText(receiptTamper, 'Change one digit');
    receiptTamper.disabled = !result.receipt?.question || !result.receipt?.decision;
    $('#quote-price').dataset.state = '';
    const receipt = result.receipt, decision = receipt?.decision ?? result;
    const ratio = Number.isFinite(decision.ratio) ? `${decision.ratio.toFixed(3)}×` : '';
    put('#quote-mode', mode === 'Recorded' ? 'Recorded answer' : mode);
    put('#quote-source', mode === 'Recorded' ? recordedAnswerLabel(receipt) : 'Live MCP request');
    put('#quote-verdict', words(decision.verdict));
    const source = receipt?.source?.kind ?? result.quote_source?.kind;
    put('#quote-price', Number.isFinite(decision.price_usd) ? money.format(decision.price_usd) : '—');
    const factor = receipt?.unit?.multiplier;
    put('#quote-multiplier', Number.isFinite(factor) ? Number(factor.toPrecision(6)) + '×' : '—');
    put('#quote-cutoff', utcMinute(receipt?.evidence_cutoff));
    put('#quote-explanation', source === 'scaled_unit' && ratio && decision.verdict === 'inconsistent'
      ? `The quote uses the raw unit and is ${ratio} the per-display-unit price.`
      : decision.verdict === 'consistent' ? 'The quote agrees with nearby trades per display unit.'
      : receipt?.refusal?.cause === 'pre_coverage' ? 'This event predates coverage, which starts May 1, 2026 UTC.'
      : receipt?.refusal?.cause === 'no_api_key' ? 'This server has no CoinGecko key; the hosted site does.'
      : [words(decision.explanation), ratio].filter(Boolean).join(' · ') || receipt?.refusal?.reason || '');
    put('#quote-hash', receipt?.sha256 ?? '—');
    $('.quote-result').hidden = false;
    $('#quote-loading').hidden = true;
    await verifyDisplayed(receipt);
  }
  register($('#live'));
  getJson('cases/sndk_raw_quote.json').then(async preset => {
    const args = { mint: preset.mint, time: preset.time, price_usd: preset.quote.quoted_price_usd };
    const requests = [args, { ...args, price_usd: 103.66 }, { ...args, time: '2026-04-30T23:59:59Z' }];
    const [first, extra] = await Promise.all([
      getJson('runs/mcp_check_quote_sndk.json').then(readQuoteResponse).catch(() => null),
      getJson('runs/valuation.json').catch(() => []),
    ]);
    const results = [first, ...extra.map(receipt => ({ receipt }))];
    function selectCase(i) {
      request = requests[i];
      cases.forEach((button, n) => button.setAttribute('aria-pressed', String(n === i)));
      status('#live-status', '', live.capped ? 'Live calls used for this page.' : '');
      return showQuote(results[i], 'Recorded');
    }
    request = args;
    if (first) await selectCase(0);
    else put('#quote-loading', 'Recorded answer missing. Try the live check.');
    cases.forEach((button, i) => {
      button.disabled = !results[i];
      button.addEventListener('click', () => selectCase(i));
    });
    liveButton.disabled = false;
    liveButton.addEventListener('click', async () => {
      ++receiptCheck;
      receiptTamper.disabled = true;
      status('#agent-action', 'pending', 'Waiting for a live receipt. No row added.');
      status('#receipt-status', 'pending', 'Checking the live quote…');
      const running = live.run(request);
      liveButton.disabled = true;
      cases.forEach(button => button.disabled = true);
      status('#live-status', '', '');
      const answer = await running;
      const states = {
        network: 'Could not reach the live check.',
        timeout: 'The live check timed out.',
        http: `The live check returned HTTP ${answer.code}.`,
        invalid: answer.reason,
        capped: 'Live calls used for this page.',
      };
      if (answer.state === 'done') await showQuote(answer.result, 'Live');
      else {
        status('#agent-action', 'reject', 'Live check unavailable · No valuation added.');
        status('#receipt-status', 'error', 'Select a saved example to replay its receipt.');
      }
      const result = states[answer.state] ?? '';
      const limit = live.capped && answer.state !== 'capped' ? 'I’ve used the live calls for this page.' : '';
      status('#live-status', result ? 'error' : '', [result, limit].filter(Boolean).join(' '));
      cases.forEach((button, i) => button.disabled = !results[i]);
      liveButton.disabled = live.disabled;
    });
  }).catch(() => status('#live-status', 'error', 'The live preset is unavailable.'));
}

const palette={priced:'#17b26a',nearest:'#f0a91c',refused:'#ff4f8b',sealed:'#356df5'};
const round=Math.PI*2;
const runHref='app.html#/run';
const caseHref=id=>`app.html#/case/${encodeURIComponent(id)}`;

function scopeRecord(symbol,tier,href) {
  const offset=tier.details?.max_offset_seconds;
  const price=tier.result_type==='range'?tier.band?.map(displayUsd).join(' – '):displayUsd(tier.price_usd);
  if(tier.result_type==='refusal')return {symbol,href,tone:'refused',verdict:`Refused · ${label('cause',tier.cause)}`,delta:'No defensible time match'};
  if(tier.tier==='nearest_trades')return {symbol,href,tone:'nearest',verdict:`Nearest trades · ${price}`,delta:Number.isFinite(offset)?`Δ ≤ ${number(offset)} s from event`:'Nearby trades'};
  if(tier.result_type==='range')return {symbol,href,tone:'nearest',verdict:'Price range',delta:'Candle covers the event'};
  return {symbol,href,tone:'priced',verdict:`Priced · ${price}`,delta:'Δ 0 s · same transaction'};
}

export async function scopeRecords(read=getJson) {
  const [run,catalog,universe,daily]=await Promise.all([
    read('runs/ghmx.json').catch(()=>null),
    read('cases/index.json').catch(()=>[]),
    read('runs/universe_v1.json').catch(()=>null),
    read('runs/daily.json').catch(()=>[]),
  ]);
  let qepe;
  const wallet=daily.flatMap(day=>day.wallets.map(wallet=>({...wallet,day:day.day}))).find(wallet=>wallet.day==='2026-12-04'&&wallet.wallet.startsWith('27xB5'));
  const published=await Promise.all([
    Promise.allSettled(catalog.map(item=>read(`cases/${encodeURIComponent(item.id)}.json`))),
    wallet?read(`runs/${wallet.file}`).catch(()=>null):null,
  ]);
  const cases=published[0].flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  const warren=universe?.pools_seen?.find(pool=>pool.name?.startsWith('Warren /'));
  const qepeRow=published[1]?.investigations.find(row=>row.event.symbol==='QEPE');
  if(qepeRow)qepe=scopeRecord('QEPE',qepeRow.tier,`app.html?row=QEPE#/run/daily/${wallet.day}/${wallet.wallet}`);
  const namedCases=cases.map(record=>{
    const ticker=record.task?.context.symbol??record.trace.find(step=>step.tool==='token_profile')?.result.symbol??
      record.trace.find(step=>step.tool==='parse_input')?.result.request?.ticker;
    const alias={sndk_mixed:'SNDK',sndk_raw_quote:'SNDK',ai_idle_pool:'AI',ket_premay:'KET',
      fcsc_launch:'FCSC',ghmx_not_indexed:'Unindexed',llm_csv_ticker:'SNDK',llm_ticker_quote:'SNDK'};
    return scopeRecord(short(ticker??alias[record.id]??record.label),record.tier,caseHref(record.id));
  });
  const runRows=(run?.investigations??[]).map(row=>{
    const symbol=row.event.symbol;
    return scopeRecord(short(symbol??row.event.mint),row.tier,symbol==='RNLD'?'app.html?row=RNLD#/run':runHref);
  });
  const rnld=runRows.find(row=>row.symbol==='RNLD');
  const warrenRecord=warren?{symbol:'WARREN',tone:'sealed',verdict:'Sealed · pool universe',delta:'Declared before the run',href:'app.html#/method/v1'}:null;
  const samples=[rnld,warrenRecord,qepe,...namedCases,...runRows.filter(row=>row!==rnld)].filter(Boolean);
  return {samples,rnld,warren:warrenRecord,qepe};
}

function initEvidenceScope() {
  const canvas=document.getElementById('evidence-scope'),find=id=>document.getElementById(id);
  let records=[],particles=[],selected=0,pinned=null;
  function show(index,announce=false) {
    if(!records.length)return;
    selected=index;
    const record=records[index];
    find('scope-mode').textContent=pinned===index?'Pinned verdict':'Verdict lens';
    find('scope-token').textContent=record.symbol;
    find('scope-verdict').textContent=record.verdict;
    find('scope-verdict').dataset.tone=record.tone;
    find('scope-delta').textContent=record.delta;
    find('scope-link').href=record.href;
    canvas.dataset.selected=index;
    canvas.setAttribute('aria-pressed',String(pinned!==null));
    if(announce)find('scope-announcement').textContent=`${record.symbol}. ${record.verdict}. ${record.delta}`;
    scene?.render();
  }
  const scene=canvasScene(canvas,(ctx,w,h,time,pointer,burst,force)=>{
    const x0=w/2,y0=h/2,r=Math.min(w,h)*.43;
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle='#356df514';ctx.lineWidth=1;ctx.beginPath();
    for(let x=x0%18;x<w;x+=18){ctx.moveTo(x,0);ctx.lineTo(x,h);}
    for(let y=y0%18;y<h;y+=18){ctx.moveTo(0,y);ctx.lineTo(w,y);}
    ctx.stroke();
    ctx.strokeStyle='#356df538';ctx.beginPath();
    ctx.moveTo(0,y0);ctx.lineTo(w,y0);ctx.moveTo(x0,0);ctx.lineTo(x0,h);
    for(const scale of [.53,.72,.92,1.08]){ctx.moveTo(x0+r*scale,y0);ctx.arc(x0,y0,r*scale,0,round);}
    for(let i=0;i<60;i++){
      const a=i/60*round,d=i%5===0?1.13:1.105;
      ctx.moveTo(x0+Math.cos(a)*r*1.08,y0+Math.sin(a)*r*1.08);
      ctx.lineTo(x0+Math.cos(a)*r*d,y0+Math.sin(a)*r*d);
    }
    ctx.stroke();
    ctx.fillStyle='#f6f6f4';ctx.beginPath();ctx.arc(x0,y0,r*.525,0,round);ctx.fill();
    if(!records.length)return;
    const step=round/records.length;
    ctx.strokeStyle=palette[records[selected].tone];ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(x0,y0,r*1.095,-Math.PI/2+step*(selected+.04),-Math.PI/2+step*(selected+.96));ctx.stroke();
    const pixel=r>=145?2:1;
    for(const p of particles){
      let x=x0+p.x*r,y=y0+p.y*r;
      if(pointer&&p.index===selected){
        const d=Math.hypot(x-pointer.x,y-pointer.y);
        y+=Math.sin(d*.12-time*.007)*Math.max(0,1-d/70)*3;
      }
      if(burst){
        const dx=x-burst.x,dy=y-burst.y,dist=Math.hypot(dx,dy)||1;
        const kick=force*r*(.55+p.jitter);
        x+=dx/dist*kick;y+=dy/dist*kick;
      }
      ctx.globalAlpha=p.index===selected ? 1 : (p.outer ? .52 : .83);
      ctx.fillStyle=palette[records[p.index].tone];ctx.fillRect(Math.round(x),Math.round(y),pixel,p.outer?pixel+1:pixel);
    }
    ctx.globalAlpha=1;
  });
  function pin(origin) {
    if(!records.length)return;
    pinned=selected;
    show(selected,true);scene?.burst(origin);
  }
  function offset(event){
    const rect=canvas.getBoundingClientRect();
    return {x:event.clientX-rect.left,y:event.clientY-rect.top,dx:event.clientX-rect.left-rect.width/2,dy:event.clientY-rect.top-rect.height/2};
  }
  function point(event){
    if(!records.length)return;
    const p=offset(event);
    if(Math.hypot(p.dx,p.dy)<17)return;
    const angle=(Math.atan2(p.dy,p.dx)+Math.PI/2+round)%round;
    show(Math.min(records.length-1,Math.floor(angle/round*records.length)));
  }
  canvas.addEventListener('pointermove',point);
  canvas.addEventListener('pointerleave',()=>show(pinned??0));
  canvas.addEventListener('click',event=>{point(event);pin(offset(event));});
  canvas.addEventListener('keydown',event=>{
    if(!records.length)return;
    if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(event.key)){
      event.preventDefault();
      const direction=['ArrowRight','ArrowDown'].includes(event.key)?1:-1;
      show((selected+direction+records.length)%records.length,true);
    }
    if(['Enter',' '].includes(event.key)){event.preventDefault();pin();}
    if(event.key==='Escape'){pinned=null;show(0,true);}
  });
  scopeRecords().then(({samples})=>{
    if(!samples.length)throw new Error('No recorded evidence.');
    const order=['nearest','sealed','refused','priced','nearest','refused'];
    records=[samples[0]];
    const rest=samples.slice(1);
    while(rest.length){
      const i=rest.findIndex(rec=>rec.tone===order[records.length%order.length]);
      records.push(rest.splice(Math.max(0,i),1)[0]);
    }
    for(let y=-105;y<=105;y++)for(let x=-105;x<=105;x++){
      const r=Math.hypot(x,y)/100,angle=(Math.atan2(y,x)+Math.PI/2+round)%round;
      const sector=angle/round*records.length,index=Math.floor(sector),phase=sector-index;
      if(phase<.055||phase>.945)continue;
      const tone=records[index].tone,strength={priced:.96,nearest:.76,refused:.56,sealed:.91}[tone];
      const edge=.86+.11*Math.sin(phase*Math.PI)**.8-.065*Math.sin(sector*7);
      const inner=.56+.065*Math.cos(sector*8.6);
      const outer=r>=.99&&r<1.035&&phase>.18&&phase<.82;
      const threshold=bayer(x,y);
      const density=strength*(.54+.46*Math.sin((r-.55)*10+phase*.6)**2);
      if((r>=inner&&r<=edge&&threshold<density)||(outer&&threshold<.43)){
        particles.push({x:x/100,y:y/100,index,outer,jitter:(Math.sin(x*11+y*7)+1)/2});
      }
    }
    find('scope-count').textContent=`${records.length} recorded verdicts`;
    show(0);
  }).catch(()=>{
    find('scope-count').textContent='Evidence unavailable';
    find('scope-verdict').textContent='Unavailable';
  });
}

if (typeof document !== 'undefined' && document.querySelector('#evidence-scope')) initShell();

// "Connect your agent": the command follows the page's own origin, so a preview deploy connects to itself.
export function connectCommands(origin) {
  const url = `${origin.replace(/\/$/, '')}/mcp`;
  return {
    claude: `claude mcp add --transport http priceroot ${url}`,
    json: `{ "mcpServers": { "priceroot": { "url": "${url}" } } }`,
    stdio: 'claude mcp add priceroot -- node src/mcp.ts',
  };
}
function initConnect() {
  const box = document.querySelector('#connect');
  if (!box) return;
  const cmd = box.querySelector('#connect-cmd'), status = box.querySelector('#connect-status');
  const origin = /^https?:$/.test(location.protocol) ? location.origin : cmd.dataset.origin;
  const commands = connectCommands(origin), pills = [...box.querySelectorAll('.connect-pill')];
  const pick = client => {
    for (const pill of pills) pill.setAttribute('aria-pressed', String(pill.dataset.client === client));
    cmd.textContent = commands[client];
  };
  pick(pills.find(pill => pill.getAttribute('aria-pressed') === 'true')?.dataset.client ?? 'claude');
  for (const pill of pills) pill.addEventListener('click', () => pick(pill.dataset.client));
  for (const button of box.querySelectorAll('.connect-copy')) button.addEventListener('click', async () => {
    const prompt = button.dataset.copy === 'prompt', node = prompt ? box.querySelector('#connect-prompt') : cmd;
    try {
      await navigator.clipboard.writeText(prompt ? node.dataset.full : node.textContent);
      button.dataset.state = 'done'; button.textContent = 'Copied';
      setTimeout(() => { button.dataset.state = ''; button.textContent = 'Copy'; }, 1600);
    } catch {
      const range = document.createRange(); range.selectNodeContents(node);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      status.textContent = 'Selected; press Ctrl+C or ⌘C to copy.';
    }
  });
}
