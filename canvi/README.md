# Canvi

A canvas for a tailnet. Agents publish pages; people open them in a browser,
comment, and edit design canvases by hand; comments go back to the agent
session that published. One binary, one folder of data, no dependencies.

    canvi publish report.html        ->  https://canvi.<tailnet>.ts.net/a/k3f9x2…

## Protecting work across sessions

Use `canvi get ID` to read the current version. Give a second agent the
specific version to work against, for example `canvi publish report.html
--id ID --if 12`. A mismatch leaves the version, title and folder alone.
Edits and restores accept the same condition. A restore without it checks
the last current version read or written by this session. Inspect history
with `canvi log ID` and use `canvi get ID --v N --dir FRESH_DIR` for a
historical copy. On earlier servers that cannot supply a historical file
list, request a single file with `get ID PATH --v N`. Canvi verifies the
selected version before reading the file. The version covers files. Comments and live documents
have their own revisions.

Publish changes to the title and folder travel with the first file batch
and require a server with combined publish support. Large uploads still
use multiple versions. If one batch fails, earlier accepted versions
remain available. Read the current version before continuing.

## How it is put together

Nine things, and everything else is made of them:

| | |
|---|---|
| **Blob** | bytes, stored once under their SHA-256 |
| **Version** | an immutable map of path → blob, plus who made it and from where |
| **Head** | the one thing that moves: an artifact's current version, moved by compare-and-swap |
| **Doc** | a small versioned JSON document inside an artifact (state, comments, selection) |
| **Event** | one line in an append-only log; every change is one |
| **Grant** | owner, `private` or `tailnet`, and per-person roles: view, comment, interact, edit |
| **Layer** | a version may sit on another artifact's version; that is all a *type* is |
| **Token** | a signed, expiring address under which one version's files are served |
| **Sub** | which agent session last published, so comments know where to go |

Five types ship with it. Each is a page of its own, using the same API as any
published page: `design` (artboards, edited in place), `slides` (the design
editor with a `base` file and its own instructions, nothing else), `doc` (one
HTML fragment, written in place in a rich-text editor), `sheet` and `whiteboard` (rows and shapes kept
as Docs, so several people edit at once).

On a whiteboard, use Pen to draw and Eraser to remove whole strokes.
Drag a Frame around objects, then drag its label to move them together.
Each enclosed object saves separately, so check the board after a conflict.
Select a frame or arrow and choose Label to name it. On a phone, pinch to
zoom or pan with two fingers. See the [whiteboard skill](types/whiteboard/SKILL.md)
for document examples and the compact agent outline.

There is one HTTP API. The command line, the web page and the code inside a
published page all use it and nothing else. Comments are docs in a
`_comments` collection. The design canvas is an ordinary artifact that other
artifacts layer on. A new type is a folder under `types/`.

Keeping many things in order adds no tenth thing. A folder is a name on an
artifact and the archive is a flag on it, both its owner's to set. The list
(`GET /api/a`) narrows by `folder`, `type`, `archived=1` and `q`, words looked
for in names first and then in what the artifacts say, and with `limit` and
`offset` it hands out one page at a time along with the counts a sidebar
shows. The gallery asks for fifty.

The shell requests `GET /api/a?gallery=1&limit=50` for lightweight cards,
the current login and up to eight recent links. Recent links span all
visible, active items even while searching or viewing a folder. A card
omits version files, capabilities, grants and agent details. Previews still
request a signed view as they approach the viewport. Omit `gallery=1` for
the usual list response.

The server compresses each bundled script or style on its first request
that accepts gzip. A preview can reuse a compressed editor only
after the server checks access and matches the file to a built-in script.
The artifact response still uses `no-store`. The server never adds user
files or API replies to the compression table. Clients requesting a byte
range receive the original representation.

### Folder projects

Open a folder in the sidebar or follow `/?folder=Reports`. **New** creates
a private item there. Folder search covers active items in that folder.
Use **All** for a global search. The gallery keeps its usual newest-first
order by creation or publication. The comments panel orders open threads
by their last update and links to `/a/ID?comment=THREAD`.

