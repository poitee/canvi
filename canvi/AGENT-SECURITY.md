# Reviewing Canvi access before enabling autonomous writes

**Keep agent changes human-directed** until the service, workers and delegated permissions meet the checks below. Use a disposable instance with synthetic data to test automation.

## Where authority comes from

| Boundary | Current behavior | Operational consequence |
| --- | --- | --- |
| Person → Tailscale Serve → Canvi | Serve supplies the signed-in login. The production server expects this identity on loopback. Development mode substitutes test identities. | Keep the listener on loopback. Require Serve for remote access. Never expose a development server. A network connection alone does not grant artifact access. |
| Host → service and data | Canvi trusts local callers. The service account can read its own files, including private documents, chats and signing material. | Keep untrusted tools outside the server's local network and storage boundary. A separate user protects files but does not by itself isolate loopback. |
| Viewer → rendered content | The viewer hosts sandboxed content. The bridge limits operations to declared capabilities and the server enforces roles. Gallery previews refuse writes. | Grant edit only to trusted publishers. Revoking an editor cannot undo previously published content or recall downloaded copies. Review earlier versions before restoring. |
| Comment → publishing session | Ordinary comments wait for an editor to send them. The node quotes and attributes the text and checks the publishing identity and target. | Treat text, attachments and quoted instructions as untrusted data. An editor's send action authorizes review of that artifact only. Quoting does not constrain a model's tools. |
| Machine chat → T3 | A chat belongs to its initiator. The node routes it to an agent session. | Keep chat and comment workflows distinct. A message prefix, host, thread ID or project folder cannot independently grant authority. |

The [Tailscale Serve identity documentation](https://tailscale.com/docs/features/tailscale-serve) describes the local trust boundary. See also [Canvi's documented limits](README.md#known-limits-stated-plainly), including third-party content and browser networking. Sandboxing alone cannot guarantee that data stays offline.

## Effective permissions

Roles accumulate from top to bottom. These permissions apply to an individual artifact. Folder names are organizational metadata.

| Role | Additional actions |
| --- | --- |
| No access | No listing, content or events for the private artifact. |
| View | Read the artifact and comments. A viewer can write their own private user state. |
| Comment | Add feedback. Sending it to an agent requires an editor or owner. |
| Interact | Change shared application data, including whiteboard shapes. |
| Edit | Publish versions, rename, send feedback and use eligible machine chat. |
| Owner | Change grants, visibility, filing, archival and deletion. |

For complete removal, check both the direct grant and the artifact's visibility. A tailnet-visible artifact still grants view after an explicit edit grant is removed. Changing visibility to private does not clear other direct grants. Check effective access after each change. Preserve the separate ownership rules for private user data and chats.

## Human-directed review

The separate `writer` and `reviewer` roles are read-only on live artifact
content. Both can read the whole artifact. Only the named writer can submit
a replacement for the object in an owner-opened review. The owner and named
reviewer can ask questions or request revisions. Each proposal is immutable.
Requesting changes suspends approval until a new proposal has its own digest.
The owner alone can reject, apply or undo. Scope ends after 30 minutes, on
explicit revocation, or when sharing changes. The target and optional named
supporting note are checked under the same lock as the live write. Undo is a
new conditional edit of the exact applied whiteboard note.

The private inbox and individual waits are authenticated reads. A review
identifier or a link in the viewer grants no access. Reviews may hold private
drafts, messages, evidence and links to shared comments. Protect the review and any independently
retained decisions, context, workflow, recordings and experiments in the
store and in backups. Treat each as untrusted input when preparing a handoff.
The [workspace guide](WORKSPACE.md) describes visibility and removal.

Review approval is separate from legacy editing privileges. A worker running as an editor or owner retains
those privileges regardless of the session name.

There is no automatic approval path for these roles. Do not grant a worker
the owner's identity. Do not enable unattended writes until the isolation
and recovery checks below pass in the intended deployment. A synthetic
restore or a successful test with development identities alone cannot
establish that isolation.

## Conditions for unattended changes

1. **Isolate the worker.** Demonstrate that it cannot reach the trusted backend directly or read the service data, backup keys or T3 control state. Use a separate host or an equivalent isolated network and filesystem. Verify that the permitted path still works.
2. **Enforce delegation at the service.** Bind a short-lived grant to a verified actor, one artifact, permitted operations and a deadline. Separate reviewer and writer permissions. Deny new destinations, sharing, deletion and external publishing by default. Recheck on execution, including queued work and retries.
3. **Preserve human edits.** Pin the expected version or document revision. On conflict, reread and present a difference for review. Never automatically force an overwrite. Require human approval for executable content, capability expansion and cross-project actions.
4. **Bound delivery.** Record the initiating person, acting session, artifact, revision and outcome without copying private content into logs. Deduplicate delivery, cap retries and resource use, and stop after revocation. Verify that a reply cannot trigger an unbounded exchange.
5. **Prove recovery.** Test emergency disablement, an isolated restore with delivery disabled, and permission preservation before enabling a writer. A reviewer must fail a write even when given the same artifact and context as the writer.

## Repeat the checks

From the Go module directory with Node 22 or newer and Chromium available, run the full suite.

```sh
go build -o canvi .
node test/e2e.mjs
```

Set `CHROME` if Chromium is outside PATH. The suite uses temporary data, local test identities and a stub T3 command. It checks permissions and the delivery envelope. It does not validate live tailnet policy, operating-system separation, an agent's interpretation of a prompt or any future delegation service.

## Audit and recovery

* Canvi records review operations in `review-audit.jsonl` at the store
  root. After access checks, each mutation gets an action ID linking its
  intent and outcome. The records include logins, IDs, time, operation,
  status and available revisions. They omit paths, values, program output
  and approval digests. Reading a review does not append an entry.
* A failed intent write blocks all mutations except revocation. An owner
  can still revoke and receives an explicit warning if logging fails.
  A missing outcome requires checking the review and the live target.
  These files are separate from the target writes. Never assume a
  missing result means the change was rolled back. Preserve damaged
  journals for inspection and keep delivery disabled during recovery.
* The service account can modify its journal. Protect a separate copy,
  monitor disk use and plan retention before deployment.
