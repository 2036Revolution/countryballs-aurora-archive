import fs from "node:fs/promises";
import path from "node:path";

const GROUP_ID = process.env.GROUP_ID || "10608653";
const API_KEY = process.env.ROBLOX_API_KEY;

if (!API_KEY) {
  throw new Error(
    "Missing ROBLOX_API_KEY. Add a Roblox Open Cloud API key as a GitHub Actions repository secret."
  );
}

const API_ROOT = "https://apis.roblox.com/cloud/v2";
const USER_BATCH_URL = "https://users.roblox.com/v1/users";
const OUTPUT_DIR = "members";

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "x-api-key": API_KEY,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });

  const bodyText = await response.text();
  let body;
  try {
    body = bodyText ? JSON.parse(bodyText) : {};
  } catch {
    throw new Error(`Non-JSON response (${response.status}) from ${url}: ${bodyText.slice(0, 300)}`);
  }

  if (!response.ok) {
    throw new Error(`Roblox API ${response.status} for ${url}: ${JSON.stringify(body).slice(0, 800)}`);
  }
  return body;
}

async function listAll(endpoint, collectionKey) {
  const all = [];
  let pageToken = "";

  do {
    const url = new URL(`${API_ROOT}/groups/${GROUP_ID}/${endpoint}`);
    url.searchParams.set("maxPageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const page = await requestJson(url);
    const items = page[collectionKey];
    if (!Array.isArray(items)) {
      throw new Error(`Unexpected ${collectionKey} response from ${url}: ${JSON.stringify(page).slice(0, 800)}`);
    }

    all.push(...items);
    pageToken = page.nextPageToken || "";
    console.log(`${endpoint}: retrieved ${all.length} records`);
  } while (pageToken);

  return all;
}

function idFromResource(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/\/(\d+)$/);
  return match ? match[1] : null;
}

function getRoleIds(membership) {
  const values = [];

  // Keep compatibility with both the single-role field and multi-role response variants.
  if (membership.role) values.push(membership.role);
  for (const key of ["roles", "assignedRolesets", "assignedRoleSets", "roleSets"]) {
    if (Array.isArray(membership[key])) values.push(...membership[key]);
  }

  return [...new Set(values.map(value => {
    if (typeof value === "string") return idFromResource(value) || value;
    if (value && typeof value === "object") {
      return String(value.roleId ?? value.id ?? idFromResource(value.path) ?? "");
    }
    return "";
  }).filter(Boolean))];
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return '"' + text.replaceAll('"', '""') + '"';
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchUserProfiles(userIds) {
  const profiles = new Map();
  const uniqueIds = [...new Set(userIds.map(String))];
  const batchSize = 100;
  const minimumDelayMs = 2000;
  let completed = 0;

  for (let i = 0; i < uniqueIds.length; i += batchSize) {
    const batch = uniqueIds.slice(i, i + batchSize);
    let result;

    // Retry temporary rate limits and server errors instead of losing this export.
    for (let attempt = 0; attempt < 9; attempt++) {
      const response = await fetch(USER_BATCH_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userIds: batch.map(Number), excludeBannedUsers: false }),
      });

      const bodyText = await response.text();
      try {
        result = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        throw new Error(`Non-JSON response (${response.status}) from Users API: ${bodyText.slice(0, 300)}`);
      }

      if (response.ok) break;

      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === 8) {
        throw new Error(`Users API ${response.status}: ${JSON.stringify(result).slice(0, 800)}`);
      }

      const retryAfter = Number(response.headers.get("retry-after"));
      const backoffMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : Math.min(120000, 5000 * (2 ** attempt));
      const jitterMs = Math.floor(Math.random() * 1000);
      console.log(`Users API returned ${response.status}; retry ${attempt + 1}/8 in ${Math.ceil((backoffMs + jitterMs) / 1000)}s`);
      await sleep(backoffMs + jitterMs);
    }

    for (const user of result.data || []) profiles.set(String(user.id), user);
    completed += batch.length;
    console.log(`User profiles: ${Math.min(completed, uniqueIds.length)}/${uniqueIds.length}`);

    if (i + batchSize < uniqueIds.length) await sleep(minimumDelayMs);
  }

  return profiles;
}