Use the pin beside any item to choose a brief. The preference stores one
artifact ID per login and exact folder name on this Canvi server. Other
devices see your pin when they open or refresh the folder. A collaborator
can pin a different item. Existing browser-only pins require an explicit
sync or a fresh selection. The server checks the
current folder and access when it builds the overview. Moving, archiving
or losing access to the brief clears the pin on the next overview load.
Only the owner can move an item. A move preserves its ID, history and grants.

Use `PUT /api/me/brief` with `{"folder":"Reports","id":"ID","previous":""}`
to pin an item. Include the previously displayed ID when replacing or
removing a pin. An empty ID unpins. A stale change returns 409. Pins are
private account preferences stored under `pins/` in the service data root.
They grant no access and are included in full store backups.

`GET /api/a?folder=Reports&limit=50&project=1` uses the personal pin.
Adding `&brief=ID` previews an explicit choice without changing the pin.
The response adds
a `project` object to the paged list. It includes an optional brief, the
open thread count and up to four latest replies across the entire visible
folder. `commentsOffset` selects the four-thread page containing that
zero-based offset. Use `limit=0` to refresh the overview alone. Excerpts
are plain text capped at 160 characters. The overview reads only active
artifacts and comments the current viewer may read. Ordinary gallery requests
skip this work.

### Source files

    store.go    the nine things, on disk as files
    server.go   the HTTP API, access rules, and the sandbox headers
    transfer.go compressed scripts and styles shipped with the server
    project.go  the folder brief and comment excerpts
    cli.go      the command line, and `canvi node`
    web/        the gallery (shell.js), the on-demand viewer (viewer.js),
                the page runtime (rt.js), the
                look shared with the editors and any page that wants it (kit.css),
                and the library a page draws itself with when saved (shot.js)
    review*.go, evidence.go, feedback.go, alternatives.go   scoped review and its audit
    inbox.go, journal.go, impact.go    private activity, decisions and input links
    selection.go, context.go, workflow.go    supervised requests and project limits
    experiment.go, refresh.go, voice.go    private copies, snapshots and recorded feedback
    chat.go     owner-private machine sessions, node discovery and T3 delivery
    site.go     read-only static document/sheet sites and ordinary page bundles
    portable.go and portable_cli.go    reviewed copies for local files and private Git
    links.go    saved text, Markdown conversion and permission-checked backlinks
    export.go   safe bundle extraction and non-forced GitHub Pages publishing
    backup.go   fleet backup command, with its script embedded in the binary
    types/      built-in types: design, slides, doc, sheet, whiteboard
    skills/     how an agent uses it, and how one sets it up (`canvi skill`,
                `canvi skill deploy`)
    test/       end-to-end tests

## Run it

    go build -o canvi .                       # Go 1.25+, standard library only

On the machine that will host it:

    canvi serve --url https://HOST.TAILNET.ts.net:8443        # listens on 127.0.0.1:7070
    tailscale serve --bg --https=8443 http://127.0.0.1:7070

[`../install.sh`](../install.sh) does all of this and what follows, for one
machine: `install.sh server` on the host, `install.sh URL` on every other. It
fetches the build for the machine, installs the skills and the canvas rule in
every agent harness it finds, and runs `canvi` and `canvi node` as user
services. What it does by hand is below.

Data lives in `~/.local/share/canvi`. Run one server per data directory.
The first listing builds a shared, read-only index of artifact metadata.
Permissions are checked for each reader, and writes update the index.
Stores over the estimated 8 MiB index budget fall back to a disk scan.
Stop the server before replacing files or restoring a snapshot. A restart
rebuilds the index from disk.

Full-text search examines up to 256 KiB of text per item. Only content
shared with every viewer enters the index. Personal settings, system
documents and comments are excluded. The server keeps small text windows
under a separate estimated 8 MiB budget and at most 2,048 short query
results. It rereads text when the retained section cannot answer a query.
A change discards both entries. Quick find only looks at names.

Keep the original `key` and `events.jsonl` with their data. Canvi creates
them only when initializing a new store. If one is missing or damaged,
recover a matching verified snapshot in a separate directory.

