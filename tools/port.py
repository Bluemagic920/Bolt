import re, sys
import os
T = os.path.dirname(os.path.abspath(__file__)); R = os.path.dirname(T)
src = open(os.path.join(T, 'studio-index.html')).read()
shim = open(os.path.join(T, 'shim.html')).read()

def rep(old, new, count=1):
    global src
    if old not in src:
        sys.exit('missing: ' + old[:80])
    src = src.replace(old, new, count)

# 1. server helper calls go through bolt-api instead of the Supabase connector
start = src.index('async function sql(query){')
end = src.index('\n}', src.index('return typeof r===\'string\'?JSON.parse(r):r;', start)) + 2
src = src[:start] + r'''async function sql(query){
  // parse "select reader.fn(args) as r" built by the app, send fn+args to the server
  const m=query.match(/^select reader\.(\w+)\(([\s\S]*)\) as r$/);if(!m)throw {message:'Unsupported request.'};
  const args=[];let s=m[2].trim();
  while(s.length){
    let mm;
    if((mm=s.match(/^'([^']*)'/))){args.push(mm[1]);s=s.slice(mm[0].length)}
    else if((mm=s.match(/^\$(\w*)\$([\s\S]*?)\$\1\$(::jsonb)?/))){args.push(mm[3]?JSON.parse(mm[2]):mm[2]);s=s.slice(mm[0].length)}
    else if((mm=s.match(/^-?\d+/))){args.push(Number(mm[0]));s=s.slice(mm[0].length)}
    else throw {message:'Unsupported request.'};
    s=s.replace(/^\s*,\s*/,'').trim();
  }
  return BOLT.api({action:'reader',fn:m[1],args});
}''' + src[end:]

# 2. friendlier errors for the website
rep("function sampleMsg(e){return ({", "function sampleMsg(e){if(e&&e.message&&['limit','no_plan','server','rate_limited','invalid_json'].includes(e.code))return e.message;return ({")
rep("function mcpMsg(e){return ({", "function mcpMsg(e){if(e&&e.message&&e.code)return e.message;return ({")

# hide the copy-to-website section on the website itself
import re as _re
src = _re.sub(r'  <details><summary>Move my work to the website</summary>.*?</details>\n', '', src, count=1)
rep("  $('#toWeb').onclick=()=>copyToWeb($('#toWeb'),$('#toWebNote'));\n", "")
rep("if(cols){try{await cols[k].doc(id).set(JSON.parse(JSON.stringify(rest)))}catch(e){toast(e.code==='quota_exceeded'?", "if(cols){try{await cols[k].doc(id).set(JSON.parse(JSON.stringify(rest)))}catch(e){toast(e.code==='limit'?e.message:e.code==='quota_exceeded'?")
rep("async function learnBrand(url){", "async function learnBrand(url){\n  {const m=BOLT.me();const lim=m&&!m.owner?({starter:1,agency:10,dfy:3}[m.plan]||0):Infinity;if(S.brands.length>=lim){toast(m.plan==='starter'?'Starter includes 1 brand. Upgrade to Agency (Billing, top right) for up to 10.':'Your plan includes '+lim+' brands. Remove one to add another.',6000);S.onboard=null;refresh();return}}")

