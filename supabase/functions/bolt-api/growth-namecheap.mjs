// Namecheap Private Email official remote MCP, strictly read-only.
// Fixed provider endpoints, no user-supplied network destinations or mail write tools.
export const NAMECHEAP_MCP = "https://mcp.privateemail.com/mcp";
export const NAMECHEAP_RESOURCE = "https://mcp.privateemail.com/";
export const NAMECHEAP_ISSUER = "https://id.service.spaceship.com";
export const NAMECHEAP_TOKEN = NAMECHEAP_ISSUER + "/connect/token";
export const NAMECHEAP_REGISTER = NAMECHEAP_ISSUER + "/connect/register";
export const NAMECHEAP_AUTHORIZE = NAMECHEAP_ISSUER + "/connect/authorize";
export const READ_SCOPE = "mcp.privateemail.com.read";
const RECIPIENT = "support@profitharborai.com";
const READ_TOOLS = new Set(["folder_list","email_list","email_search","email_read","email_attachment_get"]);
const maxBody = 600000;
const fail = code => Object.assign(new Error("Namecheap mailbox unavailable."),{code});
export function readOnlyScope(scope) {
  const s = new Set(String(scope||"").split(/\s+/).filter(Boolean));
  return s.has(READ_SCOPE) && !s.has("mcp.privateemail.com.write") &&
    [...s].every(x=>["openid","offline_access","mcp.privateemail.com",READ_SCOPE].includes(x));
}
export function validateBootstrap(value) {
  let t; try { t=JSON.parse(value); } catch { throw fail("invalid_bootstrap"); }
  if(!t || !/^[0-9a-f-]{36}$/i.test(t.generation||"") || typeof t.client_id!=="string" || !t.client_id || t.client_id.length>512 ||
    !readOnlyScope(t.scope) || typeof t.refresh_token!=="string" || !t.refresh_token || t.refresh_token.length>16000 ||
    typeof t.access_token!=="string" || !t.access_token || t.access_token.length>16000 ||
    !Number.isFinite(t.expires_at)) throw fail("invalid_bootstrap");
  return {generation:t.generation,client_id:t.client_id,access_token:t.access_token,refresh_token:t.refresh_token,expires_at:t.expires_at,scope:t.scope};
}
async function responseText(res,limit=maxBody){
  if(!res.body)return "";
  const reader=res.body.getReader();let n=0;const chunks=[];
  try {for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>limit)throw fail("response_too_large");chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
  const merged=new Uint8Array(n);let offset=0;for(const part of chunks){merged.set(part,offset);offset+=part.byteLength;}
  return new TextDecoder().decode(merged);
}
async function jsonRequest(url,options,fetcher=fetch) {
  const res=await fetcher(url,{...options,redirect:"error",signal:AbortSignal.timeout(12000)});
  let data;try{data=JSON.parse(await responseText(res));}catch{throw fail("invalid_response");}
  if(!res.ok)throw fail(data?.error==="invalid_grant"?"reauthorize":"provider_error");
  return data;
}
export async function refreshNamecheapToken(t,fetcher=fetch,now=Date.now()){
  if(!readOnlyScope(t.scope))throw fail("scope");
  const data=await jsonRequest(NAMECHEAP_TOKEN,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Accept":"application/json"},
    body:new URLSearchParams({grant_type:"refresh_token",client_id:t.client_id,refresh_token:t.refresh_token,resource:NAMECHEAP_RESOURCE}).toString()},fetcher);
  const scope=data.scope??t.scope;
  if(!readOnlyScope(scope)||typeof data.access_token!=="string"||!data.access_token||data.access_token.length>16000||
    String(data.token_type||"").toLowerCase()!=="bearer"||!Number.isFinite(Number(data.expires_in))||Number(data.expires_in)<=0||
    (data.refresh_token!==undefined&&(typeof data.refresh_token!=="string"||!data.refresh_token||data.refresh_token.length>16000)))throw fail("scope");
  return {...t,scope,access_token:data.access_token,refresh_token:data.refresh_token||t.refresh_token,expires_at:now+Math.min(86400,Number(data.expires_in))*1000};
}
function rpcResult(raw,id,type) {
  let candidates=[];
  if(type.includes("text/event-stream")){
    for(const event of raw.split(/\r?\n\r?\n/)){
      const data=event.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trimStart()).join("\n");
      if(data)try{candidates.push(JSON.parse(data));}catch{}
    }
  }else try{const data=JSON.parse(raw);candidates=Array.isArray(data)?data:[data];}catch{}
  const r=candidates.find(x=>x?.jsonrpc==="2.0"&&x.id===id);
  if(!r||r.error||!r.result)throw fail("rpc_error");
  return r.result;
}
async function rpcResponse(res,id){
  const type=res.headers.get("Content-Type")||"";
  if(!type.includes("text/event-stream"))return rpcResult(await responseText(res),id,type);
  if(!res.body)throw fail("rpc_error");
  const reader=res.body.getReader(),decoder=new TextDecoder();let buffer="",n=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      n+=value.byteLength;if(n>maxBody)throw fail("response_too_large");
      buffer+=decoder.decode(value,{stream:true});
      let match;
      while((match=/\r?\n\r?\n/.exec(buffer))){
        const event=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);
        const data=event.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trimStart()).join("\n");
        if(!data)continue;
        let reply;try{reply=JSON.parse(data);}catch{continue;}
        if(reply?.jsonrpc==="2.0"&&reply.id===id){
          if(reply.error||!reply.result)throw fail("rpc_error");
          return reply.result;
        }
      }
    }
    return rpcResult(buffer,id,type);
  }finally{await reader.cancel().catch(()=>{});}
}
function toolData(r){
  if(r?.isError)throw fail("tool_error");
  if(r?.structuredContent&&typeof r.structuredContent==="object")return r.structuredContent;
  const texts=(r?.content||[]).filter(x=>x?.type==="text"&&typeof x.text==="string");
  if(texts.length!==1)throw fail("tool_response");
  try{return JSON.parse(texts[0].text);}catch{throw fail("tool_response");}
}
export async function connectNamecheap(accessToken,fetcher=fetch){
  let session="",version="2025-03-26",counter=0;
  async function request(method,params,notification=false){
    const id=++counter;
    const body={jsonrpc:"2.0",method,...(notification?{}:{id}),...(params===undefined?{}:{params})};
    const res=await fetcher(NAMECHEAP_MCP,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{Authorization:"Bearer "+accessToken,"Content-Type":"application/json",Accept:"application/json, text/event-stream",
        "MCP-Protocol-Version":version,...(session?{"Mcp-Session-Id":session}:{})},body:JSON.stringify(body)});
    if(!res.ok){await res.body?.cancel();throw fail([401,403].includes(res.status)?"reauthorize":"rpc_http");}
    if(res.headers.get("Mcp-Session-Id"))session=res.headers.get("Mcp-Session-Id");
    if(notification){await res.body?.cancel();return null;}
    return rpcResponse(res,id);
  }
  const init=await request("initialize",{protocolVersion:version,capabilities:{},clientInfo:{name:"ProfitHarbor AI Bolt",version:"1.0.0"}});
  if(!["2025-03-26","2025-06-18","2025-11-25"].includes(init.protocolVersion))throw fail("protocol");
  version=init.protocolVersion;
  await request("notifications/initialized",undefined,true);
  let cursor,tools=new Set();
  for(let page=0;page<4;page++){
    const list=await request("tools/list",cursor?{cursor}:{});
    if(!Array.isArray(list.tools))throw fail("tool_list");
    for(const t of list.tools){if(!READ_TOOLS.has(t.name))throw fail("write_scope");tools.add(t.name);}
    cursor=list.nextCursor;
    if(!cursor)break;
  }
  if(cursor||!tools.has("email_search")||!tools.has("email_read"))throw fail("tool_list");
  return {
    async search(query){return toolData(await request("tools/call",{name:"email_search",arguments:{folder:"INBOX",query,page:0,count:20}}));},
    async read(folder,uid){return toolData(await request("tools/call",{name:"email_read",arguments:{folder,uid}}));}
  };
}
function address(a){return typeof a?.address==="string"?a.address.trim().toLowerCase():"";}
function sender(item,hosts){const addresses=(Array.isArray(item?.from)?item.from:[]).map(address).filter(Boolean);if(addresses.length!==1)return null;
  const from=addresses[0],host=from.split("@")[1];return host&&hosts.some(x=>host===x||host.endsWith("."+x))?from:null;}