const timestamp = new Date().toISOString();
console.log(`Starting archive for Roblox group ${GROUP_ID}`);

const [group, rawRoles, memberships] = await Promise.all([
  requestJson(`${API_ROOT}/groups/${GROUP_ID}`),
  listAll("roles", "groupRoles"),
  listAll("memberships", "groupMemberships"),
]);

const roles = rawRoles.map(role => ({
  id: String(role.id ?? idFromResource(role.path) ?? ""),
  name: role.displayName ?? role.name ?? "",
  rank: role.rank ?? null,
  memberCount: role.memberCount ?? null,
  description: role.description ?? null,
  permissions: role.permissions ?? null,
  path: role.path ?? null,
}));

const roleById = new Map(roles.map(role => [role.id, role]));
const userIds = memberships
  .map(item => idFromResource(item.user))
  .filter(Boolean);

console.log(`Membership records: ${memberships.length}; unique users: ${new Set(userIds).size}`);
const profiles = await fetchUserProfiles(userIds);

const members = memberships.map(item => {
  const userId = idFromResource(item.user);
  const profile = profiles.get(userId) || {};
  const roleIds = getRoleIds(item);
  const memberRoles = roleIds.map(id => roleById.get(id) || { id, name: null, rank: null });

  return {
    userId: userId ? Number(userId) : null,
    username: profile.name ?? null,
    displayName: profile.displayName ?? null,
    roleIds,
    roleNames: memberRoles.map(role => role.name),
    roleRanks: memberRoles.map(role => role.rank),
    roles: memberRoles,
    joinedAt: item.createTime ?? null,
    membershipId: idFromResource(item.path),
  };
}).sort((a, b) => (a.username || "").localeCompare(b.username || ""));

const unresolvedProfiles = members.filter(member => !member.username).length;
const groupOutput = {
  archivedAt: timestamp,
  groupId: Number(GROUP_ID),
  name: group.name ?? null,
  description: group.description ?? null,
  memberCountReported: group.memberCount ?? null,
  owner: group.owner ?? null,
  source: "Roblox Open Cloud Groups API",
  retrievedMembershipRecords: memberships.length,
  uniqueUserIds: new Set(userIds).size,
  profilesNotResolved: unresolvedProfiles,
  completenessNote: "This archive records every membership page returned by Roblox during this run. Compare retrievedMembershipRecords with memberCountReported; do not assume completeness if they differ.",
};

await fs.mkdir(OUTPUT_DIR, { recursive: true });
await fs.writeFile("group.json", JSON.stringify(groupOutput, null, 2) + "\n");
await fs.writeFile("roles.json", JSON.stringify({ archivedAt: timestamp, groupId: Number(GROUP_ID), roles }, null, 2) + "\n");
await fs.writeFile(path.join(OUTPUT_DIR, "members.json"), JSON.stringify({
  archivedAt: timestamp,
  groupId: Number(GROUP_ID),
  count: members.length,
  members,
}, null, 2) + "\n");

const columns = ["userId", "username", "displayName", "roleIds", "roleNames", "roleRanks", "joinedAt", "membershipId"];
const csv = [
  columns.map(csvCell).join(","),
  ...members.map(member => columns.map(column => {
    const value = Array.isArray(member[column]) ? member[column].join(" | ") : member[column];
    return csvCell(value);
  }).join(",")),
].join("\n") + "\n";
await fs.writeFile(path.join(OUTPUT_DIR, "members.csv"), csv);

console.log("Archive export finished.");
console.log(JSON.stringify({
  membershipRecords: memberships.length,
  uniqueUsers: new Set(userIds).size,
  profilesNotResolved: unresolvedProfiles,
  roles: roles.length,
  reportedMemberCount: group.memberCount ?? null,
}, null, 2));