# welcome tour (website only)
rep("function viewCreate(app){", """function renderTour(){
  const el=$('#tour');if(!el)return;const me=BOLT.me()||{};if(localGet('tourDone'))return el.innerHTML='';
  const b=brand();const mine=S.posts.filter(p=>p.brandId===b.id);
  const steps=[
    {done:S.brands.length>0,t:'Learn your brand',s:'Bolt read your website and learned your voice and colors.'},
    {done:!!(me.buffer||me.posttitan),t:'Connect Buffer',s:'So Bolt can post to your Facebook, Instagram, LinkedIn and more.',a:'Connect',f:()=>BOLT.openSettings()},
    {done:!!(b.channels&&Object.values(b.channels).some(v=>v&&v!=='none')),t:'Pick your social accounts',s:'Choose which pages this brand posts to.',a:'Choose',f:()=>{S.openChan=true;go('brands')}},
    {done:mine.length>0,t:'Make your first posts',s:'Tap Social posts below. Bolt writes them with images.',a:'Start',f:()=>{S.tool='social';S.results=null;$('#app').dataset.v='';refresh();setTimeout(()=>$('#panel')&&$('#panel').scrollIntoView({behavior:'smooth'}),50)}},
    {done:mine.some(p=>['approved','scheduled','sent'].includes(p.status)),t:'Approve a post',s:'Open the Calendar and tap Approve. It goes out on schedule.',a:'Open calendar',f:()=>go('calendar')}
  ];
  const n=steps.filter(x=>x.done).length;if(n===steps.length){localSet('tourDone','1');return el.innerHTML=''}
  el.innerHTML=`<div class="card" style="display:grid;gap:10px;border:2px solid var(--hot)"><div class="row" style="justify-content:space-between"><h2 style="font-size:22px">Get set up: ${n} of ${steps.length} done</h2><button class="btn sm" id="tourX">Hide</button></div>
  <div class="bar"><i style="width:${n/steps.length*100}%"></i></div>
  <ol style="margin:0;padding:0;list-style:none;display:grid;gap:8px">${steps.map((x,i)=>`<li class="row" style="justify-content:space-between;gap:10px"><span><b>${x.done?'✓':i+1+'.'} ${x.t}</b><br><span class="small muted">${x.s}</span></span>${!x.done&&x.a?`<button class="btn sm ${steps.findIndex(y=>!y.done)===i?'go':''}" data-tour="${i}">${x.a}</button>`:''}</li>`).join('')}</ol></div>`;
  el.querySelectorAll('[data-tour]').forEach(x=>x.onclick=()=>steps[+x.dataset.tour].f());
  $('#tourX').onclick=()=>{localSet('tourDone','1');el.innerHTML=''};
}
function viewCreate(app){""")
rep('<div class="card panel" id="panel"></div><div id="out"></div>', '<div id="tour"></div><div class="card panel" id="panel"></div><div id="out"></div>')
rep("renderPanel();renderResults();renderSavedStrip();renderIdeas();\n}", "renderPanel();renderResults();renderSavedStrip();renderIdeas();renderTour();\n}")


# short videos (website)
rep("function openPost(p,onDesign){", open(os.path.join(T, 'video.js')).read()+"\nfunction openPost(p,onDesign){")
rep("""<button class="btn sm" id="dlBtn">Download image</button></div>""", """<button class="btn sm" id="dlBtn">Download image</button><button class="btn sm go" id="vidBtn">Make a video (Reels/TikTok)</button></div>""")
rep("""  $('#useBtn')&&($('#useBtn').onclick=""", """  $('#vidBtn').onclick=()=>openVideo({...collect(),graphic:g},b);
  $('#useBtn')&&($('#useBtn').onclick=""")


# clear "When to post" controls, Post now, and exact confirmations (website)
rep("""${saved?`<div class="f2"><label>Date<input type="date" id="pd" value="${esc(p.date||'')}"></label><label>Time<input type="time" id="pt" value="${esc(p.time||'10:00')}"></label></div>""", """${saved?`<div class="card" style="padding:12px;display:grid;gap:8px;border:2px solid var(--line)"><b>When to post</b><div class="f2"><label>Date<input type="date" id="pd" min="${ymd(new Date())}" value="${esc(p.date||'')}"></label><label>Time<input type="time" id="pt" value="${esc(p.time||'10:00')}"></label></div><span class="small muted">Your local time. Approve schedules it for this date and time, or tap Post now to publish right away.</span></div>""")
rep("""`<button class="btn go" id="apBtn">${p.status==='approved'?'Save':'Approve'}</button>""", """`<button class="btn go" id="apBtn">${p.status==='approved'?'Save':'Approve & schedule'}</button><button class="btn" id="nowBtn">Post now</button>""")
rep("""  $('#apBtn')&&($('#apBtn').onclick=async()=>{const np={...collect(),status:'approved'};""", """  $('#nowBtn')&&($('#nowBtn').onclick=async e=>{e.target.disabled=true;const d=new Date();const np={...collect(),status:'approved',date:ymd(d),time:String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'),now:true};try{await put('posts',np);toast('Posting now…',60000);if(ptHolds(np)){toast(ptSentText(await ptSend(np,b)),7000)}else{await sendToBuffer(np,b);toast(`Sent to ${np.platform} now. It will appear in a minute or two.`,7000)}close()}catch(x){toast(bufMsg(x),8000);e.target.disabled=false}});
  $('#apBtn')&&($('#apBtn').onclick=async()=>{const c0=collect();if(c0.date&&new Date(`${c0.date}T${c0.time||'10:00'}`).getTime()<Date.now()+2*60000){toast('That time has already passed. Pick a later time, or tap Post now.',7000);return}const np={...c0,status:'approved'};""")