function recipient(item){return Array.isArray(item?.to)&&item.to.some(x=>address(x)===RECIPIENT);}
function boundedText(s,n){return typeof s==="string"?s.slice(0,n):"";}
function plain(body){return boundedText(body,100000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi," ").replace(/<[^>]*>/g," ").replace(/&amp;/gi,"&").replace(/&nbsp;/gi," ").replace(/\s+/g," ").trim().slice(0,8000);}
const messageKey=item=>`namecheap:INBOX:${item.uid}:${boundedText(item.date,80)}`;
export async function fetchNamecheapMessages(accessToken,directoryHosts,{fetcher=fetch,seen=async()=>false}={}){
  const hosts=[...new Set(directoryHosts.filter(h=>typeof h==="string"&&/^[a-z0-9.-]+$/.test(h)))];
  if(!hosts.length)return [];
  const client=await connectNamecheap(accessToken,fetcher);
  const result=await client.search("Zeus One");
  if(!Array.isArray(result.items))throw fail("search_response");
  const out=[];let reads=0;
  for(const item of result.items.slice(0,20)){
    if(!recipient(item)||!sender(item,hosts)||item.folderFullName!=="INBOX"||!Number.isSafeInteger(item.uid)||item.uid<=0)continue;
    if(await seen(messageKey(item)))continue;
    if(reads++>=5)break;
    const details=await client.read(item.folderFullName,item.uid);const m=details?.message;
    if(details?.markedRead!==false)throw fail("write_scope");
    if(!m||m.uid!==item.uid||m.folderFullName!==item.folderFullName||m.date!==item.date||!recipient(m)||sender(m,hosts)!==sender(item,hosts))continue;
    const body=plain(m.body),subject=boundedText(m.subject,300);
    if(!/\bzeus\s*one\b|zeusone\.profitharborai\.com/i.test(subject+" "+body))continue;
    // MCP currently exposes From/To but not aligned DMARC verification; treat as review-only.
    out.push({messageId:messageKey(item),from:sender(m,hosts),to:RECIPIENT,
      subject,body,receivedAt:m.date||null,verifiedSender:false,sourceUid:m.uid});
  }
  return out;
}
// Credential refresh is serialized using a durable lease. Vault stores the
// token encrypted; raw credentials never leave this module or enter log records.
export function createNamecheapMailbox(db,env,{fetcher=fetch}={}){
  const boot=()=>{const v=env("BOLT_NAMECHEAP_OAUTH_BOOTSTRAP");if(!v)return "";try{return new TextDecoder().decode(Uint8Array.from(atob(v),c=>c.charCodeAt(0)));}catch{return "invalid";}};

  const configured=()=>!!boot();
  async function ensure(uid){
    const t=validateBootstrap(boot());
    await db.begin(async tx=>{
      const owner=(await tx`select is_owner from public.bolt_accounts where user_id=${uid} for update`)[0];
      if(!owner?.is_owner)throw fail("forbidden");
      const current=(await tx`select generation,vault_id,lease_until from public.bolt_growth_namecheap_mailbox where user_id=${uid} for update`)[0];
      if(current?.generation===t.generation)return;
      if(current?.lease_until&&new Date(current.lease_until).getTime()>Date.now())throw fail("busy");
      if(current?.vault_id){
        await tx`select vault.update_secret(${current.vault_id}::uuid,${JSON.stringify(t)})`;
        await tx`update public.bolt_growth_namecheap_mailbox set generation=${t.generation},status='ready',next_poll_at=now(),lease_id=null,lease_until=null,updated_at=now() where user_id=${uid}`;
      }else{
        const v=(await tx`select vault.create_secret(${JSON.stringify(t)},${"bolt-namecheap-"+uid},'Bolt read-only Namecheap OAuth credentials') as id`)[0];
        await tx`insert into public.bolt_growth_namecheap_mailbox(user_id,generation,vault_id,status) values(${uid},${t.generation},${v.id},'ready')
          on conflict(user_id) do update set generation=excluded.generation,vault_id=excluded.vault_id,status='ready',next_poll_at=now(),lease_id=null,lease_until=null,updated_at=now()`;
      }
    });
  }
  async function status(uid){
    if(!configured())return {state:"not_connected",mode:"read_only"};
    const r=(await db`select status,last_poll_at,next_poll_at from public.bolt_growth_namecheap_mailbox where user_id=${uid}`.catch(()=>[]))[0];
    return {state:r?.status||"setup_pending",mode:"read_only",lastPoll:r?.last_poll_at||null,nextPoll:r?.next_poll_at||null};
  }
  async function poll(uid,directoryHosts){
    if(!configured())throw fail("not_connected");
    await ensure(uid);
    const lease=crypto.randomUUID();
    const claimed=(await db`update public.bolt_growth_namecheap_mailbox set lease_id=${lease},lease_until=now()+interval '5 minutes',next_poll_at=now()+interval '1 hour',updated_at=now()
      where user_id=${uid} and status in ('ready','connected','unavailable') and next_poll_at<=now() and (lease_until is null or lease_until<now()) returning vault_id`)[0];
    if(!claimed)return {state:"idle",messages:[]};
    let state="unavailable",messages=[];
    try{
      const stored=(await db`select decrypted_secret from vault.decrypted_secrets where id=${claimed.vault_id}`)[0];
      let t=validateBootstrap(stored?.decrypted_secret);
      if(t.expires_at<Date.now()+120000){
        t=await refreshNamecheapToken(t,fetcher);
        // Save any rotated refresh token before doing anything else.
        const saved=await db.begin(async tx=>{
          const live=(await tx`select vault_id from public.bolt_growth_namecheap_mailbox where user_id=${uid} and lease_id=${lease} for update`)[0];
          if(!live)return false;
          await tx`select vault.update_secret(${live.vault_id}::uuid,${JSON.stringify(t)})`;return true;
        });
        if(!saved)throw fail("lease_lost");
      }
      messages=await fetchNamecheapMessages(t.access_token,directoryHosts,{fetcher,seen:async key=>!!(await db`select id from public.bolt_growth_email_events where user_id=${uid} and message_id=${key} limit 1`)[0]});
      state="connected";
    }catch(e){state=["reauthorize","scope","write_scope","invalid_bootstrap"].includes(e?.code)?"reauthorize":"unavailable";}
    const saved=await db`update public.bolt_growth_namecheap_mailbox set status=${state},last_poll_at=now(),lease_id=null,lease_until=null,updated_at=now()
      where user_id=${uid} and lease_id=${lease} returning user_id`.catch(()=>[]);
    return saved.length?{state,messages:state==="connected"?messages:[]}:{state:"idle",messages:[]};
  }
  async function disconnect(uid){
    if(!configured())return {state:"not_connected"};
    const t=validateBootstrap(boot());
    await db.begin(async tx=>{
      const owner=(await tx`select is_owner from public.bolt_accounts where user_id=${uid} for update`)[0];
      if(!owner?.is_owner)throw fail("forbidden");
      const current=(await tx`select vault_id from public.bolt_growth_namecheap_mailbox where user_id=${uid} for update`)[0];
      if(current?.vault_id)await tx`delete from vault.secrets where id=${current.vault_id}`;
      await tx`insert into public.bolt_growth_namecheap_mailbox(user_id,generation,vault_id,status) values(${uid},${t.generation},null,'disconnected')
        on conflict(user_id) do update set generation=excluded.generation,vault_id=null,status='disconnected',lease_id=null,lease_until=null,updated_at=now()`;
    });
    return {state:"disconnected"};
  }
  return {configured,status,poll,disconnect};
}
