// Postgres.js adapter. No caller-supplied SQL, no credential fields selected,
// campaign/slot access exclusively through the authenticated owner or server cron.
import { host, similarity, failure } from "./marketing-autopilot.mjs";
const safe = x => typeof x==="string" ? x.slice(0,100) : null;
const conflict = e => {
  if(e?.code==="23505")throw failure("collision","A campaign, caption, media asset or destination/date already exists.");
  throw e;
};
const first = rows => rows[0]??null;
export function createMarketingStore(db) {
  async function owner(uid){return !!first(await db`select 1 from public.bolt_accounts where user_id=${uid} and is_owner`);}
  async function brand(uid,id){return first(await db`select id,data from public.bolt_docs where user_id=${uid} and col='brands' and id=${id}`);}
  async function previousCaptions(uid,except=null,sql=db){
    const a=await sql`select content->>'caption' as caption from public.bolt_marketing_slots where user_id=${uid} and (${except}::uuid is null or id<>${except}::uuid)`;
    const b=await sql`select data->>'caption' as caption from public.bolt_docs where user_id=${uid} and col='posts' and data->>'platform'='Facebook'`;
    return [...a,...b].map(x=>x.caption).filter(Boolean);
  }
  async function legacyCollision(uid,s,account) {
    return !!first(await db`select 1 from public.bolt_docs p join public.bolt_docs b
       on b.user_id=p.user_id and b.col='brands' and b.id=p.data->>'brandId'
       where p.user_id=${uid} and p.col='posts' and p.data->>'platform'='Facebook'
       and p.data->>'date'=${String(s.day)} and
       (b.id=${s.brand_id} or b.data#>>'{pt,acc,Facebook}'=${account})
       and (p.data->>'status' in ('approved','scheduled','sent','published') or coalesce(p.data->>'ptId','')<>'' or coalesce(p.data->>'ptTry','') not in ('','0') or coalesce(p.data->>'bufferId','')<>'') limit 1`);
  }
  return {
    owner,brand,previousCaptions,legacyCollision,
    async brandForProduct(uid,domain){
      const rows=(await db`select id,data from public.bolt_docs where user_id=${uid} and col='brands'`).filter(b=>host(b.data?.url)===domain);
      return rows.length===1?rows[0]:null;
    },
    async createCampaign(uid,pid,bid,start,rows){
      try{return await db.begin(async sql=>{
        await sql`select pg_advisory_xact_lock(hashtext(${uid}))`;
        const seen=await previousCaptions(uid,null,sql);
        if(rows.some(x=>seen.some(y=>similarity(x.content.caption,y)>=0.82)))throw failure("duplicate","The content overlaps with existing posts.");
        const id=crypto.randomUUID();
        await sql`insert into public.bolt_marketing_campaigns(id,user_id,product_id,brand_id,start_date)
          values(${id},${uid},${pid},${bid},${start})`;
        for(const r of rows){const sid=crypto.randomUUID();
          await sql`insert into public.bolt_marketing_slots(id,campaign_id,user_id,product_id,brand_id,day,due_at,content,content_hash,novelty_hash,external_id)
           values(${sid},${id},${uid},${pid},${bid},${r.day},${r.dueAt},${sql.json(r.content)},${r.contentHash},${r.noveltyHash},${"marketing:"+sid})`;
        }
        return {campaignId:id,slots:rows.length,active:false};
      });}catch(e){conflict(e);}
    },
    async slot(uid,id) {return first(await db`select *,day::text as day from public.bolt_marketing_slots where user_id=${uid} and id=${id}`);},
    async campaign(uid,id){return first(await db`select id,user_id,product_id,brand_id,active,start_date::text as start_date from public.bolt_marketing_campaigns where user_id=${uid} and id=${id}`);},
    async isNearDuplicate(uid,id,caption){return (await previousCaptions(uid,id)).some(c=>similarity(c,caption)>=0.82);},
    async approve(uid,s,revision,media,dest){
      try{
        const row=first(await db`update public.bolt_marketing_slots set state='approved',approved_at=now(),account_id=${dest.accountId},
          pt_brand_id=${dest.brandId},asset_path=${media.path},asset_hash=${media.hash},asset_width=${media.width},
          asset_height=${media.height},asset_seconds=${media.seconds},updated_at=now(),note=null
          where id=${s.id} and user_id=${uid} and state in ('draft','approved') and due_at>now() and content_hash=${revision}
          returning id,state`);
        if(!row)throw failure("stale","The slot changed before approval.");
        return row;
      }catch(e){conflict(e);}
    },
    async revoke(uid,id,revision){
      const row=first(await db`update public.bolt_marketing_slots set state='draft',approved_at=null,account_id=null,pt_brand_id=null,
        asset_path=null,asset_hash=null,asset_width=null,asset_height=null,asset_seconds=null,claim_token=null,claimed_at=null,
        note=null,updated_at=now() where user_id=${uid} and id=${id} and content_hash=${revision}
        and state in ('approved','blocked') and transmitted_at is null and due_at>now()+interval '15 minutes' returning id,state`);
      if(!row)throw failure("stale","Cannot revoke a sent, uncertain or expired slot. Review PostTitan's queue.");
      return row;
    },
    async activate(uid,id,dest,now) {
      try{return await db.begin(async sql=>{
        const c=first(await sql`select * from public.bolt_marketing_campaigns where user_id=${uid} and id=${id} for update`);
        if(!c)throw failure("bad_request","Campaign not found.");
        if(!first(await sql`select 1 from public.bolt_marketing_slots where user_id=${uid} and campaign_id=${id} and state='approved'
          and account_id=${dest.accountId} and pt_brand_id=${dest.brandId} and due_at>${new Date(+now+15*60000)} limit 1`))throw failure("bad_request","Approve at least one future post with its final creative and destination first.");
        await sql`update public.bolt_marketing_campaigns set active=true,updated_at=now() where user_id=${uid} and id=${id}`;
        return {active:true};
      });}catch(e){conflict(e);}
    },
    async pause(uid,id){
      const row=first(await db`update public.bolt_marketing_campaigns set active=false,updated_at=now() where user_id=${uid} and id=${id} returning id`);
      if(!row)throw failure("bad_request","Campaign not found.");
      const counts=first(await db`select count(*)::int as outstanding from public.bolt_marketing_slots
        where user_id=${uid} and campaign_id=${id} and state in ('transmitting','queued','unknown')`);
      return {active:false,outstanding:counts.outstanding,warning:"Already accepted or in-flight posts may still publish. Review PostTitan's queue."};
    },
    async status(uid,enabled){
      const campaigns=await db`select id,product_id,brand_id,start_date::text as start_date,active,created_at from public.bolt_marketing_campaigns
        where user_id=${uid} order by created_at desc limit 25`;
      const slots=await db`select id,campaign_id,product_id,day::text as day,due_at,content,content_hash,state,
        account_id,asset_path,asset_width,asset_height,asset_seconds,asset_hash,approved_at,transmitted_at,remote_id,remote_status,note
        from public.bolt_marketing_slots where user_id=${uid} and campaign_id in
          (select id from public.bolt_marketing_campaigns where user_id=${uid} order by created_at desc limit 25)
        order by day,product_id`;
      return {enabled,campaigns,slots};
    },
    async expire(now) {
      // Work reclaimed before the durable transmission marker is safe; a started
      // transmission is never automatically returned to the ready queue.
      await db`update public.bolt_marketing_slots set state='approved',claim_token=null,claimed_at=null,note='recovered_before_transmission',updated_at=now()
        where state='claimed' and claimed_at<${new Date(+now-5*60000)} and due_at>${new Date(+now+15*60000)}`;
      await db`update public.bolt_marketing_slots set state='missed',note='posting_window_closed',updated_at=now()
        where state in ('draft','approved','claimed') and due_at<=${new Date(+now+15*60000)}`;
    },
    async reconcileCandidates(now){
      // Prioritize uncertain receipts; bounded read-only provider lookups.
      return await db`select s.*,s.day::text as day from public.bolt_marketing_slots s join public.bolt_accounts a on a.user_id=s.user_id and a.is_owner
        where (s.state='transmitting' and s.transmitted_at<${new Date(+now-5*60000)})
           or (s.state in ('queued','unknown') and s.updated_at<${new Date(+now-15*60000)})
        order by s.updated_at limit 3`;
    },
    async claim(now){
      const token=crypto.randomUUID();
      return first(await db`update public.bolt_marketing_slots s set state='claimed',claimed_at=${now},claim_token=${token},updated_at=now()
        where s.id=(select x.id from public.bolt_marketing_slots x
        join public.bolt_marketing_campaigns c on c.id=x.campaign_id and c.active
        join public.bolt_accounts a on a.user_id=x.user_id and a.is_owner
        where x.state='approved' and x.due_at>=${new Date(+now+15*60000)} and x.due_at<=${new Date(+now+120*60000)}
        order by x.due_at,x.id limit 1 for update of x skip locked)
        and s.state='approved' returning s.*,s.day::text as day`);
    },
    async stillActive(s){
      return !!first(await db`select 1 from public.bolt_marketing_slots x join public.bolt_marketing_campaigns c on c.id=x.campaign_id
        join public.bolt_accounts a on a.user_id=x.user_id and a.is_owner
        where x.id=${s.id} and x.claim_token=${s.claim_token} and x.state='claimed' and c.active`);
    },
    async markTransmitting(s){
      // Serialize the final state check with the pause operation on campaign row.
      return db.begin(async sql=>{
        const c=first(await sql`select active from public.bolt_marketing_campaigns where id=${s.campaign_id} for update`);
        if(!c?.active||!first(await sql`select 1 from public.bolt_accounts where user_id=${s.user_id} and is_owner`))return false;
        return !!first(await sql`update public.bolt_marketing_slots set state='transmitting',transmitted_at=now(),updated_at=now()
           where id=${s.id} and state='claimed' and claim_token=${s.claim_token} and due_at>now()+interval '15 minutes' returning id`);
      });
    },
    async finish(s,state,r,note){
      const status=safe(r?.accounts?.find(a=>a.id===s.account_id)?.status||r?.state);
      await db`update public.bolt_marketing_slots set state=${state},remote_id=${safe(r?.id)},remote_status=${status},
        note=${note},updated_at=now() where id=${s.id} and claim_token=${s.claim_token} and state in ('claimed','transmitting','queued','unknown')`;
    },
    async fail(s,reason){
      await db`update public.bolt_marketing_slots set state=case when state='transmitting' then 'unknown' else 'blocked' end,
        note=${reason},updated_at=now() where id=${s.id} and claim_token=${s.claim_token} and state in ('claimed','transmitting')`;
    },
    async touch(s){
      await db`update public.bolt_marketing_slots set updated_at=now() where id=${s.id} and claim_token=${s.claim_token} and state in ('transmitting','queued','unknown')`;
    },
    async unknown(s,reason){
      await db`update public.bolt_marketing_slots set state='unknown',note=${reason},updated_at=now()
        where id=${s.id} and claim_token=${s.claim_token} and state in ('transmitting','queued','unknown')`;
    }
  };
}
