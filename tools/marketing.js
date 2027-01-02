/* ---------- Owner-only Marketing Autopilot ---------- */
const MKT_PRODUCTS={"zeusone.profitharborai.com":{id:"zeus_one",name:"Zeus One",time:"10:00 AM"},"bolt.profitharborai.com":{id:"bolt",name:"Bolt",time:"12:00 PM"},"providerguard.profitharborai.com":{id:"providerguard",name:"ProviderGuard",time:"1:00 PM"}};
const mktProduct=b=>{try{return MKT_PRODUCTS[new URL(/^https?:/.test(b.url)?b.url:"https://"+b.url).hostname]}catch{return null}};
const mktTomorrow=()=>new Date(Date.now()-7*3600000+86400000).toISOString().slice(0,10);
const mktVideo=s=>["narrated_video","product_demo"].includes(s.content.format);
const MKT_FORMATS={image:"Professional image",educational:"Educational",narrated_video:"Narrated video",feature_highlight:"Feature highlight",product_demo:"Product demonstration"};
const MKT_STATES={draft:"Needs review & creative",approved:"Approved",claimed:"Preparing handoff",transmitting:"Sending to PostTitan",queued:"Accepted by PostTitan",published:"Published",unknown:"Needs receipt reconciliation",blocked:"Held — review",missed:"Posting window closed"};
let mktModal=0;
function renderMarketing(b){
  const el=$('#marketingBox');if(!el)return;
  const p=mktProduct(b);if(!BOLT.me()?.owner||!p){el.closest('details').remove();return}
  el.innerHTML='<p class="small muted" style="margin:0">30-day Facebook campaign · '+esc(p.time)+' Arizona time. Cloud drafts, reviewed creatives and PostTitan scheduling. Separate from existing calendar posts.</p><button class="btn go" id="mktOpen">Open Marketing Autopilot</button>';
  $('#mktOpen').onclick=()=>openMarketing(p);
}
async function mktFileMeta(file,isVideo){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(file), el=document.createElement(isVideo?'video':'img');
    let finished=false;const done=(err,v)=>{if(finished)return;finished=true;clearTimeout(timer);el.removeAttribute('src');URL.revokeObjectURL(url);err?reject(err):resolve(v)};
    const timer=setTimeout(()=>done(new Error('Media metadata did not load.')),10000);
    el.onerror=()=>done(new Error('Could not read that media file.'));
    if(isVideo){el.preload='metadata';el.onloadedmetadata=()=>done(null,{width:el.videoWidth,height:el.videoHeight,seconds:el.duration});}
    else el.onload=()=>done(null,{width:el.naturalWidth,height:el.naturalHeight,seconds:0});
    el.src=url;
  });
}
async function openMarketing(p){
  const id=++mktModal,sh=$('#sheet');
  sh.innerHTML='<div style="grid-column:1/-1;width:100%"><h2>Marketing Autopilot</h2><p role="status">Loading your campaign…</p><button class="btn" id="mktClose">Close</button><div id="mktMount"></div></div>';
  $('#modal').classList.add('open');$('#mktClose').onclick=()=>{$('#modal').classList.remove('open');mktModal++};
  const still=()=>id===mktModal&&$('#modal').classList.contains('open')&&$('#mktMount');
  try {
    const status=await BOLT.api({action:"marketing_status"});if(!still())return;
    const cs=status.campaigns.filter(c=>c.product_id===p.id), ss=status.slots.filter(s=>s.product_id===p.id);
    const mount=$('#mktMount');
    // Only this new campaign state changes. Read-only on open; no provider calls from this screen.
    mount.innerHTML='<div style="display:grid;gap:14px;max-width:820px"><div class="note"><b>'+esc(p.name)+' · Facebook · '+esc(p.time)+' Arizona</b><p style="margin:6px 0 0">'+(status.enabled?'Cloud scheduler gate enabled. Campaigns still require individual approval.':'Server scheduler is paused. You can prepare drafts without publishing.')+'</p></div><div class="card" style="display:grid;gap:10px"><h3 style="margin:0">Prepare a 30-day campaign</h3><label>Start date (Arizona)<input id="mktStart" type="date" min="'+mktTomorrow()+'" value="'+mktTomorrow()+'"></label><label>Optional research JSON<input id="mktImport" type="file" accept=".json,application/json"></label><p class="small muted" style="margin:0">Without a file, Bolt creates the built-in editorial draft pack. Import format: productId and 30 slots. No AI usage or publication is triggered.</p><button class="btn go" id="mktPrepare">Prepare drafts</button><p id="mktMsg" role="status" class="small" style="margin:0"></p></div><div id="mktCampaigns" style="display:grid;gap:12px"></div></div>';
    sh.querySelector('p[role="status"]').textContent='';
    const msg=$('#mktMsg');
    $('#mktPrepare').onclick=async e=>{
      e.target.disabled=true;msg.textContent='Preparing drafts…';
      try{
        const file=$('#mktImport').files[0];let items;
        if(file){if(file.size>512000)throw new Error('Research JSON must be under 500 KB.');const x=JSON.parse(await file.text());if(x.productId!==p.id||!Array.isArray(x.slots))throw new Error('This research file must contain productId and slots for '+p.name+'.');items=x.slots}
        await BOLT.api({action:"marketing_prepare",productId:p.id,startDate:$('#mktStart').value,...(items?{items}:{})});
        toast('30 drafts prepared. Nothing published.',5000);openMarketing(p);
      }catch(err){if(still()){msg.textContent=err.friendly||err.message;e.target.disabled=false}}
    };
    const target=$('#mktCampaigns');
    cs.forEach(c=>{
      const list=ss.filter(s=>s.campaign_id===c.id), card=document.createElement('div');
      card.className='card';card.style.cssText='display:grid;gap:10px';
      const count=k=>list.filter(s=>s.state===k).length;
      card.innerHTML='<div class="row" style="justify-content:space-between"><h3 style="margin:0">'+esc(c.start_date)+'</h3><b class="small">'+(c.active?'ACTIVE':'PAUSED')+'</b></div><p class="small muted" style="margin:0">'+count('approved')+' approved · '+count('queued')+' queued · '+count('published')+' published · '+(count('blocked')+count('unknown')+count('missed'))+' held</p><div class="note">Only approved, final creatives are sent. Existing manual posts or changed destinations block that slot. Pausing stops new handoffs; already accepted posts remain in <a href="https://posttitan.profitharborai.com/queue" target="_blank" rel="noopener">PostTitan’s queue</a>.</div><div data-controls></div><div data-list style="display:grid;gap:8px"></div><p data-msg role="status" class="small" style="margin:0"></p>';
      target.append(card);const controls=card.querySelector('[data-controls]'),note=card.querySelector('[data-msg]');
      if(c.active){
        controls.innerHTML='<button class="btn" data-pause>Pause new handoffs</button>';
        controls.querySelector('button').onclick=async e=>{e.target.disabled=true;try{const r=await BOLT.api({action:'marketing_pause',campaignId:c.id});toast(r.warning,8000);openMarketing(p)}catch(x){note.textContent=x.friendly||x.message;e.target.disabled=false}};
      }else{
        controls.innerHTML='<label>To activate this product, type <b>ENABLE '+esc(p.name)+' FACEBOOK</b><input data-confirm autocomplete="off"></label><button class="btn go" data-enable '+(!status.enabled||!count('approved')?'disabled':'')+'>Enable cloud publishing</button>';
        controls.querySelector('button').onclick=async e=>{e.target.disabled=true;try{await BOLT.api({action:'marketing_activate',campaignId:c.id,confirm:controls.querySelector('input').value});toast('Campaign enabled. PostTitan receives approved future posts only.',6000);openMarketing(p)}catch(x){note.textContent=x.friendly||x.message;e.target.disabled=false}};
      }
      for(const s of list){
        const d=document.createElement('details');d.style.cssText='border:1px solid var(--line);padding:10px;border-radius:14px';
        const video=mktVideo(s),f=s.content;
        d.innerHTML='<summary style="cursor:pointer;font-weight:700">'+esc(s.day)+' · '+esc(MKT_FORMATS[f.format]||f.format)+' · '+esc(f.topic)+'<span class="small muted" style="display:block">'+esc(MKT_STATES[s.state]||s.state)+(s.remote_status?' · '+esc(s.remote_status):'')+'</span></summary><div style="display:grid;gap:8px;margin-top:10px"><b>Caption</b><p style="white-space:pre-line;margin:0">'+esc(f.caption)+'</p><b>Visual direction</b><p style="margin:0">'+esc(f.visual)+'</p>'+(video?'<b>Voiceover draft</b><p style="margin:0">'+esc(f.voiceover)+'</p><b>Scenes & captions</b><p style="white-space:pre-line;margin:0">'+esc([...f.scenes,...f.captions].join('\n'))+'</p>':'')+'<p class="small muted" style="overflow-wrap:anywhere">Sources: '+esc(f.sources.join(' · '))+'</p><p class="small muted" style="margin:0">'+esc(f.approvalNote)+'</p>'+(s.note?'<p class="small">Status reason: '+esc(s.note)+'</p>':'')+'<div data-asset></div><p data-slot-msg class="small" role="status"></p></div>';
        card.querySelector('[data-list]').append(d);
        const a=d.querySelector('[data-asset]'),m=d.querySelector('[data-slot-msg]');
        if(!['draft','approved'].includes(s.state)) {
          if(s.state==='blocked'&&!s.transmitted_at){a.innerHTML='<button class="btn" data-reset>Return held slot to draft</button>';a.querySelector('button').onclick=async e=>{e.target.disabled=true;try{await BOLT.api({action:'marketing_revoke',slotId:s.id,revision:s.content_hash,confirm:true});openMarketing(p)}catch(x){m.textContent=x.friendly||x.message;e.target.disabled=false}};}
          continue;
        }
        a.innerHTML='<label>Final '+(video?'MP4 with reviewed narration (15–30 sec)':'JPEG creative')+'<input data-file type="file" accept="'+(video?'video/mp4':'image/jpeg')+'"></label><div data-preview></div><label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-reviewed style="width:20px;height:20px;flex:none"><span>I reviewed the caption and current-release claims, confirmed the final creative and usage rights, and checked the Facebook destination in Brands → PostTitan.</span></label><button class="btn go" data-approve disabled>'+ (s.state==='approved'?'Replace approval with reviewed file':'Approve this revision & creative')+'</button>';
        const fileInput=a.querySelector('[data-file]'),checked=a.querySelector('[data-reviewed]'),btn=a.querySelector('button'),pv=a.querySelector('[data-preview]');
        if(s.state==='approved'){const revoke=document.createElement('button');revoke.className='btn';revoke.textContent='Revoke approval';a.append(revoke);revoke.onclick=async()=>{revoke.disabled=true;try{await BOLT.api({action:'marketing_revoke',slotId:s.id,revision:s.content_hash,confirm:true});openMarketing(p)}catch(e){m.textContent=e.friendly||e.message;revoke.disabled=false}};}
        let previewURL=null;
        const can=()=>{btn.disabled=!(fileInput.files[0]&&checked.checked)};
        fileInput.onchange=()=>{if(previewURL)URL.revokeObjectURL(previewURL);pv.replaceChildren();checked.checked=false;can();
          const file=fileInput.files[0];if(!file)return;previewURL=URL.createObjectURL(file);const node=document.createElement(video?'video':'img');
          node.src=previewURL;node.style.cssText='max-width:100%;max-height:260px;border-radius:10px';if(video)node.controls=true;node.alt='Creative preview';pv.append(node);
          d.addEventListener('toggle',()=>{if(!d.open){URL.revokeObjectURL(previewURL);previewURL=null;pv.replaceChildren();fileInput.value='';checked.checked=false;can()}},{once:true});
        };
        checked.onchange=can;
        btn.onclick=async()=>{
          if(!fileInput.files[0]||!checked.checked)return;btn.disabled=true;m.textContent='Checking and uploading private creative…';
          try{
            const file=fileInput.files[0],meta=await mktFileMeta(file,video);
            if(file.type!==(video?'video/mp4':'image/jpeg')||file.size>(video?25:4)*1024*1024)throw new Error('Use the required file format and size (JPEG ≤ 4 MB; MP4 ≤ 25 MB).');
            if(video&&(meta.seconds<15||meta.seconds>30.5))throw new Error('Use a 15–30-second MP4.');
            const current=(await BOLT.sb.auth.getUser()).data.user;if(!current)throw new Error('Sign in again.');
            const path=current.id+'/'+crypto.randomUUID()+'.'+(video?'mp4':'jpg');
            const {error}=await BOLT.sb.storage.from('bolt-marketing-assets').upload(path,file,{contentType:file.type,upsert:false});if(error)throw new Error(error.message);
            await BOLT.api({action:'marketing_approve',slotId:s.id,revision:s.content_hash,confirm:true,asset:{path,...meta}});
            if(previewURL)URL.revokeObjectURL(previewURL);toast('Final creative and revision approved. No immediate post sent.',5000);openMarketing(p);
          }catch(x){if(still()){m.textContent=x.friendly||x.message;can()}}
        };
      }
    });
    if(!cs.length)target.textContent="No campaigns prepared yet.";
  }catch(e){if(still())$('#mktMount').textContent=e.friendly||e.message||"Could not load Marketing Autopilot."}
}
