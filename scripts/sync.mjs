// Keeps live/ the same as the Roblox group, and writes down who left, who joined and whose roles changed.
// The first run starts from the archive in members/members.json. That archive itself is never changed here.
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

const GROUP_ID = process.env.GROUP_ID || "10608653";
const API = process.env.ROBLOX_API || "https://apis.roblox.com/cloud/v2";
const USERS = process.env.ROBLOX_USERS || "https://users.roblox.com/v1/users";
const WAIT = Number(process.env.RETRY_WAIT_MS || 5000);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const tail = (value) => /(\d+)$/.exec(String(value ?? ""))?.[1] ?? "";
const clean = (text) => String(text ?? "").replace(/[\t\r\n]+/g, " ").trim();

export function roleIdsOf(membership) {
  const found = membership.role ? [membership.role] : [];
  for (const key of ["roles", "assignedRolesets", "assignedRoleSets", "roleSets"]) {
    if (Array.isArray(membership[key])) found.push(...membership[key]);
  }
  return [...new Set(found.map((r) => tail(typeof r === "object" && r ? r.roleId ?? r.id ?? r.path : r)).filter(Boolean))].sort();
}

async function ask(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    let problem;
    try {
      const response = await fetch(url, options);
      if (response.ok) return await response.json();
      problem = `Roblox answered ${response.status} for ${new URL(url).pathname}`;
      if (response.status !== 429 && response.status < 500) throw Object.assign(new Error(problem), { final: true });
    } catch (error) {
      if (error.final) throw error;
      problem ??= error.message;
    }
    if (attempt >= 5) throw new Error(problem);
    await sleep(WAIT * 2 ** attempt);
  }
}

async function everyPage(what, key, apiKey) {
  const all = [];
  let token = "";
  do {
    const url = new URL(`${API}/groups/${GROUP_ID}/${what}`);
    url.searchParams.set("maxPageSize", what === "roles" ? "20" : "100");
    if (token) url.searchParams.set("pageToken", token);
    const page = await ask(url, { headers: { "x-api-key": apiKey } });
    if (!Array.isArray(page[key])) throw new Error(`Roblox sent no ${key}`);
    all.push(...page[key]);
    token = page.nextPageToken || "";
  } while (token);
  return all;
}

/** Map of user ID -> { name, roles: [role IDs] } */
export function parseMembers(text) {
  const members = new Map();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [id, roles, name] = line.split("\t");
    members.set(id, { name: name || "", roles: roles ? roles.split(",") : [] });
  }
  return members;
}

export function compare(before, after) {
  const left = [], joined = [], changed = [];
  for (const [id, member] of before) if (!after.has(id)) left.push([id, member]);
  for (const [id, member] of after) {
    const old = before.get(id);
    if (!old) joined.push([id, member]);
    else if (old.roles.join() !== member.roles.join()) changed.push([id, old, member]);
  }
  return { left, joined, changed };
}

/** A broken answer from Roblox must never look like a thousand people leaving. */
export function looksWrong(before, after, reported) {
  if (after.size === 0) return "Roblox sent no members";
  if (reported && after.size < reported * 0.98) return `Roblox says there are ${reported} members but sent only ${after.size}`;
  const gone = [...before.keys()].filter((id) => !after.has(id)).length;
  if (gone > Math.max(200, before.size * 0.05)) return `${gone} members would be gone at once`;
  return "";
}

const read = (path) => fs.readFile(path, "utf8").catch((error) => { if (error.code === "ENOENT") return null; throw error; });

async function addLines(path, title, lines) {
  if (!lines.length && (await read(path)) !== null) return;
  const old = (await read(path)) ?? `# ${title}\n`;
  await fs.writeFile(path, old + lines.map((l) => l + "\n").join(""));
}

