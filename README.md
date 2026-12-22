# Jiro

This is a fork of [freethinkel/jiro](https://github.com/freethinkel/jiro), adapted for our internal workflows. We want one place to follow a goal into a project, work through its Jira issues and read the related documentation without losing the thread. [Linear](https://linear.app/) inspires the keyboard navigation, direct editing and consistent interactions across views.

## What works today

Jiro is a local-first Jira client for the web. With [Atlassian sign-in](deploy/atlassian.md) configured, choose **Continue with Atlassian**. The alternative is an email address and API token on Jira Cloud or a personal access token on Jira Server / Data Center. You can install Jiro as a web app. On touch screens with enough room, the current list stays beside the open issue. Narrower screens give the issue the full width.

### What follows you across devices

Jira holds saved filters, issues, descriptions, posted comments, attachments, web links and sprints. A different browser can fetch those records under the same Jira permissions. Uploads to an existing ordinary issue attach immediately, even if you cancel an edit. Files in a service message wait for Send.

- **Views and filters.** A saved view is a Jira filter. Use **Search** for text, keys or JQL, **Filter** to narrow results and **Find in view** for a local match. **Rules** combines AND and OR groups without leaving the view. A saved view’s query changes in Jira only after **Save**. **Space** maps to the JQL field `project`. **Recently updated** covers the last 14 days for issues you watch, reported or are assigned to.
- **Sharing.** On Cloud, Jiro requests private access when saving a new view. Open **Share** to see its owner and who can view or edit the Jira filter. As the owner, choose a person, space or group and confirm **Share read-only**. Each person still sees only the issues Jira allows them to read. Manage removals, edit rights and public access in Jira.
- **Jira favorites.** View stars sync both ways with Jira Cloud. Star a search to save a favorite view. **Display → Save as view** saves without a star. Removing the star leaves the view in Jira. When Jira returns a star for a Space or board, Jiro includes it in Favorites. Hiding it here leaves the Jira star in place. Choose **Restore Jira favorites** from the Favorites menu to show hidden stars again. **Sync** picks up changes from another device. Server and Data Center may only list favorites until another view is opened in this browser.
- **Personal favorites.** On Cloud, folders, extra pins and custom order sync via [Jira user preferences](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/). On startup, Jiro shows the last confirmed favorites for this account and site while it checks Jira for changes. Pinning an issue leaves its notification settings unchanged. Beyond 255 characters Jiro writes the list in parts and publishes the new reference only after all parts succeed. The limit is 4,000 encoded characters (about 330 pins like ABC-123). If a change would exceed it, your previous list stays intact. Shorten folder names or use **Favorites → Reset personal order…** to make room. Switching sort modes keeps the custom order for later. Concurrent device edits are last-write-wins. Update Jiro on all devices before editing favorites.
- **Personal settings.** Open the workspace menu to sort Favorites, Views, Boards and Spaces independently. Choose **Alphabetical**, **Recently used** or **Recently changed**. Favorites also support **Personal order**. Recently used saves up to 40 destination IDs. Recently changed uses activity on loaded issues. On Cloud, personal settings follow your account and site through Jira preferences. Use **Sync** to pick up changes. If a save fails, retry it in the same tab before reloading. The last write wins for concurrent changes to the same preference.
- **Inbox.** Review the last two weeks of activity. Choose **Priority** or **Other**, filter by type, or use **Find in Inbox**. On Cloud, priority rules, badge counts, unread groups, ordering, previews and manual unread marks sync through Jira preferences. Read history stays in the browser. **Snooze** and **Dismiss** share a separate preference of up to 4,000 encoded characters. Restore items from the type menu. New activity brings a dismissed issue back.
- **Display.** Choose grouping, ordering and visible properties for the current view. **Nest child issues** follows parent relationships within each group or column. **Show issues outside filters** adds related rows already available to Jiro as context. They are excluded from counts, selection and bulk actions. Cloud saves display options per view, separately from the query. Server and Data Center keep display choices local.
- **Boards.** On Cloud, create a Scrum or Kanban board from a saved view and a Space. Jira determines who can access the board and its underlying filter.
- **Touch.** Hold an issue, choose **Select**, then tap additional issues. Drag a divider to resize the timeline, sidebar or split issue list. On standalone screens with the system controls along the right edge, the side controls adapt to the current page. On narrow displays with this layout, Back leads from the issue to the view and then to the full menu. Other phones keep bottom tabs.
- **Reply.** On ordinary Jira Cloud issues, **Comments** groups replies under the original comment. **Activity** keeps chronological order. Jiro sends the root comment ID as `parentId` and checks where Jira saved the reply. If Jira cannot confirm a thread, check the conversation before trying again. Open restricted conversations in Jira. Server and Data Center use a link to the original comment. Service requests have a single conversation. Use **Internal note** or **Reply to customer** in the message box.
- **Editor.** Paste supported Jira rich text, lists, tables and links from HTML or Atlassian Document Format. Edit formatted image captions independently, even when the same image appears twice. Unsupported nodes already in the document are preserved when editing nearby text.
- **Web links.** Add a title and a web or supported app URL to an issue. Jira must accept the URL and confirm the change. Links managed by another app open read-only.
- **Smart links.** Paste a web address into a rich text editor to create an inline link. Use **More formatting → Edit smart link** to pick a specific link, edit its address or choose **Inline**, **Card**, **Embed** or **URL**. For a plain linked URL, place the cursor inside it and press Cmd/Ctrl+K. While editing, a link to another issue on the same site can show details from your local cache. Copied links and published comments omit those local details. Cards with provider data keep their original data when switching between inline and card display.
- **Service requests.** Verified agents start with an internal note. Choose **Reply to customer** to send a customer-visible message. Each audience has its own draft and files. Paste, drop or pick files to include with a plain message. They stay in this tab until you send or discard them. After closing a preview you can return to the files from the issue list. Jiro uploads them temporarily to the service desk and submits the files and message with one visibility setting. Jira Service Management handles notifications.
- **Formatted replies.** On Cloud, format a customer reply directly in the editor. Attaching a file switches the composer to plain text. Formatting a reply disables attachments. Jiro checks the saved visibility with Jira Service Management. Before editing your own public reply it checks the author, audience, edit permission and original text again. Use Jira to format or edit internal notes or to combine rich text and files in one message.

Unsent drafts and queued changes exist only in this browser. Check the pending count and wait for confirmation before signing out or clearing site data. A browser cache is no backup.

## Where this fork is headed

- Connect Atlassian Goals and Atlassian Projects to the work in Jira. Bring Confluence pages into that context, then explore Assets where an object helps explain the work.
- Keep Atlassian as the source of truth for content, identities and permissions. Verify scopes and access for each new product before adding it to sign-in.
- Extend shared views with common layouts while keeping personal preferences private. Each person should see results under their own permissions.

## How it works

- **State.** The app's logic is in nanostores (each feature's `model/` under `src/lib/modules/`) with no Svelte in it, and components read the stores as `$issues`, `$me` and so on.
- **Local-first.** Issues and view results live in SQLite in the browser (OPFS). A page renders from it at once, and Jira syncs in the background: when the app loads, when you open a view or an issue, when you return to the tab, and every minute.
- **Delta sync.** A view's sync first asks Jira only for keys and `updated` times, then fetches in full just the issues that changed. A quiet sync is one small request.
- **Writes.** Many edits show immediately. Jira can still reject them. When a workflow advertises a transition screen, Jiro asks for the supported fields before moving. Some validators ask for fields only on refusal. When Jira offers a comment with the add operation, a Cloud agent can include a public reply in the transition itself. Jira confirms the move without a separate comment ID, so check visibility in the conversation. Other optional service messages, including internal notes, go through Jira Service Management after the move succeeds. If this second step fails, the status can already have changed. Check the request before resending. Use **Open in Jira** for required internal comments or unsupported fields.
- **Offline.** The service worker caches the app shell. Ordinary Jira edits can wait in SQLite until Jira is reachable. The header counts pending writes. A service request message and web link changes require an online response and are never replayed automatically.
- **Releases.** Open **Releases** in the sidebar for upcoming and recent versions across your Jira spaces. Select a release to see all issues with that fix version.
- **Backend.** The SvelteKit proxy at `/api/jira/*` forwards requests to Jira. Token sessions use an httpOnly, same-site cookie sealed with `JIRO_SECRET` when configured. Set `JIRO_HOSTS` to the intended Jira hosts. By default the proxy refuses loopback, private and link-local addresses. It checks redirects and sandboxes active content. Set `JIRO_READONLY=1` to restrict the proxy to reads and searches.
- **Optional Cloud backend.** [Atlassian sign-in](deploy/atlassian.md) uses the Atlassian gateway and encrypted grants in server-side SQLite. After sharing a filter, the owner can use **Show in sidebars** to give it a common icon and place in **Views** for authorized OAuth users. A separate database stores the site and filter IDs, icon and revision. Back up this database and rehearse a restore before relying on it.
- **Rank.** On a board whose JQL is `ORDER BY Rank` (Jira's boards are), a card dragged above or below another of its column stays there and Jira ranks it; offline, the move waits in the queue. With a mouse only, and with no ⌘Z: drag it back.
- **Start date and Reviewer.** Found by Jira's English names for them. Where the site calls them otherwise, ⌘K → "Start date field…" or "Reviewer field…" names the field (kept in this browser, per site); the cached issues are then fetched again.
- **Fields.** An opened issue loads all its fields. Which show is decided per space and issue type, with no list of names: only fields on Jira's edit screen (`editmeta`), and of those the ones the last 60 days' issues fill (a 200-issue sample, kept as counts, re-learned hourly). A value every issue shares hides under More; an empty field most issues at the same stage fill shows empty. A field's value is its editor, picked by its schema: choices, people, labels, a date, a number or text. See `src/lib/shared/jira/fields.ts`.
- **Quick find.** Press ⌘K or Ctrl+K to find spaces by name or key, saved views, boards, releases, issues and actions. Each type has its own section. Use ↑ and ↓ to move, Enter to open and ⌘Enter or Ctrl+Enter to search Jira.
- **Files.** Paste, drop or pick files in an ordinary Jira Cloud description or comment. Uploads attach to the issue immediately. When Jira returns a media ID, the editor also shows the file inline. Removing it from the text leaves the attachment on the issue.
- **Drafts.** The browser keeps unsent comments by site, user and issue. Signing out warns before discarding that account's pending changes. Older versions keyed drafts by issue alone, so those drafts stay unassigned.
- **Comment retries.** Each new ordinary Jira Cloud comment carries a random submission ID as a comment property. After a lost response Jiro checks for that ID before resending. If confirmation is unavailable, check the queue and Jira before resubmitting.
- **Planning.** Switch a Scrum board to List for the backlog and upcoming sprints. New sprints use that board as their origin in Jira. Board filters and Jira permissions determine what each teammate can see. To move issues without dragging, use the issue menu or the marked issues toolbar. Completing a sprint requires the visible open issues to match a fresh Jira query.

## Keys

⌘K Quick find (issues, views and actions) · J/K or ↓/↑ move · X selects or deselects the current row · ⇧-click selects a range · ⌘/Ctrl-click toggles one item · Enter opens · Space quick look · Esc back · S status · A assignee · P priority · L labels · C new issue · ⌘. copy link · O open in Jira · G L / G B (or 1 / 2) list or board · / Find in view. In Quick find, **Search Jira** or ⌘/Ctrl+Enter passes your query to Search. In Inbox, use ⌘/Ctrl+F to find, U to toggle read status and ⌥/Alt+U to mark all read.

## Develop

```sh
bun install
bun run dev      # http://localhost:5173
bun test         # the logic, with a fake fetch: sync, writes and their rollback, the offline queue, fields, ADF
bun run test:e2e # the app in Chromium (Playwright) against a fake Jira, tests/e2e/jira.ts; it never reaches a real one
bun run check    # types
bun run build
```

The first e2e run needs the browser: `bunx playwright install chromium`. It starts its own dev server on port 5198; Vite allows one dev server per project, so with yours already running point the run at it: `E2E_PORT=5173 bun run test:e2e`.

## Deploy

The fork's [release workflow](.github/workflows/release.yml) checks a push to `main` by building the [production image](deploy/Dockerfile) and smoke-testing it. A successful run advances `production` to the checked revision. The deployment service must track that branch and roll out the new image. Check the revision served by the running app separately.

An open web app checks for a new build every minute and on return or reconnection. **Later** hides the notice for 15 minutes. **Reload** waits for the worker to activate and only reloads the current tab. Finish pending writes and deal with staged files first. Jiro asks before reloading with drafts. Open tabs running a build from before update detection need one regular reload to get this feature.

[Production Compose](compose.production.yaml) expects `ORIGIN`, `JIRO_HOSTS`, a stable `JIRO_SECRET` and an existing external `GATEWAY_NETWORK`. Supply these through the deployment environment. The Jira site must be reachable from the application server.

## Known limits

- A view loads up to 5,000 issues initially. Scrolling to the end of a long list loads more.
- On Server/DC, descriptions and comments render a common subset of wiki markup (`src/lib/shared/jira/wiki.ts`); panels, colours, images and macros show as text.
- Creating an issue and uploading files require a connection. In **New issue**, files for an ordinary Jira Cloud issue wait in memory until Jira returns its key. **Retry upload** continues with unconfirmed files on that issue. For service requests, select the audience and attach files after creation.
- Jiro can display supplied link titles and summaries. It never loads an external application automatically to render a card. Use Jira to interact with provider embeds, edit their data or configure a linked list.
- The new issue form sets the create screen's required fields only when they are choices, dates, numbers or text.
- On Server/DC the description is read-only wiki markup, and pasted files are not attached.
