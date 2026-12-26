# Countryballs Aurora — Roblox Group Archive

Archive of Roblox group **10608653**, with an hourly sync.

## Contents

- `group.json` — group metadata and export counts.
- `roles.json` — role IDs, names, rank values, and permission data returned by Roblox.
- `members/members.json` — member IDs, usernames, display names, assigned role IDs/names/ranks, and join dates.
- `members/members.csv` — spreadsheet-friendly member list.

## Run the archive

1. Create a Roblox Open Cloud API key with read access to the target group's group data (the `group:read` permission/scope).
2. In this GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret**.
3. Name the secret `ROBLOX_API_KEY` and paste the Roblox API key as its value.
4. Open **Actions → Archive Roblox Group → Run workflow**.

The workflow uses GitHub Actions' automatically provided `GITHUB_TOKEN` to commit the results. You do **not** need to create a GitHub personal access token.

## Sync (every hour)

The action **Sync Roblox Group** compares the group with the last known list. It uses the same `ROBLOX_API_KEY` secret. The archive above is never changed by it.

- `changes/left.txt` — no longer in the group. Roblox does not say if someone left, was removed, or the account is gone.
- `changes/joined.txt` — new members.
- `changes/roles.txt` — roles before and after.
- `live/members.txt` — everyone in the group now, with role IDs.
- `live/ranks.txt` — the same without names. The Godot account-link worker reads this file, so **whoever can edit this repository can hand out ranks in the game**.

If Roblox sends an incomplete answer, or a lot of members would be gone at once, nothing is saved and the action shows an error. If it is really true: **Actions → Sync Roblox Group → Run workflow** with *Big change* on.

GitHub only starts the hourly sync when this file is on the `main` branch.

## Important limitations

- The Roblox API key is a **Roblox** credential, not a GitHub key. Never put it in a committed file.
- Membership pagination is followed until Roblox returns no next-page token.
- The exporter compares the number of retrieved membership records with the group's reported member count. Investigate any mismatch before treating the archive as complete.
- Usernames and display names are looked up in batches after membership retrieval. Deleted, inaccessible, or otherwise unresolved accounts may have blank profile fields.
- Join dates come from membership `createTime`. Account creation dates are not included in this export.
- Roblox may restrict membership visibility or API access. A 403 response means the export cannot proceed with the current key/access settings.
- This repository is public. All archived member data committed here will be publicly downloadable. Keep a separate local backup as well.

## Group

https://www.roblox.com/communities/10608653/Countryballs-Aurora
