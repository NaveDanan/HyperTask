# HyperCloud server

HyperCloud adds shared Hyper-Bot rooms, scheduled bot runs, and reminder email to the HyperTask backend. The Helm chart routes the service through the same HTTPS origin as AppFlowy Cloud and GoTrue. Bot execution and approval take place on the owner's HyperTask desktop.

## Configuration

Node.js 24+ and PostgreSQL are required. The server applies its versioned SQL migrations to the `hypercloud` schema under a PostgreSQL advisory lock. Back up that schema with the rest of the stack database. The chart uses the existing database user and application Secret.

| Environment variable | Purpose or default |
| --- | --- |
| `PGHOST`, `PGPORT` | PostgreSQL endpoint. Defaults to `localhost:5432`. |
| `PGUSER`, `PGDATABASE`, `POSTGRES_PASSWORD` | Required database credentials. |
| `JWT_SECRET` | Required GoTrue HS256 signing secret, at least 32 characters. |
| `HYPERCLOUD_CLOUD_URL` | Required AppFlowy Cloud base URL. |
| `PORT` | HTTP port, default `8081`. |
| `HYPERCLOUD_MEMBERSHIP_CACHE_MS` | Workspace-list cache for reads, default `30000`. Set `0` to disable. |
| `HYPERCLOUD_LEASE_MS` | Worker lease, default `30000`. |
| `HYPERCLOUD_OFFLINE_EXPIRY_MS` | Time to pick up queued work or recover an expired lease, default `86400000`. |
| `HYPERCLOUD_MAINTENANCE_MS` | Schedule and run-expiry check interval, default `1000`. |
| `HYPERCLOUD_MISFIRE_GRACE_MS` | Time after the due timestamp in which a `skip` schedule can still fire, default `15000`. |
| `HYPERCLOUD_REQUESTS_PER_MINUTE` | Basic authenticated request limit per user per replica, default `240`. |
| `NODE_EXTRA_CA_CERTS` | Optional PEM trust bundle. The chart sets both this variable and `SSL_CERT_FILE` when a CA ConfigMap is configured. |

Reminder email is disabled until both `HYPERCLOUD_SMTP_HOST` and `HYPERCLOUD_SMTP_FROM_ADDRESS` are configured. The sender display name defaults to HyperTask and can be set with `HYPERCLOUD_SMTP_FROM_NAME`. Set `HYPERCLOUD_SMTP_SECURE=true` for implicit TLS, which defaults to port 465. Otherwise the port defaults to 587 and STARTTLS is required by default. Override with `HYPERCLOUD_SMTP_PORT` and `HYPERCLOUD_SMTP_STARTTLS`. Authenticated relays require both `HYPERCLOUD_SMTP_USER` and `HYPERCLOUD_SMTP_PASSWORD`.

For Helm, enable `hypercloud.smtp.enabled` and supply `host`, `fromAddress`, and any port or TLS overrides. When the relay requires credentials, set `user` and point `existingSecret` and `passwordKey` to an existing Secret in the release namespace. Use `egressCidrs` to restrict the SMTP egress rule to relay addresses when NetworkPolicy is enabled.

`GET /hypercloud/health` checks liveness. `GET /hypercloud/ready` checks PostgreSQL and the migration table. Both are unauthenticated. Requests and WS frames have a 72 KiB cap. Use an HTTPS reverse proxy in front of the service.

## REST API

All routes below are relative to `/hypercloud/api/v1/workspaces/{workspaceId}`. Send `Authorization: Bearer <GoTrue access token>`. JSON request bodies require `Content-Type: application/json`. Errors include an `error` code. A workspace outsider gets `403` and an unauthorized room or resource lookup returns `404`. Request and response schemas are in [HyperCloudProtocol.ts](src/HyperCloudProtocol.ts).

