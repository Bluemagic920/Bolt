import { PRICE,LIMIT,clean,publicHttps,externalSite,makeQueries,opportunityRows,visibilityScore,canReserve,markBacklink } from "./growth-core.mjs";
import { createProviders } from "./growth-providers.mjs";
import { verifyBacklink } from "./growth-verify.mjs";

const err=(message,code="growth")=>Object.assign(new Error(message),{code});
const row=a=>a[0]||null;
const monthExpr="UTC calendar month";
const defaultSettings={enabled:false,mode:"manual",monthly_mills:LIMIT.total};
const validBrandId=v=>typeof v==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(v);
const categories=["directory","editorial","competitor","mention"];
const statuses=["reviewed","submitted","contacted","declined","discovered"];
export function createGrowth(db,env,dependencies={}) {
  const providers=dependencies.providers||createProviders(env);
  const verify=dependencies.verify||verifyBacklink;
  async function owner(uid,sql=db) {
    const a=row(await sql`select is_owner from public.bolt_accounts where user_id=${uid}`);
    if(a?.is_owner!==true)throw err("Growth is currently an owner-only pilot.","forbidden");
  }
  async function brandFor(uid,id,sql=db) {
    if(!validBrandId(id))throw err("Choose a saved brand.","bad_request");
    const b=row(await sql`select data from public.bolt_docs where user_id=${uid} and col='brands' and id=${id}`)?.data;
    if(!b)throw err("Brand not found.","not_found");
    const website=publicHttps(b.url);
    if(!website||!clean(b.name,80))throw err("Add a public HTTPS website and name in Brands first.","bad_request");
    const u=new URL(website);u.search="";u.hash="";
    return {name:clean(b.name,80),website:u.href,summary:clean(b.summary,1500)};
  }
  async function settings(uid,sql=db) {
    return row(await sql`select enabled,mode,monthly_mills,updated_at from public.bolt_growth_settings where user_id=${uid}`)||defaultSettings;
  }
  async function enrolled(uid,id) {
    const brand=await brandFor(uid,id);
    const site=row(await db`select * from public.bolt_growth_sites where user_id=${uid} and brand_id=${id}`);
    if(!site||site.website!==brand.website)throw err("Register the current brand website in Growth first.","bad_request");
    return {brand,site};
  }
  async function requireEnabled(uid,scheduled=false) {
    const s=await settings(uid);
    if(!s.enabled || !providers.enabled() || scheduled && s.mode!=="autonomous")throw err("Growth is paused. Enable it in settings after the server is configured.","paused");
    return s;
  }
  // Single transaction per reservation. The settings row lock serializes all brands,
  // all cron/manual callers and all Edge instances for this owner. Charge BEFORE
  // external I/O; unknown outcomes/crashes retain the reservation. No retries.
  async function reserve(uid,bucket,id,scheduled=false) {
    if(!providers.enabled())throw err("Paid growth is paused at server level.","paused");
    if(bucket==="search"&&!providers.searchConfigured||bucket!=="search"&&!providers.aiConfigured)throw err("Provider key not configured.","paused");
    const amount=PRICE[bucket];
    if(!amount)throw err("Unknown budget bucket.");
    return await db.begin(async tx=>{
      await owner(uid,tx);
      const s=row(await tx`select enabled,mode,monthly_mills from public.bolt_growth_settings where user_id=${uid} for update`);
      if(!s?.enabled || scheduled&&s.mode!=="autonomous")throw err("Growth is paused.","paused");
      if(scheduled && !row(await tx`select 1 from public.bolt_growth_sites where user_id=${uid} and brand_id=${id} and scheduled and (${bucket!=="draft"} or auto_drafts)`))throw err("Site scheduling is paused.","paused");
      await tx`insert into public.bolt_growth_meter(user_id,month) values (${uid},date_trunc('month',timezone('UTC',now()))::date) on conflict do nothing`;
      const m=row(await tx`select search_mills,draft_mills,visibility_mills from public.bolt_growth_meter where user_id=${uid} and month=date_trunc('month',timezone('UTC',now()))::date for update`);
      if(!m||!canReserve({search:m.search_mills,draft:m.draft_mills,visibility:m.visibility_mills},bucket,amount,s.monthly_mills))throw err("This month's growth allowance is reached. No provider call was made.","budget");
      await tx`update public.bolt_growth_meter set search_mills=search_mills+${bucket==="search"?amount:0},draft_mills=draft_mills+${bucket==="draft"?amount:0},visibility_mills=visibility_mills+${bucket==="visibility"?amount:0} where user_id=${uid} and month=date_trunc('month',timezone('UTC',now()))::date`;
      return amount;
    });
  }
  async function scan(uid,id,scheduled=false) {
    await owner(uid);await requireEnabled(uid,scheduled);
    const {brand,site}=await enrolled(uid,id);
    if(scheduled&&!site.scheduled)throw err("Site scheduling is paused.","paused");
    if(!providers.searchConfigured)throw err("Brave Search key not configured.","paused");
    const queries=makeQueries(site,brand.name),runId=crypto.randomUUID();
    const acquired=await db.begin(async tx=>{
      const s=row(await tx`select enabled,mode from public.bolt_growth_settings where user_id=${uid} for update`);
      if(!s?.enabled||scheduled&&s.mode!=="autonomous")return false;
      const r=await tx`update public.bolt_growth_sites set run_id=${runId},run_until=now()+interval '10 minutes',last_attempt=now(),next_run=now()+interval '7 days'
        where user_id=${uid} and brand_id=${id} and website=${site.website} and (run_until is null or run_until<now())
          and (last_attempt is null or last_attempt<now()-interval '6 hours')
          and (${!scheduled} or (scheduled and next_run<=now())) returning brand_id`;
      if(!r.length)return false;
      // A crashed run is not complete and must never be presented as a result.
      await tx`update public.bolt_growth_runs set state='unavailable',finished_at=now() where user_id=${uid} and brand_id=${id} and state='running'`;
      await tx`insert into public.bolt_growth_runs(user_id,brand_id,id) values (${uid},${id},${runId})`;
      return true;
    });
    if(!acquired)throw err("A scan is already running or was attempted in the last six hours.","cooldown");
    const checked=[],samples=[],found=[];
    let state="complete";
    try{
      for(const q of queries){
        try{
          await reserve(uid,"search",id,scheduled);
          const results=await providers.search(q);
          checked.push({query:q.q,kind:q.kind,state:"complete",count:results.length});
          if(q.kind==="visibility"){
            if(results.length && providers.aiConfigured){
              try{await reserve(uid,"visibility",id,scheduled);samples.push(await providers.visibility(site,brand.name,q.q,results));}
              catch(e){samples.push({question:q.q,status:"unavailable",provider:"Claude Haiku API + Brave Search",reason:publicError(e),sources:results});state="partial";}
            }else samples.push({question:q.q,status:"unavailable",provider:"Claude Haiku API + Brave Search",reason:"No search evidence or AI key.",sources:results});
          }else found.push(...results);
        }catch(e){checked.push({query:q.q,kind:q.kind,state:"unavailable",reason:publicError(e)});state="partial";if(["paused","budget"].includes(e?.code))break;}
      }
      const ops=opportunityRows(found,site.website);
      if(!checked.some(q=>q.state==="complete"))state="unavailable";
      if(samples.some(s=>s.status!=="measured"))state=state==="complete"?"partial":state;
      const result={started:runId,at:new Date().toISOString(),queries:checked,opportunities:ops.length,samples,visibility:visibilityScore(samples)};
      await db.begin(async tx=>{
        const current=row(await tx`select run_id,website from public.bolt_growth_sites where user_id=${uid} and brand_id=${id} for update`);
        if(current?.run_id!==runId || current.website!==site.website)throw err("Scan lease changed.","conflict");
        for(const o of ops)await tx`insert into public.bolt_growth_opportunities(user_id,brand_id,source_url,kind,title,snippet,query) values (${uid},${id},${o.url},${o.kind},${o.title},${o.snippet},${o.query})
          on conflict (user_id,brand_id,source_url) do update set last_seen=now(),title=excluded.title,snippet=excluded.snippet,query=excluded.query`;
        await tx`update public.bolt_growth_runs set state=${state},result=${tx.json(result)},finished_at=now() where user_id=${uid} and brand_id=${id} and id=${runId}`;
        await tx`update public.bolt_growth_sites set last_scan=now(),last_result=${tx.json(result)},next_run=now()+case when ${state==="complete"} then interval '7 days' else interval '1 day' end,run_id=null,run_until=null where user_id=${uid} and brand_id=${id} and run_id=${runId}`;
      });
      return {state,result};
    }catch(e){
      await db.begin(async tx=>{
        await tx`update public.bolt_growth_runs set state='unavailable',finished_at=now() where user_id=${uid} and brand_id=${id} and id=${runId} and state='running'`;
        await tx`update public.bolt_growth_sites set run_id=null,run_until=null,next_run=now()+interval '1 day' where user_id=${uid} and brand_id=${id} and run_id=${runId}`;
      }).catch(()=>{});
      throw err("Scan could not finish; reserved provider costs remain counted.","unavailable");
    }
  }
  function publicError(e){
    if(["paused","budget","cooldown","bad_request","not_found","forbidden","conflict","limit"].includes(e?.code))return clean(e.message,180);
    // No provider response body, key, SQL text or stack in public errors.
    return "Provider or storage unavailable. Any accepted reservations remain counted.";
  }
  async function checkLink(uid,id,url,scheduled=false) {
    await owner(uid);await requireEnabled(uid,scheduled);
    const {site}=await enrolled(uid,id); if(scheduled&&!site.scheduled)throw err("Site scheduling is paused.","paused");
    const checkId=crypto.randomUUID();
    const l=row(await db`update public.bolt_growth_links set check_id=${checkId},check_until=now()+interval '5 minutes',next_check=now()+interval '7 days'
      where user_id=${uid} and brand_id=${id} and source_url=${url} and (check_until is null or check_until<now()) and (checked_at is null or checked_at<now()-interval '6 hours') and (${!scheduled} or next_check<=now()) returning ever_verified,status`);
    if(!l)throw err("Register the page first, or wait six hours between checks.","cooldown");
    const raw=await verify(url,site.website);
    const result=markBacklink(l.ever_verified,raw,l.status);
    await db`update public.bolt_growth_links set status=${result.status},ever_verified=${result.ever_verified},evidence=${db.json(result.evidence)},checked_at=now(),next_check=now()+case when ${result.status==="unknown"} then interval '1 day' else interval '7 days' end,check_id=null,check_until=null
      where user_id=${uid} and brand_id=${id} and source_url=${url} and check_id=${checkId}`;
    return result;
  }
  async function list(uid,id) {
    const b=await brandFor(uid,id), s=await settings(uid);
    const m=row(await db`select search_mills,draft_mills,visibility_mills from public.bolt_growth_meter where user_id=${uid} and month=date_trunc('month',timezone('UTC',now()))::date`)||{search_mills:0,draft_mills:0,visibility_mills:0};
    const stored=row(await db`select * from public.bolt_growth_sites where user_id=${uid} and brand_id=${id}`);
    const site=stored?.website===b.website?stored:null;
    const opportunities=site?await db`select source_url,kind,title,snippet,query,first_seen,last_seen,status,draft from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} order by last_seen desc limit 80`:[];
    const links=site?await db`select source_url,status,evidence,checked_at,next_check from public.bolt_growth_links where user_id=${uid} and brand_id=${id} order by checked_at desc nulls last,source_url limit 100`:[];
    const drafts=site?await db`select id,kind,source_url,data,created_at from public.bolt_growth_drafts where user_id=${uid} and brand_id=${id} order by created_at desc limit 20`:[];
    const runs=site?await db`select state,started_at,finished_at,result from public.bolt_growth_runs where user_id=${uid} and brand_id=${id} order by started_at desc limit 12`:[];
    return {brand:b,site,siteChanged:!!stored&&!site,settings:s,meter:m,limits:LIMIT,month:monthExpr,providers:{enabled:providers.enabled(),search:providers.searchConfigured,ai:providers.aiConfigured,verification:env("BOLT_GROWTH_VERIFY_ENABLED")==="true"},opportunities,links,drafts,runs};
  }
  async function handle(uid,body) {
    await owner(uid); const id=body.brandId, action=body.action;
    if(action==="growth_list")return list(uid,id);
    if(action==="growth_settings"){
      if(typeof body.enabled!=="boolean"||!["manual","assisted","autonomous"].includes(body.mode))throw err("Choose a valid growth mode.","bad_request");
      if(body.enabled && body.confirm!==true)throw err("Confirm the shared $10 budget before enabling.","bad_request");
      const cap=Number(body.monthlyMills??LIMIT.total);
      if(!Number.isInteger(cap)||cap<0||cap>LIMIT.total)throw err("Monthly budget must be between $0 and $10.","bad_request");
      const m=row(await db`insert into public.bolt_growth_settings(user_id,enabled,mode,monthly_mills) values (${uid},${body.enabled},${body.mode},${cap})
        on conflict (user_id) do update set enabled=excluded.enabled,mode=excluded.mode,monthly_mills=excluded.monthly_mills,updated_at=now() returning enabled,mode,monthly_mills`);
      return m;
    }
    if(action==="growth_site"){
      const b=await brandFor(uid,id), topic=clean(body.topic,100), competitor=clean(body.competitor,70), scheduled=body.scheduled===true, autoDrafts=scheduled&&body.autoDrafts===true;
      try{makeQueries({website:b.website,topic,competitor},b.name);}catch(e){throw err(e.message,"bad_request");}
      const old=row(await db`select website from public.bolt_growth_sites where user_id=${uid} and brand_id=${id}`);
      if(old&&old.website!==b.website)throw err("Brand website changed. Create a new brand to preserve prior evidence.","conflict");
      if(scheduled&&body.confirm!==true)throw err("Confirm weekly cloud checks for this brand.","bad_request");
      const rows=await db`insert into public.bolt_growth_sites(user_id,brand_id,website,topic,competitor,scheduled,auto_drafts) values (${uid},${id},${b.website},${topic},${competitor},${scheduled},${autoDrafts})
        on conflict (user_id,brand_id) do update set topic=excluded.topic,competitor=excluded.competitor,scheduled=excluded.scheduled,auto_drafts=excluded.auto_drafts
        where public.bolt_growth_sites.website=excluded.website and (public.bolt_growth_sites.run_until is null or public.bolt_growth_sites.run_until<now()) returning brand_id`;
      if(!rows.length)throw err("Website changed or a scan is running. Try again later.","conflict");return {ok:true};
    }
    const {brand,site}=await enrolled(uid,id);
    if(action==="growth_scan")return scan(uid,id);
    const source=body.sourceUrl?publicHttps(body.sourceUrl):null;
    if(action==="growth_status"){
      if(!source||!statuses.includes(body.status))throw err("Choose an opportunity and a valid status.","bad_request");
      const rows=await db`update public.bolt_growth_opportunities set status=${body.status} where user_id=${uid} and brand_id=${id} and source_url=${source} returning source_url`;
      if(!rows.length)throw err("Opportunity not found.","not_found");return {ok:true};
    }
    if(action==="growth_track"){
      if(!source||!externalSite(site.website,source)||body.confirm!==true)throw err("Confirm an external HTTPS page whose link you want to monitor.","bad_request");
      const added=await db.begin(async tx=>{
        await tx`select brand_id from public.bolt_growth_sites where user_id=${uid} and brand_id=${id} for update`;
        if(row(await tx`select count(*)::int n from public.bolt_growth_links where user_id=${uid} and brand_id=${id}`).n>=100)throw err("This pilot monitors up to 100 pages per site.","limit");
        return tx`insert into public.bolt_growth_links(user_id,brand_id,source_url) values (${uid},${id},${source}) on conflict do nothing returning source_url`;
      });return {ok:true,added:!!added.length};
    }
    if(action==="growth_untrack"){
      if(!source)throw err("Choose a tracked page.","bad_request");
      await db`delete from public.bolt_growth_links where user_id=${uid} and brand_id=${id} and source_url=${source}`;return {ok:true};
    }
    if(action==="growth_verify"){
      if(env("BOLT_GROWTH_VERIFY_ENABLED")!=="true")throw err("Link verification is disabled at server level until its production network check passes.","paused");
      if(!source)throw err("Choose a tracked page.","bad_request");return checkLink(uid,id,source);
    }
    if(action==="growth_draft"){
      await requireEnabled(uid);
      const kind=body.kind;
      if(!["article","outreach"].includes(kind))throw err("Choose a draft type.","bad_request");
      const opp=kind==="outreach"&&source?row(await db`select * from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} and source_url=${source}`):null;
      if(kind==="outreach"&&!opp)throw err("Choose a discovered opportunity.","not_found");
      return writeDraft(uid,id,kind,brand,site,opp,body.topic);

    }
    throw err("Unknown growth action.","bad_request");
  }
  async function writeDraft(uid,id,kind,brand,site,opp,topic,scheduled=false) {
    if(opp?.draft)return {kind,data:opp.draft,cached:true};
    await reserve(uid,"draft",id,scheduled);
    const data=await providers.draft(kind,brand,site,opp,topic);
    const draftId=crypto.randomUUID();
    await db.begin(async tx=>{
      await tx`insert into public.bolt_growth_drafts(user_id,brand_id,id,kind,source_url,data) values (${uid},${id},${draftId},${kind},${opp?.source_url||null},${tx.json(data)})`;
      if(opp)await tx`update public.bolt_growth_opportunities set draft=${tx.json(data)} where user_id=${uid} and brand_id=${id} and source_url=${opp.source_url}`;
    });return {id:draftId,kind,data};
  }
  async function autoDraft(uid,id) {
    const {brand,site}=await enrolled(uid,id);
    if(!site.scheduled||!site.auto_drafts||!providers.aiConfigured)return "off";
    // At most one pitch and one article in a rolling seven-day window. Drafts
    // never enter a publishing queue or an email send path automatically.
    let made=0;
    for(const kind of ["outreach","article"]){
      const recent=row(await db`select 1 from public.bolt_growth_drafts where user_id=${uid} and brand_id=${id} and kind=${kind} and created_at>now()-interval '7 days' limit 1`);
      if(recent)continue;
      const opp=kind==="outreach"?row(await db`select * from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} and kind in ('directory','editorial','competitor') and status in ('discovered','reviewed') and draft is null order by last_seen desc limit 1`):null;
      if(kind==="outreach"&&!opp)continue;
      try{await writeDraft(uid,id,kind,brand,site,opp,site.topic,true);made++;}catch{return made?"partial":"paused_or_unavailable";}
    }
    return made?"drafted":"idle";
  }
  async function tick(){
    // Runs one due scan (plus optional drafts), OR one due link check per hourly tick.
    if(!providers.enabled())return {state:"paused"};
    const due=row(await db`select s.user_id,s.brand_id from public.bolt_growth_sites s join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
      join public.bolt_docs b on b.user_id=s.user_id and b.col='brands' and b.id=s.brand_id
      where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and s.next_run<=now() and (s.run_until is null or s.run_until<now()) and (s.last_attempt is null or s.last_attempt<now()-interval '6 hours') order by s.next_run limit 1`);
    let scanState="idle",linkState="idle",draftState="idle";
    if(due){
      try{scanState=(await scan(due.user_id,due.brand_id,true)).state;if(scanState==="complete")draftState=await autoDraft(due.user_id,due.brand_id);}
      catch(e){scanState="paused_or_unavailable";await db`update public.bolt_growth_sites set next_run=now()+interval '1 day' where user_id=${due.user_id} and brand_id=${due.brand_id} and next_run<=now()`.catch(()=>{});}
    }
    if(!due && env("BOLT_GROWTH_VERIFY_ENABLED")==="true"){
      const l=row(await db`select l.user_id,l.brand_id,l.source_url from public.bolt_growth_links l join public.bolt_growth_sites s on s.user_id=l.user_id and s.brand_id=l.brand_id join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
        join public.bolt_docs b on b.user_id=s.user_id and b.col='brands' and b.id=s.brand_id
        where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and l.next_check<=now() and (l.check_until is null or l.check_until<now()) order by l.next_check limit 1`);
      if(l)try{linkState=(await checkLink(l.user_id,l.brand_id,l.source_url,true)).status;}catch{linkState="unavailable";await db`update public.bolt_growth_links set next_check=now()+interval '1 day' where user_id=${l.user_id} and brand_id=${l.brand_id} and source_url=${l.source_url} and next_check<=now()`.catch(()=>{});}
    }
    return {state:"checked",scan:scanState,link:linkState,drafts:draftState};
  }
  return {handle,tick,publicError,reserve};
}
