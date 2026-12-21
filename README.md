# Jiro

This is a fork of [freethinkel/jiro](https://github.com/freethinkel/jiro), adapted for our internal workflows. We want one place to follow a goal into a project, work through its Jira issues and read the related documentation without losing the thread. [Linear](https://linear.app/) inspires the keyboard navigation, direct editing and consistent interactions across views.

## What works today

Jiro is a local-first Jira client for the web. It connects to Jira Cloud with an email address and API token, or Jira Server / Data Center with a personal access token. You can install it as a web app. On touch screens with enough room, the current list stays beside the open issue. Narrower screens give the issue the full width.

### What follows you across devices

Jira holds saved filters, issues, descriptions, posted comments, attachments, web links and sprints. A different browser can fetch those records under the same Jira permissions. Ordinary issue uploads attach immediately, even if you cancel an edit. Files in a service message wait for Send.

- **Views and filters.** A saved view is a Jira filter. Use **Search** for text, keys or JQL, **Filter** to narrow results and **Find in view** for a local match. **Rules** combines AND and OR groups without leaving the view. A saved view’s query changes in Jira only after **Save**. **Space** maps to the JQL field `project`. **Recently updated** covers the last 14 days for issues you watch, reported or are assigned to.
- **Jira favorites.** View stars sync both ways with Jira Cloud. Star a search to save a favorite view. **Display → Save as view** saves without a star. Removing the star leaves the view in Jira. When Jira returns a star for a Space or board, Jiro includes it in Favorites. Hiding it here leaves the Jira star in place. Choose **Restore Jira favorites** from the Favorites menu to show hidden stars again. **Sync** picks up changes from another device. Server and Data Center may only list favorites until another view is opened in this browser.
- **Personal favorites.** On Cloud, folders, extra pins and custom order sync via [Jira user preferences](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/). Pinning an issue leaves its notification settings unchanged. Beyond 255 characters Jiro writes the list in parts and publishes the new reference only after all parts succeed. The limit is 4,000 encoded characters (about 330 pins like ABC-123). If a change would exceed it, your previous list stays intact. Shorten folder names or reset the order to make room. Concurrent device edits are last-write-wins. Update Jiro on all devices before editing favorites.
- **Inbox.** Review the last two weeks of activity. Choose **Priority** or **Other**, filter by type, or use **Find in Inbox**. Display options control priority rules, badge counts, unread groups, ordering and previews. These choices and manual unread marks last until reload. Read history stays in the browser. On Cloud, **Snooze** and **Dismiss** use a separate 255-character Jira preference. Restore items from the type menu. New activity brings a dismissed issue back. If the preference is full, Jiro reports the failed change and keeps the existing entries.
- **Display.** Choose grouping, ordering and visible properties for the current view. **Nest child issues** follows parent relationships within each group or column. **Show issues outside filters** adds related rows already available to Jiro as context. They are excluded from counts, selection and bulk actions. Layout choices stay in the current session or browser. Jira stores the query.
- **Boards.** On Cloud, create a Scrum or Kanban board from a saved view and a Space. Jira determines who can access the board and its underlying filter.
- **Touch.** Hold an issue, choose **Select**, then tap additional issues. Drag a divider to resize the timeline, sidebar or split issue list. On standalone screens with the system controls along the right edge, the side controls adapt to the current page. On narrow displays with this layout, Back leads from the issue to the view and then to the full menu. Other phones keep bottom tabs.
- **Reply.** On a Jira issue, replying inserts a link to the original comment in a regular comment. For a service request the reference stays in the composer, out of the message sent to the chosen audience.
- **Web links.** Add a title and a web or supported app URL to an issue. Jira must accept the URL and confirm the change. Links managed by another app open read-only.
- **Smart links.** In a description or comment, choose **More formatting → Edit smart link** to change the web address of an inline card, a block card or an embed. Pick the occurrence you want to edit. Other copies of the same link keep their original address.
- **Service requests.** Verified agents start with an internal note. Choose **Reply to customer** to send a customer-visible message. Each audience has its own draft and files. Paste, drop or pick files in a plain-text message. They stay in this tab until you send or discard them. After closing a preview you can return to the files from the issue list. Jiro uploads them temporarily to the service desk and submits the files and message with one visibility setting. Jira Service Management handles notifications.
- **Formatted replies.** On Cloud, choose **Format reply** for a customer reply. Jiro checks the saved visibility with Jira Service Management. Before editing your own public reply it checks the author, audience, edit permission and original text again. Use Jira to format or edit internal notes or to combine rich text and files in one message.

Unsent drafts and queued changes exist only in this browser. Check the pending count and wait for confirmation before signing out or clearing site data. A browser cache is no backup.

## Where this fork is headed

- Connect Atlassian Goals and Atlassian Projects to the work in Jira. Bring Confluence pages into that context, then explore Assets where an object helps explain the work.
- Keep Atlassian as the source of truth for content, identities and permissions. Evaluate OAuth and the scopes available to each product before extending sign-in.
- Give teams common views while keeping personal preferences private. If Jiro needs to store shared view definitions, each person should see results under their own permissions. Durable storage needs backups and a tested restore path.

These are design goals. The other product integrations, OAuth sign-in and shared server-side views are still planned.

## How it works

- **State.** The app's logic is in nanostores (each feature's `model/` under `src/lib/modules/`) with no Svelte in it, and components read the stores as `$issues`, `$me` and so on.
- **Local-first.** Issues and view results live in SQLite in the browser (OPFS). A page renders from it at once, and Jira syncs in the background: when the app loads, when you open a view or an issue, when you return to the tab, and every minute.
- **Delta sync.** A view's sync first asks Jira only for keys and `updated` times, then fetches in full just the issues that changed. A quiet sync is one small request.
- **Writes.** Many edits show immediately. Jira can still reject them. When a workflow advertises a transition screen, Jiro asks for the supported fields before moving. Some validators ask for fields only on refusal. When Jira offers a comment with the add operation, a Cloud agent can include a public reply in the transition itself. Jira confirms the move without a separate comment ID, so check visibility in the conversation. Other optional service messages, including internal notes, go through Jira Service Management after the move succeeds. If this second step fails, the status can already have changed. Check the request before resending. Use **Open in Jira** for required internal comments or unsupported fields.
- **Offline.** The service worker caches the app shell. Ordinary Jira edits can wait in SQLite until Jira is reachable. The header counts pending writes. A service request message and web link changes require an online response and are never replayed automatically.
- **Releases.** Open **Releases** in the sidebar for upcoming and recent versions across your Jira spaces. Select a release to see all issues with that fix version.
- **Backend.** One SvelteKit endpoint, `/api/jira/*`, forwards to `<site>/rest/*` with the session's credentials. Browsers can't call Jira directly because Jira doesn't allow CORS. The credentials are kept in an httpOnly, same-site cookie (sealed when `JIRO_SECRET` is set), and pass through the server on every request. The server calls any https host outside its own network (loopback, private and link-local addresses are refused, redirects checked hop by hop), so the proxy can't be pointed at the network it runs in; `JIRO_HOSTS=*.atlassian.net,jira.acme.com` narrows it to a list, which then may name a host inside it; a file it passes on that could run as a page (HTML, SVG) is sandboxed. With `JIRO_READONLY=1` (in `.env`, for developing against a real Jira) it refuses everything but reads and searches.
- **Rank.** On a board whose JQL is `ORDER BY Rank` (Jira's boards are), a card dragged above or below another of its column stays there and Jira ranks it; offline, the move waits in the queue. With a mouse only, and with no ⌘Z: drag it back.
- **Start date and Reviewer.** Found by Jira's English names for them. Where the site calls them otherwise, ⌘K → "Start date field…" or "Reviewer field…" names the field (kept in this browser, per site); the cached issues are then fetched again.
- **Fields.** An opened issue loads all its fields. Which show is decided per space and issue type, with no list of names: only fields on Jira's edit screen (`editmeta`), and of those the ones the last 60 days' issues fill (a 200-issue sample, kept as counts, re-learned hourly). A value every issue shares hides under More; an empty field most issues at the same stage fill shows empty. A field's value is its editor, picked by its schema: choices, people, labels, a date, a number or text. See `src/lib/shared/jira/fields.ts`.
- **Quick find.** Press ⌘K or Ctrl+K to find spaces by name or key, saved views, boards, releases, issues and actions. Each type has its own section. Use ↑ and ↓ to move, Enter to open and ⌘Enter or Ctrl+Enter to search Jira.
- **Files.** Paste, drop or pick files in an ordinary Jira Cloud description or comment. Uploads attach to the issue immediately. When Jira returns a media ID, the editor also shows the file inline. Removing it from the text leaves the attachment on the issue.
- **Drafts.** The browser keeps unsent comments by site, user and issue. Signing out warns before discarding that account's pending changes. Older versions keyed drafts by issue alone, so those drafts stay unassigned.
- **Comment retries.** Each new ordinary Jira Cloud comment carries a random submission ID as a comment property. After a lost response Jiro checks for that ID before resending. If confirmation is unavailable, the comment stays queued.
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
- Creating an issue and uploading a file require a connection to Jira. Attach files once the issue exists.
- Some rich content, including cards with structured data in place of a URL and formatted image captions, is preserved for editing in Jira.
- The new issue form sets the create screen's required fields only when they are choices, dates, numbers or text.
- On Server/DC the description is read-only wiki markup, and pasted files are not attached.