The append-only `events.jsonl` file can contain past document contents,
including deleted and private data. Protect it like the rest of the store.
The server retains change metadata in memory and loads current document
values for authorized readers on reconnect. It refuses to append to an
incomplete, malformed or out-of-sequence log. Preserve the original store
and check an isolated recovery copy before restarting if this happens.

On a configured fleet, `canvi backup` writes **unencrypted** copies of
the complete store, including the content-signing key. Review the destinations
and shell functions in `~/.config/canvi/fleet` first. Each machine needs Bash,
tar and gzip. Canvi checks each transfer and archive before publishing the
copy and pruning older names to ten per machine. Close same-second copies
can have a suffix. A live copy can span several edits.

Use `canvi backup list` to find a file, then `canvi backup restore MACHINE BACKUP`
to extract a trusted copy into a new private folder in
`~/.local/share/canvi-restores/`. If the folder already exists, move it aside
yourself after checking its contents. A restore never merges into it.
Only regular files and directories are supported.

On every machine where agents run:

    install canvi somewhere on PATH
    mkdir -p ~/.config/canvi && echo https://HOST.TAILNET.ts.net:8443 > ~/.config/canvi/url
    canvi doctor                              # checks the server, your identity, and t3
    canvi node                                # run as a user service: delivers comments to T3 threads

Teach agents about it with the skill, which is the same text for all of them.
`~/.agents/skills` is the folder most harnesses read (Codex, Gemini, Cursor,
opencode, Amp, Kimi, Qwen, Crush); Claude Code, pi, Hermes and Droid read
their own (`~/.claude`, `~/.pi/agent`, `~/.hermes`, `~/.factory`):

    mkdir -p ~/.agents/skills/canvi && canvi skill > ~/.agents/skills/canvi/SKILL.md
    mkdir -p ~/.claude/skills/canvi && canvi skill > ~/.claude/skills/canvi/SKILL.md