rep("""const input={channelId:ch,schedulingType:'automatic',text,assets:[{image:{url:saved.url,metadata:{altText:(p.graphic&&p.graphic.headline)||b.name}}}],mode:future?'customScheduled':'addToQueue'};
  if(future)input.dueAt=when;""", """const input={channelId:ch,schedulingType:'automatic',text,assets:[{image:{url:saved.url,metadata:{altText:(p.graphic&&p.graphic.headline)||b.name}}}],mode:p.now?'shareNow':future?'customScheduled':'addToQueue'};
  if(future&&!p.now)input.dueAt=when;""")
rep("""if(sent)parts.push(`${sent} post${sent>1?'s':''} scheduled in Buffer`);""", """if(sent===1&&extra&&queue[0]&&queue[0].id===extra.id){const d=new Date(`${extra.date}T${extra.time||'10:00'}`);parts.push(`Scheduled in Buffer for ${d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})} at ${d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})} on ${extra.platform}`)}else if(sent)parts.push(`${sent} post${sent>1?'s':''} scheduled in Buffer`);""")


# business search in Find clients (website)
rep("""<p class="small muted" style="margin:0">Need businesses to contact? Ask Claude in chat, for example “find 10 roofers in Phoenix with weak websites”, then paste their sites here.</p></div>""", """</div>""")
rep("""<div class="card panel"><label>Their websites""", """<div class="card panel" id="bizSearch"></div>
  <div class="card panel"><label>Their websites""")
rep("""  $('#lUrls').oninput=e=>S.lUrls=e.target.value;""", """  renderBizSearch();
  $('#lUrls').oninput=e=>S.lUrls=e.target.value;""")
rep("function viewLeads(app){", """function renderBizSearch(){
  const el=$('#bizSearch');if(!el)return;const r=S.biz||{};const have=new Set(S.leads.map(l=>String(l.url||'').replace(/^https?:\\/\\/(www\\.)?/,'').replace(/\\/.*$/,'')));
  el.innerHTML=`<h2 style="font-size:22px">Find businesses</h2><p class="small muted" style="margin:0">Search Google for local businesses, then check their websites and write pitch emails.</p>
  <form class="f2" id="bizForm" style="align-items:end"><label>What kind of business<input id="bWhat" placeholder="roofers, dentists, salons…" value="${esc(r.what||'')}" required></label><label>Where<input id="bWhere" placeholder="Mesa, AZ" value="${esc(r.where||localGet('bizWhere')||'')}" required></label></form>
  <div class="row"><button class="btn go" id="bGo" ${r.busy?'disabled':''}>${r.busy?'Searching… (about 10 seconds)':'Search'}</button><span class="small muted">${r.msg?esc(r.msg):''}</span></div>
  ${(r.list||[]).length?`<div style="display:grid;gap:6px">${r.list.map((b,i)=>{const h=b.website.replace(/^https?:\\/\\/(www\\.)?/,'').replace(/\\/.*$/,'');const done=have.has(h);return `<label style="display:flex;gap:12px;align-items:flex-start;border:1px solid var(--line);border-radius:12px;padding:10px 12px;font-weight:400;cursor:pointer"><input type="checkbox" data-bi="${i}" ${done?'disabled':''} ${!done&&r.sel&&r.sel.includes(i)?'checked':''} style="width:22px;height:22px;min-height:0;flex:none;margin:2px 0 0;padding:0;accent-color:var(--hot)"><span style="display:grid"><b>${esc(b.name)}</b><a href="${esc(b.website)}" target="_blank" rel="noopener" class="small" style="color:inherit">${esc(h)}</a><span class="small muted">${esc([b.address,b.phone].filter(Boolean).join(' · '))}${done?' · already in your leads':''}</span></span></label>`}).join('')}</div>
  <div class="row"><button class="btn go" id="bCheck">Check selected & write emails</button><span class="small muted">Up to 5 at a time.</span></div><p class="small muted" style="margin:0">Search results come from Google and may be out of date. Double-check before you reach out.</p>`:''}`;
  const run=async()=>{const what=$('#bWhat').value.trim(),where=$('#bWhere').value.trim();if(!what||!where)return toast('Type what kind of business and where.');localSet('bizWhere',where);S.biz={what,where,busy:true};renderBizSearch();
    try{const list=await BOLT.api({action:'search_businesses',what,where});S.biz={what,where,list,sel:[],msg:list.length?`Found ${list.length} businesses with working websites.`:'No businesses found. Try a different wording or a nearby city.'}}catch(e){S.biz={what,where,msg:e.message||'Search failed. Try again.'}}renderBizSearch()};
  $('#bGo').onclick=run;$('#bizForm').onsubmit=e=>{e.preventDefault();run()};
  el.querySelectorAll('[data-bi]').forEach(x=>x.onchange=()=>{const i=+x.dataset.bi;r.sel=r.sel||[];if(x.checked){if(r.sel.length>=5){x.checked=false;return toast('Pick up to 5 at a time.')}r.sel.push(i)}else r.sel=r.sel.filter(y=>y!==i)});
  $('#bCheck')&&($('#bCheck').onclick=()=>{const urls=(r.sel||[]).map(i=>r.list[i].website);if(!urls.length)return toast('Tick the businesses you want to check.');S.lUrls=urls.join('\\n');r.sel=[];findLeads(S.lUrls,($('#lOffer')&&$('#lOffer').value.trim())||'')});
}
function viewLeads(app){""")