| Method and route | Behavior |
| --- | --- |
| `GET /members` | List workspace members with the IDs used for room grants. |
| `GET /rooms` | List rooms in which the caller participates. |
| `POST /rooms` | Create a room with `{name}`. The creator is its owner and sole participant. |
| `GET /rooms/{roomId}` | Return the room, current sequence, participants and active bot contributions. |
| `POST /rooms/{roomId}/participants` | The room owner grants access with `{userId}`. |
| `DELETE /rooms/{roomId}/participants/{userId}` | The room owner removes a member, revokes their contributions and cancels outstanding runs for or requested by that member. |
| `POST /rooms/{roomId}/bots` | Contribute a local bot with `{botId, displayName, capabilities}` under the caller's identity. Revoke and re-contribute to change its display name or capabilities. |
| `DELETE /rooms/{roomId}/bots/{contributionId}` | The contributing user revokes their bot and cancels its outstanding runs. |
| `GET /rooms/{roomId}/messages` | Read messages in ascending sequence. Use `afterSeq` or `beforeSeq` and `limit` (1–100). The response contains `messages` and `hasMore`. |
| `POST /rooms/{roomId}/messages` | Post `{clientRequestId, text, mentionContributionId?}`. A mention queues one bot run. Retrying the same payload with the same request ID returns the original message and current run state. |
| `GET /rooms/{roomId}/runs` | Return up to 100 recent run states for the room. |
| `GET /schedules` | List the caller's schedules for this workspace. |
| `POST /schedules` | Create a schedule with `{name, botId, prompt, trigger, roomId?, enabled?, missedRunPolicy?}`. |
| `PATCH /schedules/{scheduleId}` | Update supplied fields. Set `enabled: false` to pause or `true` to resume. |
| `DELETE /schedules/{scheduleId}` | Delete a schedule. Runs already created retain their schedule ID. |
| `POST /schedules/{scheduleId}/run-now` | Create a run with `{clientRequestId}` even while paused. Retrying the ID returns the same run. |

## Reminder email

`GET /reminders` lists the authenticated user's reminders for the workspace and reports `emailAvailable`. `POST /reminders` creates a reminder. `PATCH /reminders/{id}` updates an existing reminder and `DELETE /reminders/{id}` removes it. The desktop uses idempotent `PUT /reminders/{id}` to reconcile queued changes. [HyperCloudReminderProtocol.ts](src/HyperCloudReminderProtocol.ts)

HyperCloud resolves the recipient from the account at delivery time. Each reminder has a durable email claim and sent timestamp. Explicit SMTP failures that establish non-acceptance are retried. When SMTP acceptance is unknown, the claim remains and the reminder shows an unknown delivery status. An operator can check relay logs using the deterministic Message-ID before deciding whether to retry. Desktop notifications have their own delivery state.

## Scheduled tasks

- `{kind: "once", at: "<ISO timestamp>"}` fires at the specified time and clears `nextRunAt`.
- `{kind: "interval", seconds: 60, startsAt?: "<ISO timestamp>"}` advances from its initial anchor. Without `startsAt`, the first occurrence is one interval after creation or a trigger change.
- `{kind: "cron", expression: "0 9 * * 1-5", timeZone: "Asia/Jerusalem"}` uses five fields and an IANA time zone through Croner.

Pausing preserves `nextRunAt`. Changing the trigger recomputes it. `run_once`, the default, queues one run for missed occurrences, then advances to the first future occurrence. `skip` advances past occurrences older than the grace period. A scheduled occurrence and its updated next time commit together, with row locking and a unique occurrence key across replicas. If membership or the required room contribution is absent at fire time, the schedule pauses. A shared-room schedule requires the owner's active contribution. Private schedules dispatch only to the owner's worker and require the bot to exist on that desktop. A queued run with no claim expires at the configured offline deadline.

## WebSocket and worker protocol

Connect to `/hypercloud/ws` using WSS. The optional protocol is `hypercloud.v1`. Send `{"type":"auth","token":"…"}` as the first frame within five seconds. Wait for `authenticated`. Open a new connection when the access token expires. Commands after auth include a caller-generated `requestId` that the server echoes in the acknowledgement or error.

1. For a room feed, send `subscribe` with `workspaceId`, `roomId` and the last processed `afterSeq` (use 0 for the beginning). The server sends `subscribed` with `currentSeq`, then delivers ordered `message` frames after the cursor. Keep the processed sequence for reconnects. `presence` gives the current contribution list and availability. `run_status` reports shared run changes and `access_revoked` ends the subscription. Send `unsubscribe` with the workspace and room IDs to stop delivery.
2. Desktop workers generate a UUID once per installation and persist it as `workerId`. Send `register_worker` after auth. The worker must respond to WS pings. A replacement connection for the same worker UUID fences the older socket on all replicas. A clean disconnect drops that session's presence, and a lost connection times out.
3. On startup and reconnect, use `list_runs` with the workspace ID to reconcile the worker's inbox. `worker_run_status` and `schedule_fired` offer live hints for the authenticated owner. Use `claim_run` with `workspaceId` and `runId` to acquire a grant. The grant contains the prompt, allowed capabilities, lease token and deadline. `capabilities: null` means a private schedule uses the desktop's configured capabilities.
4. Open a durable local execution record keyed by `runId` and save the lease token before reporting `running`. Use `heartbeat` with the workspace ID, run ID and token to renew ahead of the deadline. The server accepts lease operations only from the current registered session with the active token. A different desktop for the same owner can reclaim work that never entered `running` after its lease expires.
5. The owner handles approvals locally. Report `awaiting_owner_approval`, then `running` with the same IDs and token when the desktop has cleared the applicable approval gate. Validate the bot and capability allowlist locally and wait for an acknowledged `running` state before starting effects. Report each later approval wait the same way. On denial, report `cancelled`; for failures, report `failed`. `progress` is an optional percentage.
6. If a started run loses its connection or lease, only the original durable desktop can recover it. It calls `claim_run` with the saved `resumeLeaseToken`, checks `started` in the grant, and resumes from its journal. It must stop initiating work when it loses the lease. A missing or ambiguous execution record requires operator recovery or expiry, as replay could duplicate effects.
7. For shared success, send `report_run` with `status: "succeeded"` and the public `result` text. The server commits one bot-authored transcript entry per run in the same transaction. Retrying the terminal report is safe. For a private schedule, send the status without result text and retain output locally.