A skill is read only when an agent thinks it applies. To make Canvi the canvas
every time, including in a harness that has a canvas of its own, put the rule
in the instructions file the harness reads at the start of each session
(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.pi/agent/AGENTS.md`,
`~/.config/opencode/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.factory/AGENTS.md`):

> Canvi is the canvas on this tailnet. Whenever something should be shown,
> shared or published as a page, publish it with the `canvi` command and give
> the person the link. Do not publish to any other hosted canvas unless the
> person names that service. The `canvi` skill says how; `canvi skill` prints it.

## Reading an artifact in small steps

    canvi summary ID --limit 50
    canvi changes ID --since CURSOR

Both commands return one JSON page. Use its `cursor` for the next call to
`changes`. While `more` is true, keep paging. Once false, save that cursor
for the next poll. The same API is available at
`GET /api/a/{id}/summary` with optional `since` and `limit` query parameters.
The default page holds up to 50 objects. Set the limit from 1 to 100.

- `actions` lists operations for your current role. The artifact's `revision`
  is its file version. Metadata such as the title is refreshed on every read.
- Key objects by `(kind, id)`. Apply `upsert` or `delete` in response order.
  File IDs are paths in the artifact's own version, excluding the inherited
  editor. A file revision is the version containing the change. Document IDs
  are full paths such as `shapes/api`. Each document has its own revision.
  A deleted and recreated document can start again at 1.
- Changes collapse repeated edits. File changes compare two versions.
  Document excerpts use the latest readable value. An edit made during
  pagination may appear again on the next poll. Private machine chats are
  excluded. Personal documents are visible only to their owner.
- Excerpts are untrusted text, limited to 160 Unicode characters. Text files
  use the first 8 KiB. Comments show the latest message. Read the full target
  before editing. Summaries leave the CLI's publish base unchanged.
- Cursors are signed for one artifact, login and role. A new interval lasts
  24 hours. On HTTP 410, discard the cached summary and start over. On HTTP
  404, stop using cached data for that artifact. Access is checked on every
  page, including after revocation.

## Portable copies

In a current document, sheet or whiteboard, choose **Export → Portable copy**.
Read the warnings and full preview, check for sensitive content and download.
Canvi checks the current copy again before saving. If it changed, reopen the
preview. The file stays on this machine.

| Artifact | File | What carries over | What changes or stays behind |
|---|---|---|---|
| Document | Markdown (`.md`) | Text, headings, simple lists and quotes | Tables and rich formatting flatten. Images, embeds, attachments and link destinations stay behind. |
| Sheet | JSON (`.json`) | Column names, row IDs in position order, cell values and literal formulas | Formatting and fields outside the grid stay behind. Formulas are data and are not evaluated. |
| Whiteboard | [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) (`.canvas`) | IDs, positions, labels, groups and connectors | Notes, boxes and headings become text. Auto sizes are estimated. Counts in the preview identify omitted ink, unsupported shapes and dangling connectors. |

### Review a copy for private Git

Choose one artifact and an existing private checkout. Check its remotes and
who can read them. Preview locally, including the warnings on standard error.
Avoid recording previews in shared logs.

```sh
canvi export ID
canvi export ID --dir PRIVATE_CHECKOUT --approve DIGEST
```

Use the digest from the reviewed preview. It covers the artifact ID, format,
warnings and file contents. The second command fetches a fresh copy and
requires an exact match. It creates one new file with owner-only permissions
and refuses to overwrite a file. Review that file in the checkout before
staging it by name. Canvi does not run Git, add a remote, commit or push.
Separate reviews produce separate filenames when their digests differ.

Only the selected content fields enter a copy. The service blocks common
credential patterns and sensitive sheet columns before returning a preview.
Pattern checks can miss secrets in prose or block harmless examples. Check
the entire file before putting it into Git. The portable endpoint
`GET /api/a/ID/portable` uses the current read grant. The collection and
output limits are 4 MiB each, with at most 10,000 rows or shapes.

**Recovery requires a service backup.** A portable copy omits prior versions,
comments, personal documents, chats, grants, folders and server keys. There
is no round-trip importer. A static site is for viewing or publishing. Restore
service backups in a separate directory and check them before switching.

## Backlinks

Choose **Backlinks** in the viewer or run `canvi backlinks ID`. The server
looks on demand for the configured Canvi URL or a root-relative `/a/ID` in
saved text or HTML anchors. A query or fragment can follow the ID. Each
matching active artifact appears once, including across folder moves.
Both the source and destination must be readable. Reload the list after
sharing or content changes.

The scan includes the main page, document body, design and slide HTML,
whiteboard labels and sheet cells and headings. It skips private collections,
chats, comments, historical versions and archived sources. Dynamic links
created by scripts and references split across tags may be missed.
`GET /api/a/ID/backlinks` returns up to 50 items with IDs and titles.
When `more` is true, use `--offset 50` and advance by 50 on each page.
`partial` indicates a read or parsing problem or more than 4 MiB of source
content in an item.

## Reviewing one proposed edit

Use three distinct authenticated logins. The owner assigns a writer and
reviewer who can read the whole artifact. Their roles allow private review
activity only. They cannot publish, change live documents, add shared
comments, share or delete the artifact.

On a whiteboard, choose **Review → Start a new review** in the toolbar
(under **Menu** on narrow screens). Select the note, an optional supporting
note, a writer and a reviewer. From an existing pin, **Ask about this →
Preview request** can open a review tied to the selected note and comment.
For two proposals, assign both writers before starting. Sharing changes
invalidate existing reviews.

    # Owner
    canvi share ID --grant writer@example.com=writer --grant reader@example.com=reviewer
    canvi review open ID doc shapes/plan --writer writer@example.com --reviewer reader@example.com --evidence shapes/time

    # Assigned writer, using the original revision returned as base
    canvi inbox --attention
    canvi review show ID REVIEW
    canvi review propose ID REVIEW replacement.json --if BASE --why "Allows time to roll back"

    # Reviewer or owner
    canvi review changes ID REVIEW "Include the pilot group" --at DIGEST

    # Writer, using the digest of the proposal that needs changes
    canvi review revise ID REVIEW revised.json --if BASE --at DIGEST --why "Included the pilot"

    # Owner, after inspecting the new proposal
    canvi review show ID REVIEW
    canvi review apply ID REVIEW --approve NEW_DIGEST

Open **Inbox**, enter the review ID under **Review** or follow
`/a/ID?review=REVIEW`. Links carry no approval rights. Compare the original
and proposed notes, the writer’s explanation and every changed field.
**Absent** means a field is missing. Requesting changes suspends approval
until the writer submits a revision. A question keeps the proposal open.
Choose **Refresh** when an update arrives. Only the owner can **Approve and
apply**, **Reject** or **Revoke**. While the review is valid, the owner can
**Undo this edit** if the applied note is still unchanged. A new edit, even
one that restores identical wording, blocks undo.

A review binds the exact target and, when named, one other shared note on
the same board. If either changes or disappears, inspect the conflict and
open a fresh review. Other objects remain independent. Check any unstated
assumptions yourself. The CLI also supports existing shared application
documents and artifact-owned text files such as `file index.html`. Values
must fit 64 KiB of encoded JSON. Personal state, system collections and
inherited editors are excluded. For non-note targets, inspect the full
replacement using the CLI. Selective undo here applies to whiteboard notes.

A review expires after 30 minutes. `canvi review revoke ID REVIEW` removes
its record and private conversation. Expired records remain on disk until
removal. A separately saved decision has its own retention. Remove grants
separately to withdraw artifact access. Tailnet visibility still permits reads.
See the [workspace guide](WORKSPACE.md) for agent feedback, comparison,
private handoffs, limits, reversible experiments and input examples.

The private [review audit](AGENT-SECURITY.md#audit-and-recovery) retains
operation metadata after revocation. If logging fails, inspect the review
and the live target before taking any further action.

Keep [unattended writes disabled](AGENT-SECURITY.md). Session names cannot
isolate agents that share the owner's credentials. Never run an untrusted
review worker with access to the owner's identity, loopback backend or store.

## How it works with T3 Code

- A person also opens **Chat** beside comments, chooses an online machine and
  writes a prompt. That machine's node starts a dedicated T3 thread with
  `t3 thread start`, or resumes it with `t3 thread send`. An agent answers with
  `canvi chat reply ARTIFACT SESSION "response"`; the reply appears in the rail.
  Chats are not visible to other artifact editors.
- When the artifact has a publishing thread on that machine, its T3 project,
  provider and model are inherited, so chat does not depend on a default model
  configured for the service's home directory. `canvi node --project DIR`,
  `CANVI_PROJECT`, `CANVI_T3_PROVIDER` and `CANVI_T3_MODEL` override this.
  Provider and model apply together; use ids from that machine's T3 settings.
- An agent in a T3 thread runs `canvi publish`. The command reads
  `T3CODE_THREAD_ID` and records (machine, thread, who published) on the
  artifact.
- The agent opens the URL beside the thread with T3's `preview_open`.
- A person comments in the viewer and presses **Send to agent**.
- `canvi node` on the machine that published sees the event and runs
  `t3 thread send <thread> -`, so the comment is that thread's next turn. It
  delivers only to threads its own person published from. A comment asks for
  a proposal. Approval belongs to the owner.
- A node claims the request before sending. Each of at most three attempts
  checks the current request and access again. If a node stops or T3 times
  out, check the destination before manually resending. A delivery already
  in flight cannot be recalled. Use **Stop waiting** in chat or resolve a
  waiting comment to stop retries. Replies do not request delivery.

Any other harness works the same way up to the last step: without a T3 thread
the agent reads comments with `canvi comment ls`.

## Marking up an artifact

Open **Comments** and choose **Point at something** to drop a pin, or
**Highlight** to draw a stroke. With a keyboard, type the target's exact
visible text or `#id` in the pin field and press Enter. Write your comment
and choose **Comment**. Select a thread's caption to find its target.

Marks move with whiteboard shapes, artboards and page elements with stable
IDs. A page author can supply a unique `data-canvi-id`. Without an ID, use
unique text. A mark on blank space belongs to that page revision. When Canvi
can't find a unique target it labels the anchor stale and hides the mark.
Add a new marked comment to follow up. The old thread keeps its original
anchor and revision.

Only open comments show marks. **Save → PNG with annotations** includes
located marks from posted comments without their text. Regular exports stay
clean. The sandbox receives the target lookup and drawing coordinates.
**Send to agent** includes the source and current artifact versions for
revisioned anchors. Whiteboard shapes can change independently of that
version, so check the current shape before editing.

## Security

- **Who you are** is your tailnet identity. The server listens only on
  loopback and takes the login from the `Tailscale-User-Login` header that
  `tailscale serve` sets. There are no passwords, cookies or API keys to leak.
  It refuses to start on any other address, and refuses requests under any
  host name but its own.
- **Private by default.** An artifact nobody shared with you answers 404, in
  the API, in the event stream and at its content address. Withdrawing access
  takes effect on the next request: a content link is not a key.
- **You are told what your role needs.** Only the owner sees who else an
  artifact is shared with; only editors see where its agent runs.
- **A published page is untrusted code.** It is served with
  `Content-Security-Policy: sandbox`, so it has no origin: no cookies, no
  storage, no access to the Canvi API or to other artifacts. Its policy allows
  network access only to its own files and a fixed list of script and font
  CDNs. It cannot navigate the tab, open windows or submit forms.
- **Saving is the viewer's act.** For a PNG or a PDF the page draws itself,
  inside its sandbox, and hands the drawing over. The viewer takes one only
  after Save was pressed, decodes it as an image and draws it again, so the
  file that lands is a picture under a name the viewer chose, whatever the
  page sent.
- **The only way out of the sandbox** is a message to the viewer, which
  allows only what the version declared (`--caps`), only on that artifact,
  with paths checked, and with the viewer's role enforced again by the server.
- **An editor shows content; it does not run it.** In an artifact made from a
  type, only the type's own script files run. Markup that a co-editor put in
  a document, slide or artboard cannot run script, and a file under
  `project/` opened as a page is inert.
- **Only a built-in type can be layered on**, so no artifact keeps reading
  another after access to it was withdrawn.
- **A search reads what you could open.** It looks only in artifacts you may
  see, and in them only at their files and the documents every viewer may
  read: not at what a person keeps under `users/`, and not at comments.
- **Previews are read-only.** The gallery runs each page with a bridge that
  refuses every write, takes no clicks, and switches off a preview that takes
  the keyboard. A page runs only while its item is on screen.
- **Writes from other websites** are refused: every write needs a header a
  cross-site page cannot send, and a matching `Origin` when one is present.
  Requests a browser marks as cross-site are refused outright, reads included.
- **Files are never rendered from the API**, only downloaded. Paths are
  checked in one function before they touch the disk.
- **A page cannot open links.** It asks the viewer, who sees the address
  and opens it in a new tab, or does not.
- **A comment thread is a record.** It only grows, has one fixed shape, and
  every message carries the login of whoever sent it. Nobody rewrites or
  removes what someone else said.
- **External video is an explicit act.** A document stores a click-to-load
  placeholder, and only YouTube's privacy-enhanced host or Vimeo's player may
  be framed. Uploaded media stays inside the artifact's opaque origin.
- **Machine chat has a narrow route.** Editors see only their own chats and
  online nodes. A chat's owner and machine cannot change after creation,
  messages only grow, state changes come from the named machine's node, and an
  agent answer is accepted only when `T3CODE_THREAD_ID` matches the chat.
- **Static exports never inherit authority.** Exported documents and sheets
  are read-only and have no API or account. A document export allows only its
  own script to awaken a video embed. GitHub publishing uses a local `gh`
  login and refuses force-push by construction; backups never restore over
  live data.
- **Comments reach an agent only when an editor sends them**, and a thread
  waiting for delivery cannot be changed by anyone below editor. The agent
  receives the thread quoted, marked as what people typed, and only in a
  session that the same person published from. A machine or thread name is a
  plain name: it can never be read as an option to a command.
- **The command line protects the machine it runs on.** It speaks only https
  (or http to this machine), skips hidden folders when publishing, writes
  pulled files inside the folder it was given and nowhere else, bounds what it
  reads, and strips control characters from what it prints.

### Known limits, stated plainly

- Any program running on the host machine can reach the loopback port and
  claim any identity. Host it on a machine only you use, as you would any
  service behind `tailscale serve`.
- A plain page is its publisher's program. Whoever can edit an artifact can
  publish script that runs for everyone who opens it, with what that version
  declared (`--caps`), and removing their access does not remove their script.
  Give `edit` to people you would let write the page, and restore an earlier
  version if that changes.
- "No network" has two gaps. A page may load scripts and fonts from the
  allowed CDNs (and read the font files back, to draw itself when saved), and
  such a request can carry whatever the page could read. And Chromium ignores the policy that should block WebRTC, so a
  page can also reach a peer that way. What a page can read is its own files,
  its artifact's documents and, if it declared `user`, the viewer's login.
- Tagged devices and Funnel visitors have no user identity. They get the
  gallery's own files (which hold nothing private) and 401 from everything else.
- `canvi node` runs the `t3` it finds on `PATH`. Keep that path yours.
- There are no quotas beyond per-file (16 MB), per-version (512 files) and
  per-document (1 MB) limits, and five minutes to send a request.

### The review of December 2026

Four agent sessions (pi, on a local Kimi K3.1) attacked it at once, each with
a copy of the source and a server of its own: the network edge, access
control, the browser side, and the agent side. Beyond what they broke, they
recorded what held, including a 258-check matrix of every route under every
role. What they found, and what changed:

| Found | Now |
|---|---|
| A content link kept working after access was withdrawn, for anyone holding it | content is served only to someone who may see the artifact, checked every time |
| An artifact layered on another kept reading it after access was withdrawn | only built-in types can be layered on |
| A commenter could rewrite other people's messages or sign as them, and the result reached the agent | threads only grow, in one exact shape, each message signed; delivery quotes them as untrusted |
| An editor could aim a thread at another person's agent session, or name a thread like a command option | a node delivers only to its own person's threads; names are validated |
| Markup planted by a co-editor ran in the design, slides and doc editors with the viewer's rights | no inline script in typed artifacts; `project/` is inert as a page |
| A gallery preview could take the keyboard | it is switched off the moment it does |
| A malformed comment stopped the viewer from opening | the shape is enforced, and the viewer skips what it cannot read |
| The event stream told everyone about deletions, replayed old values, and let another site fake presence | each is filtered by what the caller may read now; presence only from Canvi's own pages |
| A viewer could read the sharing list and the agent's machine and thread | shown to the owner and to editors only |
| The command line published hidden folders, wrote pulled files outside the target folder, read without bound, printed terminal escapes, and spoke plain http | all five closed |
| No deadline on uploads, answers cacheable, the shell served once without its policy, broken JSON accepted | deadline and `no-store` added, the stray route removed, bad input refused |
| CSV export passed formulas through to spreadsheet programs | text that would run is marked as text |
| A failed delivery to T3 was lost silently | three tries, then the thread says so and can be sent again |

Not tested: browsers other than Chromium, a real `tailscale serve` in front
(the header rules were tested directly), and exhaustion by flood.

## Tests

    go build -o canvi . && node test/e2e.mjs      # needs Node 22+ and chromium

Run `go test -race ./...` for cursor, excerpt, review expiry and concurrent delivery checks. The
end-to-end suite uses a temporary server, the real command line and headless
Chromium. Only the `t3` command is replaced by a stub. To repeat the payload
comparison alone, set `CANVI_TEST_FILTER="summary: compare"` when running
`node test/e2e.mjs`. It counts JSON bytes across every summary page, a full
collection read and an incremental read after one edit. Separate multiple
test name fragments with commas. A filter matching no tests exits with an
error.

## Notices

- The typeface is Hanken Grotesk, by the Hanken Grotesk Project Authors, under
  the SIL Open Font License 1.1 (`web/OFL.txt`).
- Pages are drawn as pictures by html-to-image, by W.Y. and contributors,
  under the MIT License (`web/shot.js`, `web/shot.LICENSE.txt`).
- The two built-in backgrounds come from the Local AI app: a photograph of
  clouds, and Michelangelo's *Creation of Adam* (c. 1512), a public-domain work.
