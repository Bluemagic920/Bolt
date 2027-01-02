// Sends approved posts to PostTitan, which schedules and publishes them.
// The key stays on this server. Every post carries Bolt's own id for it, so sending twice never makes two posts.
// Bolt works without PostTitan: every failure here comes back as a message, and the post stays in Bolt.
const DOWN = "PostTitan isn't answering right now. Your post is safe in Bolt. Try again in a few minutes.";
const UNSURE = "PostTitan stopped answering before it confirmed this post. Bolt will check again and won't send it anywhere else until it knows.";
const err = (code, message, status = 400) => ({ code, message, status });
const text = (v, max) => String(v ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;

/** store: { get(uid), set(uid, key|null) }. videoBase: address of the public folder that holds each person's own videos. */
export function createPostTitan({ store, fetch: go = fetch, base = "https://posttitan.profitharborai.com", videoBase, wait = 25000 }) {
  async function call(key, method, path, body, type) {
    let r;
    try {
      r = await go(base + "/v1" + path, { method, headers: { Authorization: "Bearer " + key, ...(body !== undefined && { "Content-Type": type || "application/json" }) },
        body: body === undefined ? undefined : type ? body : JSON.stringify(body), signal: AbortSignal.timeout(type ? wait * 4 : wait), redirect: "error", ...(type?.startsWith("video/") && { duplex: "half" }) });
      const j = await r.json();
      if (r.ok) return j;
      if (r.status >= 500) throw 0;
      if (r.status === 401) throw err("posttitan_key", "PostTitan didn't accept the saved key. Create a new one in PostTitan → Integrations → API keys, and paste it in Settings.");
      throw err(r.status === 404 ? "posttitan_gone" : r.status === 409 ? "posttitan_conflict" : r.status === 429 ? "posttitan_busy" : "posttitan", text(j?.error, 400) || "PostTitan refused this.");
    } catch (e) { if (e?.code?.startsWith?.("posttitan")) throw e; throw err("posttitan_down", DOWN, 503); }
  }
  async function keyOf(uid) {
    const k = await store.get(uid);
    if (!k) throw err("posttitan_missing", "Connect PostTitan first: open Settings and paste a PostTitan API key.");
    return k;
  }
  const seen = (p) => ({ id: p.id, key: p.external_id, state: p.state, dueAt: p.due_at, accounts: (p.accounts || []).map((a) => ({ id: a.id, status: a.status, url: a.url, at: a.published_at, problem: a.problem, fix: a.fix })) });
  const byKey = async (key, ref) => (await call(key, "GET", "/posts?external_ids=" + encodeURIComponent(ref))).posts[0];
  const refOf = (v) => { const s = text(v, 150); if (!/^[\w:.-]+$/.test(s)) throw err("bad_request", "Missing post."); return s; };

  async function upload(key, uid, b) {
    const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString();
    if (b.imageB64) {
      let bytes; try { bytes = Uint8Array.from(atob(String(b.imageB64)), (c) => c.charCodeAt(0)); } catch { throw err("bad_request", "That image didn't come through."); }
      return (await call(key, "PUT", "/media?" + q({ name: "bolt.jpg", width: Number(b.width), height: Number(b.height), alt: text(b.alt, 1000) }), bytes, "image/jpeg")).id;
    }
    if (b.videoUrl) {
      const u = String(b.videoUrl), own = `${videoBase}/${uid}/`;   // only this person's own upload folder, never an address from elsewhere
      if (!u.startsWith(own) || !/^[\w-]+\.mp4$/.test(u.slice(own.length))) throw err("bad_request", "PostTitan needs an MP4 video. Make it in Chrome or Edge.");
      const v = await go(u, { redirect: "error", signal: AbortSignal.timeout(wait) }).catch(() => null);
      if (!v?.ok) throw err("bad_request", "Could not read the video. Try again.");
      return (await call(key, "PUT", "/media?" + q({ name: "bolt.mp4", width: Number(b.width), height: Number(b.height), seconds: Number(b.seconds) }), new Uint8Array(await v.arrayBuffer()), "video/mp4")).id;
    }
    return null;
  }

  async function send(uid, b) {
    const key = await keyOf(uid), ref = refOf(b.key), accounts = (Array.isArray(b.accounts) ? b.accounts : []).map(String).filter((x) => UUID.test(x)).slice(0, 20);
    if (!accounts.length) throw err("bad_request", "Pick a PostTitan account for this brand first (Brands → PostTitan).");
    const old = await byKey(key, ref), media = await upload(key, uid, b);       // nothing has been scheduled if either of these fails
    const post = { external_id: ref, text: text(b.text, 63206), link: b.link ? text(b.link, 2000) : null, link_title: text(b.linkTitle, 200), brand_id: UUID.test(b.brandId || "") ? b.brandId : null, media: media ? [media] : [],
      accounts: accounts.map((id) => ({ id })), scheduled_for: b.at ? text(b.at, 16) : null, timezone: text(b.tz, 60) || undefined, publish_now: !!b.now, draft: !!b.draft };
    const change = async (id) => {
      try { return seen(await call(key, "PUT", "/posts/" + id, post)); }
      catch (e) { const now = e.code === "posttitan_conflict" && await byKey(key, ref); if (now && now.accounts.some((a) => ["confirming", "checking", "published", "uncertain"].includes(a.status))) return { ...seen(now), started: true }; if (e.code === "posttitan_down") throw err("posttitan_unknown", UNSURE, 503); throw e; }
    };
    if (old) return change(old.id);
    for (let i = 0; ; i++) {
      try { const p = await call(key, "POST", "/posts", post); return p.duplicate ? await change(p.id) : seen(p); }
      catch (e) { if (e.code !== "posttitan_down") throw e; if (i) throw err("posttitan_unknown", UNSURE, 503); }   // asking again is safe: same id
    }
  }

  // Trusted server-only path for the marketing outbox. It never updates an
  // existing remote post and never replays an ambiguous POST. The same verified
  // bytes (not a second fetch of a mutable URL) are uploaded.
  async function sendPrepared(uid, b, media) {
    const key = await keyOf(uid), ref = refOf(b.key);
    if (!Array.isArray(b.accounts) || b.accounts.length !== 1 || !UUID.test(b.accounts[0]) ||
        !UUID.test(b.brandId || "") || !b.at || b.tz !== "America/Phoenix" || b.now || b.draft ||
        !(media?.bytes instanceof Uint8Array) || !["image/jpeg", "video/mp4"].includes(media.kind)) {
      throw err("bad_request", "Invalid prepared marketing post.");
    }
    const old = await byKey(key, ref);
    if (old) return seen(old);
    const params = new URLSearchParams({name:media.kind==="image/jpeg"?"bolt.jpg":"bolt.mp4",
      width:String(media.width),height:String(media.height)});
    if(media.kind==="video/mp4")params.set("seconds",String(media.seconds));
    else params.set("alt",text(media.alt,1000));
    const uploaded = await call(key, "PUT", "/media?" + params, media.bytes, media.kind);
    if(!uploaded?.id)throw err("posttitan_unknown", UNSURE, 503);
    const post = {external_id:ref,text:text(b.text,63206),link:text(b.link,2000),brand_id:b.brandId,
      media:[uploaded.id],accounts:[{id:b.accounts[0]}],scheduled_for:text(b.at,16),timezone:"America/Phoenix",
      publish_now:false,draft:false};
    // At most one create attempt. The outbox reconciles external_id after any
    // uncertain result; neither Buffer nor a second create is used.
    try { return seen(await call(key,"POST","/posts",post)); }
    catch(e){if(e?.code==="posttitan_down")throw err("posttitan_unknown",UNSURE,503);throw e;}
  }

  const actions = {
    async set_key(uid, b) {
      const key = text(b.key, 200);
      if (!key) { await store.set(uid, null); return { ok: true }; }
      if (!/^pt_[\w-]{43}$/.test(key)) throw err("posttitan_key", "That isn't a PostTitan key. It starts with pt_.");
      const me = await call(key, "GET", "/me");
      if (me.program !== "bolt") throw err("posttitan_key", "That key belongs to another program. In PostTitan, create a key and name the program Bolt.");
      if (me.permission === "read") throw err("posttitan_key", "That key can only read. Create one that can schedule posts or create drafts.");
      await store.set(uid, key); return { ok: true, me };
    },
    async setup(uid) { const k = await keyOf(uid), [me, a, b] = await Promise.all([call(k, "GET", "/me"), call(k, "GET", "/accounts"), call(k, "GET", "/brands")]); return { me, accounts: a.accounts, brands: b.brands }; },
    async add_brand(uid, b) { let site = null; try { const u = new URL(b.website); if (u.protocol === "https:") site = u.href; } catch { /* no website */ } return call(await keyOf(uid), "POST", "/brands", { name: text(b.name, 120), website: site }); },
    send,
    async status(uid, b) {
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((x) => UUID.test(x)).slice(0, 100);
      return ids.length ? (await call(await keyOf(uid), "GET", "/posts?ids=" + ids.join(","))).posts.map(seen) : [];
    },
    /** Finds a post by Bolt's id, for when an answer was lost. */
    async find(uid, b) { const p = await byKey(await keyOf(uid), refOf(b.key)); return p ? seen(p) : null; },
    async remove(uid, b) {
      const key = await keyOf(uid), id = UUID.test(b.id || "") ? b.id : (await byKey(key, refOf(b.key)))?.id;
      if (!id) return { ok: true, gone: true };
      if (!(await call(key, "GET", "/posts?ids=" + id)).posts.length) return { ok: true, gone: true };
      await call(key, "DELETE", "/posts/" + id); return { ok: true };
    },
  };
  return { sendPrepared, handle(uid, body) {
    const f = actions[String(body.action || "").replace(/^pt_/, "")];
    if (!f || !Object.hasOwn(actions, String(body.action).slice(3))) throw err("bad_request", "Unknown action.");
    return f(uid, body);
  } };
}
