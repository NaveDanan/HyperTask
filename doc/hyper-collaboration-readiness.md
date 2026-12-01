# HyperTask collaboration server readiness

Checked from the Windows development machine on 2026-12-01.

| Capability | Status |
| --- | --- |
| Existing server | The development Compose stack is running AppFlowy Cloud 0.9.51, GoTrue 0.8.0, PostgreSQL, Redis, SeaweedFS and nginx. The backend, GoTrue and web endpoints returned HTTP 200. |
| Workspace data | Server-backed workspaces already support workspace members and database sync. Projects are workspace pages and tasks are database rows. Gantt uses the same rows and stores view configuration in `ViewPB.extra`. A two-account sync test on the company deployment is pending. |
| Company identity | The running development server advertises email sign-in and signup with auto-confirmation. Keycloak and Entra are disabled there. The production instance needs HTTPS, company-only sign-in, and no development sign-in shortcuts. |
| SMTP | SMTP is disabled in both GoTrue and Cloud on the development server. The production chart has relay settings and uses server-side Kubernetes Secrets for authentication. Delivery through the company relay is pending. |
| Shared Hyper-Bot | The desktop currently keeps bot definitions, rooms, transcripts, runs and pending approvals in a local account-scoped store. A group chat can include bots from that account. Cross-user rooms and bot execution need a server module. |

## Company deployment

For K3s, use the [production deployment guide](../hypertask/README.md) and its pinned Artifactory images. Company IT supplies the production DNS name, trusted HTTPS certificate chain, Keycloak realm URL and confidential client registration, SMTP host/port/TLS mode and approved sender, and credentials through the organization's secret store. For production on the existing VM stack, first decide whether to retain or migrate its data. Preserve database, object storage, and secrets across any migration.

The desktop opens GoTrue's Keycloak authorization endpoint in the default browser. Keycloak redirects to `https://<server>/gotrue/callback`. GoTrue then returns a one-time code to `hypertask-flutter://keycloak-callback?attempt=…`. Include that URL pattern in a custom GoTrue redirect allowlist. The production chart's existing `hypertask-flutter://**` entry covers it. Electron checks that the return belongs to the active attempt and redeems the code with its PKCE verifier on the configured HTTPS server. The desktop uses its existing GoTrue session handoff to open the workspace.

For the first pilot, create a shared server workspace, add two employee accounts, and verify:

1. Both employees can sign in with Keycloak, and an account outside the authorized company group is refused.
2. The invitation reaches the approved test inbox and the employee can join as the assigned role.
3. An edit to a task, a project page, a Gantt bar, and a Gantt view setting appears on the other desktop and survives restart. A user outside the workspace cannot open its data.
4. An attachment uploads and downloads through the production endpoint. Verify the app reconnects and syncs edits after going offline.
5. The tested backup restores both the database and attachments. Use export/import for local workspaces selected for migration to the server.

## Shared Hyper-Bot spaces

Use the server's GoTrue user identity and workspace membership for Hyper-Bot spaces. Store rooms, participant grants, transcript entries, run claims, and attribution in PostgreSQL. Recheck membership on room reads, writes, subscriptions, and run claims. Add shared rooms as an explicit action so that existing local chats and their history stay private.

For the first version, let users opt individual bots into a space with a display name and a list of allowed capabilities. A participant can address another participant's bot in a shared room. The server records the request and a single worker claim. The bot owner's connected desktop runs the bot, using its current credentials and approval workflow. Show the bot as unavailable when its owner has no connected worker. Keep Outlook, Jira, model credentials and private bot history within the owner's runtime. Treat the shared transcript as material each participating bot and its model provider can receive.

The acceptance test needs two distinct users, a private room and a shared room, one bot contributed by each user, and an outsider. Verify ordered messages, cross-user mentions, owner approval before any side effect, duplicate-run prevention on reconnect, and access revocation when a participant is removed.
