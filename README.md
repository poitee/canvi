# Canvi workspace preview

This branch is an experiment built on [0xSero’s Canvi](https://github.com/sybil-solutions/canvi). The [whiteboard tools](https://github.com/poitee/canvi/tree/whiteboard-ink-and-frames) can be tried separately. This preview adds a way for people and agents to discuss a specific change before it reaches a shared board.

![A proposed change beside the original whiteboard note and its supporting evidence](docs/review.png)

## Try a review on your machine

With Go 1.25 or later and Python 3.11 or later, run these commands from the root of this branch.

```sh
cd canvi
go build -o canvi .
python3 -B test/workspace_demo.py
```

Open the printed review link. Compare two proposals for a release plan, change the estimated rollback time, and see which choice still fits. You decide whether to apply either one. Press Enter in the terminal to discard the demo. The server uses a temporary directory, fictional logins and a loopback address. It runs without Tailscale, a connected agent or a model.

- [Walk through the example](canvi/WORKSPACE.md#try-it-in-a-temporary-project) and see how an agent receives a request for changes.
- [Explore the CLI](canvi/README.md#reviewing-one-proposed-edit) or run `python3 -B test/workspace_demo.py --check` in the module to check how stale evidence blocks an approval.
- [Read the permissions guide](canvi/AGENT-SECURITY.md) before evaluating shared access.

The install commands below download the original upstream release. Use the build instructions above for this preview. Keep test data separate from your normal Canvi directory.

## Canvi

A canvas for your tailnet. Agents publish pages, reports, design canvases,
decks, documents, sheets and whiteboards with one command. People open the
link in a browser, comment, and edit by hand. Comments go back to the agent
session that published.

It is one Go binary with no dependencies, one folder of data, and no accounts:
your Tailscale identity is your login.

## What it does

- **Publish anything an agent can write as HTML.** `canvi publish report.html`
  prints a link. Every publish is a new version; nothing is overwritten
  silently, and any version can be opened or restored.
- **Five built-in kinds** besides plain pages: `design` (artboards you select,
  restyle and retype in place), `slides`, `doc`, `sheet` (with formulas) and
  `whiteboard`. Several people, and agents, can work in one at once.
- **Start one yourself.** **New** in the sidebar makes any of the five, empty,
  in its own editor. A doc is written like any document: a bar for styles,
  lists, tasks, tables, pictures and links; `/` for the same from the
  keyboard; `# `, `- `, `[] `, `**bold**` as in Markdown; and pasted Markdown
  or rich text becomes clean document structure.
- **A project view for each folder.** Open a folder to see recent items and
  unresolved comments. Use the pin beside an item to keep it at the top as
  your personal brief across devices. New items and searches stay in that folder.
  Moving an item keeps its link, history and sharing settings.
- **Whiteboard tools.** Draw with the pen, erase a stroke, or drag a frame
  around shapes to move them together. Select a frame or arrow to label it.
  Pinch to zoom without leaving a mark.
- **Comments that reach the agent.** Point at something on the page, write a
  comment, press **Send to agent**. It arrives in the agent session that
  published the page, as that session's next turn.
- **Find work quickly.** Press **Ctrl K** or **⌘ K** in the shell to jump
  to a project, an item or the review queue. Switch to **List view** to
  browse without starting embedded previews.
- **Give feedback where you pointed.** Ask about a marked item, preview a
  request or attach a voice comment after listening. On a whiteboard the
  owner can open a [scoped review](canvi/README.md#reviewing-one-proposed-edit)
  on one note, name supporting evidence and compare two writers’ proposals.
  Participants can discuss revisions privately. Only the owner can apply
  or undo an approved note.
- **Pick up the work later.** **Inbox** shows reviews, shared changes and
  decisions to revisit. **Workspace** holds your personal decisions, project
  context, delivery limits, workflow and impact previews. Use **Export** on
  the artifact to try a private experiment or refresh a board or sheet from a
  local snapshot. See the [workspace guide](canvi/WORKSPACE.md).
- **Chat with your machines.** The **Chat** rail starts a dedicated T3 thread
  on an online machine or sends another prompt to it. Chat history belongs to
  the artifact and is private to the person who started it.
- **Useful editors.** Sheets have range styling, alignment, number formats,
  fill colours, formula-aware fill down, row/column tools and CSV import.
  Documents hold image and video uploads, captions, sizing, and YouTube/Vimeo
  embeds that load only after Play is pressed.
- **Portable copies and backlinks.** Open **Backlinks** to see accessible
  items that reference this one. **Export → Portable copy** previews
  documents as Markdown, sheets as JSON and whiteboards as JSON Canvas.
  Review omissions and sensitive content before saving. See the
  [private Git workflow and recovery limits](canvi/README.md#portable-copies).
- **Backups across the tailnet.** `canvi backup` copies verified archives
  to configured machines and restores into a new folder. These unencrypted
  copies include the content-signing key. Store them in a protected location.
- **Publish anywhere.** Plain pages, documents with media, and read-only
  sheets export as static sites. `canvi site github` publishes an existing
  repository with your own `gh` login, without force-pushing.
- **Save what you see.** Any item saves as a PNG or a PDF, prints, or downloads
  as the HTML it was written in. On a design canvas that is the selected
  artboard at full size, or every artboard as a page of one PDF.
- **Works on a phone.** Two fingers move and scale a canvas or a whiteboard;
  any other page zooms the way the browser does.
- **A cover of your own.** The picture across the top of the gallery is one of
  two built in or one you add, which stays in your browser. **Move the
  picture** in the Cover menu lets you drag and zoom it to choose what shows.
- **Sharing by tailnet identity.** Everything is private until you share it,
  with the whole tailnet or with one person as viewer, commenter, interactor
  or editor.
- **Pages are sandboxed.** A published page is untrusted code: it has no
  origin, no cookies, no access to the API, and no network beyond its own
  files and a short list of script and font CDNs.
- Only an artifact's editor can start a machine chat. The chat is visible only
  to its owner, prompt text is signed by their tailnet login, and a reply is
  accepted only from the matching T3 thread on the chosen machine.
- **Any agent can use it.** The interface is a command line and a skill file.
  Nothing is specific to one model or harness.

## Set it up

You need a tailnet with MagicDNS and HTTPS certificates turned on. On the
machine that will host the canvas (Linux with systemd):

    curl -fsSL https://raw.githubusercontent.com/sybil-solutions/canvi/main/install.sh | bash -s -- server

It prints the canvas's address. On every other machine, with that address:

    curl -fsSL https://raw.githubusercontent.com/sybil-solutions/canvi/main/install.sh | bash -s -- https://HOST.TAILNET.ts.net:8443

[`install.sh`](install.sh) puts the command in `~/.local/bin`, installs the
skills in every agent harness it finds, writes one rule into each harness's
instructions file so that agents use Canvi as the canvas, and runs the
services. On the host it puts the server behind `tailscale serve`, which
answers on the tailnet and nowhere else. Run it again with no argument to
update.

Or hand the job to an agent: give it
[`canvi/skills/canvi-deploy/SKILL.md`](canvi/skills/canvi-deploy/SKILL.md) and
say "set up Canvi". That skill covers the checks to make first, updating,
moving, removing, and what to do when something fails.

Then:

    canvi publish report.html --msg "First draft"
    # id: k3f9x2…   version: 1   url: https://HOST.TAILNET.ts.net:8443/a/k3f9x2…

To build it yourself (Go 1.25 or newer, standard library only):
`cd canvi && go build -o canvi .`. [`deploy.sh`](deploy.sh) builds from a
checkout and installs on a list of your own machines over SSH.

To try it on one machine with no tailnet, give it a stand-in identity:

    canvi serve --dev-user you@example.com --addr 127.0.0.1:7070
    CANVI_URL=http://127.0.0.1:7070 canvi publish report.html

## The command line

| | |
|---|---|
| `canvi publish FILE\|DIR [--id ID] [--msg M]` | publish a page, or a new version of one |
| `canvi edit ID PATH --old A --new B` | change one piece of text in a published file |
| `canvi new design\|slides\|doc\|sheet\|whiteboard --title T` | make one of the built-in kinds; prints how to fill it |
| `canvi get ID [PATH] [--dir D] [--v N]` | read an artifact, one file, or all of it into a folder |
| `canvi ls`, `canvi log ID`, `canvi restore ID N [--if HEAD]`, `canvi rm ID --yes` | list, history, bring back a version, delete |
| `canvi share ID [--access tailnet\|private] [--grant who=role] [--revoke who]` | who may see and do what |
| `canvi doc set\|get\|update\|ls\|load\|rm ID PATH` | the small JSON documents a page keeps its state in |
| `canvi summary ID`, `canvi changes ID --since CURSOR`, `canvi select ID PATH` | inspect shared objects with bounded reads |
| `canvi inbox --attention`, `canvi review show ID REVIEW` | find requests for your login and inspect one proposal |
| `canvi handoff --folder PROJECT --include goals` | preview explicitly chosen personal context |
| `canvi impact --sheet ID`, `canvi refresh ID SNAPSHOT.json` | preview affected notes or incoming data |
| `canvi export ID [--dir DIR --approve DIGEST]` | preview or save a reviewed portable copy |
| `canvi backlinks ID [--offset N]` | list accessible items that link here |
| `canvi site export ID --dir DIR` | write a static-site bundle for any host |
| `canvi site github ID --repo OWNER/REPO` | publish to GitHub Pages on the chosen branch |
| `canvi backup [copy\|list]`, `canvi backup restore MACHINE BACKUP` | replicate, inspect and safely restore tailnet snapshots |
| `canvi chat ls\|reply ID SESSION` | read a machine chat or answer from its agent |
| `canvi comment ls\|add\|reply\|resolve\|send ID` | read and answer comment threads |
| `canvi events`, `canvi node`, `canvi doctor`, `canvi skill` | follow changes, deliver comments, check the setup, print the skill |

`canvi` alone prints the full list.

## The two skills

- [`canvi`](canvi/skills/canvi/SKILL.md) is how an agent uses the canvas:
  publish, edit, read and answer comments. `canvi skill` prints it.
- [`canvi-deploy`](canvi/skills/canvi-deploy/SKILL.md) is how an agent sets
  Canvi up, updates it and repairs it. `canvi skill deploy` prints it.

Both are plain text for any agent with a shell. `install.sh` puts them in
every harness it finds.

## Security

The short version, with the detail in
[`canvi/README.md`](canvi/README.md#security):

- The server listens only on loopback and takes identity only from the header
  `tailscale serve` sets. No passwords, cookies or keys exist to leak.
- Private by default. What you were not given answers 404.
- A published page runs in a sandbox with no origin. Its only way out is a
  message to the viewer, which allows what that version declared and nothing
  else, and the server checks the viewer's role again.
- A comment reaches an agent only when an editor sends it, quoted, with each
  line signed by the login that wrote it.

In December 2026 it was tested by four attacking agent sessions, each with the
source and a server of its own: the network edge, access control, the browser
side, and the agent side. They reported 31 findings. Twenty-six are fixed, and
every fix in the code but one has an end-to-end test (the exception is a five-minute
deadline on uploads, which a test would have to wait out). The five that
remain are limits of the design, written down under
[Known limits](canvi/README.md#known-limits-stated-plainly).

## Tests

    cd canvi && go build -o canvi . && node test/e2e.mjs      # needs Node 22+ and chromium

There are no unit tests. All 60 tests start the real server, drive it with the
real command line as an agent would, and open real pages in headless Chromium
as a person would. Only the `t3` command is replaced by a stub.

## What is in this repository

- [`canvi/`](canvi/) is the program: a small standard-library Go server and plain JavaScript.
  [`canvi/README.md`](canvi/README.md) explains how it is put together.
- [`install.sh`](install.sh) sets one machine up; [`deploy.sh`](deploy.sh)
  builds from a checkout and does the same on a list of machines.
- [`canvi/skills/`](canvi/skills/) holds the two skills.
