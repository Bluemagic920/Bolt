import test from "node:test";
import assert from "node:assert/strict";
import { createPostTitan } from "../supabase/functions/bolt-api/posttitan.mjs";
const KEY = "pt_" + "k".repeat(43), A = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";
const reply = (status, body) => new Response(JSON.stringify(body), { status });
// A small stand-in for PostTitan. The two real programs are tested together in PostTitan's own repository.
function setup({ on = () => null, key = KEY, me = { program: "bolt", permission: "publish" } } = {}) {
  const calls = [], posts = new Map(), saved = new Map(key ? [["u1", key]] : []);
  const go = async (url, o = {}) => {
    const path = String(url).replace("https://pt.test/v1", ""), m = o.method || "GET"; calls.push(m + " " + path.split("?")[0]); const special = await on(m, path, o, posts); if (special) return special;
    if (path === "/me") return reply(200, me); if (m === "PUT" && path.startsWith("/media")) return reply(201, { id: "33333333-3333-4333-8333-333333333333" });
    if (m === "POST" && path === "/posts") { const b = JSON.parse(o.body), old = posts.get(b.external_id); if (old) return reply(200, { ...old, duplicate: true }); const p = { ...b, id: P, state: b.draft ? "draft" : "scheduled", accounts: b.accounts.map((a) => ({ ...a, status: b.draft ? "draft" : "queued" })) }; posts.set(b.external_id, p); return reply(200, { ...p, duplicate: false }); }
    if (m === "PUT") { const b = JSON.parse(o.body); posts.set(b.external_id, { ...posts.get(b.external_id), text: b.text }); return reply(200, posts.get(b.external_id)); }
    if (path.startsWith("/posts?external_ids=")) { const p = posts.get(decodeURIComponent(path.split("=")[1])); return reply(200, { posts: p ? [p] : [] }); }
    if (path.startsWith("/posts?ids=")) return reply(200, { posts: [...posts.values()].filter((p) => path.includes(p.id)) });
    if (m === "DELETE") { posts.clear(); return reply(200, { ok: true }); }
    return reply(404, { error: "Not found" });
  };
  return { calls, posts, saved, pt: createPostTitan({ fetch: go, base: "https://pt.test", videoBase: "https://media.test/bolt-media", wait: 200, store: { get: async (u) => saved.get(u) ?? null, set: async (u, k) => { saved.set(u, k); } } }) };
}
const send = (x = {}) => ({ action: "pt_send", key: "post:p1", text: "Hi", accounts: [A], at: "2031-01-01T10:00", tz: "America/Phoenix", ...x });
const code = (c) => (e) => e.code === c;

test("only a PostTitan key made for Bolt that can write is saved", async () => {
  const s = setup({ key: null }); await assert.rejects(s.pt.handle("u1", { action: "pt_set_key", key: "hello" }), code("posttitan_key")); assert.equal(s.calls.length, 0);
  await s.pt.handle("u1", { action: "pt_set_key", key: KEY }); assert.equal(s.saved.get("u1"), KEY); await s.pt.handle("u1", { action: "pt_set_key", key: "" }); assert.equal(s.saved.get("u1"), null);
  for (const me of [{ program: "genesis", permission: "publish" }, { program: "bolt", permission: "read" }]) { const x = setup({ key: null, me }); await assert.rejects(x.pt.handle("u1", { action: "pt_set_key", key: KEY }), code("posttitan_key")); assert.equal(x.saved.get("u1"), undefined); }
});
test("sending twice updates the same post", async () => {
  const s = setup(), a = await s.pt.handle("u1", send({ imageB64: btoa("img"), width: 1080, height: 1080 })), b = await s.pt.handle("u1", send({ text: "Changed" })); assert.equal(a.id, b.id); assert.equal(s.posts.size, 1); assert.equal(s.posts.get("post:p1").text, "Changed"); assert.ok(s.calls.includes("PUT /media"));
});
test("one lost answer is settled by asking again; two are reported as unknown, not as failed", async () => {
  let n = 0; const save = (o, posts) => { const b = JSON.parse(o.body); posts.set(b.external_id, { ...b, id: P, state: "scheduled" }); };
  const once = setup({ on: (m, p, o, posts) => { if (m === "POST" && !n++) { save(o, posts); throw new Error("cut"); } } }); assert.equal((await once.pt.handle("u1", send())).id, P); assert.equal(once.posts.size, 1);
  const never = setup({ on: (m) => { if (m === "POST") throw new Error("cut"); } }); await assert.rejects(never.pt.handle("u1", send()), code("posttitan_unknown"));
});
test("PostTitan down, broken or refusing gives a clear message", async () => {
  await assert.rejects(setup({ on: () => { throw new Error("x"); } }).pt.handle("u1", send()), code("posttitan_down")); await assert.rejects(setup({ on: () => new Response("<html>", { status: 502 }) }).pt.handle("u1", send()), code("posttitan_down"));
  const awake = setTimeout(() => {}, 2000);   // the module's own timer does not keep Node running
  await assert.rejects(setup({ on: (m, p, o) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("timeout")))) }).pt.handle("u1", { action: "pt_setup" }), code("posttitan_down")); clearTimeout(awake);
});
test("a revoked key, a missing key and unknown actions are refused", async () => {
  await assert.rejects(setup({ on: () => reply(401, { error: "no" }) }).pt.handle("u1", send()), code("posttitan_key")); await assert.rejects(setup({ key: null }).pt.handle("u1", send()), code("posttitan_missing"));
  for (const action of ["pt_nope", "pt_constructor", "pt_toString"]) assert.throws(() => setup().pt.handle("u1", { action }), code("bad_request"));
});
test("a video is read only from the sender's own upload folder", async () => {
  const s = setup({ on: (m, p) => p.startsWith("https://media.test") ? new Response("vid") : null }); for (const u of ["http://169.254.169.254/x.mp4", "https://media.test/bolt-media/u2/a.mp4", "https://media.test/bolt-media/u1/../u2/a.mp4", "https://media.test/bolt-media/u1/a.webm"]) await assert.rejects(s.pt.handle("u1", send({ videoUrl: u })), code("bad_request"));
  assert.ok(!s.calls.some((c) => /169|media\.test/.test(c))); await s.pt.handle("u1", send({ videoUrl: "https://media.test/bolt-media/u1/a.mp4" })); assert.ok(s.calls.includes("PUT /media"));
});
test("removing a post that is already gone is fine", async () => { const s = setup(); assert.equal((await s.pt.handle("u1", { action: "pt_remove", key: "post:none" })).gone, true); await s.pt.handle("u1", send()); await s.pt.handle("u1", { action: "pt_remove", key: "post:p1" }); assert.equal(s.posts.size, 0); });
