/* ---------- short videos (Reels / TikTok) ---------- */
const VID={w:1080,h:1920,fps:30,secs:12};
function vidMime(){for(const m of ['video/mp4;codecs=avc1.42E01E','video/mp4;codecs=avc1','video/mp4','video/webm;codecs=vp9','video/webm'])if(window.MediaRecorder&&MediaRecorder.isTypeSupported(m))return m;return ''}
function wrapLines(ctx,text,maxW){const words=String(text||'').split(/\s+/).filter(Boolean);const lines=[];let cur='';for(const w of words){const t=cur?cur+' '+w:w;if(ctx.measureText(t).width>maxW&&cur){lines.push(cur);cur=w}else cur=t}if(cur)lines.push(cur);return lines}
function fitText(ctx,text,font,maxW,maxH,start,min){let s=start;for(;s>=min;s-=4){ctx.font=font(s);const ls=wrapLines(ctx,text,maxW);if(ls.length*s*1.12<=maxH)return {s,ls}}ctx.font=font(min);return {s:min,ls:wrapLines(ctx,text,maxW)}}
const ease=t=>1-Math.pow(1-Math.max(0,Math.min(1,t)),3);
function coverDraw(ctx,img,w,h,zoom,dx=0){const r=Math.max(w/img.width,h/img.height)*zoom;const iw=img.width*r,ih=img.height*r;ctx.drawImage(img,(w-iw)/2+dx,(h-ih)/2,iw,ih)}
async function videoScript(b,p){
  const r=await ask(`${brief(b)}\n\nTurn this social post into a 12-second vertical video script with on-screen text only (no voiceover).\nPOST: ${String(p.caption||'').slice(0,900)}\nHEADLINE: ${(p.graphic&&p.graphic.headline)||''}\n\nReply with JSON: {"hook":"scroll-stopping opener, max 6 words","lines":["3 short punchy lines, max 7 words each, that deliver the message"],"cta":"call to action, max 4 words","site":"short website address to show, or ''"}`);
  return {hook:String(r.hook||p.graphic?.headline||b.name).slice(0,60),lines:(Array.isArray(r.lines)?r.lines:[]).slice(0,3).map(x=>String(x).slice(0,70)),cta:String(r.cta||'Learn more').slice(0,30),site:String(r.site||(b.url||'').replace(/^https?:\/\/(www\.)?/,'').replace(/\/$/,'')).slice(0,40)};
}
async function makeVideo(b,p,onStep){
  const mime=vidMime();if(!mime)throw {message:'This browser can’t record video. Use Chrome or Edge on a computer.'};
  onStep('Writing the video script…');const sc=await videoScript(b,p);
  onStep('Getting your photos and fonts ready…');
  const C=pal(b);const hf=fontOk(b.fonts?.heading)?b.fonts.heading:'Space Grotesk',bf=fontOk(b.fonts?.body)?b.fonts.body:'Inter';await fontsReady(hf,bf);
  const g=p.graphic||{};let ids=[g.imageId,...imagesOf(b.id).filter(i=>i.kind!=='post').map(i=>i.id)].filter(Boolean);ids=[...new Set(ids)].slice(0,4);
  const photos=(await Promise.all(ids.map(getImg))).filter(Boolean);const logo=b.logo?await loadImg(b.logo).catch(()=>null):null;
  const cv=document.createElement('canvas');cv.width=VID.w;cv.height=VID.h;const ctx=cv.getContext('2d');const W=VID.w,H=VID.h,T=VID.secs;
  const HF=s=>`800 ${s}px "${hf}", "Space Grotesk", sans-serif`,BF=s=>`600 ${s}px "${bf}", Inter, sans-serif`;
  const seg=[{a:0,z:3},{a:3,z:5},{a:5,z:7},{a:7,z:9},{a:9,z:12}];
  function bg(t,i){const ph=photos.length?photos[i%photos.length]:null;
    if(ph){ctx.save();coverDraw(ctx,ph,W,H,1.04+0.1*(t/T),Math.sin(t*0.4)*30);ctx.restore();const gr=ctx.createLinearGradient(0,H*.25,0,H);gr.addColorStop(0,'rgba(0,0,0,0.25)');gr.addColorStop(1,'rgba(0,0,0,0.88)');ctx.fillStyle='rgba(0,0,0,0.28)';ctx.fillRect(0,0,W,H);ctx.fillStyle=gr;ctx.fillRect(0,0,W,H)}
    else{const gr=ctx.createLinearGradient(0,0,W,H);gr.addColorStop(0,C.primary);gr.addColorStop(1,C.secondary);ctx.fillStyle=gr;ctx.fillRect(0,0,W,H)}}
  function bigText(txt,t0,t,y,size,color){const k=ease((t-t0)/0.5);ctx.save();ctx.globalAlpha=k;ctx.translate(0,(1-k)*60);const f=fitText(ctx,txt,HF,W-160,H*.42,size,56);ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='top';ctx.shadowColor='rgba(0,0,0,.45)';ctx.shadowBlur=24;f.ls.forEach((l,i)=>ctx.fillText(l,W/2,y+i*f.s*1.12));ctx.restore();return f.ls.length*f.s*1.12}
  function bar(t){ctx.fillStyle=C.accent;ctx.fillRect(0,H-14,W*(t/T),14)}
  function frame(t){
    ctx.clearRect(0,0,W,H);
    if(t<seg[4].a){const si=t<3?0:t<5?1:t<7?2:3;bg(t,si);
      if(si===0){const k=ease(t/0.6);ctx.save();ctx.globalAlpha=k;ctx.fillStyle=C.accent;ctx.fillRect(W/2-90*k,H*.58-50,180*k,14);ctx.restore();bigText(sc.hook,0.2,t,H*.58,124,'#fff')}
      else{const line=sc.lines[si-1]||'';const n=`${si}`;ctx.save();ctx.globalAlpha=ease((t-seg[si].a)/0.4);ctx.fillStyle=C.accent;ctx.beginPath();ctx.arc(W/2,H*.56-120,64,0,Math.PI*2);ctx.fill();ctx.fillStyle=pickInk(C.accent);ctx.font=HF(76);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(n,W/2,H*.56-116);ctx.restore();bigText(line,seg[si].a+0.15,t,H*.56,104,'#fff')}
      if(logo){ctx.save();ctx.globalAlpha=.95;const lh=90,lw=logo.width*(lh/logo.height);ctx.fillStyle='rgba(255,255,255,.92)';const pw=Math.min(lw+40,W*.5);ctx.beginPath();ctx.roundRect(W-pw-60,80,pw,lh+30,22);ctx.fill();ctx.drawImage(logo,W-pw-60+(pw-Math.min(lw,pw-40))/2,95,Math.min(lw,pw-40),lh*(Math.min(lw,pw-40)/lw));ctx.restore()}
    }else{const t0=seg[4].a,k=ease((t-t0)/0.6);ctx.fillStyle=C.primary;ctx.fillRect(0,0,W,H);ctx.save();ctx.globalAlpha=.12;ctx.fillStyle=C.accent;ctx.beginPath();ctx.arc(W/2,H*.38,420+40*Math.sin(t*2),0,Math.PI*2);ctx.fill();ctx.restore();
      let y=H*.26;if(logo){const lh=260*k+1,lw=logo.width*(lh/logo.height),mw=Math.min(lw,W*.7),mh=lh*(mw/lw);ctx.save();ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(W/2-mw/2-40,y-30,mw+80,mh+60,36);ctx.fill();ctx.drawImage(logo,W/2-mw/2,y,mw,mh);ctx.restore();y+=mh+110}else y=H*.32;
      ctx.save();ctx.globalAlpha=k;ctx.fillStyle=pickInk(C.primary);ctx.textAlign='center';ctx.textBaseline='top';const f=fitText(ctx,b.name,HF,W-160,260,96,52);f.ls.forEach((l,i)=>ctx.fillText(l,W/2,y+i*f.s*1.1));y+=f.ls.length*f.s*1.1+70;
      const k2=ease((t-t0-0.5)/0.5);ctx.globalAlpha=k2;ctx.font=HF(64);const cw=ctx.measureText(sc.cta).width+120;ctx.fillStyle=C.accent;ctx.beginPath();ctx.roundRect(W/2-cw/2,y,cw,130,65);ctx.fill();ctx.fillStyle=pickInk(C.accent);ctx.textBaseline='middle';ctx.fillText(sc.cta,W/2,y+67);y+=200;
      if(sc.site){ctx.font=BF(48);ctx.fillStyle=pickInk(C.primary);ctx.globalAlpha=k2*.85;ctx.fillText(sc.site,W/2,y)}ctx.restore()}
    bar(t);
  }
  frame(0);
  onStep('Recording the video… keep this tab open (12 seconds)');
  const stream=cv.captureStream(VID.fps);const rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:6_000_000});const parts=[];rec.ondataavailable=e=>{if(e.data&&e.data.size)parts.push(e.data)};
  const done=new Promise(r=>rec.onstop=r);rec.start(500);const t0=performance.now();
  await new Promise(res=>{const tick=()=>{const t=(performance.now()-t0)/1000;frame(Math.min(t,T));if(t<T)requestAnimationFrame(tick);else res()};requestAnimationFrame(tick)});
  rec.stop();await done;stream.getTracks().forEach(x=>x.stop());
  const type=mime.split(';')[0];return {blob:new Blob(parts,{type}),type,ext:type==='video/mp4'?'mp4':'webm',script:sc};
}
function pickInk(hex){try{return lum(hex)>.45?'#0b1b3a':'#ffffff'}catch{return '#ffffff'}}
async function uploadVideo(v){
  const uid=(BOLT.sb&&(await BOLT.sb.auth.getUser()).data.user||{}).id;if(!uid)throw {message:'Please sign in again.'};
  const path=`${uid}/${Date.now().toString(36)}${Math.random().toString(36).slice(2,8)}.${v.ext}`;
  const {error}=await BOLT.sb.storage.from('bolt-media').upload(path,v.blob,{contentType:v.type,upsert:false});if(error)throw {message:'Upload failed: '+error.message};
  return BOLT.sb.storage.from('bolt-media').getPublicUrl(path).data.publicUrl;
}
async function sendVideoToBuffer(p,b,v,platform){
  await bufferInit();const ch=chanFor(b,platform);if(!ch)throw {friendly:`Pick which ${platform} account ${b.name} posts to (Brands → Social accounts).`};
  const svc=(BUF.channels.find(c=>c.id===ch)||{}).service||'';const url=await uploadVideo(v);
  const text=[p.caption,(p.hashtags||[]).join(' ')].filter(Boolean).join('\n\n');
  const when=`${p.date||ymd(new Date())}T${p.time||'10:00'}:00${BUF.offset}`;const future=new Date(when).getTime()>Date.now()+3*60000;
  const input={channelId:ch,schedulingType:'automatic',text,assets:[{video:{url}}],mode:p.now?'shareNow':future?'customScheduled':'addToQueue'};if(future&&!p.now)input.dueAt=when;
  if(svc.includes('facebook'))input.metadata={facebook:{type:'reel'}};
  if(svc.includes('instagram'))input.metadata={instagram:{type:'reel',shouldShareToFeed:true}};
  if(svc.includes('tiktok'))input.metadata={tiktok:{title:(v.script&&v.script.hook)||b.name}};
  if(svc.includes('youtube'))input.metadata={youtube:{type:'short',title:(v.script&&v.script.hook)||b.name}};
  await K.mcp.callTool('Buffer','create_post',input,{cache:false});return {url,when:future&&!p.now?when:null};
}
function openVideo(p,b){
  const box=document.createElement('div');box.className='gate';box.style.zIndex=60;
  const vplat=PLATFORMS.filter(x=>['Instagram','Facebook','TikTok'].includes(x));
  box.innerHTML=`<div class="box" style="width:min(520px,100%)"><div class="row" style="justify-content:space-between"><h2>Short video</h2><button class="btn sm" id="vX">Close</button></div>
  <p class="muted" style="margin:0">A 12-second vertical video (Reels, TikTok, Shorts) made from this post, with your photos, colors and logo. No sound is added: pick a trending sound in the app when you post, or post it as is.</p>
  <div id="vStage" style="display:grid;gap:10px"><button class="go" id="vMake">Make the video</button></div><div class="msg" id="vMsg" role="status"></div></div>`;
  document.body.appendChild(box);const msg=box.querySelector('#vMsg'),stage=box.querySelector('#vStage');
  box.querySelector('#vX').onclick=()=>box.remove();
  const make=async()=>{stage.innerHTML='';msg.textContent='';const v=await makeVideo(b,p,t=>msg.textContent=t).catch(e=>{msg.textContent=e.message||sampleMsg(e);return null});if(!v){stage.innerHTML='<button class="go" id="vMake">Try again</button>';stage.querySelector('#vMake').onclick=make;return}
    const url=URL.createObjectURL(v.blob);msg.textContent=v.ext==='mp4'?'Done!':'Done! (This browser saves .webm; for the best upload, use Chrome or Edge.)';
    stage.innerHTML=`<video src="${url}" controls playsinline style="width:100%;max-height:60vh;border-radius:14px;background:#000"></video>
    <div class="row"><button class="go" id="vDl">Download video</button><button class="btn" id="vAgain">Make another version</button></div>
    <div class="row"><select id="vPl">${vplat.map(x=>`<option ${x===p.platform?'selected':''}>${x}</option>`).join('')}</select><button class="btn" id="vBuf">Send to Buffer</button></div>
    <label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="vNow"> Post it now instead of at the scheduled time</label>
    <p class="small muted" style="margin:0">Send to Buffer schedules it for ${esc(p.date||'the next open slot')} at ${esc(p.time||'10:00')} (from the post’s “When to post”) as a Reel on the account you pick.</p>`;
    stage.querySelector('#vDl').onclick=()=>{const a=document.createElement('a');a.href=url;a.download=`${slug(b.name)}-${p.date||'video'}.${v.ext}`;document.body.appendChild(a);a.click();a.remove()};
    stage.querySelector('#vAgain').onclick=make;
    stage.querySelector('#vBuf').onclick=async e=>{e.target.disabled=true;msg.textContent='Uploading and sending to Buffer…';const pl=stage.querySelector('#vPl').value;try{const r=await sendVideoToBuffer({...p,now:stage.querySelector('#vNow').checked},b,v,pl);const d=r.when?new Date(r.when):null;msg.textContent=d?`Scheduled in Buffer as a ${pl} Reel for ${d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})} at ${d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}.`:`Sent to ${pl} now.`;toast(msg.textContent,7000);if(p.id)try{await put('posts',{...p,videoUrl:r.url,videoSent:Date.now()})}catch{}}catch(x){msg.textContent=x.friendly||x.message||'Could not send.';e.target.disabled=false}};
  };
  box.querySelector('#vMake').onclick=make;
}
