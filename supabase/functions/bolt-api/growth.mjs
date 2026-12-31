import { auditGeo, GEO_SITE } from "./growth-geo.mjs";
import { createNamecheapMailbox } from "./growth-namecheap.mjs";
import {
  PRICE, LIMIT, clean, hostOf, publicHttps, externalSite, makeQueries, opportunityRows,
  visibilityScore, canReserve, markBacklink, validateProductProfile, classifyOpportunity,
  categorizeBusinessEmail, parseRelAttributes, isFreeWebmailHost, isBusinessMailboxRecipient, approvalNextSubmissionStatus
} from "./growth-core.mjs";
import { createProviders } from "./growth-providers.mjs";
import { verifyBacklink } from "./growth-verify.mjs";
import {
  INITIAL_ZEUS_ONE_SUBMISSIONS, resolveDirectoryAdapter,
  detectSubmissionBlockers, submitWithAdapter, isPermittedSubmissionEndpoint,
  buildSubmissionPayload, buildManualInstructions, fetchMailboxMessages, checkStepthroughPublication
} from "./growth-adapters.mjs";

const err=(message,code="growth")=>Object.assign(new Error(message),{code});
const row=a=>a[0]||null;
const monthExpr="UTC calendar month";
const defaultSettings={enabled:false,mode:"manual",monthly_mills:LIMIT.total};
const validBrandId=v=>typeof v==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(v);
const categories=["directory","marketplace","launch_platform","industry_directory","comparison","editorial","partnership","competitor","mention"];
const statuses=["reviewed","prepared","submitted","acknowledged","editorial_review","published","contacted","declined","rejected","discovered"];
const approvalDecisions=["approved","rejected","resolved"];
const isZeusOnePilot=(id,website)=>id==="zeusone" || hostOf(website)==="zeusone.profitharborai.com";
export function createGrowth(db,env,dependencies={}) {
  const providers=dependencies.providers||createProviders(env);
  const verify=dependencies.verify||verifyBacklink;
  const geoAudit=dependencies.geoAudit||auditGeo;
  const fetcher=dependencies.fetcher||null;
  const resolve=dependencies.resolve;
  const https=dependencies.https;
  const registry=dependencies.registry;
  const namecheap=createNamecheapMailbox(db,env,{fetcher:fetcher||fetch});
  async function logActivity(uid,id,actor,eventType,summary,details={}) {
    try{
      await db`insert into public.bolt_growth_activity_logs(user_id,brand_id,actor,event_type,summary,details)
        values (${uid},${id},${actor},${clean(eventType,80)},${clean(summary,300)},${db.json(details||{})})`;
    }catch{ /* non-fatal if migration 005 is not yet applied */ }
  }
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
    if(scheduled&&!isZeusOnePilot(id,site.website))throw err("Autonomous scheduling and acquisition are currently restricted to the Zeus One pilot.","paused");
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
      const product=row(await db`select * from public.bolt_growth_products where user_id=${uid} and brand_id=${id}`.catch(()=>[]));
      const existingSubs=await db`select directory_key,source_url from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id}`.catch(()=>[]);
      const existingKeys=new Set(existingSubs.flatMap(x=>[x.directory_key,x.source_url]).filter(Boolean));
      await db.begin(async tx=>{
        const current=row(await tx`select run_id,website from public.bolt_growth_sites where user_id=${uid} and brand_id=${id} for update`);
        if(current?.run_id!==runId || current.website!==site.website)throw err("Scan lease changed.","conflict");
        for(const o of ops){
          const q=classifyOpportunity(o,product||{name:brand.name,keywords:[]},existingKeys);
          try{
            await tx`insert into public.bolt_growth_opportunities(user_id,brand_id,source_url,kind,title,snippet,query,opportunity_type,eligibility,intake_route,fee_status,fee_evidence,relevance_score,qualification_reason,directory_key,is_duplicate)
              values (${uid},${id},${o.url},${o.kind},${o.title},${o.snippet},${o.query},${q.opportunityType},${q.eligibility},${q.intakeRoute},${q.feeStatus},${q.feeEvidence},${q.relevanceScore},${q.qualificationReason},${q.directoryKey},${q.isDuplicate})
              on conflict (user_id,brand_id,source_url) do update set last_seen=now(),title=excluded.title,snippet=excluded.snippet,query=excluded.query,
              opportunity_type=excluded.opportunity_type,eligibility=excluded.eligibility,intake_route=excluded.intake_route,fee_status=excluded.fee_status,
              fee_evidence=excluded.fee_evidence,relevance_score=excluded.relevance_score,qualification_reason=excluded.qualification_reason,directory_key=excluded.directory_key,is_duplicate=excluded.is_duplicate`;
          }catch{
            await tx`insert into public.bolt_growth_opportunities(user_id,brand_id,source_url,kind,title,snippet,query) values (${uid},${id},${o.url},${o.kind},${o.title},${o.snippet},${o.query})
              on conflict (user_id,brand_id,source_url) do update set last_seen=now(),title=excluded.title,snippet=excluded.snippet,query=excluded.query`;
          }
        }
        await tx`update public.bolt_growth_runs set state=${state},result=${tx.json(result)},finished_at=now() where user_id=${uid} and brand_id=${id} and id=${runId}`;
        await tx`update public.bolt_growth_sites set last_scan=now(),last_result=coalesce(last_result,'{}'::jsonb)||${tx.json(result)}::jsonb,next_run=now()+case when ${state==="complete"} then interval '7 days' else interval '1 day' end,run_id=null,run_until=null where user_id=${uid} and brand_id=${id} and run_id=${runId}`;
      });
      const sNow=await settings(uid);
      if(sNow.enabled && sNow.mode==="autonomous" && product?.approved){
        for(const o of ops){
          const q=classifyOpportunity(o,product,existingKeys);
          if(q.eligibility==="eligible" && !q.isDuplicate && q.feeStatus==="free" && q.directoryKey){
            const adapter=resolveDirectoryAdapter(o.url,o);
            if(adapter.directoryKey){
              const idem=`${uid}:${id}:${adapter.directoryKey}`;
              await db`insert into public.bolt_growth_submissions(
                user_id,brand_id,directory_key,directory_name,source_url,intake_route,adapter_key,idempotency_key,status,payload
              ) values (
                ${uid},${id},${adapter.directoryKey},${adapter.name},${o.url},${adapter.intakeRoute},${adapter.adapterKey},${idem},'queued',${db.json({autoQueued:true})}
              ) on conflict (user_id,brand_id,directory_key) do nothing`.catch(()=>{});
              existingKeys.add(adapter.directoryKey);
            }
          }
        }
      }
      await logActivity(uid,id,scheduled?"scheduler":"owner","discovery_scan",`Discovery scan finished (${state}): ${ops.length} opportunities`,{runId,state,opportunities:ops.length});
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
    const pubDomain=hostOf(url);
    const destUrl=result.evidence?.target||"";
    const relAttrs=result.evidence?.relAttributes||(result.evidence?.rel?parseRelAttributes(result.evidence.rel):"");
    const httpStatus=Number.isInteger(result.evidence?.httpStatus)?result.evidence.httpStatus:null;
    await db`update public.bolt_growth_links set status=${result.status},ever_verified=${result.ever_verified},evidence=${db.json(result.evidence)},
      publishing_domain=${pubDomain},destination_url=${destUrl},rel_attributes=${relAttrs},http_status=${httpStatus},
      first_verified_at=coalesce(first_verified_at,case when ${result.status==="verified"} then now() else null end),
      checked_at=now(),next_check=now()+case when ${result.status==="unknown"} then interval '1 day' else interval '7 days' end,check_id=null,check_until=null
      where user_id=${uid} and brand_id=${id} and source_url=${url} and check_id=${checkId}`;
    await logActivity(uid,id,scheduled?"scheduler":"owner","backlink_checked",`Backlink check for ${pubDomain}: ${result.status}`,{source_url:url,status:result.status,httpStatus,relAttrs});
    return result;
  }
  async function list(uid,id) {
    const b=await brandFor(uid,id), s=await settings(uid);
    const m=row(await db`select search_mills,draft_mills,visibility_mills from public.bolt_growth_meter where user_id=${uid} and month=date_trunc('month',timezone('UTC',now()))::date`)||{search_mills:0,draft_mills:0,visibility_mills:0};
    const stored=row(await db`select * from public.bolt_growth_sites where user_id=${uid} and brand_id=${id}`);
    const site=stored?.website===b.website?stored:null;
    const opportunities=site?await db`select source_url,kind,title,snippet,query,first_seen,last_seen,status,draft,opportunity_type,eligibility,intake_route,fee_status,fee_evidence,relevance_score,qualification_reason,directory_key,is_duplicate from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} order by last_seen desc limit 80`
      .catch(async ()=>await db`select source_url,kind,title,snippet,query,first_seen,last_seen,status,draft from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} order by last_seen desc limit 80`):[];
    const links=site?await db`select source_url,status,evidence,checked_at,next_check,publishing_domain,destination_url,publication_date,first_verified_at,rel_attributes,http_status,submission_id from public.bolt_growth_links where user_id=${uid} and brand_id=${id} order by checked_at desc nulls last,source_url limit 100`
      .catch(async ()=>await db`select source_url,status,evidence,checked_at,next_check from public.bolt_growth_links where user_id=${uid} and brand_id=${id} order by checked_at desc nulls last,source_url limit 100`):[];
    const drafts=site?await db`select id,kind,source_url,data,created_at from public.bolt_growth_drafts where user_id=${uid} and brand_id=${id} order by created_at desc limit 20`:[];
    const runs=site?await db`select state,started_at,finished_at,result from public.bolt_growth_runs where user_id=${uid} and brand_id=${id} order by started_at desc limit 12`:[];
    const product=row(await db`select * from public.bolt_growth_products where user_id=${uid} and brand_id=${id}`.catch(()=>[]));
    const submissions=await db`select * from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id} order by updated_at desc limit 100`.catch(()=>[]);
    const approvals=await db`select * from public.bolt_growth_approvals where user_id=${uid} and brand_id=${id} order by status='pending' desc, created_at desc limit 100`.catch(()=>[]);
    const emailEvents=await db`select * from public.bolt_growth_email_events where user_id=${uid} and brand_id=${id} order by received_at desc limit 50`.catch(()=>[]);
    const activityLogs=await db`select * from public.bolt_growth_activity_logs where user_id=${uid} and brand_id=${id} order by created_at desc limit 50`.catch(()=>[]);
    const metrics={
      discovered:opportunities.length,
      eligible:opportunities.filter(o=>o.eligibility==="eligible").length,
      prepared:submissions.filter(x=>x.status==="prepared").length,
      submitted:submissions.filter(x=>["submitted","acknowledged","awaiting_verification","editorial_review","approved"].includes(x.status)).length,
      pendingApprovals:approvals.filter(a=>a.status==="pending").length,
      published:submissions.filter(x=>x.status==="published").length,
      verified:links.filter(l=>l.status==="verified").length,
      lost:links.filter(l=>l.status==="lost").length,
      rejected:opportunities.filter(o=>["rejected","declined"].includes(o.status)||o.eligibility==="ineligible").length+submissions.filter(x=>x.status==="rejected").length,
      spentMills:Number(m.search_mills||0)+Number(m.draft_mills||0)+Number(m.visibility_mills||0),
      referralVisitors:null,
      conversions:null
    };
    return {
      brand:b,site,siteChanged:!!stored&&!site,settings:s,meter:m,limits:LIMIT,month:monthExpr,
      providers:{enabled:providers.enabled(),search:providers.searchConfigured,ai:providers.aiConfigured,verification:env("BOLT_GROWTH_VERIFY_ENABLED")==="true"},
      opportunities,links,drafts,runs,product,submissions,approvals,emailEvents,activityLogs,metrics,mailbox:await namecheap.status(uid)
    };
  }
  async function pollNamecheap(uid,id,site){
    if(id!=="zeusone"||site.website!=="https://zeusone.profitharborai.com/")throw err("Mailbox is restricted to the Zeus One pilot.","bad_request");
    await requireEnabled(uid);
    const hosts=await db`select distinct directory_key from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id}`;
    const result=await namecheap.poll(uid,hosts.map(x=>x.directory_key));
    if(result.state==="connected"){
      await requireEnabled(uid);
      const ingested=await ingestBusinessEmails(uid,id,site,result.messages,{trusted:false});
      return {state:result.state,processed:ingested.processed};
    }
    return {state:result.state,processed:0};
  }
  async function runGeo(uid,id,scheduled=false) {
    await owner(uid);
    const {site}=await enrolled(uid,id);
    if(id!=="zeusone"||site.website!==GEO_SITE)throw err("AI-search readiness is currently restricted to Zeus One.","bad_request");
    const attempt=new Date().toISOString(), cutoff=new Date(Date.now()-(scheduled?7*86400000:10*60000)).toISOString();
    // Atomically claim the report's own cooldown; do not change the backlink scan's lease,
    // budget, results, or schedule. Manual read-only checks need no paid provider.
    const claimed=await db`update public.bolt_growth_sites s set last_result=coalesce(last_result,'{}'::jsonb)||${db.json({geoAttempt:attempt})}::jsonb
      where s.user_id=${uid} and s.brand_id=${id} and s.website=${GEO_SITE}
        and coalesce(s.last_result->>'geoAttempt','')<${cutoff}
        and (not ${scheduled} or (s.scheduled and exists(select 1 from public.bolt_growth_settings g where g.user_id=s.user_id and g.enabled and g.mode='autonomous')))
      returning brand_id`;
    if(!claimed.length)throw err("Wait ten minutes between manual AI-readiness checks, or enable cloud scheduling.","cooldown");
    let report;
    try{report=await geoAudit();}catch{report={version:1,website:GEO_SITE,at:new Date().toISOString(),state:"unavailable",passed:0,review:0,unknown:0,total:0,checks:[],bots:[],training:[],fixes:[]};}
    const updated=await db`update public.bolt_growth_sites set last_result=coalesce(last_result,'{}'::jsonb)||${db.json({geoReport:report})}::jsonb
      where user_id=${uid} and brand_id=${id} and website=${GEO_SITE} and last_result->>'geoAttempt'=${attempt} returning brand_id`;
    if(!updated.length)throw err("A newer audit has started; check the current report.","conflict");
    await logActivity(uid,id,scheduled?"scheduler":"owner","geo_audit",`AI-search readiness: ${report.state}; ${report.passed} passed, ${report.review} review, ${report.unknown} unknown.`);
    return report;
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
      if(scheduled && !isZeusOnePilot(id,b.website))throw err("Autonomous scheduling and acquisition are currently restricted to the Zeus One pilot.","bad_request");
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
    if(action==="growth_geo_audit")return runGeo(uid,id);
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
    if(action==="growth_product_save"){
      let p;
      try{p=validateProductProfile({...body.product,website:body.product?.website||brand.website,name:body.product?.product_name||brand.name});}
      catch(e){throw err(e.message,"bad_request");}
      const approved=body.approved===true;
      const saved=row(await db`insert into public.bolt_growth_products(
        user_id,brand_id,product_name,website,company_name,short_description,detailed_description,
        features,pricing_info,trial_info,target_customers,categories,keywords,logo_url,screenshot_urls,
        contact_email,contact_name,competitors,approved_content,approved,approved_at,updated_at
      ) values (
        ${uid},${id},${p.product_name},${p.website},${p.company_name},${p.short_description},${p.detailed_description},
        ${db.json(p.features)},${p.pricing_info},${p.trial_info},${p.target_customers},${db.json(p.categories)},${db.json(p.keywords)},${p.logo_url},${db.json(p.screenshot_urls)},
        ${p.contact_email},${p.contact_name},${db.json(p.competitors)},${db.json(p.approved_content)},${approved},${approved?new Date().toISOString():null},now()
      ) on conflict (user_id,brand_id) do update set
        product_name=excluded.product_name,website=excluded.website,company_name=excluded.company_name,
        short_description=excluded.short_description,detailed_description=excluded.detailed_description,
        features=excluded.features,pricing_info=excluded.pricing_info,trial_info=excluded.trial_info,
        target_customers=excluded.target_customers,categories=excluded.categories,keywords=excluded.keywords,
        logo_url=excluded.logo_url,screenshot_urls=excluded.screenshot_urls,contact_email=excluded.contact_email,
        contact_name=excluded.contact_name,competitors=excluded.competitors,approved_content=excluded.approved_content,
        approved=excluded.approved,approved_at=case when excluded.approved then coalesce(public.bolt_growth_products.approved_at,now()) else null end,
        updated_at=now() returning *`);
      await logActivity(uid,id,"owner",approved?"product_approved":"product_saved",`Product profile ${approved?"approved":"saved"} for ${p.product_name}`,{approved});
      return saved;
    }
    if(action==="growth_product_approve"){
      const approved=body.approved===true;
      const updated=row(await db`update public.bolt_growth_products set approved=${approved},approved_at=case when ${approved} then now() else null end,updated_at=now()
        where user_id=${uid} and brand_id=${id} returning *`);
      if(!updated)throw err("Save the product profile before approving.","not_found");
      await logActivity(uid,id,"owner",approved?"product_approved":"product_unapproved",`Product profile approval ${approved?"granted":"revoked"}`);
      return updated;
    }
    if(action==="growth_seed_zeus_one"){
      if(id!=="zeusone" && hostOf(brand.website)!=="zeusone.profitharborai.com"){
        throw err("Historical Zeus One records can only be seeded for the Zeus One brand.","bad_request");
      }
      let inserted=0;
      for(const rec of INITIAL_ZEUS_ONE_SUBMISSIONS){
        const idem=`${uid}:${id}:${rec.directory_key}`;
        const r=await db`insert into public.bolt_growth_submissions(
          user_id,brand_id,directory_key,directory_name,source_url,intake_route,adapter_key,idempotency_key,
          status,receipt_id,receipt_data,submitted_at
        ) values (
          ${uid},${id},${rec.directory_key},${rec.directory_name},${rec.source_url},${rec.intake_route},${rec.adapter_key},${idem},
          ${rec.status},${rec.receipt_id},${db.json(rec.receipt_data)},now()
        ) on conflict (user_id,brand_id,directory_key) do nothing returning id`;
        if(r.length)inserted++;
        await db`update public.bolt_growth_opportunities set is_duplicate=true,eligibility='ineligible',qualification_reason='Already submitted in Zeus One pilot.'
          where user_id=${uid} and brand_id=${id} and (directory_key=${rec.directory_key} or source_url=${rec.source_url})`.catch(()=>{});
      }
      await logActivity(uid,id,"owner","campaign_seeded",`Preserved/seeded ${inserted} Zeus One submission records`);
      return {ok:true,inserted};
    }
    if(action==="growth_queue_submission"){
      const s=await settings(uid);
      if(!s.enabled && body.authorized!==true)throw err("Enable growth or explicitly authorize queuing this submission.","paused");
      if(!source||!externalSite(site.website,source))throw err("Choose an external HTTPS opportunity to queue.","bad_request");
      const opp=row(await db`select * from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} and source_url=${source}`);
      if(!opp)throw err("Opportunity not found.","not_found");
      if(["submitted","acknowledged","editorial_review","published"].includes(opp.status))throw err(`Opportunity is already ${opp.status}.`,"conflict");
      const product=row(await db`select * from public.bolt_growth_products where user_id=${uid} and brand_id=${id}`);
      const adapter=resolveDirectoryAdapter(source,opp,registry);
      if(body.adapterEndpoint && !isPermittedSubmissionEndpoint(adapter.directoryKey,body.adapterEndpoint,registry)){
        throw err("Automated submission endpoint is not on the permitted directory allowlist.","bad_request");
      }
      const blocker=detectSubmissionBlockers(opp,product||{});
      const idem=`${uid}:${id}:${adapter.directoryKey}`;
      const existing=row(await db`select id,status from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id} and (directory_key=${adapter.directoryKey} or source_url=${source})`);
      if(existing)throw err(`Directory ${adapter.directoryKey} already has a submission (${existing.status}).`,"conflict");
      const initialStatus=blocker.blocked?"needs_approval":"queued";
      const sub=row(await db`insert into public.bolt_growth_submissions(
        user_id,brand_id,directory_key,directory_name,source_url,intake_route,adapter_key,idempotency_key,status,payload
      ) values (
        ${uid},${id},${adapter.directoryKey},${adapter.name},${source},${adapter.intakeRoute},${adapter.adapterKey},${idem},${initialStatus},${db.json({adapterEndpoint:body.adapterEndpoint||null})}
      ) returning *`);
      if(blocker.blocked){
        const draftPayload=product?buildSubmissionPayload(product,opp):{};
        const manualInstructions=buildManualInstructions(adapter,draftPayload,opp);
        await db`insert into public.bolt_growth_approvals(
          user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload,estimated_cost_mills
        ) values (
          ${uid},${id},${sub.id},${blocker.approvalCategory},${`Approval needed: ${adapter.name}`},${blocker.reason},${adapter.directoryKey},${source},${adapter.supportsAutomatedSubmit?"authorized_api":"manual"},${db.json({payload:draftPayload,manualInstructions})},0
        )`;
      }
      await logActivity(uid,id,"owner","submission_queued",`Queued ${adapter.name} (${initialStatus})`,{submissionId:sub.id,blocked:blocker.blocked,category:blocker.approvalCategory});
      return sub;
    }
    if(action==="growth_process_queue"){
      const s=await settings(uid);
      if(!s.enabled)throw err("Growth is paused. Enable it in settings first.","paused");
      return processDueSubmission(uid,id,false,body.submissionId||null);
    }
    if(action==="growth_approval_resolve"){
      const approvalId=clean(body.approvalId,80);
      if(!approvalId||!approvalDecisions.includes(body.decision))throw err("Choose a valid approval decision.","bad_request");
      const appr=row(await db`select * from public.bolt_growth_approvals where id=${approvalId} and user_id=${uid} and brand_id=${id}`);
      if(!appr)throw err("Approval item not found.","not_found");
      const note=clean(body.resolutionNote,400),receiptId=clean(body.receiptId,120);
      const publishedUrl=body.publishedUrl?publicHttps(body.publishedUrl):null;
      const recording=body.decision==="resolved"&&(body.markSubmitted===true||!!publishedUrl);
      const canResolve=a=>a.status==="pending"||(a.status==="approved"&&a.category==="external_publishing"&&recording);
      if(!canResolve(appr))throw err("Approval item was already reviewed.","conflict");
      if(body.publishedUrl&&(!publishedUrl||!externalSite(site.website,publishedUrl)))throw err("Published URL must be an external public HTTPS URL.","bad_request");
      if(body.markSubmitted===true&&!receiptId&&!publishedUrl)throw err("Enter a genuine directory confirmation ID or public listing URL.","bad_request");
      if(appr.category==="listing_fee"&&Number(appr.estimated_cost_mills)>0&&body.decision==="approved"&&!recording)
        throw err("This paid listing remains on hold. Bolt never pays a listing fee or resumes it automatically.","paused");
      // An explicit receipt or URL is evidence recording, never a repeat submission.
      const loadSubmission=async sql=>appr.submission_id?row(await sql`select q.*,o.fee_status,o.eligibility from public.bolt_growth_submissions q left join public.bolt_growth_opportunities o
        on o.user_id=q.user_id and o.brand_id=q.brand_id and o.source_url=q.source_url where q.id=${appr.submission_id} and q.user_id=${uid} and q.brand_id=${id} for update of q`):null;
      let verifiedPub=false;
      if(body.decision!=="rejected"&&publishedUrl){
        const sub=await db.begin(loadSubmission);
        const h=hostOf(publishedUrl);
        if(!sub||!(h===sub.directory_key||h.endsWith("."+sub.directory_key)))throw err("Listing URL must belong to the matched directory.","bad_request");
        await db`insert into public.bolt_growth_links(user_id,brand_id,source_url,publishing_domain,submission_id) values (${uid},${id},${publishedUrl},${hostOf(publishedUrl)},${appr.submission_id||null}) on conflict do nothing`;
        if(env("BOLT_GROWTH_VERIFY_ENABLED")==="true")try{const vr=await checkLink(uid,id,publishedUrl,false);verifiedPub=vr?.status==="verified";}catch{}
      }
      const disposition=await db.begin(async tx=>{
        const live=row(await tx`select * from public.bolt_growth_approvals where id=${approvalId} and user_id=${uid} and brand_id=${id} for update`);
        if(!live||!canResolve(live))throw err("Approval item was already reviewed.","conflict");
        const sub=await loadSubmission(tx);
        if(sub?.lease_id&&sub.lease_until&&new Date(sub.lease_until).getTime()>Date.now())throw err("Submission is being processed. Try again later.","conflict");
        if(sub&&receiptId&&sub.receipt_id&&sub.receipt_id!==receiptId)throw err("A different receipt is already recorded. Reconcile with the directory instead.","conflict");
        let next=sub?.status||null;
        if(sub&&body.decision!=="rejected"&&publishedUrl){
          next=verifiedPub||sub.status==="published"?"published":"editorial_review";
          await tx`update public.bolt_growth_submissions set status=${next},published_url=${publishedUrl},published_at=case when ${next==="published"} then coalesce(published_at,now()) else null end,receipt_id=coalesce(nullif(${receiptId},''),receipt_id),updated_at=now() where id=${sub.id} and user_id=${uid}`;
        }else if(sub&&body.decision!=="rejected"&&body.markSubmitted===true&&receiptId&&!sub.receipt_id&&!sub.submitted_at&&!["published","acknowledged","submitted","editorial_review","awaiting_verification"].includes(sub.status)){
          next="submitted";
          await tx`update public.bolt_growth_submissions set status='submitted',receipt_id=${receiptId},receipt_data=${tx.json({recordedByOwner:true,note})},submitted_at=now(),updated_at=now() where id=${sub.id} and user_id=${uid}`;
        }else if(sub){
          next=approvalNextSubmissionStatus(sub,live,body.decision);
          if(next!==sub.status)await tx`update public.bolt_growth_submissions set status=${next},updated_at=now() where id=${sub.id} and user_id=${uid} and brand_id=${id}`;
        }
        await tx`update public.bolt_growth_approvals set status=${body.decision},resolution_note=${note||"Reviewed by owner; approval is not proof of submission or payment."},resolved_at=now(),updated_at=now() where id=${approvalId} and user_id=${uid}`;
        return next;
      });
      await logActivity(uid,id,"owner","approval_resolved",`Approval ${body.decision}: ${appr.title}`,{approvalId,decision:body.decision,publishedUrl,markSubmitted:!!body.markSubmitted,submissionStatus:disposition});
      return {ok:true,decision:body.decision,submissionStatus:disposition};
    }
    if(action==="growth_email_disconnect"){
      if(!isZeusOnePilot(id,site.website)||body.confirm!==true)throw err("Confirm disconnecting the Zeus One mailbox.","bad_request");
      return namecheap.disconnect(uid);
    }
    if(action==="growth_email_poll"){
      if(namecheap.configured()){
        const r=await pollNamecheap(uid,id,site);
        if(r.state==="idle")throw err("Mailbox already checked recently or requires reauthorization.","cooldown");
        if(r.state!=="connected")throw err("Namecheap mailbox unavailable or needs reauthorization.","paused");
        return r;
      }
      const mailboxUrl=env("BOLT_MAILBOX_API_URL"), readToken=env("BOLT_MAILBOX_READ_TOKEN");
      if(!mailboxUrl||!readToken)throw err("Read-only business mailbox integration is not configured.","paused");
      const messages=await fetchMailboxMessages({
        mailboxUrl,readToken,expectedRecipient:env("BOLT_MAILBOX_ADDRESS")||"support@profitharborai.com",fetcher,resolve,https
      });
      return ingestBusinessEmails(uid,id,site,messages,{trusted:true});
    }
    if(action==="growth_email_ingest"){
      // Untrusted pasted emails are strictly review-only and never mutate submission or publication state automatically.
      const emails=Array.isArray(body.emails)?body.emails.slice(0,25):[body];
      return ingestBusinessEmails(uid,id,site,emails,{trusted:false});
    }
    if(action==="growth_emergency_pause"){
      await db.begin(async tx=>{
        await tx`insert into public.bolt_growth_settings(user_id,enabled,mode,monthly_mills) values (${uid},false,'manual',${LIMIT.total})
          on conflict (user_id) do update set enabled=false,updated_at=now()`;
        await tx`update public.bolt_growth_submissions set status='paused',lease_id=null,lease_until=null,updated_at=now()
          where user_id=${uid} and brand_id=${id} and status in ('queued','prepared','awaiting_verification')`;
        await tx`update public.bolt_growth_sites set run_id=null,run_until=null where user_id=${uid} and brand_id=${id}`.catch(()=>{});
      });
      await logActivity(uid,id,"owner","emergency_pause","Emergency pause activated; autonomous submissions halted.");
      return {ok:true,paused:true};
    }
    throw err("Unknown growth action.","bad_request");
  }
  async function ingestBusinessEmails(uid,id,site,emails,{trusted=false}={}) {
    const expectedMailbox=env("BOLT_MAILBOX_ADDRESS")||"support@profitharborai.com";
    const processed=[];
    for(const rawEmail of emails){
      const ev=categorizeBusinessEmail(rawEmail);
      if(!isBusinessMailboxRecipient(ev.recipient_email,expectedMailbox))continue;
      const dup=row(await db`select id from public.bolt_growth_email_events where user_id=${uid} and message_id=${ev.message_id}`);
      if(dup)continue;
      const senderHost=ev.sender_email.includes("@")?ev.sender_email.split("@")[1].toLowerCase().replace(/^www\./,""):"";
      const verifiedSender=trusted && rawEmail?.verifiedSender===true && !!senderHost && !isFreeWebmailHost(senderHost);
      const subs=await db`select id,directory_key,directory_name,source_url,status,receipt_id from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id}`;
      // A receipt number alone never authenticates a sender. Retain only messages
      // relevant to a known vendor and this pilot, not unrelated support mail.
      const relevant= /\bzeus\s*one\b|zeusone\.profitharborai\.com/i.test(`${rawEmail.subject||""} ${rawEmail.body||""}`);
      const match=subs.find(x=>senderHost && (senderHost===x.directory_key || senderHost.endsWith("."+x.directory_key)) &&
        (relevant || (ev.receipt_ref && x.receipt_id && x.receipt_id===ev.receipt_ref)));
      if(!match)continue;
      const domainSafeUrl=(ev.extracted_urls||[]).find(url=>hostOf(url)===match.directory_key || hostOf(url).endsWith("."+match.directory_key))||null;
      const inserted=row(await db`insert into public.bolt_growth_email_events(
        user_id,brand_id,submission_id,message_id,sender_email,recipient_email,subject,category,extracted_url,snippet,received_at,trusted,processed
      ) values (
        ${uid},${id},${match?.id||null},${ev.message_id},${ev.sender_email},${ev.recipient_email},${ev.subject},${ev.category},${domainSafeUrl},${ev.snippet},${ev.received_at},${verifiedSender},true
      ) returning *`);
      if(match && !verifiedSender){
        // Untrusted pasted emails enter Approval Center for review only; never mutate submission or link status.
        if(["verification_request","info_request","published","approval","rejection"].includes(ev.category)){
          await db`insert into public.bolt_growth_approvals(
            user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode
          ) values (
            ${uid},${id},${match.id},${ev.feeRequested?"listing_fee":"uncertain_submission"},${`Review unverified email (${ev.category}): ${match.directory_name}`},${ev.snippet},${ev.sender_email},${domainSafeUrl||match.source_url},'manual'
          )`;
        }
      }else if(match && verifiedSender){
        if(ev.feeRequested){
          // A fee request supersedes editorial approval, but never downgrades an already verified publication.
          if(!["published","rejected"].includes(match.status)){
            await db.begin(async tx=>{
              await tx`update public.bolt_growth_submissions set status='needs_approval',last_error='Vendor fee request; no payment authorized.',lease_id=null,lease_until=null,updated_at=now() where id=${match.id} and user_id=${uid} and brand_id=${id} and status not in ('published','rejected')`;
              await tx`update public.bolt_growth_opportunities set fee_status='paid',intake_route='paid_rejected',eligibility='ineligible',fee_evidence=${ev.snippet},qualification_reason='Fee requested; approval required. No payment authorized.' where user_id=${uid} and brand_id=${id} and source_url=${match.source_url}`;
              await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode)
                select ${uid},${id},${match.id},'listing_fee',${`Fee request: ${match.directory_name}`},${ev.snippet},${ev.sender_email},${match.source_url},'manual'
                where not exists(select 1 from public.bolt_growth_approvals where submission_id=${match.id} and category='listing_fee' and status='pending')`;
            });
          }
        }else if(ev.category==="acknowledgement"&&["submitted","queued","prepared"].includes(match.status)){
          await db`update public.bolt_growth_submissions set status='acknowledged',updated_at=now() where id=${match.id}`;
        }else if(ev.category==="approval"){
          // An earlier fee/verification block takes precedence over a generic approval email.
          await db`update public.bolt_growth_submissions set status='approved',updated_at=now() where id=${match.id} and status in ('submitted','acknowledged','editorial_review')`;
        }else if(ev.category==="rejection"){
          await db`update public.bolt_growth_submissions set status='rejected',last_error=${ev.snippet},updated_at=now() where id=${match.id}`;
        }else if(ev.category==="verification_request"||ev.category==="info_request"){
          await db`update public.bolt_growth_submissions set status='awaiting_verification',verification_status='pending',updated_at=now() where id=${match.id} and status not in ('published','rejected','needs_approval','paused')`;
          await db`insert into public.bolt_growth_approvals(
            user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode
          ) values (
            ${uid},${id},${match.id},${ev.category==="verification_request"?"account_verification":"missing_product_info"},${`${match.directory_name}: ${ev.subject}`},${ev.snippet},${ev.sender_email},${domainSafeUrl||match.source_url},'manual'
          )`;
        }else if(ev.category==="published"){
          // Enroll candidate URL as unverified; only mark published after backlink verification succeeds.
          const pubUrl=domainSafeUrl && externalSite(site.website,domainSafeUrl) ? domainSafeUrl : null;
          if(pubUrl){
            await db`insert into public.bolt_growth_links(user_id,brand_id,source_url,publishing_domain,submission_id) values (${uid},${id},${pubUrl},${hostOf(pubUrl)},${match.id}) on conflict do nothing`;
            let linkVerified=false;
            if(env("BOLT_GROWTH_VERIFY_ENABLED")==="true"){
              try{
                const vr=await checkLink(uid,id,pubUrl,false);
                linkVerified=vr?.status==="verified";
              }catch{ linkVerified=false; }
            }
            if(linkVerified){
              await db`update public.bolt_growth_submissions set status='published',published_url=${pubUrl},published_at=now(),updated_at=now() where id=${match.id}`;
            }else{
              await db`update public.bolt_growth_submissions set status='editorial_review',published_url=${pubUrl},updated_at=now() where id=${match.id}`;
            }
          }
        }
      }
      await logActivity(uid,id,"email_monitor","email_categorized",`Email (${ev.category}, ${verifiedSender?"verified":"review_only"}) from ${ev.sender_email}`,{emailId:inserted?.id,submissionId:match?.id||null,category:ev.category,verifiedSender});
      processed.push(inserted||ev);
    }
    return {ok:true,processed:processed.length,events:processed};
  }
  async function processDueSubmission(uid,id,scheduled=false,targetSubmissionId=null) {
    if(!providers.enabled())throw err("Growth is paused at server level.","paused");
    const s=await settings(uid);
    if(!s.enabled || (scheduled && s.mode!=="autonomous"))throw err("Growth is paused.","paused");
    const {site}=await enrolled(uid,id);
    if(!isZeusOnePilot(id,site.website))throw err("Acquisition queue processing is currently restricted to the Zeus One pilot.","bad_request");
    if(scheduled && !site.scheduled)throw err("Site scheduling is paused.","paused");
    const product=row(await db`select * from public.bolt_growth_products where user_id=${uid} and brand_id=${id}`);
    if(!product?.approved)throw err("Product profile must be approved before processing submissions.","paused");
    const leaseId=crypto.randomUUID();
    const claimed=await db.begin(async tx=>{
      const currentSettings=row(await tx`select enabled,mode from public.bolt_growth_settings where user_id=${uid} for update`);
      if(!currentSettings?.enabled || (scheduled && currentSettings.mode!=="autonomous"))return null;
      const candidate=targetSubmissionId
        ? row(await tx`select * from public.bolt_growth_submissions where id=${targetSubmissionId} and user_id=${uid} and brand_id=${id} and status in ('queued','prepared') and attempt_count<max_attempts and (lease_until is null or lease_until<now()) for update skip locked`)
        : row(await tx`select * from public.bolt_growth_submissions where user_id=${uid} and brand_id=${id} and status='queued' and next_retry_at<=now() and attempt_count<max_attempts and (lease_until is null or lease_until<now()) and (last_attempt_at is null or last_attempt_at<now()-interval '1 hour') order by next_retry_at asc limit 1 for update skip locked`);
      if(!candidate)return null;
      return row(await tx`update public.bolt_growth_submissions set lease_id=${leaseId},lease_until=now()+interval '5 minutes',last_attempt_at=now(),updated_at=now()
        where id=${candidate.id} and user_id=${uid} and (lease_until is null or lease_until<now()) returning *`);
    });
    if(!claimed)return {state:"idle"};
    if(claimed.receipt_id || claimed.submitted_at){
      await db`update public.bolt_growth_submissions set status='needs_approval',last_error='Prior submission evidence exists; reconcile before any retry.',lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId}`;
      return {state:"needs_approval",reason:"prior_submission"};
    }
    const opp=row(await db`select * from public.bolt_growth_opportunities where user_id=${uid} and brand_id=${id} and source_url=${claimed.source_url}`)||{source_url:claimed.source_url,title:claimed.directory_name,snippet:"",eligibility:"needs_review",fee_status:"unknown"};
    const blocker=detectSubmissionBlockers(opp,product||{});
    if(blocker.blocked){
      const draftPayload=buildSubmissionPayload(product,opp);
      const manualInstructions=buildManualInstructions(resolveDirectoryAdapter(claimed.source_url,opp,registry),draftPayload,opp);
      const transitioned=await db.begin(async tx=>{
        const upd=await tx`update public.bolt_growth_submissions set status='needs_approval',lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return false;
        await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload)
          values (${uid},${id},${claimed.id},${blocker.approvalCategory},${`Approval needed: ${claimed.directory_name}`},${blocker.reason},${claimed.directory_key},${claimed.source_url},'manual',${tx.json({payload:draftPayload,manualInstructions})})`;
        return true;
      });
      if(!transitioned)return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_needs_approval",`Paused ${claimed.directory_name}: ${blocker.reason}`,{submissionId:claimed.id,category:blocker.approvalCategory});
      return {state:"needs_approval",submissionId:claimed.id,category:blocker.approvalCategory};
    }
    const rawAdapter=resolveDirectoryAdapter(claimed.source_url,opp,registry);
    // Keep automatic directory submissions disabled unless explicitly enabled at server level.
    const autoSubmitAllowed=env("BOLT_GROWTH_AUTO_SUBMIT_ENABLED")==="true";
    const adapter=autoSubmitAllowed?rawAdapter:{...rawAdapter,supportsAutomatedSubmit:false,adapterKey:"manual_prepared"};
    // Final pre-flight gate immediately before outbound submission
    const sPre=await settings(uid);
    const pPre=row(await db`select approved from public.bolt_growth_products where user_id=${uid} and brand_id=${id}`);
    if(!providers.enabled()||!sPre.enabled||!pPre?.approved){
      await db`update public.bolt_growth_submissions set status='paused',lease_id=null,lease_until=null where id=${claimed.id} and lease_id=${leaseId}`.catch(()=>{});
      return {state:"paused"};
    }
    let res;
    try{
      res=await submitWithAdapter(adapter,{
        endpoint:claimed.payload?.adapterEndpoint||adapter.defaultSubmitUrl||claimed.source_url,
        product,opportunity:opp,idempotencyKey:claimed.idempotency_key,fetcher,resolve,https,registry,
        authorizePost:async()=>{
          if(!providers.enabled()||env("BOLT_GROWTH_AUTO_SUBMIT_ENABLED")!=="true")return false;
          const current=row(await db`select 1 as allowed from public.bolt_growth_submissions q
            join public.bolt_growth_settings g on g.user_id=q.user_id
            join public.bolt_growth_sites t on t.user_id=q.user_id and t.brand_id=q.brand_id
            join public.bolt_growth_products p on p.user_id=q.user_id and p.brand_id=q.brand_id
            join public.bolt_accounts a on a.user_id=q.user_id
            join public.bolt_growth_opportunities o on o.user_id=q.user_id and o.brand_id=q.brand_id and o.source_url=q.source_url
            where q.id=${claimed.id} and q.lease_id=${leaseId} and q.lease_until>now() and q.receipt_id='' and q.submitted_at is null
              and q.status in ('queued','prepared') and q.brand_id='zeusone' and q.directory_key='ynteractive.com'
              and a.is_owner and g.enabled and (${!scheduled} or (g.mode='autonomous' and t.scheduled))
              and t.website='https://zeusone.profitharborai.com/' and p.website=t.website and p.approved
              and o.eligibility='eligible' and o.fee_status='free' and not o.is_duplicate`);
          return current?.allowed===1;
        }
      });
    }catch(e){
      res={outcome:"uncertain",status:"uncertain_delivery",error:clean(e?.message||"Adapter error",200),approvalNeeded:{category:"uncertain_submission",title:`Uncertain delivery for ${claimed.directory_name}`,description:clean(e?.message||"Reconcile before retrying.",200),processingMode:"manual",manualInstructions:buildManualInstructions(adapter,buildSubmissionPayload(product,opp),opp)}};
    }
    if(res.outcome==="submitted"){
      const committed=await db.begin(async tx=>{
        const cs=row(await tx`select enabled from public.bolt_growth_settings where user_id=${uid} for update`);
        if(!cs?.enabled)return "paused";
        const upd=await tx`update public.bolt_growth_submissions set status=${res.status},payload=${tx.json(res.payload)},receipt_id=${res.receiptId},receipt_data=${tx.json(res.receiptData)},
          published_url=${res.publishedUrl||null},published_at=case when ${!!res.publishedUrl} then now() else null end,submitted_at=now(),lease_id=null,lease_until=null,updated_at=now()
          where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return "lease_lost";
        if(res.status==="awaiting_verification"){
          await tx`update public.bolt_growth_submissions set verification_status='pending' where id=${claimed.id} and user_id=${uid}`;
          if(res.approvalNeeded)await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload)
            values (${uid},${id},${claimed.id},${res.approvalNeeded.category},${res.approvalNeeded.title},${res.approvalNeeded.description},${claimed.directory_key},${claimed.source_url},'manual',${tx.json({receiptId:res.receiptId})})`;
        }
        await tx`update public.bolt_growth_opportunities set status=${["acknowledged","awaiting_verification"].includes(res.status)?"acknowledged":"submitted"} where user_id=${uid} and brand_id=${id} and source_url=${claimed.source_url}`;
        if(res.publishedUrl && externalSite(site.website,res.publishedUrl)){
          await tx`insert into public.bolt_growth_links(user_id,brand_id,source_url,publishing_domain,submission_id) values (${uid},${id},${res.publishedUrl},${hostOf(res.publishedUrl)},${claimed.id}) on conflict do nothing`;
        }
        return "ok";
      });
      if(committed==="paused"){
        await db`update public.bolt_growth_submissions set status='paused',lease_id=null,lease_until=null where id=${claimed.id} and lease_id=${leaseId}`.catch(()=>{});
        return {state:"paused"};
      }
      if(committed==="lease_lost")return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_sent",`Submitted to ${claimed.directory_name} (${res.status})`,{submissionId:claimed.id,receiptId:res.receiptId});
      return {state:res.status,submissionId:claimed.id,receiptId:res.receiptId};
    }
    if(res.outcome==="prepared"){
      const ok=await db.begin(async tx=>{
        const upd=await tx`update public.bolt_growth_submissions set status='prepared',payload=${tx.json(res.payload)},lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return false;
        await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload)
          values (${uid},${id},${claimed.id},${res.approvalNeeded.category},${res.approvalNeeded.title},${res.approvalNeeded.description},${claimed.directory_key},${claimed.source_url},'manual',${tx.json({payload:res.payload,manualInstructions:res.approvalNeeded.manualInstructions})})`;
        return true;
      });
      if(!ok)return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_prepared",`Prepared manual application for ${claimed.directory_name}`,{submissionId:claimed.id});
      return {state:"prepared",submissionId:claimed.id};
    }
    if(res.outcome==="uncertain"){
      const ok=await db.begin(async tx=>{
        const upd=await tx`update public.bolt_growth_submissions set status='uncertain_delivery',last_error=${res.error||"Uncertain delivery"},payload=${tx.json(res.payload||{})},lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return false;
        await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload)
          values (${uid},${id},${claimed.id},'uncertain_submission',${res.approvalNeeded.title},${res.approvalNeeded.description},${claimed.directory_key},${claimed.source_url},'manual',${tx.json({payload:res.payload||{},manualInstructions:res.approvalNeeded.manualInstructions})})`;
        return true;
      });
      if(!ok)return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_uncertain",res.approvalNeeded.title,{submissionId:claimed.id});
      return {state:"uncertain_delivery",submissionId:claimed.id};
    }
    if(res.outcome==="needs_approval"){
      const ok=await db.begin(async tx=>{
        const upd=await tx`update public.bolt_growth_submissions set status='needs_approval',payload=${tx.json(res.payload)},lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return false;
        await tx`insert into public.bolt_growth_approvals(user_id,brand_id,submission_id,category,title,description,destination,source_url,processing_mode,proposed_payload)
          values (${uid},${id},${claimed.id},${res.approvalNeeded.category},${res.approvalNeeded.title},${res.approvalNeeded.description},${claimed.directory_key},${claimed.source_url},${res.approvalNeeded.processingMode},${tx.json({payload:res.payload,manualInstructions:res.approvalNeeded.manualInstructions})})`;
        return true;
      });
      if(!ok)return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_needs_approval",res.approvalNeeded.title,{submissionId:claimed.id,category:res.approvalNeeded.category});
      return {state:"needs_approval",submissionId:claimed.id,category:res.approvalNeeded.category};
    }
    if(res.outcome==="rejected"){
      const ok=await db.begin(async tx=>{
        const upd=await tx`update public.bolt_growth_submissions set status='rejected',last_error=${res.error||"Rejected"},lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
        if(!upd.length)return false;
        await tx`update public.bolt_growth_opportunities set status='rejected' where user_id=${uid} and brand_id=${id} and source_url=${claimed.source_url}`;
        return true;
      });
      if(!ok)return {state:"lease_lost"};
      await logActivity(uid,id,scheduled?"scheduler":"adapter","submission_rejected",`Rejected by ${claimed.directory_name}: ${res.error}`,{submissionId:claimed.id});
      return {state:"rejected",submissionId:claimed.id};
    }
    const attempts=Number(claimed.attempt_count||0)+1;
    const exhausted=attempts>=Number(claimed.max_attempts||3);
    const delayHours=Math.min(24,2**(attempts-1));
    const retryUpd=await db`update public.bolt_growth_submissions set status=${exhausted?"failed":"queued"},attempt_count=${attempts},last_error=${res.error||"Temporary failure"},
      next_retry_at=now()+(${delayHours} * interval '1 hour'),lease_id=null,lease_until=null,updated_at=now() where id=${claimed.id} and lease_id=${leaseId} returning id`;
    if(!retryUpd.length)return {state:"lease_lost"};
    await logActivity(uid,id,scheduled?"scheduler":"adapter",exhausted?"submission_failed":"submission_retry",`${claimed.directory_name}: ${res.error}`,{submissionId:claimed.id,attempts});
    return {state:exhausted?"failed":"retry",submissionId:claimed.id,attempts};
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
  async function pollStepthrough(uid,id,submissionId) {
    // Only the existing pilot submission with a real receipt is eligible for status polling.
    const leaseId=crypto.randomUUID();
    const claimed=row(await db`update public.bolt_growth_submissions q set lease_id=${leaseId},lease_until=now()+interval '5 minutes',
      next_retry_at=now()+interval '6 hours',updated_at=now()
      where q.user_id=${uid} and q.brand_id=${id} and q.id=${submissionId} and q.brand_id='zeusone'
        and q.directory_key='ynteractive.com' and q.receipt_id<>'' and q.status in ('submitted','acknowledged','awaiting_verification','editorial_review','approved')
        and q.next_retry_at<=now() and (q.lease_until is null or q.lease_until<now())
        and exists(select 1 from public.bolt_growth_settings g join public.bolt_growth_sites t using(user_id)
          join public.bolt_accounts a using(user_id) where g.user_id=q.user_id and t.brand_id=q.brand_id
          and g.enabled and g.mode='autonomous' and t.scheduled and a.is_owner and t.website='https://zeusone.profitharborai.com/')
      returning q.id,q.receipt_id`);
    if(!claimed)return "idle";
    let result={state:"unknown",listingUrl:null};
    try{result=await checkStepthroughPublication("https://zeusone.profitharborai.com/",{fetcher,resolve,https});}catch{}
    let verified=false;
    if(result.state==="listed_candidate"){
      const enrolled=await db.begin(async tx=>{
        const live=row(await tx`select id from public.bolt_growth_submissions where id=${claimed.id} and lease_id=${leaseId} for update`);
        if(!live)return false;
        await tx`insert into public.bolt_growth_links(user_id,brand_id,source_url,publishing_domain,submission_id)
          values (${uid},${id},${result.listingUrl},${hostOf(result.listingUrl)},${claimed.id}) on conflict do nothing`;
        return true;
      });
      if(enrolled && env("BOLT_GROWTH_VERIFY_ENABLED")==="true"){
        try{await checkLink(uid,id,result.listingUrl,true);}catch{}
        // Only recorded verification for this submission counts, not the vendor's listed:true claim.
        const evidence=row(await db`select status from public.bolt_growth_links where user_id=${uid} and brand_id=${id}
          and source_url=${result.listingUrl} and submission_id=${claimed.id} and status='verified'`);
        verified=evidence?.status==="verified";
      }
    }
    const finalState=verified?"verified":result.state;
    const changed=await db.begin(async tx=>{
      const rows=await tx`update public.bolt_growth_submissions set receipt_data=coalesce(receipt_data,'{}'::jsonb)||${tx.json({last_public_status:finalState,last_public_status_at:new Date().toISOString()})}::jsonb,
        status=case when ${verified} then 'published' else status end,
        verification_status=case when ${verified} then 'verified' else verification_status end,
        published_url=case when ${verified} then ${result.listingUrl} else published_url end,
        published_at=case when ${verified} then now() else published_at end,
        lease_id=null,lease_until=null,updated_at=now()
        where id=${claimed.id} and lease_id=${leaseId} returning source_url`;
      if(!rows.length)return false;
      if(verified){
        await tx`update public.bolt_growth_opportunities set status='published' where user_id=${uid} and brand_id=${id} and source_url=${rows[0].source_url}`;
        await tx`update public.bolt_growth_approvals set status='resolved',resolution_note='Public backlink verified',resolved_at=now(),updated_at=now() where submission_id=${claimed.id} and category='account_verification' and status='pending'`;
      }
      return true;
    });
    if(!changed)return "lease_lost";
    await logActivity(uid,id,"scheduler","stepthrough_status_checked",`Stepthrough public status: ${finalState}`,{submissionId:claimed.id,verified});
    return finalState;
  }
  async function tick(){
    // Runs one due scan (plus optional drafts), OR one due link check per hourly tick.
    if(!providers.enabled())return {state:"paused"};
    const due=row(await db`select s.user_id,s.brand_id from public.bolt_growth_sites s join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
      join public.bolt_docs b on b.user_id=s.user_id and b.col='brands' and b.id=s.brand_id
      where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and (s.brand_id='zeusone' or s.website like 'https://zeusone.profitharborai.com%')
      and s.next_run<=now() and (s.run_until is null or s.run_until<now()) and (s.last_attempt is null or s.last_attempt<now()-interval '6 hours') order by s.next_run limit 1`);
    let scanState="idle",linkState="idle",draftState="idle",submissionState="idle",mailState="idle",directoryState="idle";
    if(due){
      try{scanState=(await scan(due.user_id,due.brand_id,true)).state;if(scanState==="complete")draftState=await autoDraft(due.user_id,due.brand_id);}
      catch(e){scanState="paused_or_unavailable";await db`update public.bolt_growth_sites set next_run=now()+interval '1 day' where user_id=${due.user_id} and brand_id=${due.brand_id} and next_run<=now()`.catch(()=>{});}
    }
    if(!due && env("BOLT_GROWTH_VERIFY_ENABLED")==="true"){
      const l=row(await db`select l.user_id,l.brand_id,l.source_url from public.bolt_growth_links l join public.bolt_growth_sites s on s.user_id=l.user_id and s.brand_id=l.brand_id join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
        join public.bolt_docs b on b.user_id=s.user_id and b.col='brands' and b.id=s.brand_id
        where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and (s.brand_id='zeusone' or s.website like 'https://zeusone.profitharborai.com%')
        and l.next_check<=now() and (l.check_until is null or l.check_until<now()) order by l.next_check limit 1`);
      if(l)try{linkState=(await checkLink(l.user_id,l.brand_id,l.source_url,true)).status;}catch{linkState="unavailable";await db`update public.bolt_growth_links set next_check=now()+interval '1 day' where user_id=${l.user_id} and brand_id=${l.brand_id} and source_url=${l.source_url} and next_check<=now()`.catch(()=>{});}
    }
    if(!due){
      const dueSub=row(await db`select q.user_id,q.brand_id,q.id from public.bolt_growth_submissions q join public.bolt_growth_settings g on g.user_id=q.user_id join public.bolt_accounts a on a.user_id=q.user_id
        join public.bolt_growth_products p on p.user_id=q.user_id and p.brand_id=q.brand_id
        where a.is_owner and g.enabled and g.mode='autonomous' and q.brand_id='zeusone' and p.approved and q.status='queued' and q.next_retry_at<=now() and q.attempt_count<q.max_attempts
        and (q.lease_until is null or q.lease_until<now()) order by q.next_retry_at asc limit 1`.catch(()=>[]));
      if(dueSub){
        try{submissionState=(await processDueSubmission(dueSub.user_id,dueSub.brand_id,true,dueSub.id)).state;}
        catch{submissionState="unavailable";}
      }
    }
    const statusDue=row(await db`select q.id,q.user_id,q.brand_id from public.bolt_growth_submissions q
      join public.bolt_growth_settings g using(user_id)
      join public.bolt_growth_sites t on t.user_id=q.user_id and t.brand_id=q.brand_id
      join public.bolt_accounts a on a.user_id=q.user_id
      where q.brand_id='zeusone' and q.directory_key='ynteractive.com' and q.receipt_id<>''
        and q.status in ('submitted','acknowledged','awaiting_verification','editorial_review','approved')
        and q.next_retry_at<=now() and (q.lease_until is null or q.lease_until<now())
        and a.is_owner and g.enabled and g.mode='autonomous' and t.scheduled and t.website='https://zeusone.profitharborai.com/'
      order by q.next_retry_at limit 1`.catch(()=>[]));
    if(statusDue)try{directoryState=await pollStepthrough(statusDue.user_id,statusDue.brand_id,statusDue.id);}catch{directoryState="unavailable";}
    const mailboxUrl=env("BOLT_MAILBOX_API_URL"), readToken=env("BOLT_MAILBOX_READ_TOKEN");
    if(env("BOLT_MAILBOX_AUTO_ENABLED")==="true" && namecheap.configured()){
      const mailSite=row(await db`select s.user_id,s.brand_id,s.website from public.bolt_growth_sites s join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
        where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and s.brand_id='zeusone' and s.website='https://zeusone.profitharborai.com/' limit 1`.catch(()=>[]));
      if(mailSite)try{const r=await pollNamecheap(mailSite.user_id,mailSite.brand_id,mailSite);mailState=r.state==="connected"?`polled:${r.processed}`:r.state;}catch{mailState="unavailable";}
    }else if(env("BOLT_MAILBOX_AUTO_ENABLED")==="true" && mailboxUrl && readToken){
      const mailSite=row(await db`select s.user_id,s.brand_id,s.website from public.bolt_growth_sites s join public.bolt_growth_settings g on g.user_id=s.user_id join public.bolt_accounts a on a.user_id=s.user_id
        where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and (s.brand_id='zeusone' or s.website like 'https://zeusone.profitharborai.com%') order by s.next_run asc limit 1`.catch(()=>[]));
      if(mailSite){
        try{
          const msgs=await fetchMailboxMessages({
            mailboxUrl,readToken,expectedRecipient:env("BOLT_MAILBOX_ADDRESS")||"support@profitharborai.com",fetcher,resolve,https
          });
          const res=await ingestBusinessEmails(mailSite.user_id,mailSite.brand_id,{website:mailSite.website},msgs,{trusted:true});
          mailState=`polled:${res.processed}`;
        }catch{mailState="unavailable";}
      }
    }
    let geoState="idle";
    if(!due){
      const cutoff=new Date(Date.now()-7*86400000).toISOString();
      const geoDue=row(await db`select s.user_id,s.brand_id from public.bolt_growth_sites s join public.bolt_growth_settings g using(user_id) join public.bolt_accounts a using(user_id)
        where a.is_owner and g.enabled and g.mode='autonomous' and s.scheduled and s.brand_id='zeusone' and s.website=${GEO_SITE}
        and coalesce(s.last_result->>'geoAttempt','')<${cutoff} limit 1`.catch(()=>[]));
      if(geoDue)try{geoState=(await runGeo(geoDue.user_id,geoDue.brand_id,true)).state;}catch{geoState="unavailable";}
    }
    return {state:"checked",scan:scanState,link:linkState,drafts:draftState,submission:submissionState,mail:mailState,directory:directoryState,geo:geoState};
  }
  return {handle,tick,publicError,reserve};
}

// The dedicated cron caller receives a truthful completion response, not just an acknowledgement.
export async function runGrowthCron(growth, enabled) {
  if (!enabled) return { status: 200, body: { growth: { state: "paused" } } };
  try {
    return { status: 200, body: { growth: await growth.tick() } };
  } catch {
    console.warn("Bolt growth-only check unavailable");
    return { status: 503, body: { growth: { state: "unavailable" } } };
  }
}