export async function main() {
  const apiKey = process.env.ROBLOX_API_KEY;
  if (!apiKey) throw new Error("The secret ROBLOX_API_KEY is missing.");
  const now = new Date().toISOString();

  const [group, rawRoles, rawMembers] = [
    await ask(`${API}/groups/${GROUP_ID}`, { headers: { "x-api-key": apiKey } }),
    await everyPage("roles", "groupRoles", apiKey),
    await everyPage("memberships", "groupMemberships", apiKey),
  ];
  const roles = new Map(rawRoles.map((r) => [tail(r.id ?? r.path), { name: clean(r.displayName ?? r.name), rank: Number(r.rank) || 0 }]));

  // Names of roles that no longer exist are still needed for the logs
  const oldRoles = new Map(roles);
  const archiveRoles = JSON.parse((await read("roles.json")) || '{"roles":[]}').roles;
  for (const r of archiveRoles) if (!oldRoles.has(String(r.id))) oldRoles.set(String(r.id), { name: clean(r.name), rank: r.rank ?? 0 });

  const liveText = await read("live/members.txt");
  let before;
  if (liveText !== null) before = parseMembers(liveText);
  else {
    const archive = JSON.parse((await read("members/members.json")) || '{"members":[]}').members;
    before = new Map(archive.map((m) => [String(m.userId), { name: clean(m.username), roles: m.roleIds.map(String).sort() }]));
  }

  const after = new Map();
  for (const m of rawMembers) {
    const id = tail(m.user);
    if (!id) continue;
    const has = after.get(id)?.roles ?? [];
    after.set(id, { name: before.get(id)?.name ?? "", roles: [...new Set([...has, ...roleIdsOf(m)])].sort() });
  }

  const wrong = looksWrong(before, after, Number(group.memberCount) || 0);
  if (wrong && process.env.ALLOW_BIG_CHANGE !== "yes") throw new Error(`Nothing was saved: ${wrong}. If this is really true, run the action by hand with "big change" on.`);

  const nameless = [...after].filter(([, m]) => !m.name).map(([id]) => id);
  for (let i = 0; i < nameless.length; i += 100) {
    try {
      const got = await ask(USERS, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userIds: nameless.slice(i, i + 100).map(Number), excludeBannedUsers: false }) });
      for (const user of got.data || []) if (after.has(String(user.id))) after.get(String(user.id)).name = clean(user.name);
    } catch (error) { console.log(`No usernames this time (${error.message}). The next run tries again.`); break; }
    if (i + 100 < nameless.length) await sleep(WAIT / 2);
  }

  const { left, joined, changed } = compare(before, after);
  const say = (ids) => ids.map((id) => oldRoles.get(id) ?? { name: `role ${id}`, rank: 0 }).sort((a, b) => b.rank - a.rank).map((r) => `${r.name} (${r.rank})`).join(", ") || "no role";
  const who = (id, m) => `${now.slice(0, 16).replace("T", " ")} UTC | ${m.name || "unknown name"} | ${id}`;

  await fs.mkdir("live", { recursive: true });
  await fs.mkdir("changes", { recursive: true });
  await addLines("changes/left.txt", "No longer in the group: left, was removed, or the account is gone. Time | username | user ID | roles they had", left.map(([id, m]) => `${who(id, m)} | ${say(m.roles)}`));
  await addLines("changes/joined.txt", "Joined the group. Time | username | user ID | roles", joined.map(([id, m]) => `${who(id, m)} | ${say(m.roles)}`));
  await addLines("changes/roles.txt", "Roles changed. Time | username | user ID | before -> after", changed.map(([id, old, m]) => `${who(id, m)} | ${say(old.roles)} -> ${say(m.roles)}`));

  const ids = [...after.keys()].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const membersText = "# user ID, role IDs, username\n" + ids.map((id) => `${id}\t${after.get(id).roles.join(",")}\t${after.get(id).name}\n`).join("");

  // ranks.txt is what the account-link worker reads: small, and no names
  const order = [...roles.keys()];
  const body = order.map((id, i) => `role ${i}\t${roles.get(id).rank}\t${roles.get(id).name}\n`).join("")
    + "members\n" + ids.map((id) => `${id}\t${after.get(id).roles.map((r) => order.indexOf(r)).filter((i) => i >= 0).join(",")}\n`).join("");
  const oldRanks = await read("live/ranks.txt");
  const oldBody = oldRanks?.split("\n").slice(2).join("\n");
  const oldTime = Date.parse(/^updated (.*)$/m.exec(oldRanks ?? "")?.[1] ?? "") || 0;
  const news = membersText !== liveText || body !== oldBody;

  // With no news the time is only refreshed every 12 hours, so the repository does not fill up with empty commits
  if (news || Date.now() - oldTime > 12 * 3600e3) {
    await fs.writeFile("live/members.txt", membersText);
    await fs.writeFile("live/ranks.txt", `group ${GROUP_ID}\nupdated ${now}\n${body}`);
  }
  console.log(`${after.size} members, ${left.length} left, ${joined.length} joined, ${changed.length} role changes.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
