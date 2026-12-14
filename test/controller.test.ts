import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Exercise the buildless controller without a browser process or a listening socket.
let loads=0;
async function controller(t:any,reduced=false,route?:(url:any,init:any)=>Promise<Response|undefined>|undefined) {
  const keys=['document','window','location','history','fetch'],original=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
  t.after(()=>keys.forEach((key,i)=>{if(original[i])Object.defineProperty(globalThis,key,original[i]!);else delete (globalThis as any)[key];}));
  const nodes=new Map(),events:any={},windowEvents:any={},requests:any[]=[];
  function node(id:string) {
    if(nodes.has(id))return nodes.get(id);
    const classes=new Set<string>();
    const n:any={value:'',textContent:'',innerHTML:'',hidden:false,disabled:false,open:false,dataset:{},events:{},attributes:{},
      classList:{add:(name:string)=>classes.add(name),remove:(name:string)=>classes.delete(name),contains:(name:string)=>classes.has(name)},
      addEventListener(name:string,fn:any){this.events[name]=fn;},setAttribute(name:string,value:string){this.attributes[name]=value;},removeAttribute(name:string){delete this.attributes[name];},
      getAttribute(name:string){return this.attributes[name]??null;},
      querySelector:node,querySelectorAll:()=>[],getContext:()=>null,
      hasAttribute(name:string){return name in this.attributes;},closest(){return null;},focus(){doc.activeElement=this;},
      showModal(){this.open=true;},close(){this.open=false;this.events.close?.();}};
    nodes.set(id,n);return n;
  }
  const classes=new Set();
  const radios=Object.fromEntries(['openai','anthropic','gemini','local'].map(provider=>{const radio=node(`radio-${provider}`);radio.dataset.provider=provider;return [provider,radio];}));
  const doc:any={getElementById:node,activeElement:null,querySelector:(selector:string)=>node(selector),querySelectorAll:(selector:string)=>selector==='.own-providers [data-provider]'?Object.values(radios):[],
    addEventListener:(name:string,fn:any)=>events[name]=fn,documentElement:{classList:{toggle:(key:string)=>{classes.has(key)?classes.delete(key):classes.add(key);return classes.has(key);}}}};
  const location={hash:'#/case',href:'http://localhost/app.html'},history={replaceState(_state:any,_title:string,url:string){location.hash=url;}};
  Object.assign(globalThis,{document:doc,window:{addEventListener:(name:string,fn:any)=>windowEvents[name]=fn,matchMedia:()=>({matches:reduced,addEventListener(){}})},location,history,
    fetch:async(url:any,init:any)=>{
      // Headers are copied before any await: the page deletes the key header as soon as fetch() returns.
      if(url==='/api/ask'){
        requests.push({url,headers:{...init.headers},body:JSON.parse(init.body)});
        const text=requests.at(-1).body.text;
        if(text==='fail')return Response.json({error:'Failed'},{status:400});
        if(text==='nokey')return Response.json({error:'Set COINGECKO_API_KEY'},{status:503});
        return Response.json({input:'Mint',tier:{tier:'nearest_trades',result_type:'point',price_usd:2,confidence:1,context:[],reason:'Recorded rule.',evidence:[]},trace:[{tool:'parse_input',input:{text:'Mint'},result:{ok:true}}],rows:[]});
      }
      const routed=await route?.(url,init);if(routed)return routed;
      if(url instanceof URL)return new Response(await readFile(url));
      return Response.json(JSON.parse(await readFile(new URL(`../web/${url}`,import.meta.url),'utf8')));
    }});
  await import(`../web/app.js?controller=${reduced}&load=${++loads}`);
  for(let turn=0;turn<100&&!node('screen').innerHTML.includes('case-metrics');turn++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.match(node('screen').innerHTML,/case-metrics/,'Default route must load a case');
  return {node,events,windowEvents,location,classes,requests,doc,radios};
}
const traceRows=(html:string)=>(html.match(/<li class="case-step">/g)??[]).length;
test('controller defaults to cases; keyboard replay, theme, drawers, run and method remain reachable',async t=>{
  const c=await controller(t),{node,events,windowEvents,location,classes}=c;
  assert.match(node('header').innerHTML,/id="case-link" aria-current="page"/);assert.equal(node('case-controls').hidden,false);
  assert.match(node('header').innerHTML,/class="wordmark" href="\.\/"/);
  assert.ok(node('screen').classList.contains('screen-enter'));
  assert.match(node('screen').innerHTML,/Recover a missing<br>trade price/);assert.match(node('screen').innerHTML,/data-case-koinly/);
  const before=URL.createObjectURL,createElement=c.doc.createElement;let csv:Blob|undefined,download:any;
  t.after(()=>{URL.createObjectURL=before;c.doc.createElement=createElement;});
  URL.createObjectURL=blob=>{csv=blob as Blob;return 'blob:case-price';};
  c.doc.createElement=()=>download={click(){}};
  const csvButton={dataset:{},hasAttribute:(name:string)=>name==='data-case-koinly'};
  await node('screen').events.click({target:{closest:(selector:string)=>selector==='a'?null:csvButton}});
  assert.equal(download.download,'SNDK.csv');assert.equal(download.href,'blob:case-price');
  assert.equal(await csv!.text(),'Date,Rate\r\n2026-12-04 15:10:57,100.152858666398\r\n');
  const all=traceRows(node('screen').innerHTML);assert.ok(all>3);
  const key=(value:string)=>events.keydown({key:value,target:{closest:()=>null},preventDefault(){}});
  key(' ');assert.equal(traceRows(node('screen').innerHTML),1);
  key('ArrowRight');assert.equal(traceRows(node('screen').innerHTML),2);
  assert.equal(classes.has('dark'),false);
  key('t');assert.equal(classes.has('dark'),true);assert.equal(node('theme').textContent,'light');
  assert.equal(node('theme').attributes['aria-label'],'Toggle light theme');
  key('t');assert.equal(classes.has('dark'),false);assert.equal(node('theme').textContent,'dark');
  node('drawer').open=true;key('Escape');assert.equal(node('drawer').open,false);
  location.hash='#/method';await windowEvents.hashchange();assert.match(node('screen').innerHTML,/naive \(token hour close\)/);assert.equal(node('case-controls').hidden,true);
  location.hash='#/run';await windowEvents.hashchange();assert.match(node('screen').innerHTML,/rows priced/);
  assert.equal(node('run-ledgers').hidden,false);assert.match(node('run-ledgers').innerHTML,/Fresh wallets, picked by the job/);
  const {investigations}=JSON.parse(await readFile(new URL('../web/runs/ghmx.json',import.meta.url),'utf8'));
  const row=investigations.find(r=>r.event.symbol==='RNLD'),open=node('row-opener');
  open.dataset.open=row.event.id;open.focus();
  await node('screen').events.click({target:{closest:(selector:string)=>selector==='button'?open:null}});
  assert.equal(node('drawer').open,true);assert.match(node('drawer').innerHTML,/id="drawer-title">RNLD/);
  assert.match(node('drawer').innerHTML,/<details class="audit-log">/);
  key('Escape');assert.equal(node('drawer').open,false);assert.equal(c.doc.activeElement,open);
  const filter=node('refused-filter');filter.dataset.filter='could_not_determine';
  await node('screen').events.click({target:{closest:(selector:string)=>selector==='button'?filter:null}});
  assert.match(node('screen').innerHTML,/data-filter="could_not_determine" aria-pressed="true"/);
  assert.doesNotMatch(node('screen').innerHTML,/aria-label="Open RNLD,/);
  location.hash='#/case/sndk_raw_quote';await windowEvents.hashchange();assert.match(node('screen').innerHTML,/7.997x/);
  location.hash='#/case/missing';await windowEvents.hashchange();assert.match(node('screen').innerHTML,/Recorded case unavailable/);
  assert.equal(node('case-controls').hidden,false);assert.match(node('case-picker').innerHTML,/sndk_mixed/);
});
test('reduced motion reveals all steps; try-it defaults fixed, sends only the supplied key/model/provider, and empties errors',async t=>{
  const c=await controller(t,true),{node,requests}=c;
  assert.equal(node('screen').classList.contains('screen-enter'),false);
  const recorded=JSON.parse(await readFile(new URL('../web/cases/sndk_csv_row.json',import.meta.url),'utf8'));
  assert.equal(traceRows(node('screen').innerHTML),recorded.trace.length);
  const submit=()=>node('ask-form').onsubmit({preventDefault(){}});
  node('ask-text').value='Mint';node('ask-model').value='ignored-without-key';await submit();
  assert.deepEqual(requests[0].body,{text:'Mint',planner:'fixed'});assert.equal(requests[0].headers['x-openai-key'],undefined);assert.equal(requests[0].headers['x-model-key'],undefined);
  assert.match(node('screen').innerHTML,/\$2\.00/);assert.doesNotMatch(node('screen').innerHTML,/>Naive estimate|>Reference price/);
  node('ask-key').value='request-only-key';node('ask-model').value='chosen-model';await submit();
  assert.equal(requests[1].headers['x-model-key'],'request-only-key');assert.equal(requests[1].headers['x-openai-key'],undefined);
  assert.deepEqual(requests[1].body,{text:'Mint',planner:'llm',model:'chosen-model',provider:'openai'});
  assert.equal(node('ask-key').value,'');
  assert.doesNotMatch(node('screen').innerHTML,/request-only-key|chosen-model/);
  node('ask-key').value='request-only-key';node('ask-model').value='';await submit();assert.equal(requests.length,2);assert.match(node('ask-status').textContent,/Set a model for your OpenAI key/);
  node('ask-provider').value='local';node('ask-key').value='';node('ask-base').value='ftp://example';node('ask-model').value='llama3.1:8b';await submit();
  assert.equal(requests.length,2);assert.match(node('ask-status').textContent,/base URL/);
  node('ask-base').value='http://localhost:11434/v1';await submit();
  assert.deepEqual(requests[2].body,{text:'Mint',planner:'llm',model:'llama3.1:8b',provider:'local',base_url:'http://localhost:11434/v1'});assert.equal(requests[2].headers['x-model-key'],undefined);
  node('ask-provider').value='openai';
  node('ask-key').value='';node('ask-text').value='fail';await submit();assert.match(node('screen').innerHTML,/Investigation unavailable/);assert.doesNotMatch(node('screen').innerHTML,/role="alert"/);
  node('ask-text').value='nokey';await submit();assert.match(node('screen').innerHTML,/This server has no CoinGecko key; the hosted site does\./);
  assert.equal(node('ask-submit').disabled,false);
});
test('changing provider by click or keyboard empties the key, so an OpenAI key is never forwarded to Local',async t=>{
  const {node,requests,radios}=await controller(t,true);
  const submit=()=>node('ask-form').onsubmit({preventDefault(){}}),arrow=(radio:any,key:string)=>radio.events.keydown({key,preventDefault(){}});
  assert.equal(node('ask-provider').value,'openai');
  // Picking the provider already selected keeps what was typed.
  node('ask-key').value='sk-openai-secret';radios.openai.events.click();assert.equal(node('ask-key').value,'sk-openai-secret');
  // Click: OpenAI → Local empties the field; the Local request then carries no key at all.
  radios.local.events.click();
  assert.equal(node('ask-provider').value,'local');assert.equal(node('ask-key').value,'');
  node('ask-text').value='Mint';node('ask-base').value='http://localhost:11434/v1';node('ask-model').value='llama3.1:8b';await submit();
  assert.deepEqual(requests[0].body,{text:'Mint',planner:'llm',model:'llama3.1:8b',provider:'local',base_url:'http://localhost:11434/v1'});
  assert.equal(requests[0].headers['x-model-key'],undefined);assert.equal(requests[0].headers['x-openai-key'],undefined);
  // Keyboard: Local → OpenAI (ArrowRight wraps), then OpenAI → Local again (ArrowLeft wraps), each emptying the field.
  node('ask-key').value='sk-local-only';arrow(radios.local,'ArrowRight');
  assert.equal(node('ask-provider').value,'openai');assert.equal(node('ask-key').value,'');
  node('ask-key').value='sk-openai-secret';arrow(radios.openai,'ArrowLeft');
  assert.equal(node('ask-provider').value,'local');assert.equal(node('ask-key').value,'');
  node('ask-model').value='llama3.1:8b';await submit();
  assert.equal(requests.length,2);assert.equal(requests[1].headers['x-model-key'],undefined);
  assert.doesNotMatch(JSON.stringify(requests),/sk-openai-secret|sk-local-only/);
});
test('#/run scopes the model selector to OpenAI, the only key wallet runs accept; the checker keeps all four',async t=>{
  const {node,radios,location,windowEvents}=await controller(t,true);
  const disabled=()=>Object.fromEntries(Object.entries(radios).map(([provider,radio]:[string,any])=>[provider,radio.disabled]));
  assert.deepEqual(disabled(),{openai:false,anthropic:false,gemini:false,local:false});
  assert.equal(node('own-toggle-note').textContent,'(optional — free tier uses our hosted planner)');
  node('ask-key').value='sk-ant-typed-on-checker';radios.anthropic.events.click();assert.equal(node('ask-provider').value,'anthropic');
  location.hash='#/run';await windowEvents.hashchange();
  assert.equal(node('ask-provider').value,'openai');assert.equal(node('ask-key').value,'');
  assert.deepEqual(disabled(),{openai:false,anthropic:true,gemini:true,local:true});
  assert.equal(node('own-toggle-note').textContent,'(optional — OpenAI key supported for wallet runs)');
  radios.openai.events.keydown({key:'ArrowRight',preventDefault(){}});assert.equal(node('ask-provider').value,'openai');
  location.hash='#/case';await windowEvents.hashchange();
  assert.deepEqual(disabled(),{openai:false,anthropic:false,gemini:false,local:false});
  assert.equal(node('own-toggle-note').textContent,'(optional — free tier uses our hosted planner)');
  radios.openai.events.keydown({key:'ArrowRight',preventDefault(){}});assert.equal(node('ask-provider').value,'anthropic');
});
test('Verify on Solana undoes a one-digit edit first, so a red digest never sits beside a green result',async t=>{
  const [day]=JSON.parse(await readFile(new URL('../web/runs/daily.json',import.meta.url),'utf8')),seal=day.seal,rpc:string[]=[];
  const route=async(url:any,init:any)=>{
    if(url!=='/api/seal-rpc')return undefined;
    rpc.push(JSON.parse(init.body).method);
    return Response.json({jsonrpc:'2.0',id:1,result:{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:seal.fee_payer,signer:true}],instructions:[{programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:seal.memo}]}}}});
  };
  const {node,location,windowEvents}=await controller(t,true,route);
  const digest=node('[data-pack-digest]'),status=node('[data-pack-status]'),tamper=node('[data-pack-tamper]'),verify=node('[data-pack-verify]');
  tamper.attributes['data-pack-tamper']='';verify.attributes['data-pack-verify']='';
  const click=(button:any)=>node('screen').events.click({target:{closest:(selector:string)=>selector==='button'?button:null}});
  const settle=async(done:()=>boolean)=>{for(let turn=0;turn<200&&!done();turn++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(done());};
  location.hash='#/seal';await windowEvents.hashchange();
  await settle(()=>digest.textContent===seal.sha256);
  await click(tamper);await settle(()=>tamper.attributes['aria-pressed']==='true');
  assert.equal(digest.dataset.state,'mismatch');assert.equal(status.dataset.state,'mismatch');assert.equal(tamper.textContent,'Undo the change');
  await click(verify);await settle(()=>/^Verified/.test(status.textContent));
  assert.deepEqual(rpc,['getTransaction']);
  assert.equal(status.dataset.state,'match');assert.equal(status.textContent,'Verified · the file and the Solana memo match');
  assert.equal(digest.textContent,seal.sha256);assert.equal(digest.dataset.state,'match');
  assert.equal(tamper.attributes['aria-pressed'],'false');assert.equal(tamper.textContent,'Change one digit');
  assert.equal(verify.disabled,false);assert.equal(tamper.disabled,false);
});
test('the run badge counts rows left past the cap: Partial with n of m investigated, Run complete only when none are left',async()=>{
  const {renderRun}=await import('../web/app.js'),read=async(file:string)=>JSON.parse(await readFile(new URL(`../web/runs/${file}`,import.meta.url),'utf8'));
  const ghmx=renderRun(await read('ghmx.json'),null);
  assert.match(ghmx,/<span class="rc-verdict" data-tone="range">Partial · 5 of 15 investigated<\/span>/);
  assert.match(ghmx,/<p class="rc-name">5 of 15 investigated · 10 left<\/p>/);
  assert.doesNotMatch(ghmx,/Run complete|Every \$0 row/);
  const capped=renderRun(await read('daily/2026-12-07-9z332Pxs4xaz7CdE4sYPEHu9a9qrxcUTkbvMXVo1q1Q8.json'),null);
  assert.match(capped,/>Partial · 20 of 178 investigated</);assert.match(capped,/>20 of 178 investigated · 158 left</);assert.doesNotMatch(capped,/Run complete/);
  const full=renderRun(await read('daily/2026-12-07-98iLzmGrhYoMGD5c2erHoJBkRWfL7iN5Hf3NE8cNJNGe.json'),null);
  assert.match(full,/<span class="rc-verdict" data-tone="priced">Run complete<\/span>/);assert.match(full,/Every \$0 row in this wallet, priced or refused/);
  const run=await read('ghmx.json');
  assert.match(renderRun({...run,summary:{...run.summary,extraction_complete:false,remaining:[],discovered:5}},null),/>Partial run</);
  // The live wallet form promises the capped investigation the API runs (50 rows, largest first), not every row.
  const form=await readFile(new URL('../web/app.html',import.meta.url),'utf8'),api=await readFile(new URL('../api/run.ts',import.meta.url),'utf8');
  assert.doesNotMatch(form,/every \$0 row/i);assert.match(form,/investigate up to 50, largest first/);assert.match(api,/maxEvents: Number\(body\.maxEvents \?\? 50\)/);
});
test('a completed live wallet stream is labelled Live run, says no seal was published, and never offers the benchmark seal',async t=>{
  const read=async(file:string)=>JSON.parse(await readFile(new URL(`../web/${file}`,import.meta.url),'utf8'));
  const [ghmx,seals,method]=await Promise.all([read('runs/ghmx.json'),read('runs/seals.json'),read('runs/batch.json')]);
  const universe=seals.find((s:any)=>s.file==='universe_v1.json'),v1=method.universes.find((u:any)=>u.id==='v1');
  const signatures=[universe.signature,...v1.seals.map((s:any)=>s.signature)];
  const summary={wallet:'Live1111111111111111111111111111111111111111',from:'2026-12-01',to:'2026-12-08',extraction_complete:true,
    discovered:ghmx.investigations.length,investigated:ghmx.investigations.length,coingecko_calls:3,warnings:[],remaining:[]};
  const stream=[{type:'extraction',fetched:4,calls:1},{type:'complete',summary,files:{'investigations.json':JSON.stringify(ghmx.investigations)}}].map(m=>JSON.stringify(m)).join('\n')+'\n';
  const route=async(url:any)=>url==='/api/run'?new Response(stream):undefined;
  const {node}=await controller(t,true,route);
  node('wallet').value=summary.wallet;node('from').value=summary.from;node('to').value=summary.to;node('ask-key').value='';node('ask-model').value='';
  await node('wallet-form').onsubmit({preventDefault(){}});
  const screen=node('screen').innerHTML;
  assert.match(screen,/Live run · /);assert.match(screen,/· Live run</);assert.match(screen,/No seal was published for this run\./);
  assert.doesNotMatch(screen,/Saved Run|universe_v1|data-verify|data-tamper/);
  for(const signature of signatures)assert.ok(!screen.includes(signature),'no benchmark seal signature in the live summary');
  const open=node('row-opener');open.dataset.open=ghmx.investigations[0].event.id;
  await node('screen').events.click({target:{closest:(selector:string)=>selector==='button'?open:null}});
  const drawer=node('drawer').innerHTML;
  assert.equal(node('drawer').open,true);assert.doesNotMatch(drawer,/universe_v1|data-verify|data-tamper|Solana tamper check/);
  for(const signature of signatures)assert.ok(!drawer.includes(signature),'no benchmark seal signature in a live row drawer');
});
test('#/seal locks both buttons while a step runs, so a Verify clicked during a tamper digest restores the copy before it reads the memo',async t=>{
  const [day]=JSON.parse(await readFile(new URL('../web/runs/daily.json',import.meta.url),'utf8')),seal=day.seal,rpc:string[]=[];
  let gate:Promise<void>|null=null,release=()=>{};
  const hold=()=>{gate=new Promise<void>(resolve=>release=()=>{gate=null;resolve();});};
  const route=async(url:any,init:any)=>{
    if(url!=='/api/seal-rpc')return undefined;
    rpc.push(JSON.parse(init.body).method);if(gate)await gate;
    return Response.json({jsonrpc:'2.0',id:1,result:{meta:{err:null},transaction:{message:{accountKeys:[{pubkey:seal.fee_payer,signer:true}],instructions:[{programId:'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',parsed:seal.memo}]}}}});
  };
  const subtle=crypto.subtle as any,digest=subtle.digest.bind(subtle);
  subtle.digest=async(...args:any[])=>{if(gate)await gate;return digest(...args);};
  t.after(()=>{delete subtle.digest;});
  const {node,location,windowEvents}=await controller(t,true,route);
  const out=node('[data-pack-digest]'),status=node('[data-pack-status]'),tamper=node('[data-pack-tamper]'),verify=node('[data-pack-verify]');
  tamper.attributes['data-pack-tamper']='';verify.attributes['data-pack-verify']='';
  const click=(button:any)=>node('screen').events.click({target:{closest:(selector:string)=>selector==='button'?button:null}});
  const settle=async(done:()=>boolean)=>{for(let turn=0;turn<200&&!done();turn++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(done());};
  const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
  location.hash='#/seal';await windowEvents.hashchange();
  await settle(()=>out.textContent===seal.sha256&&!verify.disabled);
  // Verify clicked while the one-digit digest is still being computed.
  hold();await click(tamper);await pause();
  assert.equal(tamper.disabled,true);assert.equal(verify.disabled,true);
  await click(verify);await pause();
  assert.deepEqual(rpc,[],'Verify waits for the tamper step');assert.doesNotMatch(status.textContent,/^Verified/);
  release();await settle(()=>/^Verified/.test(status.textContent)&&!verify.disabled);
  assert.deepEqual(rpc,['getTransaction']);
  assert.equal(out.textContent,seal.sha256);assert.equal(out.dataset.state,'match');assert.equal(status.dataset.state,'match');
  assert.equal(tamper.attributes['aria-pressed'],'false');assert.equal(tamper.textContent,'Change one digit');
  assert.equal(tamper.disabled,false);
  // Change one digit clicked while the memo is still being read waits for the verdict, then replaces it.
  hold();await click(verify);await pause();
  assert.match(status.textContent,/^Reading the memo/);assert.equal(tamper.disabled,true);assert.equal(verify.disabled,true);
  await click(tamper);await pause();
  assert.equal(out.dataset.state,'match','the digest stays published while the memo is read');
  release();await settle(()=>tamper.attributes['aria-pressed']==='true'&&!tamper.disabled);
  assert.deepEqual(rpc,['getTransaction','getTransaction']);
  assert.equal(out.dataset.state,'mismatch');assert.equal(status.dataset.state,'mismatch');assert.doesNotMatch(status.textContent,/^Verified/);
});
