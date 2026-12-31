/* ---------- short videos (Reels / TikTok) ---------- */
const VID={w:1080,h:1920,fps:30,secs:12};
function vidMime(audio){const list=audio?['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4;codecs=avc1,mp4a.40.2','video/mp4','video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm']:['video/mp4;codecs=avc1.42E01E','video/mp4;codecs=avc1','video/mp4','video/webm;codecs=vp9','video/webm'];for(const m of list)if(window.MediaRecorder&&MediaRecorder.isTypeSupported(m))return m;return ''}
function wrapLines(ctx,text,maxW){const words=String(text||'').split(/\s+/).filter(Boolean);const lines=[];let cur='';for(const w of words){const t=cur?cur+' '+w:w;if(ctx.measureText(t).width>maxW&&cur){lines.push(cur);cur=w}else cur=t}if(cur)lines.push(cur);return lines}
function fitText(ctx,text,font,maxW,maxH,start,min){let s=start;for(;s>=min;s-=4){ctx.font=font(s);const ls=wrapLines(ctx,text,maxW);if(ls.length*s*1.12<=maxH)return {s,ls}}ctx.font=font(min);return {s:min,ls:wrapLines(ctx,text,maxW)}}
const ease=t=>1-Math.pow(1-Math.max(0,Math.min(1,t)),3);
function coverDraw(ctx,img,w,h,zoom,dx=0){const r=Math.max(w/img.width,h/img.height)*zoom;const iw=img.width*r,ih=img.height*r;ctx.drawImage(img,(w-iw)/2+dx,(h-ih)/2,iw,ih)}

