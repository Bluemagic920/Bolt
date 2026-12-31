/* Growth Center — web build only. All actions go through the authenticated
   Bolt API. The server, not these controls, enforces owner/budget boundaries. */
function growthDate(value){if(!value)return 'Not yet';const d=new Date(value);return Number.isNaN(+d)?'Unknown':d.toLocaleString()}
function growthMoney(mills){return '$'+(Number(mills||0)/1000).toFixed(3)}
function growthLink(url,label){try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)return esc(label||url);return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer" style="overflow-wrap:anywhere">${esc(label||u.hostname)}</a>`}catch{return esc(label||url)}}
let growthEpoch=0;
let growthFilter={q:'',status:'all',days:'all'};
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
  const product=d.product||null,subs=d.submissions||[],approvals=d.approvals||[],emailEvents=d.emailEvents||[],activityLogs=d.activityLogs||[],metrics=d.metrics||{};
  const paid=!!(settings.enabled&&d.providers.enabled),ready=!!(paid&&d.providers.search),last=site?.last_result,latest=runs[0];
  const geoPilot=b.id==='zeusone'&&d.brand.website==='https://zeusone.profitharborai.com/',geo=last?.geoReport;
  const geoCloud=!!(geoPilot&&site?.scheduled&&settings.enabled&&settings.mode==='autonomous'&&d.providers.enabled);
  const geoChecks=Array.isArray(geo?.checks)?geo.checks:[],geoFixes=Array.isArray(geo?.fixes)?geo.fixes:[];
  const score=latest?.state==='running'||latest?.state==='unavailable'?null:last?.visibility?.score;
  const total=Number(m.search_mills)+Number(m.draft_mills)+Number(m.visibility_mills),cap=Number(settings.monthly_mills),spendPct=Math.min(100,cap?100*total/cap:0);
  const verified=metrics.verified??links.filter(l=>l.status==='verified').length,lost=metrics.lost??links.filter(l=>l.status==='lost').length;
  const pendingApprovals=approvals.filter(a=>a.status==='pending');
  const labels={discovered:'Discovered',reviewed:'Reviewed',prepared:'Prepared',submitted:'Submitted',acknowledged:'Acknowledged',editorial_review:'Editorial review',published:'Published',contacted:'Contacted',declined:'Declined',rejected:'Rejected',unverified:'Not checked',verified:'Verified static link',not_found:'Not found in static HTML',lost:'Previously verified · now not found',unknown:'Check unavailable'};
  const defaultTopic=(Array.isArray(b.keywords)?b.keywords:[]).find(k=>typeof k==='string'&&!k.toLowerCase().includes(String(b.name).toLowerCase()))||'';
  const disabled=(!ready||!site||latest?.state==='running')?'disabled':'';
  const capRow=(name,n,max)=>`<div><div class="row" style="justify-content:space-between"><span>${name}</span><b>${growthMoney(n)} / ${growthMoney(max)}</b></div><div class="bar"><i style="width:${Math.min(100,100*Number(n)/max)}%"></i></div></div>`;
  const fq=growthFilter.q.trim().toLowerCase(),fs=growthFilter.status,fd=growthFilter.days==='all'?0:Number(growthFilter.days)*86400000,nowMs=Date.now();
  const matchFilter=(item,textFields,st,dt)=>{
    if(fq&&!textFields.some(v=>String(v||'').toLowerCase().includes(fq)))return false;
    if(fs!=='all'&&st!==fs)return false;
    if(fd&&dt&&(nowMs-new Date(dt).getTime()>fd))return false;
    return true;
  };
  const filteredOps=ops.filter(o=>matchFilter(o,[o.title,o.source_url,o.directory_key,o.opportunity_type],o.status,o.last_seen));
  const filteredSubs=subs.filter(s=>matchFilter(s,[s.directory_name,s.directory_key,s.source_url,s.receipt_id],s.status,s.updated_at));
  app.innerHTML=`<section style="display:grid;gap:14px">
    <div class="card" style="background:linear-gradient(135deg,#fff 25%,var(--sky));display:grid;gap:12px;border-color:#b8cbff">
      <div class="row" style="justify-content:space-between;align-items:center"><div><span class="small muted">AUTONOMOUS BACKLINK ACQUISITION</span><h1 style="margin:4px 0">Growth Center</h1><p style="margin:0">${esc(b.name)} · ${growthLink(d.brand.website)}</p></div>${mascot('ready',68)}</div>
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><span class="${paid?'okc':'warn'}"><b>${paid?(settings.mode==='autonomous'&&site?.scheduled?'Cloud autonomous mode':'On demand'):'Paused · no paid calls'}</b></span><div class="row" style="gap:8px"><button class="btn go" id="growthScan" ${disabled}>Find opportunities</button><button class="btn" id="growthEmergencyPause" style="border-color:#d93025;color:#b3261e">Emergency pause</button></div></div>
      <div class="kpis">
        <div class="kpi"><b>${metrics.discovered??ops.length}</b><span>Discovered</span></div>
        <div class="kpi"><b>${metrics.eligible??0}</b><span>Eligible</span></div>
        <div class="kpi"><b>${metrics.prepared??0}</b><span>Prepared</span></div>
        <div class="kpi"><b>${metrics.submitted??0}</b><span>Submitted</span></div>
        <div class="kpi"><b>${pendingApprovals.length}</b><span>Pending approvals</span></div>
        <div class="kpi"><b>${metrics.published??0}</b><span>Published</span></div>
        <div class="kpi"><b>${verified}</b><span>Verified backlinks</span></div>
        <div class="kpi"><b>${lost}</b><span>Lost backlinks</span></div>
        <div class="kpi"><b>${metrics.rejected??0}</b><span>Rejected</span></div>
        <div class="kpi"><b>${growthMoney(total)}</b><span>Monthly spend</span></div>
        <div class="kpi"><b>${metrics.referralVisitors==null?'—':metrics.referralVisitors}</b><span>Referral visitors</span></div>
        <div class="kpi"><b>${score==null?'—':score+'%'}</b><span>AI visibility</span></div>
      </div>
      <span class="small muted">Last scan: ${growthDate(site?.last_scan)} · next cloud scan: ${settings.mode==='autonomous'&&site?.scheduled?growthDate(site.next_run):'Off'}.</span>
      <div id="growthMessage" role="status" class="small muted"></div>
    </div>

    ${geoPilot?`<div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><div><h2 style="margin:0">AI-search readiness (GEO)</h2><span class="small muted">Technical checks · no paid AI calls</span></div><button class="btn go" id="growthGeoAudit" ${site?'':'disabled'}>Check AI readiness</button></div>
      <p class="small" style="margin:0">Checks public content, AI-search crawler rules, indexing, sitemap and structured data. Weekly cloud checks: <b>${geoCloud?'On':'Off'}</b>. This measures readiness, not AI rankings or recommendations.</p>
      ${geo?`<div class="kpis"><div class="kpi"><b>${esc(geo.passed)}/${esc(geo.total)}</b><span>Checks passed</span></div><div class="kpi"><b>${esc(geo.review)}</b><span>Needs review</span></div><div class="kpi"><b>${esc(geo.unknown)}</b><span>Unavailable</span></div></div>
      <p class="small muted" style="margin:0">Last report: ${growthDate(geo.at)} · ${esc(geo.state==='complete'?'Checked':geo.state==='partial'?'Partially checked':'Unavailable; do not infer absence')}. ${last?.geoAttempt&&last.geoAttempt>geo.at?'A newer attempt may be in progress.':''}</p>
      <details ${geo.review||geo.unknown?'open':''}><summary><b>AI-search readiness results &amp; recommended fixes</b></summary><div style="display:grid;gap:8px;margin-top:8px">${geoChecks.map(c=>`<div style="border:1px solid var(--line);padding:9px;border-radius:10px"><div class="row" style="justify-content:space-between;flex-wrap:wrap"><b>${esc(c.label)}</b><span class="${c.status==='pass'?'okc':c.status==='review'?'warn':'muted'}">${c.status==='pass'?'Passed':c.status==='review'?'Review':'Unknown'}</span></div><p class="small" style="margin:2px 0">${esc(c.evidence)}</p>${c.status!=='pass'&&c.fix?`<p class="small muted" style="margin:2px 0">${esc(c.fix)}</p>`:''}</div>`).join('')}</div></details>
      <div class="note" style="margin:0"><b>AI-training policy (read only)</b><br>${(geo.training||[]).map(t=>esc(t.agent)+': '+esc(t.status)).join(' · ')||'Not confirmed'}<br><span class="small">Search and training are separate. Bolt does not change crawler permissions, noindex rules or site content.</span></div>
      ${geoFixes.length?`<details><summary><b>Prepared repair files (${geoFixes.length})</b></summary><p class="small muted">Review before applying to the source website. These are proposed files/snippets, not deployed changes.</p>${geoFixes.map((f,i)=>`<div style="display:grid;gap:6px;margin-bottom:12px"><b>${esc(f.name)}</b><span class="small">${esc(f.description)}</span><pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px">${esc(f.content)}</pre><button class="btn sm" data-geo-copy="${i}">Copy repair</button></div>`).join('')}<button class="btn" id="growthGeoDownload">Download repair ZIP</button></details>`:'<p class="small muted">No safe automatic file proposals in this report. Follow any review recommendations above.</p>'}`
      :'<p class="muted">No report yet. Run the first check, or let the next eligible hourly cloud tick perform it.</p>'}
      <div id="growthGeoMessage" role="status" class="small muted"></div>
    </div>`:''}

    <div class="card panel">
      <div class="row" style="justify-content:space-between"><h2>Shared monthly budget &amp; mode</h2><b>${growthMoney(total)} of ${growthMoney(cap)}</b></div>
      <div class="bar"><i style="width:${spendPct}%"></i></div>
      ${capRow('Search',m.search_mills,d.limits.search)}${capRow('Content & outreach',m.draft_mills,d.limits.draft)}${capRow('AI visibility',m.visibility_mills,d.limits.visibility)}
      <p class="small muted" style="margin:0">Across every enrolled brand, per UTC calendar month ($10 max). Reservations count even if a provider times out.</p>
      <div class="f2"><label>Growth mode<select id="growthMode">${[['manual','Manual — discovery & owner-managed'],['assisted','Assisted — research & preparation'],['autonomous','Autonomous — permitted submissions & verification']].map(([v,t])=>`<option value="${v}" ${settings.mode===v?'selected':''}>${t}</option>`).join('')}</select></label><label>Monthly ceiling (USD)<input id="growthCap" type="number" min="0" max="10" step="0.01" value="${(cap/1000).toFixed(2)}"></label></div>
      <label style="display:flex;gap:10px;align-items:center"><input id="growthEnabled" type="checkbox" ${settings.enabled?'checked':''} style="width:20px;min-height:20px;flex:none">Enable growth requests within this shared ceiling</label>
      <button class="btn" id="growthSaveSettings">Save growth settings</button>
      <div class="note" style="margin:0"><b>Provider status</b><br>Brave Search: ${d.providers.search?'Key configured':'Not configured'} · Claude: ${d.providers.ai?'Key configured':'Not configured'} · paid server switch: ${d.providers.enabled?'On':'Off'} · backlink checker: ${d.providers.verification?'On':'Off pending validation'}.</div>
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><h2>Product Information Library</h2><span class="plat">${product?.approved?'Approved for submissions':'Draft · approval required'}</span></div>
      <div class="f2">
        <label>Product name<input id="growthProductName" maxlength="80" value="${esc(product?.product_name||b.name)}"></label>
        <label>Company name<input id="growthProductCompany" maxlength="120" value="${esc(product?.company_name||'ProfitHarbor AI LLC')}"></label>
      </div>
      <label>Short description<input id="growthProductShort" maxlength="300" placeholder="One-line product summary" value="${esc(product?.short_description||b.summary||'')}"></label>
      <label>Detailed description<textarea id="growthProductDetailed" rows="3" maxlength="2500" placeholder="Full product overview for directories">${esc(product?.detailed_description||'')}</textarea></label>
      <div class="f2">
        <label>Pricing info<input id="growthProductPricing" maxlength="400" placeholder="e.g. Free trial, $29/mo" value="${esc(product?.pricing_info||'')}"></label>
        <label>Trial info<input id="growthProductTrial" maxlength="300" placeholder="e.g. 14-day free trial" value="${esc(product?.trial_info||'')}"></label>
      </div>
      <div class="f2">
        <label>Target customers<input id="growthProductCustomers" maxlength="400" placeholder="Small businesses, bookkeepers" value="${esc(product?.target_customers||'')}"></label>
        <label>Business contact email<input id="growthProductEmail" type="email" maxlength="160" value="${esc(product?.contact_email||'support@profitharborai.com')}"></label>
      </div>
      <div class="f2">
        <label>Categories (comma separated)<input id="growthProductCategories" value="${esc((product?.categories||[]).join(', '))}"></label>
        <label>Keywords (comma separated)<input id="growthProductKeywords" value="${esc((product?.keywords||[]).join(', '))}"></label>
      </div>
      <div class="f2">
        <label>Features (comma separated)<input id="growthProductFeatures" value="${esc((product?.features||[]).join(', '))}"></label>
        <label>Logo URL (HTTPS)<input id="growthProductLogo" type="url" value="${esc(product?.logo_url||'')}"></label>
      </div>
      <label style="display:flex;gap:10px;align-items:center"><input id="growthProductApproved" type="checkbox" ${product?.approved?'checked':''} style="width:20px;min-height:20px;flex:none">Approve this product profile for directory submissions</label>
      <button class="btn" id="growthSaveProduct">Save product profile</button>
    </div>

    <div class="card panel">
      <h2>Research this brand</h2>
      ${d.siteChanged?'<div class="note">This brand URL changed. Use a new brand record to preserve the previous site evidence.</div>':''}
      <label>Customer search topic<input id="growthTopic" maxlength="100" placeholder="e.g. small business bookkeeping software" value="${esc(site?.topic||defaultTopic)}"></label>
      <label>Competitor name (optional)<input id="growthCompetitor" maxlength="70" placeholder="e.g. QuickBooks" value="${esc(site?.competitor||'')}"></label>
      <label style="display:flex;align-items:center;gap:10px"><input type="checkbox" id="growthScheduled" ${site?.scheduled?'checked':''} style="width:20px;min-height:20px;flex:none">Weekly cloud discovery and checks for this brand in Autonomous mode</label>
      <label style="display:flex;align-items:center;gap:10px"><input type="checkbox" id="growthAutoDrafts" ${site?.auto_drafts?'checked':''} style="width:20px;min-height:20px;flex:none">Prepare up to one article and one pitch draft per week (Autonomous mode, within budget)</label>
      <button class="btn" id="growthSaveSite" ${d.siteChanged?'disabled':''}>${site?'Save brand research settings':'Register brand for growth'}</button>
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><h2>Approval Center</h2><span class="plat">${pendingApprovals.length} pending</span></div>
      ${approvals.length?approvals.map((a,i)=>{const inst=a.proposed_payload?.manualInstructions,canRecord=a.status==='pending'||(a.status==='approved'&&a.category==='external_publishing'),feeHold=a.category==='listing_fee'&&Number(a.estimated_cost_mills)>0;return `<div style="border:1px solid var(--line);border-radius:14px;padding:12px;display:grid;gap:6px"><div class="row" style="justify-content:space-between"><b>${esc(a.title)}</b><span class="plat">${esc(a.category)} · ${esc(a.status)}</span></div><span class="small muted">${esc(a.description)}</span><span class="small muted">Destination: ${esc(a.destination)} · Mode: ${esc(a.processing_mode)} · Est. cost: ${growthMoney(a.estimated_cost_mills)}</span>${a.source_url?`<span class="small">${growthLink(a.source_url,a.source_url)}</span>`:''}${inst?.steps?.length?`<details><summary>Manual submission instructions &amp; payload</summary><ol style="margin:6px 0;padding-left:18px">${inst.steps.map(st=>`<li class="small">${esc(st)}</li>`).join('')}</ol><pre class="small" style="white-space:pre-wrap;background:#f7f9fc;padding:8px;border-radius:8px">${esc(JSON.stringify(inst.fields||{},null,2))}</pre></details>`:''}${canRecord&&!feeHold?`<div class="f2"><label>Receipt / confirmation ID (if submitted)<input data-growth-appr-receipt="${i}" placeholder="e.g. rcpt-12345"></label><label>Published URL (if live)<input data-growth-appr-url="${i}" type="url" placeholder="https://directory.com/zeus-one"></label></div><div class="row" style="gap:8px;flex-wrap:wrap">${a.status==='pending'?`<button class="btn sm go" data-growth-approve="${i}">${a.category==='external_publishing'?'Approve manual preparation':'Acknowledge'}</button>`:""}<button class="btn sm" data-growth-mark-submitted="${i}">Record confirmation / listing</button>${a.status==='pending'?`<button class="btn sm" data-growth-reject="${i}">Reject</button>`:""}</div>`:feeHold&&a.status==='pending'?`<span class="small warn">Fee on hold. Bolt will not pay or submit a paid listing.</span>`:`<span class="small muted">Reviewed ${growthDate(a.resolved_at)}${a.resolution_note?' · '+esc(a.resolution_note):''}</span>`}</div>`;}).join(''):'<p class="muted">No approvals pending.</p>'}
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><h2>Filter Opportunities &amp; Queue</h2><span class="small muted">${filteredOps.length} opportunities · ${filteredSubs.length} queued</span></div>
      <div class="f2">
        <label>Search directory or keyword<input id="growthFilterQuery" placeholder="e.g. accounting, b2breviewlab" value="${esc(growthFilter.q)}"></label>
        <label>Status<select id="growthFilterStatus">${['all','discovered','eligible','prepared','queued','submitted','acknowledged','editorial_review','published','needs_approval','rejected'].map(v=>`<option value="${v}" ${growthFilter.status===v?'selected':''}>${v==='all'?'All statuses':(labels[v]||v)}</option>`).join('')}</select></label>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <label style="min-width:160px">Timeframe<select id="growthFilterDate">${[['all','All dates'],['7','Last 7 days'],['30','Last 30 days']].map(([v,t])=>`<option value="${v}" ${growthFilter.days===v?'selected':''}>${t}</option>`).join('')}</select></label>
        <button class="btn sm" id="growthApplyFilter">Apply filter</button>
      </div>
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><h2>Submission Queue</h2><div class="row" style="gap:8px"><button class="btn sm" id="growthSeedZeusOne" ${!site?'disabled':''}>Preserve Zeus One records</button><button class="btn sm go" id="growthProcessQueue" ${!site||!settings.enabled?'disabled':''}>Process next queued</button></div></div>
      ${filteredSubs.length?filteredSubs.map(s=>`<div style="border:1px solid var(--line);border-radius:14px;padding:12px;display:grid;gap:6px"><div class="row" style="justify-content:space-between"><b>${esc(s.directory_name)}</b><span class="plat">${esc(s.status)} · ${esc(s.intake_route)}</span></div><span class="small">${growthLink(s.source_url,s.directory_key)}</span><span class="small muted">Attempts: ${s.attempt_count}/${s.max_attempts}${s.receipt_id?' · Receipt: '+esc(s.receipt_id):''}${s.published_url?' · Published: '+growthLink(s.published_url,s.published_url):''}</span>${s.last_error?`<span class="small warn">${esc(s.last_error)}</span>`:''}</div>`).join(''):'<p class="muted">No submissions queued yet.</p>'}
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between"><h2>Backlink opportunities</h2><span class="small muted">Showing ${filteredOps.length} of ${ops.length}</span></div>
      ${filteredOps.length?filteredOps.map((o,i)=>`<div style="border:1px solid var(--line);border-radius:16px;padding:14px;display:grid;gap:8px"><div class="row" style="justify-content:space-between"><b>${growthLink(o.source_url,o.title||o.source_url)}</b><span class="plat">${esc(o.opportunity_type||o.kind)} · ${esc(o.eligibility||'needs_review')}</span></div><span class="small muted">${esc(o.snippet||'Search result — review the source before contacting.')}</span><span class="small muted">Route: ${esc(o.intake_route||'unknown')} · Fee: ${esc(o.fee_status||'unknown')} · Score: ${Number(o.relevance_score||0)}/100 · Last seen: ${growthDate(o.last_seen)}</span>${o.qualification_reason?`<span class="small muted">${esc(o.qualification_reason)}</span>`:''}<div class="row" style="flex-wrap:wrap;gap:8px"><label style="flex:1;min-width:150px">Progress<select data-growth-status="${i}">${['discovered','reviewed','prepared','submitted','acknowledged','published','contacted','declined','rejected'].map(v=>`<option value="${v}" ${v===o.status?'selected':''}>${labels[v]||v}</option>`).join('')}</select></label><button class="btn sm go" data-growth-queue="${i}" ${!site?'disabled':''}>Queue submission</button><button class="btn sm" data-growth-draft="${i}" ${!o.draft&&!(paid&&d.providers.ai)?'disabled':''}>${o.draft?'View pitch':'Draft pitch'}</button><button class="btn sm" data-growth-track="${i}">Track page</button></div></div>`).join(''):'<p class="muted">No prospects match the current filter.</p>'}
    </div>

    <div class="card panel">
      <h2>Verified backlinks</h2>
      <div class="row"><label style="flex:1;min-width:180px">External page to monitor<input id="growthLinkUrl" type="url" placeholder="https://publisher.com/article"></label><button class="btn sm" id="growthAddLink" ${!site?'disabled':''}>Add page</button></div>
      ${links.length?links.map((l,i)=>`<div style="border:1px solid var(--line);border-radius:14px;padding:12px;display:grid;gap:6px"><b>${growthLink(l.source_url,l.publishing_domain||l.source_url)}</b><span class="${l.status==='verified'?'okc':'muted'}">${esc(labels[l.status]||l.status)} · ${growthDate(l.checked_at)}${l.http_status?' · HTTP '+l.http_status:''}</span>${l.evidence?.target?`<span class="small">Target: ${growthLink(l.destination_url||l.evidence.target,l.destination_url||l.evidence.target)} · rel: ${esc(l.rel_attributes||l.evidence.rel||'follow')}</span>`:`<span class="small muted">${esc(l.evidence?.reason||'Waiting for a check.')}</span>`}<div class="row"><button class="btn sm" data-growth-verify="${i}" ${paid&&d.providers.verification?'':'disabled'}>Verify link</button><button class="btn sm" data-growth-remove="${i}">Stop tracking</button></div></div>`).join(''):'<p class="muted">No pages tracked yet. Submitted applications never count as verified backlinks.</p>'}
    </div>

    <div class="card panel">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px"><h2>Business email monitor (support@profitharborai.com)</h2><button class="btn sm" id="growthPollEmail" ${!site?'disabled':''}>Poll read-only mailbox</button></div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><span class="plat">Namecheap: ${esc(({not_connected:"Setup required",setup_pending:"Authorization saved · waiting for first check",ready:"Ready to check",connected:"Read-only connected",unavailable:"Check unavailable",reauthorize:"Reauthorization required",disconnected:"Disconnected"})[d.mailbox?.state]||"Setup required")}</span>${d.mailbox?.lastPoll?`<span class="small muted">Last check: ${growthDate(d.mailbox.lastPoll)}</span>`:""}</div>
      ${!d.mailbox||d.mailbox.state==='not_connected'||['reauthorize','disconnected'].includes(d.mailbox.state)?`<p class="small muted">Authorize once on your PC: <code>node tools/namecheap-oauth-setup.mjs</code>. Select Read only. Never paste your password here. Bolt runs in the cloud afterward.</p>`:""}
      ${d.mailbox&&!['disconnected','not_connected'].includes(d.mailbox.state)?`<button class="btn sm" id="growthDisconnectEmail">Disconnect Namecheap</button>`:""}
      <p class="small muted" style="margin:0">Categorizes listing acknowledgements, verification requests, approvals, rejections, and published URLs without modifying existing mailbox messages.</p>
      ${emailEvents.length?emailEvents.map(ev=>`<div style="border:1px solid var(--line);border-radius:12px;padding:10px;display:grid;gap:4px"><div class="row" style="justify-content:space-between"><b>${esc(ev.subject||'(No subject)')}</b><span class="plat">${esc(ev.category)}</span></div><span class="small muted">From: ${esc(ev.sender_email)} · ${growthDate(ev.received_at)}</span>${ev.extracted_url?`<span class="small">URL: ${growthLink(ev.extracted_url,ev.extracted_url)}</span>`:''}</div>`).join(''):'<p class="muted">No listing emails recorded yet.</p>'}
      <details><summary>Record inbound listing email</summary><div style="display:grid;gap:8px;margin-top:8px"><input id="growthEmailFrom" placeholder="directory@example.com"><input id="growthEmailSubject" placeholder="Your Zeus One listing is live"><textarea id="growthEmailBody" rows="3" placeholder="Paste email body"></textarea><button class="btn sm" id="growthIngestEmail" ${!site?'disabled':''}>Categorize email</button></div></details>
    </div>

    <div class="card panel">
      <h2>AI visibility</h2>
      ${last?.visibility?`<div class="note"><b>${last.visibility.measured?last.visibility.mentioned+' mentions / '+last.visibility.measured+' measured · '+last.visibility.cited+' citations':'Not measured'}</b><br>Recorded ${growthDate(last.at)} · ${last.visibility.attempted} attempted samples</div>`:'<p class="muted">No visibility samples yet.</p>'}
      ${(last?.samples||[]).map(s=>`<details><summary>${esc(s.question)} — ${s.status==='measured'?(s.mentioned?'Mentioned':'Not mentioned')+(s.cited?' · cited':''):'Unavailable'}</summary><p>${esc(s.answer||s.reason||'No completed answer.')}</p><ul>${(s.sources||[]).map(x=>`<li>${growthLink(x.url,x.title||x.url)}</li>`).join('')}</ul></details>`).join('')}
      ${runs.length?`<details><summary>Weekly scan history</summary><ul>${runs.map(r=>`<li>${growthDate(r.started_at)} · ${esc(r.state)}</li>`).join('')}</ul></details>`:''}
    </div>

    <div class="card panel">
      <h2>Content &amp; outreach drafts</h2>
      <div class="row"><label style="min-width:180px;flex:1">Article topic<input id="growthArticleTopic" maxlength="120" placeholder="e.g. A beginner’s guide to bookkeeping"></label><button id="growthArticle" class="btn sm go" ${site&&paid&&d.providers.ai?'':'disabled'}>Draft article</button></div>
      ${drafts.length?drafts.map((x,i)=>`<details><summary>${esc(x.data.title||x.data.subject||'Draft')} · ${esc(x.kind)}</summary><div class="long">${esc(x.data.body)}</div><div class="row"><button class="btn sm" data-growth-copy-draft="${i}">Copy draft</button>${x.kind==='article'?`<button class="btn sm" data-growth-open-article="${i}">Open in Blog Studio</button>`:''}</div></details>`).join(''):'<p class="muted">No drafts yet.</p>'}
    </div>

    <div class="card panel">
      <h2>Activity log</h2>
      ${activityLogs.length?`<ul style="margin:0;padding-left:18px;display:grid;gap:6px">${activityLogs.slice(0,20).map(l=>`<li class="small"><b>${esc(l.event_type)}</b> (${esc(l.actor)}): ${esc(l.summary)} <span class="muted">· ${growthDate(l.created_at)}</span></li>`).join('')}</ul>`:'<p class="muted">No activity recorded yet.</p>'}
    </div>
  </section>`;

  const message=app.querySelector('#growthMessage');
  const busy=async(btn,work,success,reload=true)=>{
    if(btn)btn.disabled=true;message.textContent='Working…';
    try{const result=await work();if(!alive())return;if(success)toast(success);if(reload)await viewGrowth(app);return result}
    catch(e){if(alive()){message.textContent=e.message||'Could not complete this action.';toast(message.textContent,6000);if(btn)btn.disabled=false}}
  };
  const geoButton=app.querySelector('#growthGeoAudit');
  if(geoButton)geoButton.onclick=async()=>{
    geoButton.disabled=true;const status=app.querySelector('#growthGeoMessage');status.textContent='Checking public pages…';
    try{const report=await call('growth_geo_audit');if(!alive())return;toast(report?.state==='unavailable'?'Could not verify the website; report saved.':'AI-search readiness report saved.');await viewGrowth(app);}
    catch(e){if(alive()){status.textContent=e.message||'AI-search readiness check could not finish.';geoButton.disabled=false;}}
  };
  app.querySelectorAll('[data-geo-copy]').forEach(btn=>btn.onclick=()=>copy(geoFixes[+btn.dataset.geoCopy]?.content||''));
  const geoDownload=app.querySelector('#growthGeoDownload');
  if(geoDownload)geoDownload.onclick=()=>{
    const files=Object.fromEntries(geoFixes.filter(f=>['homepage-canonical.html','software-application.html','sitemap.xml'].includes(f.name)).map(f=>[f.name,f.content]));
    files['READ-ME.txt']='Zeus One AI-search readiness repair proposals. Review before editing source files. No changes have been applied.\n\n'+geoFixes.map(f=>f.name+': '+f.description).join('\n');
    saveBlob(makeZip(files),'zeus-one-geo-repairs.zip');
  };
  app.querySelector('#growthSaveSettings').onclick=e=>{
    const enabled=app.querySelector('#growthEnabled').checked,mode=app.querySelector('#growthMode').value,dollars=Number(app.querySelector('#growthCap').value),monthlyMills=Math.round(dollars*1000);
    if(!Number.isFinite(dollars)||dollars<0||dollars>10)return toast('Choose a monthly ceiling of $0–$10.');
    const confirm=enabled?window.confirm('Enable growth for your account with a shared maximum of $'+dollars.toFixed(2)+' per UTC month?'):false;
    if(enabled&&!confirm)return;
    busy(e.target,()=>call('growth_settings',{enabled,mode,monthlyMills,confirm}),enabled?'Growth settings saved':'Growth paused');
  };
  app.querySelector('#growthEmergencyPause').onclick=e=>{
    if(window.confirm('Activate emergency pause? This immediately disables autonomous growth and pauses queued submissions.'))
      busy(e.target,()=>call('growth_emergency_pause'),'Emergency pause activated');
  };
  app.querySelector('#growthSaveProduct').onclick=e=>{
    const productPayload={
      product_name:app.querySelector('#growthProductName').value.trim(),
      company_name:app.querySelector('#growthProductCompany').value.trim(),
      short_description:app.querySelector('#growthProductShort').value.trim(),
      detailed_description:app.querySelector('#growthProductDetailed').value.trim(),
      pricing_info:app.querySelector('#growthProductPricing').value.trim(),
      trial_info:app.querySelector('#growthProductTrial').value.trim(),
      target_customers:app.querySelector('#growthProductCustomers').value.trim(),
      contact_email:app.querySelector('#growthProductEmail').value.trim(),
      categories:app.querySelector('#growthProductCategories').value,
      keywords:app.querySelector('#growthProductKeywords').value,
      features:app.querySelector('#growthProductFeatures').value,
      logo_url:app.querySelector('#growthProductLogo').value.trim()
    };
    const approved=app.querySelector('#growthProductApproved').checked;
    busy(e.target,()=>call('growth_product_save',{product:productPayload,approved}),approved?'Product profile saved & approved':'Product profile saved');
  };
  app.querySelector('#growthSaveSite').onclick=e=>{
    const topic=app.querySelector('#growthTopic').value.trim(),competitor=app.querySelector('#growthCompetitor').value.trim(),scheduled=app.querySelector('#growthScheduled').checked,autoDrafts=app.querySelector('#growthAutoDrafts').checked;
    if(!topic)return toast('Enter a generic customer search topic.');
    if(autoDrafts&&!scheduled)return toast('Enable weekly cloud discovery before scheduling drafts.');
    const confirm=!scheduled||window.confirm('Schedule weekly research and checks for '+b.name+' when Autonomous mode is enabled?');
    if(!confirm)return;busy(e.target,()=>call('growth_site',{topic,competitor,scheduled,autoDrafts,confirm}),'Brand research settings saved');
  };
  app.querySelector('#growthScan').onclick=e=>{if(window.confirm('Run up to five searches and one AI sample? Reserved allowance: at most $0.045.'))busy(e.target,()=>call('growth_scan'),'Scan finished')};
  app.querySelector('#growthApplyFilter').onclick=()=>{
    growthFilter={q:app.querySelector('#growthFilterQuery').value,status:app.querySelector('#growthFilterStatus').value,days:app.querySelector('#growthFilterDate').value};
    viewGrowth(app);
  };
  app.querySelector('#growthSeedZeusOne').onclick=e=>busy(e.target,()=>call('growth_seed_zeus_one'),'Zeus One records preserved');
  app.querySelector('#growthProcessQueue').onclick=e=>busy(e.target,()=>call('growth_process_queue'),'Queue step finished');
  app.querySelectorAll('[data-growth-approve]').forEach(x=>x.onclick=()=>{const idx=+x.dataset.growthApprove;const pub=app.querySelector(`[data-growth-appr-url="${idx}"]`)?.value.trim()||'';const rec=app.querySelector(`[data-growth-appr-receipt="${idx}"]`)?.value.trim()||'';busy(x,()=>call('growth_approval_resolve',{approvalId:approvals[idx].id,decision:'approved',publishedUrl:pub||undefined,receiptId:rec||undefined}),'Approval recorded');});
  app.querySelectorAll('[data-growth-mark-submitted]').forEach(x=>x.onclick=()=>{const idx=+x.dataset.growthMarkSubmitted;const pub=app.querySelector(`[data-growth-appr-url="${idx}"]`)?.value.trim()||'';const rec=app.querySelector(`[data-growth-appr-receipt="${idx}"]`)?.value.trim()||'';if(!rec&&!pub)return toast('Enter the genuine confirmation ID or published listing URL.');busy(x,()=>call('growth_approval_resolve',{approvalId:approvals[idx].id,decision:'resolved',markSubmitted:!!rec,receiptId:rec||undefined,publishedUrl:pub||undefined}),'Confirmation recorded');});
  app.querySelectorAll('[data-growth-reject]').forEach(x=>x.onclick=()=>busy(x,()=>call('growth_approval_resolve',{approvalId:approvals[+x.dataset.growthReject].id,decision:'rejected'}),'Rejected'));
  const disconnectMail=app.querySelector('#growthDisconnectEmail');if(disconnectMail)disconnectMail.onclick=e=>{if(window.confirm('Disconnect the read-only mailbox from Bolt? Revoke the grant in Namecheap too if you no longer want it authorized.'))busy(e.target,()=>call('growth_email_disconnect',{confirm:true}),'Mailbox disconnected')};
  app.querySelector('#growthPollEmail').onclick=e=>busy(e.target,()=>call('growth_email_poll'),'Mailbox checked (read-only)');
  app.querySelectorAll('[data-growth-queue]').forEach(x=>x.onclick=()=>busy(x,()=>call('growth_queue_submission',{sourceUrl:filteredOps[+x.dataset.growthQueue].source_url}),'Added to submission queue'));
  app.querySelectorAll('[data-growth-status]').forEach(x=>x.onchange=()=>busy(x,()=>call('growth_status',{sourceUrl:filteredOps[+x.dataset.growthStatus].source_url,status:x.value}),'Progress recorded'));
  const pitch=async(btn,i)=>{
    const o=filteredOps[i];
    let result=o.draft;
    if(!result){if(!window.confirm('Reserve up to $0.020 to draft a pitch for review?'))return;const r=await busy(btn,()=>call('growth_draft',{kind:'outreach',sourceUrl:o.source_url}),'Draft saved',false);if(!r)return;result=r.data}
    if(!alive())return;const sh=$('#sheet');sh.innerHTML=`<div style="grid-column:1/-1;display:grid;gap:12px"><h2>Review your pitch</h2><p class="small muted">Verify the publisher's submission policy. This is not sent automatically.</p><label>Subject<input id="growthPitchSubject" value="${esc(result.subject)}"></label><label>Message<textarea rows="10" id="growthPitchBody">${esc(result.body)}</textarea></label><div class="row"><button class="btn go" id="growthCopyPitch">Copy</button><button class="btn" id="growthClosePitch">Close</button></div></div>`;$('#modal').classList.add('open');$('#growthCopyPitch').onclick=()=>copy($('#growthPitchSubject').value+'\n\n'+$('#growthPitchBody').value);$('#growthClosePitch').onclick=()=>{$('#modal').classList.remove('open');if(alive())viewGrowth(app)};
  };
  app.querySelectorAll('[data-growth-draft]').forEach(x=>x.onclick=()=>pitch(x,+x.dataset.growthDraft));
  const track=(btn,sourceUrl)=>{if(!sourceUrl)return toast('Enter the external page address.');if(window.confirm('Track this public HTTPS page?'))busy(btn,()=>call('growth_track',{sourceUrl,confirm:true}),'Page added to monitoring')};
  app.querySelectorAll('[data-growth-track]').forEach(x=>x.onclick=()=>track(x,filteredOps[+x.dataset.growthTrack].source_url));
  app.querySelector('#growthAddLink').onclick=e=>track(e.target,app.querySelector('#growthLinkUrl').value.trim());
  app.querySelectorAll('[data-growth-verify]').forEach(x=>x.onclick=()=>busy(x,()=>call('growth_verify',{sourceUrl:links[+x.dataset.growthVerify].source_url}),'Link check finished'));
  app.querySelectorAll('[data-growth-remove]').forEach(x=>x.onclick=()=>{if(window.confirm('Stop monitoring this page?'))busy(x,()=>call('growth_untrack',{sourceUrl:links[+x.dataset.growthRemove].source_url}),'Stopped tracking')});
  app.querySelector('#growthIngestEmail').onclick=e=>busy(e.target,()=>call('growth_email_ingest',{from:app.querySelector('#growthEmailFrom').value.trim(),subject:app.querySelector('#growthEmailSubject').value.trim(),body:app.querySelector('#growthEmailBody').value.trim(),messageId:'manual-'+Date.now()}),'Email categorized');
  app.querySelector('#growthArticle').onclick=e=>{if(window.confirm('Reserve up to $0.020 for a new article draft?'))busy(e.target,()=>call('growth_draft',{kind:'article',topic:app.querySelector('#growthArticleTopic').value.trim()}),'Article draft saved')};
  app.querySelectorAll('[data-growth-copy-draft]').forEach(x=>x.onclick=()=>{const a=drafts[+x.dataset.growthCopyDraft].data;copy((a.title||a.subject)+'\n\n'+a.body)});
  app.querySelectorAll('[data-growth-open-article]').forEach(x=>x.onclick=()=>{const a=drafts[+x.dataset.growthOpenArticle].data;S.tool='blog';S.results={tool:'blog',brandId:b.id,data:{title:a.title,metaDescription:a.metaDescription,slug:slug(a.title),primaryKeyword:a.keyword,keywords:[a.keyword],body:a.body}};go('create')});
}
