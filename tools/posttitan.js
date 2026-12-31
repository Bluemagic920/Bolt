/* ---------- PostTitan (website, owner only for now) ---------- */
// A brand's b.pt = {brandId, acc:{Facebook:'account id',…}, auto}. A post's ptTry means "PostTitan may have this one":
// it is saved before anything is sent, and Buffer never touches such a post, so nothing can go out twice.
const PT={setup:null,at:0},PT_CLEAR={ptId:'',ptTry:0,ptStatus:'',ptUrl:'',ptProblem:'',ptDraft:false};
const PT_KIND={Facebook:'facebook',Instagram:'instagram',LinkedIn:'linkedin',TikTok:'tiktok'};
const PT_SAYS={draft:'Saved as a draft in PostTitan',queued:'Scheduled in PostTitan',confirming:'PostTitan is publishing it',checking:'PostTitan is checking it',your_turn:'Ready for you to post in PostTitan',published:'Published',failed:'Not published',missed:'Missed its time',uncertain:'PostTitan could not confirm it. Please look',removed:'No longer in PostTitan'};
const PT_BAD=['failed','missed','uncertain','your_turn','removed'],PT_SURE=['bad_request','forbidden','no_plan','session_expired'];
const PT_SITE='https://posttitan.profitharborai.com';
const ptOn=()=>{const m=BOLT.me();return !!(m&&m.owner&&m.posttitan)};
const ptMsg=e=>e&&(e.friendly||e.message)||'PostTitan: something went wrong';
const ptBrandOf=p=>S.brands.find(b=>b.id===p.brandId);
const ptAcc=(b,platform)=>b&&b.pt&&b.pt.acc&&b.pt.acc[platform]||null;
const ptAuto=p=>{const b=ptBrandOf(p);return !!(ptOn()&&b&&b.pt&&b.pt.auto&&ptAcc(b,p.platform))};
const ptHolds=p=>!!p.ptTry||ptAuto(p);
// An open post window holds an older copy, so what PostTitan knows always comes from the saved post.
const ptLive=p=>{const now=S.posts.find(x=>x.id===p.id)||{},o={};for(const k of Object.keys(PT_CLEAR))if(now[k]!==undefined)o[k]=now[k];return o};
const ptKey=p=>'post:'+p.id;
const ptZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'America/Phoenix';
const ptLabel=p=>(PT_SAYS[p.ptStatus]||'Sent to PostTitan')+(p.ptProblem?': '+p.ptProblem:'');
async function ptLoad(force){if(!PT.setup||force)PT.setup=await BOLT.api({action:'pt_setup'});return PT.setup}
const ptFirstLink=t=>{const m=String(t||'').match(/https?:\/\/[^\s<>"')]+/);if(!m)return '';const u=m[0].replace(/[.,!?;:]+$/,'');try{return new URL(u).href&&u}catch{return ''}};
function ptMark(p,r){const a=(r.accounts||[])[0]||{};return {...p,status:'scheduled',ptId:r.id,ptTry:0,ptStatus:a.status||r.state||'',ptUrl:a.url||'',ptProblem:a.problem||'',ptDraft:r.state==='draft',bufferId:''}}

async function ptSend(p,b){
  const acc=ptAcc(b,p.platform);if(!acc)throw {friendly:PT_KIND[p.platform]?`Pick which ${p.platform} account ${b.name} uses in PostTitan (Brands → PostTitan).`:`PostTitan can’t post to ${p.platform} yet.`};
  const {me}=await ptLoad();const cv=document.createElement('canvas');await paint(cv,b,gFix(p.graphic,b),p.platform==='Instagram'?'portrait':'square');
  const text=[p.caption,(p.hashtags||[]).join(' ')].filter(Boolean).join('\n\n');const before=p.ptTry||0;
  await put('posts',{...p,ptTry:Date.now()});
  try{
    const r=await BOLT.api({action:'pt_send',key:ptKey(p),text,link:ptFirstLink(text),accounts:[acc],brandId:b.pt.brandId||'',at:p.now?'':`${p.date}T${p.time||'10:00'}`,tz:ptZone(),now:!!p.now&&me.permission==='publish',draft:me.permission!=='publish',
      imageB64:cv.toDataURL('image/jpeg',.88).split(',')[1],width:cv.width,height:cv.height,alt:(p.graphic&&p.graphic.headline)||b.name});
    const np={...ptMark(p,r),sentAt:Date.now()};delete np.now;await put('posts',np);return np;
  }catch(e){
    const sure=e&&e.code!=='posttitan_unknown'&&(String(e.code||'').startsWith('posttitan')||PT_SURE.includes(e.code));
    if(sure&&!before){const np={...p};delete np.ptTry;await put('posts',np)}
    throw e;
  }
}
const ptSentText=np=>np.ptDraft?'Saved as a draft in PostTitan. Schedule it there.':PT.setup&&!PT.setup.me.publishing_on?'Sent to PostTitan. Publishing is off there, so it will wait.':'Sent to PostTitan.';
async function ptRemove(p0){
  const p={...p0,...ptLive(p0)};
  try{await BOLT.api({action:'pt_remove',id:p.ptId||'',key:ptKey(p)})}
  catch(e){throw {friendly:ptMsg(e)}}
}
/** Sends every approved post that belongs to PostTitan. Never throws, so Buffer carries on without it. Returns true when nothing is left for Buffer. */
async function ptSync(extra,brandId){
  if(!ptOn())return false;const today=ymd(new Date());const pool=extra?[...S.posts.filter(p=>p.id!==extra.id),extra]:S.posts;const ready=pool.filter(p=>p.status==='approved'&&p.date>=today);
  const mine=ready.filter(p=>ptHolds(p)||(brandId&&p.brandId===brandId&&ptAcc(ptBrandOf(p),p.platform))).sort((a,c)=>(a.date+a.time).localeCompare(c.date+c.time));
  let sent=0,last=null,bad='',left=0;
  for(const p of mine){const b=ptBrandOf(p);if(!b)continue;
    if(new Date(`${p.date}T${p.time||'10:00'}`)<Date.now()&&!p.ptTry){left++;continue}
    try{toast(`Sending to PostTitan… ${sent+1}`,60000);last=await ptSend(p,b);sent++}catch(e){bad=bad||ptMsg(e);if(['posttitan_down','posttitan_unknown','posttitan_key','posttitan_missing','posttitan_busy'].includes(e&&e.code))break}}
  const say=[sent===1?ptSentText(last):sent?`${sent} posts sent to PostTitan`:'',left?`${left} passed ${left>1?'their':'its'} time. Pick a later time`:'',bad].filter(Boolean).join(' · ');if(say)toast(say,8000);
  return mine.length>0&&mine.length===ready.length;
}
/** Asks PostTitan what happened to the posts it has. */
async function ptRefresh(force){
  if(!ptOn()||(!force&&Date.now()-PT.at<60000))return;PT.at=Date.now();
  const list=S.posts.filter(p=>p.ptId&&p.ptStatus!=='published'&&p.ptStatus!=='removed'&&Date.parse(p.date)>Date.now()-30*864e5);
  try{for(let i=0;i<list.length;i+=100){const part=list.slice(i,i+100),got=new Map((await BOLT.api({action:'pt_status',ids:part.map(p=>p.ptId)})).map(r=>[r.id,r]));
    for(const old of part){const p=S.posts.find(x=>x.id===old.id);if(!p||p.ptId!==old.ptId)continue;const r=got.get(p.ptId),np=r?ptMark(p,r):{...p,ptStatus:'removed',ptProblem:''};
      if(['ptStatus','ptUrl','ptProblem','ptDraft'].some(k=>(np[k]||'')!==(p[k]||'')))await put('posts',np)}}}
  catch(e){if(force)toast(ptMsg(e),7000)}
}
async function ptOnly(brandId){if(S.syncing)return;S.syncing=true;try{await ptSync(null,brandId)}finally{S.syncing=false}}
function ptAutoSync(){if(!ptOn())return;ptRefresh();if(S.posts.some(p=>p.status==='approved'&&p.date>=ymd(new Date())&&ptHolds(p)))ptOnly()}

/* the button and status on one post */
const ptButton=p=>ptOn()&&p.status!=='scheduled'&&PT_KIND[p.platform]?'<button class="btn" id="ptBtn">Publish to PostTitan</button>':'';
const ptNote=p=>p.ptTry&&p.status!=='scheduled'?'<p class="small warn" style="margin:0">PostTitan did not confirm this post, so it may already have it. Tap Publish to PostTitan to check and finish.</p>':p.ptUrl&&/^https:\/\//.test(p.ptUrl)?`<p class="small" style="margin:0"><a href="${esc(p.ptUrl)}" target="_blank" rel="noopener">See the published post</a></p>`:p.ptId?`<p class="small" style="margin:0"><a href="${PT_SITE}/queue" target="_blank" rel="noopener">Open PostTitan</a></p>`:'';
function ptWire(p,b,collect,close){
  const x=$('#ptBtn');if(!x)return;
  x.onclick=async()=>{const np={...collect(),status:'approved'};if(!ptAcc(b,np.platform)){toast(`Pick which ${np.platform} account ${b.name} uses first.`,6000);S.openPT=true;close();S.cur=b.id;go('brands');return}
    if(!np.date||new Date(`${np.date}T${np.time||'10:00'}`)<Date.now()){toast('That time has already passed. Pick a later time.',7000);return}
    x.disabled=true;toast('Sending to PostTitan…',60000);try{toast(ptSentText(await ptSend(np,b)),7000);close()}catch(e){toast(ptMsg(e),9000);x.disabled=false;if(ptLive(p).ptTry)close()}};
}
const ptSendBtn=(b,ready)=>{const n=ptOn()?ready.filter(p=>!ptHolds(p)&&ptAcc(b,p.platform)).length:0;return n?`<button class="btn sm" id="sendPT">Send ${n} to PostTitan</button>`:''};

/* which PostTitan brand and accounts each Bolt brand uses */
const ptHost=u=>{try{return new URL(/^https?:/.test(u)?u:'https://'+u).hostname.replace(/^www\./,'')}catch{return ''}};
function renderPT(b){
  const box=$('#ptBox');if(!box)return;const m=BOLT.me();if(!m||!m.owner){box.closest('details').remove();return}
  if(!m.posttitan){box.innerHTML='<p class="small muted" style="margin:0">PostTitan schedules and publishes to your Facebook, Instagram, LinkedIn and TikTok accounts. Connect it once, then choose the accounts each brand uses.</p><div><button class="btn" id="ptConnect">Connect PostTitan</button></div>';$('#ptConnect').onclick=()=>BOLT.openSettings();return}
  if(!PT.setup){box.innerHTML='<p class="small muted" style="margin:0">Loading your PostTitan accounts…</p>';ptLoad().then(()=>{if($('#ptBox')===box)renderPT(b)}).catch(e=>{box.innerHTML=`<p class="small warn" style="margin:0">${esc(ptMsg(e))}</p><div><button class="btn" id="ptAgain">Try again</button></div>`;$('#ptAgain').onclick=()=>renderPT(b)});return}
  const {me,accounts,brands}=PT.setup,cur=b.pt||{},host=ptHost(b.url||''),guess=cur.brandId||(brands.find(x=>host&&ptHost(x.website||'')===host)||brands.find(x=>x.name.toLowerCase()===String(b.name).toLowerCase())||{}).id||'';
  box.innerHTML=`<p class="small muted" style="margin:0">Connected to ${esc(me.organization)}.${me.permission==='publish'?'':' This key makes drafts only, so you schedule each post in PostTitan.'}${me.publishing_on?'':' Publishing is off in PostTitan, so posts will wait there.'}</p>
  <label>Brand in PostTitan<select id="ptBrand"><option value="">No brand</option>${brands.map(x=>`<option value="${esc(x.id)}" ${x.id===guess?'selected':''}>${esc(x.name)}</option>`).join('')}${brands.some(x=>x.name.toLowerCase()===String(b.name).toLowerCase())?'':`<option value="__new">Add ${esc(b.name)} to PostTitan</option>`}</select></label>
  ${accounts.length?`<div class="f2">${Object.entries(PT_KIND).map(([n,k])=>{const l=accounts.filter(a=>a.platform===k);return `<label>${n}<select data-pta="${n}"><option value="">${l.length?`Don’t send ${n} posts`:'No account in PostTitan'}</option>${l.map(a=>`<option value="${esc(a.id)}" ${a.id===(cur.acc||{})[n]?'selected':''}>${esc(a.name)}${a.status==='connected'?'':' (sign in again)'}</option>`).join('')}</select></label>`}).join('')}</div>`:`<div class="note">PostTitan has no social accounts yet. Connect them at <a href="${PT_SITE}/accounts" target="_blank" rel="noopener">PostTitan → Social accounts</a>, then tap Refresh.</div>`}
  <label style="display:flex;gap:10px;align-items:flex-start;font-weight:700"><input type="checkbox" id="ptAutoIn" ${cur.auto?'checked':''} style="width:22px;min-height:22px;margin-top:2px;flex:none"><span>Send approved posts to PostTitan automatically<br><span class="small muted" style="font-weight:500">For the accounts chosen above. These posts no longer go to Buffer.${b.mode==='auto'?' This brand approves posts for you, so new posts will be sent without a check.':''}</span></span></label>
  <div class="row"><button class="btn go" id="ptSave">Save PostTitan choices</button><button class="btn" id="ptRef">Refresh</button></div>`;
  $('#ptRef').onclick=async e=>{e.target.disabled=true;try{await ptLoad(true);renderPT(b)}catch(x){toast(ptMsg(x),7000);e.target.disabled=false}};
  $('#ptSave').onclick=async e=>{e.target.disabled=true;S.openPT=true;
    try{let id=$('#ptBrand').value;if(id==='__new'){id=(await BOLT.api({action:'pt_add_brand',name:b.name,website:b.url?(/^https:/.test(b.url)?b.url:'https://'+String(b.url).replace(/^https?:\/\//,'')):''})).id;await ptLoad(true)}
      const acc={};box.querySelectorAll('[data-pta]').forEach(x=>{if(x.value)acc[x.dataset.pta]=x.value});const auto=$('#ptAutoIn').checked;
      if(auto&&!Object.keys(acc).length){toast('Choose at least one account first.');e.target.disabled=false;return}
      await put('brands',{...(S.brands.find(x=>x.id===b.id)||b),pt:{brandId:id,acc,auto}});toast('PostTitan choices saved');if(auto)ptOnly()}
    catch(x){toast(ptMsg(x),7000);e.target.disabled=false}};
}

/* a finished article: one draft with its title, summary, link and cover */
function ptArticle(el,b,a){
  if(!el||!ptOn())return;const link=a.wp&&a.wp.link&&a.wp.status==='publish'?a.wp.link:'';const accs=Object.entries((b.pt&&b.pt.acc)||{});
  el.innerHTML=`<div class="row" style="border-top:2px solid var(--line);padding-top:12px"><button class="btn sm" data-ptart>${a.pt?'Update the draft in PostTitan':'Send to PostTitan'}</button><span class="small muted" role="status">${a.pt?'Sent as a draft. Finish it in PostTitan.':!accs.length?'Choose this brand’s accounts in Brands → PostTitan first.':link?'Makes a draft post with the title, summary, link and cover.':'The article isn’t live yet, so the draft will have no link.'}</span></div>`;
  const btn=el.querySelector('[data-ptart]');btn.disabled=!accs.length;
  btn.onclick=async()=>{btn.disabled=true;try{await wpSave(b,a);const cv=document.createElement('canvas');await paint(cv,b,gFix({headline:a.title,sub:'',cta:'',template:'statement'},b),'square');
    const r=await BOLT.api({action:'pt_send',key:'article:'+a.savedId,text:[a.title,a.metaDescription||''].filter(Boolean).join('\n\n'),link,linkTitle:a.title,accounts:accs.map(x=>x[1]),brandId:b.pt.brandId||'',tz:ptZone(),draft:true,imageB64:cv.toDataURL('image/jpeg',.88).split(',')[1],width:cv.width,height:cv.height,alt:a.title});
    a.pt=r.id;await wpSave(b,a);toast('Draft saved in PostTitan. Check it there, then schedule it.',7000);ptArticle(el,b,a)}catch(e){toast(ptMsg(e),8000);btn.disabled=false}};
}

/* a finished video */
async function ptSendVideo(p,b,v,platform){
  const acc=ptAcc(b,platform);if(!acc)throw {friendly:`Pick which ${platform} account ${b.name} uses in PostTitan (Brands → PostTitan).`};
  if(v.ext!=='mp4')throw {friendly:'PostTitan needs an MP4 video. Make it in Chrome or Edge.'};
  const {me}=await ptLoad(),at=`${p.date||ymd(new Date())}T${p.time||'10:00'}`,past=!(new Date(at)>Date.now());
  if(past&&!p.now)throw {friendly:'That time has already passed. Pick a later time on the post, or tick Post it now.'};
  v.key=v.key||(p.id||rid())+':'+platform;const url=v.url||(v.url=await uploadVideo(v));
  const r=await BOLT.api({action:'pt_send',key:'video:'+v.key,text:[p.caption,(p.hashtags||[]).join(' ')].filter(Boolean).join('\n\n'),link:ptFirstLink(p.caption),accounts:[acc],brandId:b.pt.brandId||'',at:p.now?'':at,tz:ptZone(),now:!!p.now&&me.permission==='publish',draft:me.permission!=='publish',videoUrl:url,width:v.width||1080,height:v.height||1920,seconds:v.seconds||12});
  return r.started?'PostTitan already published a video for this post, so it was not sent again.':ptSentText({ptDraft:r.state==='draft'});
}