# Organic growth is web/owner-only, backed by the metered server API.
rep('<a href="#results" data-v="results">Results</a>', '<a href="#results" data-v="results">Results</a><a href="#growth" data-v="growth" style="display:none">Growth</a>')
rep("function refresh(){", open(os.path.join(T, "growth.js")).read()+"\nfunction refresh(){")
rep("  if(!S.loaded)return;askBolt();", "  if(!S.loaded)return;askBolt();const gn=document.querySelector('nav [data-v=growth]');if(gn)gn.style.display=BOLT.me()?.owner?'flex':'none';")
rep("  if(S.view==='results')return viewResults(app);", "  if(S.view==='results')return viewResults(app);\n  if(S.view==='growth')return viewGrowth(app);")
rep("['create','calendar','brands','leads','results','clients'].includes(h)", "['create','calendar','brands','leads','results','clients','growth'].includes(h)")


# PostTitan (website, owner only for now): see tools/posttitan.js
rep("/* ---------- images ---------- */", open(os.path.join(T, 'posttitan.js')).read() + "\n" + open(os.path.join(T, 'marketing.js')).read() + "\n/* ---------- images ---------- */")
rep("if(S.syncing)return;S.syncing=true;\n  try{\n    await bufferInit();", "if(S.syncing)return;S.syncing=true;\n  try{\n    if(await ptSync(extra))return;\n    await bufferInit();")
rep("S.posts.filter(p=>p.status==='scheduled'&&p.date>=today).length;", "S.posts.filter(p=>p.status==='scheduled'&&!p.ptId&&p.date>=today).length;")
rep("const queue=pool.filter(p=>p.status==='approved'&&p.date>=today)", "const queue=pool.filter(p=>p.status==='approved'&&!ptHolds(p)&&p.date>=today)")
rep("function autoSync(){importPending();if(localGet('bufok')&&S.posts.some(p=>p.status==='approved'&&", "function autoSync(){importPending();ptAutoSync();if(localGet('bufok')&&S.posts.some(p=>p.status==='approved'&&!ptHolds(p)&&")
rep("const collect=()=>({...p,caption:", "const collect=()=>({...p,...ptLive(p),caption:")
rep("async function unsend(p){", "async function unsend(p){if(p.ptId||p.ptTry||ptLive(p).ptTry)return ptRemove(p);")
rep("await put('posts',{...collect(),status:'draft',bufferId:''})", "await put('posts',{...collect(),status:'draft',bufferId:'',...PT_CLEAR})")
rep("await put('posts',{...collect(),status:'approved',bufferId:''});close();syncBuffer(true)", "const viaPT=!!p.ptId,np={...collect(),status:'approved',bufferId:'',...PT_CLEAR};await put('posts',np);if(viaPT){toast('Sending to PostTitan…',60000);toast(ptSentText(await ptSend(np,b)),7000);close();return}close();syncBuffer(true)")
rep("if(p.status==='scheduled')await unsend(p);await del", "if(p.status==='scheduled'||ptLive(p).ptTry)await unsend(p);await del")
rep("p.status==='scheduled'?'Tap again: also removes it from Buffer'", "p.status==='scheduled'?`Tap again: also removes it from ${p.ptId?'PostTitan':'Buffer'}`")
rep("scheduled:p.date<ymd(new Date())?'Posted by Buffer':'Scheduled in Buffer'}[p.status]||esc(p.status)}</b></p>`:''}", "scheduled:p.ptId?esc(ptLabel(p)):p.date<ymd(new Date())?'Posted by Buffer':'Scheduled in Buffer'}[p.status]||esc(p.status)}</b></p>${ptNote(p)}`:''}")
rep("""<button class="btn go" id="resBtn">Update in Buffer</button>""", """<button class="btn go" id="resBtn">Update in '+(p.ptId?'PostTitan':'Buffer')+'</button>""")
rep("""<button class="btn" id="cpBtn">Copy caption</button>""", """${saved?ptButton(p):''}<button class="btn" id="cpBtn">Copy caption</button>""")
rep("  $('#useBtn')&&($('#useBtn').onclick=", "  ptWire(p,b,collect,close);\n  $('#useBtn')&&($('#useBtn').onclick=")
rep("toast('Approved. Sending to Buffer…');", "toast(ptHolds(np)?'Approved. Sending to PostTitan…':'Approved. Sending to Buffer…');")
rep("<button class=\"pc ${esc(p.status)}\"", "<button class=\"pc ${esc(p.status)}\"${PT_BAD.includes(p.ptStatus)?' style=\"outline:2px solid var(--warn)\"':''}")
rep("""<span class="s">Scheduled in Buffer</span>""", """<span class="s">Scheduled${ptOn()?'':' in Buffer'}</span>""")
rep("""const ready=posts.filter(p=>p.status==='approved'&&p.date>=today).length;""", """const okd=posts.filter(p=>p.status==='approved'&&p.date>=today),ready=okd.filter(p=>!ptHolds(p)).length;ptRefresh();""")
rep("""Send ${ready} to Buffer</button>`:''}""", """Send ${ready} to Buffer</button>`:''}${ptSendBtn(b,okd)}""")
rep("Approved posts are sent to Buffer, which publishes them at the scheduled time.", "Approved posts are sent to ${ptOn()&&b.pt&&b.pt.auto?'PostTitan (or Buffer, for accounts PostTitan doesn’t have)':'Buffer'}, which publishes them at the scheduled time.")
rep("  $('#sendBuf')&&($('#sendBuf').onclick=", "  $('#sendPT')&&($('#sendPT').onclick=e=>{e.target.disabled=true;ptOnly(b.id).then(()=>refresh())});\n  $('#sendBuf')&&($('#sendBuf').onclick=")
rep("""  <details ${S.openSite?'open':''}><summary>Your website (blog posts)</summary>""", """  <details ${S.openPT?'open':''}><summary>PostTitan</summary><div id="ptBox" style="display:grid;gap:10px"></div></details>
  <details><summary>Marketing Autopilot</summary><div id="marketingBox" style="display:grid;gap:10px"></div></details>
  <details ${S.openSite?'open':''}><summary>Your website (blog posts)</summary>""")
rep("renderChannels(b);renderSite(b);", "renderChannels(b);renderPT(b);renderMarketing(b);renderSite(b);")
rep("""<div data-wp="${i}"></div></div>`}""", """<div data-wp="${i}"></div><div data-pt="${i}"></div></div>`}""")
rep("arts.forEach((a,i)=>wpBox(out.querySelector(`[data-wp=\"${i}\"]`),b,a,i,arts.length));", "arts.forEach((a,i)=>{wpBox(out.querySelector(`[data-wp=\"${i}\"]`),b,a,i,arts.length);ptArticle(out.querySelector(`[data-pt=\"${i}\"]`),b,a)});")

# 3. start only after sign-in
rep("route();boot();", "route();BOLT.ready(()=>boot());")

# 4. shim before the app script
rep("<script>\n{\nconst PROJECT", shim + "\n<script>\n{\nconst PROJECT")
rep("<title>Bolt by Zeus One</title>", "<title>Bolt by Zeus One</title>\n<link rel=\"icon\" href=\"../bolt-logo.svg\">")

import os
os.makedirs(os.path.join(R, 'docs/app'), exist_ok=True)
open(os.path.join(R, 'docs/app/index.html'), 'w').write(src)
print('ok', len(src))