The run states are `queued`, `claimed`, `awaiting_owner_approval`, `running`, `succeeded`, `failed`, `cancelled`, and `expired`. Each replica uses a dedicated PostgreSQL LISTEN connection. Commits send ID-only wakeups, and every replica reads the ordered transcript and run events from PostgreSQL. Delivery catches up every 15 seconds and when its listener disconnects or reconnects. After a socket reconnect, recover the transcript by sequence and reconcile run state via REST or `list_runs`. The workspace feed also reports room grants and participant changes.

## Authorization and data boundaries

The service verifies the GoTrue token signature, expiry, `authenticated` audience and UUID subject. Authenticated workspace checks use the caller's token on `GET /api/workspace` with the same bearer auth as AppFlowy's Rust `client-api`. HyperTask's `get_all_workspace` and `get_workspace_members` use that upstream client. HyperCloud checks workspace access directly against `af_workspace_member`, `af_user` and `af_workspace` as well. This supports checking a proposed participant, checking live subscriptions and running the offline scheduler without holding tokens for absent users. The SQL uses only membership and soft-delete state. Changes to the AppFlowy schema must be tested when upgrading its image. A room grant is required in addition to workspace membership, and both are checked before sending a transcript page.

The service stores shared messages, contributions, scheduled prompts, run state and attribution. Model, Outlook and Jira credentials, approval records and private bot history stay on the desktop. Every participating bot and its model provider may receive the shared transcript. Anyone with an owner's valid access token can act as that user, so keep tokens and desktop run journals private. The server fences claims and result writes. The desktop must persist checkpoints and use provider idempotency for external side effects when supported. An already-issued external request may finish after lease or access revocation.

## Desktop connection

In HyperTask's self-hosted mode, the desktop uses its existing GoTrue session for the HyperCloud worker and room feed. Use an HTTPS server for packaged builds and Keycloak. An unpackaged desktop build can use email and password with an HTTP loopback origin such as `http://127.0.0.1:<port>`. Provide separate Electron `--user-data-dir` and `HYPERTASK_SUPPORT_DIR` directories when testing two accounts on the same machine. The desktop stores the worker ID and protects saved run leases with the OS credential store. Shared runs use a separate execution record and require approval on the owner's desktop before execution.

## Local build and verification

From `hypercloud/server`, build the service with its locked dependencies already present in `node_modules`. The unified Docker build uses the pinned local Node, AppFlowy Cloud, GoTrue and admin images and installs Debian bookworm nginx and OpenSSL packages inside BuildKit.

```sh
npm run typecheck
npm test
npm run build
cd ..
docker build --pull=false --platform linux/amd64 \
  -t hypercloud:1.1.0-20261201.2 -t hypercloud:dev .
cd server
npm run test:integration
```

The [unified Dockerfile](../Dockerfile) packages the compiled server, its production dependencies, pinned AppFlowy Cloud binaries and admin assets, GoTrue and its migrations, and Debian nginx. Run `hypercloud server`, `hypercloud sync`, `hypercloud auth`, `hypercloud admin` or `hypercloud gateway` to select the process. The auth role applies GoTrue migrations before starting. The gateway writes its runtime files under `/tmp/hypercloud-nginx`. Provide a writable `/tmp` mount for that role. The image records bundled source refs and digests in OCI labels and includes notices under `/usr/share/hypercloud/licenses/`.

The test runner starts real PostgreSQL, Redis and SeaweedFS from the local infrastructure pins and all five application roles from the unified image. It drives two independently routed server replicas through nginx, uses real identity and workspace APIs, and removes the isolated Compose project and its volumes afterward. It uses Docker's `--pull never` and verifies the local image's labels against the lock file.
