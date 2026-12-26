import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = path.resolve("scripts/sync.mjs");

test("sync against a fake Roblox", async (t) => {
  const G = "groups/10608653";
  let members = [];
  let reported = null, failOnce = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (data, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/users") return send({ data: [{ id: 900, name: "NewKid" }] });
    if (req.headers["x-api-key"] !== "k") return send({}, 401);
    if (failOnce) { failOnce = false; return send({}, 429); }
    if (url.pathname.endsWith("/roles")) return send({ groupRoles: [["1", "Member", 1], ["10", "Suspended", 10], ["50", "Respected Staff", 50]].map(([id, displayName, rank]) => ({ path: `${G}/roles/${id}`, id, displayName, rank })) });
    if (url.pathname.endsWith("/memberships")) {
      const from = Number(url.searchParams.get("pageToken") || 0);
      const page = members.slice(from, from + 100);
      return send({ groupMemberships: page.map(([id, roles]) => ({ user: `users/${id}`, role: `${G}/roles/${roles[0]}`, roles: roles.map((r) => `${G}/roles/${r}`) })), nextPageToken: from + 100 < members.length ? String(from + 100) : "" });
    }
    send({ memberCount: reported ?? members.length });
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${server.address().port}`;
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "sync-"));
  const start = Array.from({ length: 300 }, (_, i) => [String(1000 + i), ["1"]]);
  await fs.mkdir(path.join(cwd, "members"));
  await fs.writeFile(path.join(cwd, "members/members.json"), JSON.stringify({ members: start.map(([id, roleIds]) => ({ userId: Number(id), username: `u${id}`, roleIds })) }));
  await fs.writeFile(path.join(cwd, "roles.json"), JSON.stringify({ roles: [] }));
  const go = (env = {}) => run("node", [script], { cwd, env: { ...process.env, ROBLOX_API: at, ROBLOX_USERS: `${at}/users`, ROBLOX_API_KEY: "k", RETRY_WAIT_MS: "1", ...env } });
  const text = (f) => fs.readFile(path.join(cwd, f), "utf8");

  members = start.slice(1).map((m) => [...m]);              // 1000 left
  members[0] = ["1001", ["10", "1"]];                       // suspended
  members.push(["900", ["1"]]);                             // joined
  failOnce = true;
  await go();
  assert.match(await text("changes/left.txt"), /\| u1000 \| 1000 \| Member \(1\)/);
  assert.match(await text("changes/joined.txt"), /\| NewKid \| 900 \|/);
  assert.match(await text("changes/roles.txt"), /u1001 \| 1001 \| Member \(1\) -> Suspended \(10\), Member \(1\)/);
  const ranks = await text("live/ranks.txt");
  assert.match(ranks, /\n1001\t0,1\n/);
  assert.doesNotMatch(ranks, /NewKid/);

  await go();                                               // no news: no file changes at all
  assert.equal(await text("live/ranks.txt"), ranks);
  assert.equal((await text("changes/left.txt")).trim().split("\n").length, 2);

  reported = 300; members = members.slice(0, 20);           // Roblox sends half an answer
  await assert.rejects(go(), /Nothing was saved/);
  assert.equal(await text("live/ranks.txt"), ranks);
  reported = 20;
  await assert.rejects(go(), /would be gone at once/);
  await go({ ALLOW_BIG_CHANGE: "yes" });
  assert.equal((await text("changes/left.txt")).trim().split("\n").length, 282);
  await assert.rejects(go({ ROBLOX_API_KEY: "wrong" }), /401/);
});
