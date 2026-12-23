# HyperTask read-only Hermes pilot

The bridge is unregistered. No desktop, HyperApps, scheduled or shared execution path starts it. Run the isolated fixture from `frontend/electron` with `npm test -- HyperHermesAcp HyperBotToolBroker`. It launches only the packaged Node relay source against synthetic project data and an in-memory ACP peer.

## Host contract

Only an opted-in local owner turn can supply a grant. A future supervisor must check the signed-in identity, workspace, selected project, bot instance, run, attempt, lease, credentials revision, exact provider-qualified model and verified context of at least 120,000 tokens. Give it a dedicated account home and OS isolation, no ambient credentials, plugins, tools, delegation or forks, and an empty scratch directory. Verify the executable paths and installed build before launching anything. Keep the gateway, HyperTask pipe endpoint and relay in the same trusted environment.

```ts
// In a trusted supervisor after admission. Never construct current() from agent messages.
await runHyperHermesAcp({
  stdin: acpProcess.stdin, stdout: acpProcess.stdout,
  host: { tools: accountRegistry, current: readCurrentHostState },
  cwd: emptyScratchDirectory, node: verifiedNodePath, relay: verifiedRelayPath,
  text: ownerRequest, signal: runAbort.signal, progress: showUntrustedProgress,
});
```

- Supply a fresh process and a short-lived grant for each turn. Abort immediately on revocation, account change or shutdown. Return null from `current()` when authorization lapses. The broker compares the current grant with its original snapshot, rechecks tool policy and verifies the registry schema and destination before releasing results.
- The local pipe authenticates one discovery relay and one execution relay. Hermes [releases discovery before attaching a viewer](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/gateway/session_local_mcp.py#L181-L214) and [rechecks the tools at prompt admission](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/gateway/session_local_mcp.py#L396-L430). Only the random pipe ID and token are added to the MCP environment. Never log ACP frames or inherit personal settings.
- The broker projects `hypertask_list_project_documents` to `{}` and `hypertask_search_workspace` to `{ query, limit? }`. It supplies the project ID itself. Search covers page titles and document text below the selected project, omitting rows and pagination. Check `scanned.unreadable` and `incomplete` before interpreting zero matches.
- The trusted host must independently attest the session ID, effective model, isolation and **complete** effective tool manifest as soon as session creation completes. Match each session-prefixed MCP name to the verified relay, normalize to the original ID and compare the full description and input schema in grant order. Preserve unexpected entries so the broker refuses them. Never copy the expected manifest into the attestation.
- [Hermes v1.0.8 session creation](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/acp_adapter/gateway_server.py#L300-L351) omits that evidence and [allows partial discovery](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/gateway/session_local_mcp.py#L235-L259). **Keep live use disabled** until independent verification exists. Unstamped source checkouts that report `0.0.0` are refused. The relay uses the [supported MCP initialize fallback](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/tools/mcp/connection.py#L1038-L1057).
- The adapter ends the turn at grant expiry or five minutes, whichever comes first. Local revocation fences later results. Remote cancel and close are best effort. Stop the process and reconcile unknown outcomes in the supervisor. Never replay automatically or treat progress as evidence of a completed action.
