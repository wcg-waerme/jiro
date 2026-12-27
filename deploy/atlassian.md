# Optional Atlassian sign-in and shared views

An administrator registers one integration for an internal deployment with one Jira Cloud site and one HTTPS origin. Open **?** on the sign-in page at the public Jiro address for a step-by-step guide with a copyable callback, scopes and environment template. The guide never accepts secrets or writes configuration. Only the operator can enable sign-in through the protected deployment environment.

Users choose **Continue with Atlassian**. API tokens remain available to accounts that have not switched. Token-only installations keep their existing form.

Set `JIRO_PRIVACY_NOTICE_URL` and `JIRO_TERMS_URL` to the approved HTTPS documents for this deployment. Both URLs are visible before sign-in. Use stable addresses without credentials, query strings, fragments or private sharing tokens. Jiro omits each missing or invalid link independently. Check **Privacy notice** and **Terms of use** on the sign-in page and in the workspace menu after signing in. The links do not record acceptance.

This guide covers an internally operated instance with [its own callback URL](https://community.developer.atlassian.com/t/3l0-app-for-customer-with-diffrent-urls/92967/2). For a service offered to customers, follow [Atlassian's 3LO requirements](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). Atlassian calls for a single distributable integration and warns against collecting customers’ API tokens or asking them to register individual apps.

## Configure each deployment

Production sign-in can go live independently of a development sandbox. Keep both instances on the same reviewed release. Give the sandbox a separate origin, OAuth app, cookie secret, data directory and Jira host. If they share a proxy network, replace the sandbox's `jiro-web` alias with a unique one. Check the effective routing and host restrictions on both instances before any write tests. Use only synthetic data in the sandbox.

1. Save the current deployment settings for rollback. Set `ORIGIN` to the HTTPS address of Jiro without a trailing slash. Set `JIRO_OAUTH_SITE` to the exact Jira origin, such as `https://example.atlassian.net`, and include that hostname in `JIRO_HOSTS`, such as `example.atlassian.net`. Retain other explicitly approved hosts if this instance already serves other Jira sites. Keep the existing stable, random `JIRO_SECRET` of at least 32 characters. Generate a separate one for a new instance.
2. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/), select **Create → OAuth 2.0 integration**. Under **Authorization**, configure OAuth 2.0 (3LO) with the exact callback `https://<app-host>/api/oauth/callback` on your Jiro origin. Under **Permissions**, add the APIs and scopes below. Check the [requested list](../src/lib/shared/jira/oauth.ts) against your console, especially the granular user preference scopes.
3. From **Settings**, supply the client ID and secret as `JIRO_OAUTH_CLIENT_ID` and `JIRO_OAUTH_CLIENT_SECRET` in the protected deployment environment. Keep secrets out of the checkout. Redact callback queries, authorization headers and cookies from logs.
4. Set `JIRO_DATA_PATH` to an existing absolute path outside the checkout, writable only by the container's node user (UID 1000, directory mode 0700). Apply [the OAuth overlay](compose.oauth.yaml) after the [base file](../compose.production.yaml). Without Compose, set `JIRO_DATA_DIR` to the writable directory in the container. Use a single application process with a persistent local filesystem. Keep this directory outside the web root.
5. Before changing distribution, review [personal data reporting](privacy.md). The optional worker tracks OAuth grant subjects, including former sessions, and live structured subjects in the optional content cache. It limits downloaded data on updated clients. Do not attest to reporting for an entire deployment until every retained data source has been assessed.
6. Restrict access to Jiro to the intended audience. Initially only the app owner can authorize it. To allow other accounts, [enable sharing under **Distribution**](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/#distributing-your-oauth-2-0--3lo--apps). Choose **Sharing within organization** where available for internal use. Keep the installation access group restricted to the approved users and verify their individual Jira permissions. Leave an owner-only test integration private. No public Marketplace listing is needed. Complete any data-handling declarations only after checking the actual deployment.
7. Confirm that `GET /api/oauth` returns the intended site. A null site means OAuth is disabled. Choose **Continue with Atlassian** and verify the site, account and read access in a browser and the installed web app. The callback must return to the same browser profile. Authorizing an additional site in Atlassian must never change the selected site.

| Purpose | Requested access |
| --- | --- |
| Identity, issues, filters and files | `read:jira-user`, `read:jira-work`, `write:jira-work` |
| [Personal preferences](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/) including multipart cleanup | `read:user-configuration:jira`, `write:user-configuration:jira`, `delete:user-configuration:jira` |
| [Boards and sprints](https://developer.atlassian.com/cloud/jira/software/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:project:jira`, `read:issue-details:jira`, `read:jql:jira`, `read:board-scope:jira-software`, `read:board-scope.admin:jira-software`, `write:board-scope:jira-software`, `read:sprint:jira-software`, `write:sprint:jira-software`, `write:issue:jira-software` |
| [Space role membership](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-project-role-actors/) including adding and removing actors | `read:project:jira`, `read:user:jira`, `read:group:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project-role:jira`, `write:project-role:jira`, `delete:project-role:jira` |
| [Service requests](https://developer.atlassian.com/cloud/jira/service-desk/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:servicedesk-request`, `write:servicedesk-request` |
| Rotating refresh tokens | `offline_access` |

Existing integrations need the new role and JQL scopes in the console. Sign in with Atlassian again to consent to them. Jiro requests `offline_access` in the authorization URL. Jira permissions and product access still apply. Check token renewal and test creation, edits, attachments, threads, preferences, boards and service requests against the sandbox. Some Jira endpoints may be unavailable to OAuth apps even with the listed scopes. The default sign-in requests no Goals or Projects access.

The optional [OAuth read cache](privacy.md#oauth-read-cache) is independently configurable and disabled by default. It requires no additional OAuth scopes. Issue, list, comment, directory and inline image caching each need an explicit [content opt-in](privacy.md#opt-in-to-content-by-category) and a local inventory. Test authenticated validators and permission changes per installation.

## Switch an existing token account

1. On the current release, finish edits and sync queued changes on all devices first. Under **Personal settings → Account**, choose **Switch to Atlassian sign-in** and confirm the permanent switch. On an existing token session, the sign-in page offers the same action.
2. Authorize the same site and Atlassian account. The server binds the authorization to the previous session and checks Jira’s account ID. Cancellation, a different account or site, or a stale session leaves the original connection unchanged. The callback and final confirmation need the original browser profile. If an installed app hands off to an isolated browser, return to the original app. Do not copy callback URLs between devices.
3. After success, Jiro replaces only this site’s token in the browser, retires other tabs on that site and reloads Jira data under the new grant. Personal preferences and saved comment drafts stay with the same account. Verify your site, profile and access. Reopen other devices and choose **Continue with Atlassian** for the same account to resume their own queued work. Old Jiro clients should be updated first.
4. Sign-out, session expiry and a new API token cannot undo the switch for this account on this installation. Jiro cannot revoke the token at Atlassian. After reconnecting your devices and checking other uses, revoke unused tokens in [Atlassian account settings](https://id.atlassian.com/manage-profile/security/api-tokens).

## Check the permission boundary

In the sandbox, save a private view, then open **Share**. Check the owner, saved query and access list. Choose a person, space or group and confirm **Share read-only**. Jiro adds a [Jira filter permission](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-filter-sharing/) and reads it back. This works with either Cloud login method, subject to Jira permissions. Test that the recipient can open the filter and sees only their permitted issues. Verify that an owner can revoke the intended grant and that unrelated permissions stay intact.

For shared sidebar placement, use two accounts signed in with Atlassian. As the owner of a shared view choose an icon under **Share** and select **Show in sidebars**. The second account should see it under **Views** after Sync if it has access. Verify that private filters cannot be added, another user cannot change the icon, stale edits fail and losing Jira access removes the entry on Sync. Previously cached offline data can remain in the browser until sign-out.

`views.sqlite` stores the Jira cloud ID, filter ID, optional icon, optional shared display defaults and a revision. Personal overrides stay in Jira preferences. Shared defaults exclude people and user filters. Confirm that changing an icon preserves defaults and that removing placement leaves the defaults available. The catalog checks [Jira filter visibility](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-filters/) in the current user's session. Choosing **Remove from sidebars** leaves the original Jira filter and personal stars intact.

Writable OAuth installations with the account inventory enabled use the same persistent database and key for [private preferences](privacy.md). This requires no new scope or cache. Update clients together. Older clients only see and change the legacy Jira copy. The first edit per category uses the latest Jira preference as a starting point. Read history starts with the first device's Inbox boundary. Per-view layouts and personal quick filters stay in Jira. The register checkpoint excludes the private settings. Losing this database loses those edits and may expose legacy defaults again on the next sign-in.

`grants.sqlite` holds encrypted OAuth grants. The httpOnly session cookie carries an opaque handle. Sign-out deletes the matching grant. Sessions expire after 30 days, unfinished logins after ten minutes. Refresh cannot extend the original deadline. Expired records are rejected immediately and swept on startup and during periodic maintenance. With inventory or reporting enabled, sealed account references and reporting schedules can outlive sign-out. See the [retention and recovery gates](privacy.md). Revoke the app in Atlassian to withdraw provider access. Exclude the live session database and its journals from backups. Use the separate encrypted checkpoint for the register. Losing the database or rotating the sealing secret requires a fresh login.

`upgrades.sqlite` holds a digest of each site and account that switched. Preserve this file across releases and restores. Losing it, reverting to a release without the check or removing the OAuth site and data directory can reopen token access. Keep the site and directory mounted while repairing client settings. Keep the installation private until its access policy is restored.

## Back up and restore

Set up protected off-host storage before the first account switches. Rehearse a restore in isolation. Keep keys under separate custody and preserve the original client and site binding. Keep encrypted copies for 30 days on a rolling basis and test restoration quarterly.

**Inventory or reporting enabled, including previously enabled installations.** Follow the [offline checkpoint and reconciliation procedure](recovery.md). Include the subject register, review state, delivery holds and any later decisions. Do not rely on the two snapshots below. Resolve uncertain submissions before taking a checkpoint.

### Installations with no reporting history

Quiesce writers and run the following in the application container with a restricted umask and encrypted storage. The temporary snapshots are ordinary database files. Do not transfer or retain unencrypted copies. Each database is created on first use. Check any missing file against the features in use. SQLite takes a consistent snapshot of each database while Jiro is running.

```sh
node --input-type=module <<'JS'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
for (const [fileName, table] of [['upgrades.sqlite', 'upgrades'], ['views.sqlite', 'views']]) {
  const file = join(process.env.JIRO_DATA_DIR, fileName)
  if (!existsSync(file)) {
    console.warn('Missing database', fileName)
    continue
  }
  const source = new DatabaseSync(file, { readOnly: true })
  const target = file + '.' + Date.now() + '.snapshot'
  source.prepare('VACUUM INTO ?').run(target)
  source.close()
  const copy = new DatabaseSync(target, { readOnly: true })
  if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Invalid snapshot')
  console.log(target, copy.prepare('SELECT count(*) AS entries FROM ' + table).get())
  copy.close()
}
JS
```

Transfer both verified snapshots to the backup store and remove staging copies after verification. Rehearse the restore on an isolated instance with an empty directory. Restore the views snapshot as `views.sqlite` and the sign-in snapshot as `upgrades.sqlite`. Check each file’s integrity, row count against its snapshot, owner and restricted permissions before starting Jiro. Start Jiro with the matching site and test access with two accounts, including a rejected token login for a switched account. For recovery, stop the app, retain the previous directory securely for rollback and switch to the restored directory. Restore the latest sign-in choices as well as shared views. Verify that every switch since the snapshot is accounted for before reopening access. Sign in again.

Run `bun run build` and `node tests/oauth.mjs` to exercise the built handler against a simulated provider, including a SQLite snapshot and readback.

## Goals and Projects

Jira Cloud users can open planning items from issue badges and the Workspace sidebar without changing this setup. Jiro searches visible issues in pages of 50. It recognizes links by typed Atlassian resource ID and uses a key in JQL when available. With only an ID, a page can have no exact matches even when later pages contain more work. A renamed custom field may only be discoverable through an issue badge.

### One sign-in for all enabled products

Use the existing OAuth app for each installation. Keep all the Jira scopes above, including the Service Management scope for Assets workspace discovery. Add all desired permissions in the developer console **before** enabling their server settings together. Every setting defaults to off. No database migration or cache is required.

| Capability | Server setting | Additional OAuth scopes |
| --- | --- | --- |
| [Goals](https://developer.atlassian.com/platform/goals/goals-graphql-api/using-graphql-api/) and [Projects](https://developer.atlassian.com/platform/projects/projects-graphql-api/using-projects-graphql-api/) directories and details | `JIRO_PLANNING=1` | `read:goal:goals` and `read:project:projects` |
| Create, edit and link both kinds | Also set `JIRO_PLANNING_WRITE=1` on a writable server | `write:goal:goals` and `write:project:projects` |
| [Assets](https://developer.atlassian.com/cloud/assets/assets-rest-api-guide/scopes-for-oauth-2-3LO-and-forge-apps/) inventory, object references and linked issues | `JIRO_ASSETS=1` | `read:cmdb-object:jira` |
| [Confluence](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) page lists, reader and previews | `JIRO_CONFLUENCE=1` | `read:page:confluence` |

`read:project:jira` covers Jira Spaces. It does not cover the Projects directory. If a scope is unavailable to the integration, leave the corresponding setting off so other products can still sign in. The write setting depends on both directory scopes and has no effect in read-only mode. Restart or redeploy once with the selected settings. An invalid scope can interrupt sign-in for everyone. Roll back the affected settings if necessary. Disabling a product blocks Jiro requests to it. Revoking the entire grant in Atlassian also withdraws Jira access.

The standard Atlassian sign-in, API token migration and permission renewal request the same scopes. If the set grows, sync pending work and choose **Sign in with Atlassian** in the workspace notice once per existing session that lacks permissions. The same account, site and browser session are required. Jiro keeps the session handle and original deadline. Canceling before approval leaves the old session intact. Jiro never starts a second sign-in from a product page. An individual user can sign in to Jira even if a product denies that user access.

### What to verify

1. Confirm the standard sign-in offers all enabled scopes in one request. Verify the site and Jira access. Open Goals and Projects. Try **Owned by me**, **Starred in Atlassian**, a second page and an item with limited access. Confirm the correct distinction between a direct Goal → Project link and two items that share only an issue. Check the relationship from each overview.
2. With approved test data on a writable instance, create a goal of an available type and a project. Rename each, change the goal date and link them. Verify the resulting names, dates and link in Atlassian. No status update is posted. A project date can only be set on creation here. An edit checks for changes to the previously displayed name and date before submission. This cannot exclude concurrent changes after the check. If Jiro cannot confirm a write, check the source before trying again.
3. In Objects, open a known object, inspect its references and load linked issues. Open a reference from an issue and return to it. In Documents, check a same-site link and a restricted page. Closing a preview should leave you on the same issue.
4. On an authorized test issue, check Link document and a supported object field. Verify that selecting a document only prepares a web link and that field changes preserve unrelated selections. Neither action writes to the source page or object. Use the existing Jira issue permissions and OAuth session.

The server supplies the GraphQL documents, site, owner filter and asset workspace. Each request uses the signed-in user’s access. Directories load 25 items at a time. Find, grouping and status filters operate on loaded pages. Some planning fields are experimental. Missing data can leave individual sections unavailable. Goal progress is displayed only for recognized fractional values.

Assets requires a single workspace on the selected site. The search uses the Name attribute and exact keys. A custom label on its own may not match. Confluence previews recognize same-site page links with numeric IDs and show up to 1,200 characters of plain text. The reader renders supported blocks. Open the original link for the complete page and macros. The directory uses the Confluence page title filter, not full-text search. Document links and their labels are visible to readers of the issue. Jiro suggests a generic label.

Object references and connected issues load on demand. Jiro confirms up to 50 connected issues through Jira search and flags partial results. The edit flow compares the current field with the original selection before sending an update. This cannot prevent another editor from changing the same field during the write. Reopen the issue if verification fails.

Jiro does not persist product responses or enable the content cache. Link fragments and browser history may include resource IDs. Refresh reloads from the provider. Back restores filters, position and up to ten pages per source in the same tab.
