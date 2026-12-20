# MCP helpers — AI index
**Genetic tag:** `repo.tooling.user_cli.gen1` (shared with `@agentstack/cli`)

| File | Role |
|------|------|
| [execute.ts](execute.ts) | JSON-RPC `tools/call` `agentstack.execute` + transport-shed classification separate from domain `retryable`; surfaces JSON-RPC errors and enforces one deadline across fetch/retries; preserves step IDs and typed `dependsOn` / `condition` (`if` on wire); optional locale context |
| [__tests__/mcpExecute.test.ts](__tests__/mcpExecute.test.ts) | Transport regressions: success payload tokens, write retry safety, retryable domain errors, and whole-operation deadline |
| [discover.ts](discover.ts) | `discoverByIntent`, `getDiscovery`, preflight/summary GETs — pass `locale` for instruction-plane projection |
| [urls.ts](urls.ts) | `resolveMcpUrl` / `resolveMcpAuthToken` |
| [deviceCode.ts](deviceCode.ts) | urlencoded Device Code poller |
| [guidance.ts](guidance.ts) | `fetchMcpAiPrompt`, `recommendedDiscoveryLadder` (7-step ladder SoT mirror — CI: `sync-sdk-mcp-guidance.mjs`) |
| [index.ts](index.ts) | `AgentMcp` → `sdk.mcp` · subpath `@agentstack/sdk/mcp` |

Sideways: recipe `genetic-ai-starter/.../03-mcp-execute`, docs_site Python client (legacy).

**Batch step handoff:** keep every named step ID intact: results, `dependsOn`, and `{from: "stepId.path"}` references bind to that ID. `mcpExecute()` forwards `dependsOn` and maps typed `condition` to the server's `if` field. Do not coalesce named `agents.plan_get` rows client-side; the server owns anonymous read coalescing and preserves named receipt parity. The standalone conservative helper must also leave a batch intact when any dependency, condition, or step reference could be affected by renumbering implicit `step_N` IDs.