/* ---------- original background music + sound effects, composed live with Web Audio (no samples, no copyright) ---------- */
const TRACKS={
  upbeat:{name:'Upbeat',bpm:118,key:57,prog:[[0,4,7],[-3,0,4],[5,9,12],[7,11,14]],drums:'x...x...x...x...|..x...x...x...x.|x.x.x.x.x.x.x.x.',bass:[0,0,-3,-3,5,5,7,7],lead:[12,14,16,19,16,14,12,7],pad:'sawtooth',padVol:0.045,cut:1800},
  bright:{name:'Bright pop',bpm:126,key:60,prog:[[0,4,7],[7,11,14],[9,12,16],[5,9,12]],drums:'x...x...x...x...|....x.......x...|x.x.x.x.x.x.x.x.',bass:[0,0,7,7,9,9,5,5],lead:[19,16,14,12,14,16,19,24],leadWave:'square',pad:'sawtooth',padVol:0.045,cut:1800},
  chill:{name:'Chill',bpm:84,key:52,prog:[[0,3,7,10],[5,8,12,15],[-2,2,5,9],[3,7,10,14]],drums:'x.......x.......|....x.......x...|..x...x...x...x.',bass:[0,0,5,5,-2,-2,3,3],lead:[15,14,12,10,12,14,15,19],pad:'sawtooth',padVol:0.045,cut:900,verb:0.25},
  elegant:{name:'Elegant piano',bpm:66,key:62,prog:[[0,4,7,11,14],[-3,0,4,7,11],[5,9,12,16,19],[7,11,14,17,21]],drums:'',bass:[0,-3,5,7],arp:true,pad:'sawtooth',padVol:0.018,cut:700,verb:0.55,strings:true,gain:2.1},
  lounge:{name:'Luxury lounge',bpm:88,key:53,prog:[[0,4,7,11,14],[2,5,9,12,16],[7,11,14,17,21],[0,4,9,11,14]],drums:'x.......x.......|....x.......x...|x..x..x.x..x..x.',brush:true,bass:[0,4,7,9,2,5,9,7,7,11,14,12,0,4,7,4],walk:true,rhodes:true,pad:'triangle',padVol:0,cut:1200,verb:0.35,gain:1.6},
  calm:{name:'Calm piano',bpm:72,key:55,prog:[[0,4,7,11],[-3,0,4,7],[5,9,12,16],[7,11,14,17]],drums:'',bass:[0,-3,5,7],lead:[16,14,12,11,12,14,16,19],calm:true,pad:'triangle',padVol:0.09,cut:1800,verb:0.4}
};
async function startMusic(kind,secs,voice,sfx){
  const tr=TRACKS[kind];if(!tr&&!voice&&!sfx)return null;
  const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return null;
  const ac=new AC();try{await ac.resume()}catch{}
  const dest=ac.createMediaStreamDestination();
  const out={track:dest.stream.getAudioTracks()[0],stop:()=>{try{ac.close()}catch{}},ac};
  const t0=ac.currentTime+0.15,end=t0+secs;
  // room echo for the elegant styles: generated impulse response
  const verb=ac.createConvolver();{const len=ac.sampleRate*2.6,ir=ac.createBuffer(2,len,ac.sampleRate);for(let c=0;c<2;c++){const d=ir.getChannelData(c);for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,3.2)}verb.buffer=ir}
  const verbOut=ac.createGain();verbOut.gain.value=1;verb.connect(verbOut);verbOut.connect(dest);
  const noiseBuf=(()=>{const b=ac.createBuffer(1,ac.sampleRate*1.2,ac.sampleRate);const d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1;return b})();
  const hz=n=>440*Math.pow(2,(n-69)/12);
  // voiceover: Gemini returns raw 16-bit PCM or a WAV file
  let voiceDur=0;
  if(voice&&voice.b64){try{const raw=atob(voice.b64);let buf;
      if(/wav/i.test(voice.mime||'')||raw.slice(0,4)==='RIFF'){const u=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)u[i]=raw.charCodeAt(i);buf=await ac.decodeAudioData(u.buffer)}
      else{const n=raw.length>>1;buf=ac.createBuffer(1,n,voice.rate||24000);const ch=buf.getChannelData(0);for(let i=0;i<n;i++){let v=raw.charCodeAt(2*i)|(raw.charCodeAt(2*i+1)<<8);if(v>32767)v-=65536;ch[i]=v/32768}}
      const src=ac.createBufferSource();src.buffer=buf;const room=secs-1.0;const rate=Math.min(1.3,Math.max(1,buf.duration/room));src.playbackRate.value=rate;voiceDur=buf.duration/rate;
      const vg=ac.createGain();vg.gain.value=1.5;src.connect(vg);vg.connect(dest);src.start(t0+0.25)}catch(e){console.warn('voice',e)}}
  // sound effects: chime at the start, soft whoosh at each scene change, sparkle on the end card
  if(sfx){const fx=ac.createGain();fx.gain.value=0.5;fx.connect(dest);const fxv=ac.createGain();fxv.gain.value=0.35;fx.connect(fxv);fxv.connect(verb);
    const bell=(n,at,vol)=>{[1,2.01,3.02,4.2].forEach((m,j)=>{const o=ac.createOscillator(),g=ac.createGain();o.type='sine';o.frequency.value=hz(n)*m;const v=vol/(j*1.6+1);g.gain.setValueAtTime(0.0001,at);g.gain.exponentialRampToValueAtTime(v,at+0.01);g.gain.exponentialRampToValueAtTime(0.0001,at+1.6/(j*0.6+1));o.connect(g);g.connect(fx);o.start(at);o.stop(at+1.8)})};
    const whoosh=at=>{const s=ac.createBufferSource(),f=ac.createBiquadFilter(),g=ac.createGain();s.buffer=noiseBuf;f.type='bandpass';f.Q.value=0.8;f.frequency.setValueAtTime(300,at-0.35);f.frequency.exponentialRampToValueAtTime(3500,at+0.05);g.gain.setValueAtTime(0.0001,at-0.35);g.gain.exponentialRampToValueAtTime(0.35,at-0.02);g.gain.exponentialRampToValueAtTime(0.0001,at+0.3);s.connect(f);f.connect(g);g.connect(fx);s.start(at-0.35);s.stop(at+0.35)};
    bell(84,t0+0.2,0.22);bell(88,t0+0.32,0.14);
    [3,5,7,9].forEach(x=>{if(x<secs)whoosh(t0+x)});
    if(secs>9.2)[96,100,103,108].forEach((n,i)=>bell(n,t0+9.15+i*0.09,0.1))}
  if(!tr)return out;
  const master=ac.createGain();master.connect(dest);
  const send=ac.createGain();send.gain.value=tr.verb||0;master.connect(send);send.connect(verb);
  const comp=ac.createDynamicsCompressor();comp.threshold.value=-18;comp.ratio.value=4;comp.connect(master);
  const lvl=(voice?0.3:0.85)*(tr.gain||1);
  master.gain.setValueAtTime(0.0001,t0);master.gain.exponentialRampToValueAtTime(lvl,t0+(tr.verb>0.4?1.2:0.6));
  if(voiceDur){master.gain.setValueAtTime(lvl,t0+0.25+voiceDur);master.gain.linearRampToValueAtTime(0.85*(tr.gain||1),t0+0.25+voiceDur+0.6)}
  master.gain.setValueAtTime(voiceDur?0.85*(tr.gain||1):lvl,end-1.5);master.gain.exponentialRampToValueAtTime(0.0001,end);
  const beat=60/tr.bpm,step=beat/4,bar=beat*4;
  function tone(n,at,dur,type,vol,cut,att=0.02){const o=ac.createOscillator(),g=ac.createGain(),f=ac.createBiquadFilter();o.type=type;o.frequency.value=hz(n);f.type='lowpass';f.frequency.value=cut||3000;g.gain.setValueAtTime(0.0001,at);g.gain.exponentialRampToValueAtTime(vol,at+att);g.gain.exponentialRampToValueAtTime(0.0001,at+dur);o.connect(f);f.connect(g);g.connect(comp);o.start(at);o.stop(at+dur+0.05)}
  function piano(n,at,vol){tone(n,at,2.2,'triangle',vol,2600,0.005);tone(n+12,at,1.0,'sine',vol*0.35,4000,0.005)}
  function rhodes(n,at,dur,vol){const o=ac.createOscillator(),m=ac.createOscillator(),mg=ac.createGain(),g=ac.createGain();o.type='sine';o.frequency.value=hz(n);m.frequency.value=hz(n)*2;mg.gain.value=hz(n)*0.6;m.connect(mg);mg.connect(o.frequency);g.gain.setValueAtTime(0.0001,at);g.gain.exponentialRampToValueAtTime(vol,at+0.01);g.gain.exponentialRampToValueAtTime(0.0001,at+dur);o.connect(g);g.connect(comp);o.start(at);m.start(at);o.stop(at+dur+0.05);m.stop(at+dur+0.05)}
  function kick(at,v=0.9){const o=ac.createOscillator(),g=ac.createGain();o.frequency.setValueAtTime(140,at);o.frequency.exponentialRampToValueAtTime(42,at+0.18);g.gain.setValueAtTime(v,at);g.gain.exponentialRampToValueAtTime(0.0001,at+0.3);o.connect(g);g.connect(comp);o.start(at);o.stop(at+0.32)}
  function noise(at,dur,vol,hp){const s=ac.createBufferSource(),f=ac.createBiquadFilter(),g=ac.createGain();s.buffer=noiseBuf;f.type='highpass';f.frequency.value=hp;g.gain.setValueAtTime(vol,at);g.gain.exponentialRampToValueAtTime(0.0001,at+dur);s.connect(f);f.connect(g);g.connect(comp);s.start(at);s.stop(at+dur+0.02)}
  function strings(ch,at,dur){ch.slice(0,3).forEach(i=>{[-6,6].forEach(det=>{const o=ac.createOscillator(),g=ac.createGain(),f=ac.createBiquadFilter();o.type='sawtooth';o.frequency.value=hz(tr.key+i);o.detune.value=det;f.type='lowpass';f.frequency.value=900;g.gain.setValueAtTime(0.0001,at);g.gain.linearRampToValueAtTime(0.022,at+dur*0.45);g.gain.linearRampToValueAtTime(0.0001,at+dur);o.connect(f);f.connect(g);g.connect(comp);o.start(at);o.stop(at+dur+0.05)})})}
  const lanes=tr.drums?tr.drums.split('|'):[];
  for(let b=0;t0+b*bar<end;b++){
    const bt=t0+b*bar,ch=tr.prog[b%tr.prog.length];
    if(tr.padVol)ch.slice(0,4).forEach(i=>tone(tr.key+i,bt,bar*0.98,tr.pad,tr.padVol,tr.cut,tr.verb>0.4?0.5:0.02));
    if(tr.strings)strings(ch,bt,bar*1.05);
    if(tr.rhodes){[0,6,10].forEach(q=>{const at=bt+q*step;if(at<end)ch.slice(0,4).forEach(i=>rhodes(tr.key+i,at,q?step*3:beat*1.4,0.05))})}
    for(let q=0;q<16;q++){const at=bt+q*step;if(at>=end)break;
      if(lanes[0]&&lanes[0][q]==='x')kick(at,tr.brush?0.5:0.9);
      if(lanes[1]&&lanes[1][q]==='x')noise(at,tr.brush?0.22:0.18,tr.brush?0.16:0.35,tr.brush?2500:1200);
      if(lanes[2]&&lanes[2][q]==='x')noise(at,tr.brush?0.09:0.05,tr.brush?0.05:0.12,tr.brush?5000:7000);
      if(tr.walk){if(q%4===0)tone(tr.key-12+tr.bass[(b*4+q/4)%tr.bass.length],at,beat*0.9,'triangle',0.3,500)}
      else if(q%4===0&&q%2===0){const bn=tr.bass[(b*8+q/2)%tr.bass.length];tone(tr.key-12+bn,at,tr.arp?bar*0.9:step*1.8,tr.arp?'sine':'triangle',tr.arp?0.18:0.32,600);if(tr.arp)q+=15}
    }
    if(tr.arp){const notes=[...ch,ch[1]+12,ch[2]+12];for(let i=0;i<8;i++){const at=bt+i*beat/2;if(at<end)piano(tr.key+notes[i%notes.length],at,0.11)}}
    if(tr.lead&&!tr.calm&&b%2===1)for(let q=0;q<16;q+=2){const at=bt+q*step;if(at<end)tone(tr.key+tr.lead[(q/2)%tr.lead.length],at,step*1.6,tr.leadWave||'triangle',0.06,2600)}
    if(tr.calm)for(let q=0;q<16;q+=4){const at=bt+q*step;if(at<end)piano(tr.key+tr.lead[(b*4+q/4)%tr.lead.length],at,0.12)}
  }
  return out;
}
async function videoScript(b,p){
  const r=await ask(`${brief(b)}\n\nTurn this social post into a 12-second vertical video script with on-screen text only (no voiceover).\nPOST: ${String(p.caption||'').slice(0,900)}\nHEADLINE: ${(p.graphic&&p.graphic.headline)||''}\n\nReply with JSON: {"hook":"scroll-stopping opener, max 6 words","lines":["3 short punchy lines, max 7 words each, that deliver the message"],"cta":"call to action, max 4 words","site":"short website address to show, or ''"}`);
  return {hook:String(r.hook||p.graphic?.headline||b.name).slice(0,60),lines:(Array.isArray(r.lines)?r.lines:[]).slice(0,3).map(x=>String(x).slice(0,70)),cta:String(r.cta||'Learn more').slice(0,30),site:String(r.site||(b.url||'').replace(/^https?:\/\/(www\.)?/,'').replace(/\/$/,'')).slice(0,40)};
}
async function makeVideo(b,p,onStep,opts={}){
  const wantVoice=opts.voice&&opts.voice!=='none'&&window.BOLT&&BOLT.api;
  const mime=vidMime((opts.music&&opts.music!=='none')||wantVoice||opts.sfx);if(!mime)throw {message:'This browser can’t record video. Use Chrome or Edge on a computer.'};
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
  let voice=null;if(wantVoice){onStep('Recording the voiceover…');try{voice=await BOLT.api({action:'tts',voice:opts.voice,text:[sc.hook,(sc.lines||[])[0],(sc.lines||[])[1],sc.cta].filter(Boolean).join('. ').replace(/([.!?])\./g,'$1')})}catch(e){onStep((e.friendly||e.message||'Voiceover failed')+' Making it with music only…');await new Promise(r=>setTimeout(r,1800))}}
  onStep('Recording the video… keep this tab open (12 seconds)');
  const stream=cv.captureStream(VID.fps);const mus=(opts.music&&opts.music!=='none')||voice||opts.sfx?await startMusic(opts.music,T,voice,opts.sfx):null;if(mus)stream.addTrack(mus.track);
  const rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:6_000_000,audioBitsPerSecond:128000});const parts=[];rec.ondataavailable=e=>{if(e.data&&e.data.size)parts.push(e.data)};
  const done=new Promise(r=>rec.onstop=r);rec.start(500);const t0=performance.now();
  await new Promise(res=>{const tick=()=>{const t=(performance.now()-t0)/1000;frame(Math.min(t,T));if(t<T)requestAnimationFrame(tick);else res()};requestAnimationFrame(tick)});
  rec.stop();await done;stream.getTracks().forEach(x=>x.stop());if(mus)mus.stop();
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
  <p class="muted" style="margin:0">A 12-second vertical video (Reels, TikTok, Shorts) made from this post, with your photos, colors and logo. Pick background music made just for your video, or none if you’d rather add a trending sound in the app when you post.</p>
  <label class="small" style="display:grid;gap:4px;font-weight:800">Music<select id="vMus">${Object.entries(TRACKS).map(([k,t])=>`<option value="${k}" ${k===(p.videoMusic||'upbeat')?'selected':''}>${t.name}</option>`).join('')}<option value="none" ${p.videoMusic==='none'?'selected':''}>No music</option></select></label>
  ${window.BOLT&&BOLT.api?`<label class="small" style="display:grid;gap:4px;font-weight:800">Voiceover<select id="vVoice">${[['none','No voice'],['Puck','Upbeat'],['Aoede','Warm'],['Kore','Confident'],['Charon','Deep'],['Leda','Bright'],['Fenrir','Excited']].map(([k,l])=>`<option value="${k}" ${k===(p.videoVoice||'none')?'selected':''}>${l}</option>`).join('')}</select><span class="muted" style="font-weight:500">An AI voice reads your video’s words. Uses 1 AI request.</span></label>`:''}
  <label class="small" style="display:flex;gap:8px;align-items:center;font-weight:800"><input type="checkbox" id="vSfx" ${p.videoSfx===false?'':'checked'} style="width:20px;height:20px"> Sound effects <span class="muted" style="font-weight:500">(soft chime, whooshes between scenes, sparkle on the logo)</span></label>
  <div id="vStage" style="display:grid;gap:10px"><button class="go" id="vMake">Make the video</button></div><div class="msg" id="vMsg" role="status"></div></div>`;
  document.body.appendChild(box);const msg=box.querySelector('#vMsg'),stage=box.querySelector('#vStage');
  box.querySelector('#vX').onclick=()=>box.remove();
  const make=async()=>{const music=box.querySelector('#vMus').value;p.videoMusic=music;const voice=box.querySelector('#vVoice')?box.querySelector('#vVoice').value:'none';p.videoVoice=voice;const sfx=box.querySelector('#vSfx').checked;p.videoSfx=sfx;stage.innerHTML='';msg.textContent='';const v=await makeVideo(b,p,t=>msg.textContent=t,{music,voice,sfx}).catch(e=>{msg.textContent=e.message||sampleMsg(e);return null});if(!v){stage.innerHTML='<button class="go" id="vMake">Try again</button>';stage.querySelector('#vMake').onclick=make;return}
    const url=URL.createObjectURL(v.blob);msg.textContent=v.ext==='mp4'?'Done!':'Done! (This browser saves .webm; for the best upload, use Chrome or Edge.)';
    stage.innerHTML=`<video src="${url}" controls playsinline style="width:100%;max-height:60vh;border-radius:14px;background:#000"></video>
    <div class="row"><button class="go" id="vDl">Download video</button><button class="btn" id="vAgain">Make another version</button></div>
    <div class="row"><select id="vPl">${vplat.map(x=>`<option ${x===p.platform?'selected':''}>${x}</option>`).join('')}</select><button class="btn" id="vBuf">Send to Buffer</button>${ptOn()?'<button class="btn" id="vPT">Send to PostTitan</button>':''}</div>
    <label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="vNow"> Post it now instead of at the scheduled time</label>
    <p class="small muted" style="margin:0">Send to Buffer schedules it for ${esc(p.date||'the next open slot')} at ${esc(p.time||'10:00')} (from the post’s “When to post”) as a Reel on the account you pick.</p>`;
    stage.querySelector('#vDl').onclick=()=>{const a=document.createElement('a');a.href=url;a.download=`${slug(b.name)}-${p.date||'video'}.${v.ext}`;document.body.appendChild(a);a.click();a.remove()};
    stage.querySelector('#vAgain').onclick=make;
    stage.querySelector('#vPT')&&(stage.querySelector('#vPT').onclick=async e=>{e.target.disabled=true;msg.textContent='Uploading and sending to PostTitan…';try{msg.textContent=await ptSendVideo({...p,now:stage.querySelector('#vNow').checked},b,v,stage.querySelector('#vPl').value);toast(msg.textContent,7000)}catch(x){msg.textContent=ptMsg(x);e.target.disabled=false}});
    stage.querySelector('#vBuf').onclick=async e=>{e.target.disabled=true;msg.textContent='Uploading and sending to Buffer…';const pl=stage.querySelector('#vPl').value;try{const r=await sendVideoToBuffer({...p,now:stage.querySelector('#vNow').checked},b,v,pl);const d=r.when?new Date(r.when):null;msg.textContent=d?`Scheduled in Buffer as a ${pl} Reel for ${d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})} at ${d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}.`:`Sent to ${pl} now.`;toast(msg.textContent,7000);if(p.id)try{await put('posts',{...p,videoUrl:r.url,videoSent:Date.now()})}catch{}}catch(x){msg.textContent=x.friendly||x.message||'Could not send.';e.target.disabled=false}};
  };
  box.querySelector('#vMake').onclick=make;
}
