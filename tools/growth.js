/* Growth Center — web build only. All actions go through the authenticated
   Bolt API. The server, not these controls, enforces owner/budget boundaries. */
function growthDate(value){if(!value)return 'Not yet';const d=new Date(value);return Number.isNaN(+d)?'Unknown':d.toLocaleString()}
function growthMoney(mills){return '$'+(Number(mills||0)/1000).toFixed(3)}
function growthLink(url,label){try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)return esc(label||url);return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer" style="overflow-wrap:anywhere">${esc(label||u.hostname)}</a>`}catch{return esc(label||url)}}
let growthEpoch=0;
async function viewGrowth(app){
  const epoch=++growthEpoch,b=brand();
  if(!isWeb()||!BOLT.me()?.owner){app.innerHTML='<div class="note">Growth is currently an owner-only pilot.</div>';return}
  if(!b){app.innerHTML='<div class="note">Add a brand first.</div>';return}
  const alive=()=>epoch===growthEpoch&&S.view==='growth'&&brand()?.id===b.id;
  const call=(action,args={})=>BOLT.api({action,brandId:b.id,...args});
  app.innerHTML='<div class="card panel"><h1>Growth Center</h1><p>Loading your growth records…</p></div>';
  let d;
  try{d=await call('growth_list')}catch(e){if(alive())app.innerHTML=`<div class="card panel"><h1>Growth Center</h1><div class="note">${esc(e.message||'Growth service is not ready.')}</div><button class="btn" id="growthRetry">Try again</button></div>`;const retry=app.querySelector('#growthRetry');if(retry)retry.onclick=()=>viewGrowth(app);return}
  if(!alive())return;
  const settings=d.settings,site=d.site,m=d.meter,links=d.links||[],ops=d.opportunities||[],drafts=d.drafts||[],runs=d.runs||[];
  const paid=!!(settings.enabled&&d.providers.enabled),ready=!!(paid&&d.providers.search),last=site?.last_result, latest=runs[0];
  const score=latest?.state==='running'||latest?.state==='unavailable'?null:last?.visibility?.score;
  const total=Number(m.search_mills)+Number(m.draft_mills)+Number(m.visibility_mills),cap=Number(settings.monthly_mills),spendPct=Math.min(100,cap?100*total/cap:0);
  const verified=links.filter(l=>l.status==='verified').length,lost=links.filter(l=>l.status==='lost').length;
  const labels={discovered:'Discovered',reviewed:'Reviewed',submitted:'Submitted by you',contacted:'Contacted by you',declined:'Declined',unverified:'Not checked',verified:'Verified static link',not_found:'Not found in static HTML',lost:'Previously verified · now not found',unknown:'Check unavailable'};
  const defaultTopic=(Array.isArray(b.keywords)?b.keywords:[]).find(k=>typeof k==='string'&&!k.toLowerCase().includes(String(b.name).toLowerCase()))||'';
  const disabled=(!ready||!site||latest?.state==='running')?'disabled':'';
  const capRow=(name,n,max)=>`<div><div class="row" style="justify-content:space-between"><span>${name}</span><b>${growthMoney(n)} / ${growthMoney(max)}</b></div><div class="bar"><i style="width:${Math.min(100,100*Number(n)/max)}%"></i></div></div>`;
  app.innerHTML=`<section style="display:grid;gap:14px">
    <div class="card" style="background:linear-gradient(135deg,#fff 25%,var(--sky));display:grid;gap:12px;border-color:#b8cbff">
      <div class="row" style="justify-content:space-between;align-items:center"><div><span class="small muted">ORGANIC GROWTH</span><h1 style="margin:4px 0">Growth Center</h1><p style="margin:0">${esc(b.name)} · ${growthLink(d.brand.website)}</p></div>${mascot('ready',68)}</div>
      <div class="row" style="justify-content:space-between"><span class="${paid?'okc':'warn'}"><b>${paid?(settings.mode==='autonomous'&&site?.scheduled?'Cloud monitoring enabled':'On demand'):'Paused · no paid calls'}</b></span><button class="btn go" id="growthScan" ${disabled}>Find opportunities</button></div>
      <div class="kpis"><div class="kpi"><b>${ops.length}</b><span>Recent opportunities</span></div><div class="kpi"><b>${verified}</b><span>Verified tracked pages</span></div><div class="kpi"><b>${lost}</b><span>Lost static links</span></div><div class="kpi"><b>${score==null?'—':score+'%'}</b><span>Latest AI sample</span></div></div>
      <span class="small muted">Last scan: ${growthDate(site?.last_scan)} · next cloud scan: ${settings.mode==='autonomous'&&site?.scheduled?growthDate(site.next_run):'Off'}.</span>
      <div id="growthMessage" role="status" class="small muted"></div>
    </div>
    <div class="card panel">
      <div class="row" style="justify-content:space-between"><h2>Shared monthly budget</h2><b>${growthMoney(total)} of ${growthMoney(cap)}</b></div>
      <div class="bar"><i style="width:${spendPct}%"></i></div>
      ${capRow('Search',m.search_mills,d.limits.search)}${capRow('Content & outreach',m.draft_mills,d.limits.draft)}${capRow('AI visibility',m.visibility_mills,d.limits.visibility)}
      <p class="small muted" style="margin:0">Across every enrolled brand, per UTC calendar month. Reservations count even if a provider times out; this is a conservative gross API budget, not your provider invoice. Other Bolt features use their existing quotas.</p>
      <div class="f2"><label>Growth mode<select id="growthMode">${[['manual','Manual — run checks yourself'],['assisted','Assisted — draft and review'],['autonomous','Autonomous — scheduled research']].map(([v,t])=>`<option value="${v}" ${settings.mode===v?'selected':''}>${t}</option>`).join('')}</select></label><label>Monthly ceiling (USD)<input id="growthCap" type="number" min="0" max="10" step="0.01" value="${(cap/1000).toFixed(2)}"></label></div>
      <label style="display:flex;gap:10px;align-items:center"><input id="growthEnabled" type="checkbox" ${settings.enabled?'checked':''} style="width:20px;min-height:20px;flex:none">Enable paid growth requests within this shared ceiling</label>
      <button class="btn" id="growthSaveSettings">Save growth settings</button>
      <div class="note" style="margin:0"><b>Provider status</b><br>Brave Search: ${d.providers.search?'Key configured':'Not configured'} · Claude: ${d.providers.ai?'Key configured':'Not configured'} · paid server switch: ${d.providers.enabled?'On':'Off'} · backlink checker: ${d.providers.verification?'On':'Off pending validation'}.</div>
    </div>
    <div class="card panel">
      <h2>Research this brand</h2>
      ${d.siteChanged?'<div class="note">This brand URL changed. Use a new brand record to preserve the previous site evidence.</div>':''}
      <label>Customer search topic<input id="growthTopic" maxlength="100" placeholder="e.g. small business bookkeeping software" value="${esc(site?.topic||defaultTopic)}"></label>
      <label>Competitor name (optional)<input id="growthCompetitor" maxlength="70" placeholder="e.g. QuickBooks" value="${esc(site?.competitor||'')}"></label>
      <label style="display:flex;align-items:center;gap:10px"><input type="checkbox" id="growthScheduled" ${site?.scheduled?'checked':''} style="width:20px;min-height:20px;flex:none">Weekly cloud discovery and checks for this brand in Autonomous mode</label>
      <label style="display:flex;align-items:center;gap:10px"><input type="checkbox" id="growthAutoDrafts" ${site?.auto_drafts?'checked':''} style="width:20px;min-height:20px;flex:none">Prepare up to one article and one pitch draft per week (Autonomous mode, within budget)</label>
      <button class="btn" id="growthSaveSite" ${d.siteChanged?'disabled':''}>${site?'Save brand research settings':'Register brand for growth'}</button>
      <p class="small muted" style="margin:0">Use a generic customer topic without the product name. Search results are potential opportunities, not backlinks. Scheduled research and optional drafts never send emails, submit listings or publish content.</p>
    </div>
    <div class="card panel">
      <div class="row" style="justify-content:space-between"><h2>Backlink opportunities</h2><span class="small muted">Latest ${ops.length} · up to 80</span></div>
      ${ops.length?ops.map((o,i)=>`<div style="border:1px solid var(--line);border-radius:16px;padding:14px;display:grid;gap:8px"><div class="row" style="justify-content:space-between"><b>${growthLink(o.source_url,o.title||o.source_url)}</b><span class="plat">${esc(o.kind)}</span></div><span class="small muted">${esc(o.snippet||'Search result — review the source before contacting.')}</span><span class="small muted">Last discovered: ${growthDate(o.last_seen)}</span><div class="row"><label style="flex:1;min-width:150px">Your progress<select data-growth-status="${i}">${['discovered','reviewed','submitted','contacted','declined'].map(v=>`<option value="${v}" ${v===o.status?'selected':''}>${labels[v]}</option>`).join('')}</select></label><button class="btn sm" data-growth-draft="${i}" ${!o.draft&&!(paid&&d.providers.ai)?'disabled':''}>${o.draft?'View pitch':'Draft pitch'}</button><button class="btn sm" data-growth-track="${i}">Track page</button></div></div>`).join(''):'<p class="muted">No prospects yet. Register this brand and run discovery when the search provider is enabled.</p>'}
      <span class="small muted">Review the publisher's own submission rules. Pitches are drafts; Bolt does not send unsolicited email or auto-submit to third parties.</span>
    </div>
    <div class="card panel">
      <h2>Verified backlinks</h2>
      <div class="row"><label style="flex:1;min-width:180px">External page to monitor<input id="growthLinkUrl" type="url" placeholder="https://publisher.com/article"></label><button class="btn sm" id="growthAddLink" ${!site?'disabled':''}>Add page</button></div>
      ${links.length?links.map((l,i)=>`<div style="border:1px solid var(--line);border-radius:14px;padding:12px;display:grid;gap:6px"><b>${growthLink(l.source_url,l.source_url)}</b><span class="${l.status==='verified'?'okc':'muted'}">${esc(labels[l.status])} · ${growthDate(l.checked_at)}</span>${l.evidence?.target?`<span class="small">Target: ${growthLink(l.evidence.target,l.evidence.target)} · rel: ${esc(l.evidence.rel||'not specified')}</span>`:`<span class="small muted">${esc(l.evidence?.reason||'Waiting for a check.')}</span>`}<div class="row"><button class="btn sm" data-growth-verify="${i}" ${paid&&d.providers.verification?'':'disabled'}>Verify link</button><button class="btn sm" data-growth-remove="${i}">Stop tracking</button></div></div>`).join(''):'<p class="muted">No pages tracked yet. Add real pages you want Bolt to monitor.</p>'}
      <p class="small muted" style="margin:0">Only an actual anchor in a readable public page counts as verified. Blocked or incomplete pages are unknown. This pilot checks static HTML, not JavaScript-rendered links.</p>
    </div>
    <div class="card panel">
      <h2>AI visibility</h2>
      <p class="small muted" style="margin:0">A sampled Claude Haiku API response using retrieved Brave results. Not a universal score or a test of the ChatGPT, Claude, Gemini or Perplexity consumer apps.</p>
      ${last?.visibility?`<div class="note"><b>${last.visibility.measured?last.visibility.mentioned+' mentions / '+last.visibility.measured+' measured · '+last.visibility.cited+' citations': 'Not measured'} </b><br>Recorded ${growthDate(last.at)} · ${last.visibility.attempted} attempted samples</div>`:'<p class="muted">No visibility samples yet.</p>'}
      ${(last?.samples||[]).map(s=>`<details><summary>${esc(s.question)} — ${s.status==='measured'?(s.mentioned?'Mentioned':'Not mentioned')+(s.cited?' · cited':''):'Unavailable'}</summary><p>${esc(s.answer||s.reason||'No completed answer.')}</p><ul>${(s.sources||[]).map(x=>`<li>${growthLink(x.url,x.title||x.url)}</li>`).join('')}</ul></details>`).join('')}
      ${(last?.queries||[]).length?`<details><summary>Latest research evidence</summary><ul>${last.queries.map(q=>`<li>${esc(q.query)} — ${q.state==='complete'?q.count+' results':esc(q.reason||'Unavailable')}</li>`).join('')}</ul></details>`:''}
      ${runs.length?`<details><summary>Weekly scan history</summary><ul>${runs.map(r=>`<li>${growthDate(r.started_at)} · ${esc(r.state)} · ${r.result?.visibility?.score==null?'not measured':r.result.visibility.score+'% ('+r.result.visibility.measured+' sample(s))'}</li>`).join('')}</ul></details>`:''}
    </div>
    <div class="card panel">
      <h2>Content and outreach drafts</h2>
      <div class="row"><label style="min-width:180px;flex:1">Article topic<input id="growthArticleTopic" maxlength="120" placeholder="e.g. A beginner’s guide to bookkeeping"></label><button id="growthArticle" class="btn sm go" ${site&&paid&&d.providers.ai?'':'disabled'}>Draft article</button></div>
      ${drafts.length?drafts.map((x,i)=>`<details><summary>${esc(x.data.title||x.data.subject||'Draft')} · ${esc(x.kind)}</summary><div class="long">${esc(x.data.body)}</div><div class="row"><button class="btn sm" data-growth-copy-draft="${i}">Copy draft</button>${x.kind==='article'?`<button class="btn sm" data-growth-open-article="${i}">Open in Blog Studio</button>`:''}</div></details>`).join(''):'<p class="muted">No drafts yet.</p>'}
      <p class="small muted">Drafts must be checked for accuracy before publication. Blog Studio uses your existing publishing setup; publication is a separate action.</p>
    </div>
  </section>`;
  const message=app.querySelector('#growthMessage');
  const busy=async(btn,work,success,reload=true)=>{
    if(btn)btn.disabled=true;message.textContent='Working…';
    try{const result=await work();if(!alive())return;if(success)toast(success);if(reload)await viewGrowth(app);return result}
    catch(e){if(alive()){message.textContent=e.message||'Could not complete this action.';toast(message.textContent,6000);if(btn)btn.disabled=false}}
  };
  app.querySelector('#growthSaveSettings').onclick=e=>{
    const enabled=app.querySelector('#growthEnabled').checked,mode=app.querySelector('#growthMode').value, dollars=Number(app.querySelector('#growthCap').value),monthlyMills=Math.round(dollars*1000);
    if(!Number.isFinite(dollars)||dollars<0||dollars>10)return toast('Choose a monthly ceiling of $0–$10.');
    const confirm=enabled?window.confirm('Enable growth for your account with a shared maximum of $'+dollars.toFixed(2)+' per UTC month? Autonomous mode runs approved brand research in the cloud. No automatic outreach or publishing.'):false;
    if(enabled&&!confirm)return;
    busy(e.target,()=>call('growth_settings',{enabled,mode,monthlyMills,confirm}),enabled?'Growth settings saved':'Growth paused');
  };
  app.querySelector('#growthSaveSite').onclick=e=>{
    const topic=app.querySelector('#growthTopic').value.trim(),competitor=app.querySelector('#growthCompetitor').value.trim(),scheduled=app.querySelector('#growthScheduled').checked,autoDrafts=app.querySelector('#growthAutoDrafts').checked;
    if(!topic)return toast('Enter a generic customer search topic.');
    if(autoDrafts&&!scheduled)return toast('Enable weekly cloud discovery before scheduling drafts.');
    const confirm=!scheduled||window.confirm('Schedule weekly research and tracked-page checks'+(autoDrafts?' plus up to two review-only AI drafts':'')+' for '+b.name+' when Autonomous mode is enabled?');
    if(!confirm)return;busy(e.target,()=>call('growth_site',{topic,competitor,scheduled,autoDrafts,confirm}),'Brand research settings saved');
  };
  app.querySelector('#growthScan').onclick=e=>{if(window.confirm('Run up to five searches and one AI sample? Reserved allowance: at most $0.045.'))busy(e.target,()=>call('growth_scan'),'Scan finished; check the results and availability.')};
  app.querySelectorAll('[data-growth-status]').forEach(x=>x.onchange=()=>busy(x,()=>call('growth_status',{sourceUrl:ops[+x.dataset.growthStatus].source_url,status:x.value}),'Progress recorded'));
  const pitch=async(btn,i)=>{
    const o=ops[i];
    let result=o.draft;
    if(!result){if(!window.confirm('Reserve up to $0.020 to draft a pitch for review?'))return;const r=await busy(btn,()=>call('growth_draft',{kind:'outreach',sourceUrl:o.source_url}),'Draft saved',false);if(!r)return;result=r.data}
    if(!alive())return;const sh=$('#sheet');sh.innerHTML=`<div style="grid-column:1/-1;display:grid;gap:12px"><h2>Review your pitch</h2><p class="small muted">Verify the publisher's submission policy. This is not sent automatically.</p><label>Subject<input id="growthPitchSubject" value="${esc(result.subject)}"></label><label>Message<textarea rows="10" id="growthPitchBody">${esc(result.body)}</textarea></label><div class="row"><button class="btn go" id="growthCopyPitch">Copy</button><button class="btn" id="growthClosePitch">Close</button></div></div>`;$('#modal').classList.add('open');$('#growthCopyPitch').onclick=()=>copy($('#growthPitchSubject').value+'\n\n'+$('#growthPitchBody').value);$('#growthClosePitch').onclick=()=>{$('#modal').classList.remove('open');if(alive())viewGrowth(app)};
  };
  app.querySelectorAll('[data-growth-draft]').forEach(x=>x.onclick=()=>pitch(x,+x.dataset.growthDraft));
  const track=(btn,sourceUrl)=>{if(!sourceUrl)return toast('Enter the external page address.');if(window.confirm('Track this public HTTPS page? Bolt will check whether it actually contains a link to your brand.'))busy(btn,()=>call('growth_track',{sourceUrl,confirm:true}),'Page added to monitoring')};
  app.querySelectorAll('[data-growth-track]').forEach(x=>x.onclick=()=>track(x,ops[+x.dataset.growthTrack].source_url));
  app.querySelector('#growthAddLink').onclick=e=>track(e.target,app.querySelector('#growthLinkUrl').value.trim());
  app.querySelectorAll('[data-growth-verify]').forEach(x=>x.onclick=()=>busy(x,()=>call('growth_verify',{sourceUrl:links[+x.dataset.growthVerify].source_url}),'Link check finished'));
  app.querySelectorAll('[data-growth-remove]').forEach(x=>x.onclick=()=>{if(window.confirm('Stop monitoring this page and remove its check history?'))busy(x,()=>call('growth_untrack',{sourceUrl:links[+x.dataset.growthRemove].source_url}),'Stopped tracking')});
  app.querySelector('#growthArticle').onclick=e=>{if(window.confirm('Reserve up to $0.020 for a new article draft?'))busy(e.target,()=>call('growth_draft',{kind:'article',topic:app.querySelector('#growthArticleTopic').value.trim()}),'Article draft saved')};
  app.querySelectorAll('[data-growth-copy-draft]').forEach(x=>x.onclick=()=>{const a=drafts[+x.dataset.growthCopyDraft].data;copy((a.title||a.subject)+'\n\n'+a.body)});
  app.querySelectorAll('[data-growth-open-article]').forEach(x=>x.onclick=()=>{const a=drafts[+x.dataset.growthOpenArticle].data;S.tool='blog';S.results={tool:'blog',brandId:b.id,data:{title:a.title,metaDescription:a.metaDescription,slug:slug(a.title),primaryKeyword:a.keyword,keywords:[a.keyword],body:a.body}};go('create')});
}
