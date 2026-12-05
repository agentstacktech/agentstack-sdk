# SDK auth planes — credential surfaces

**Genetic tag:** `repo.platform.sdk.ai_surface.gen1`  
**Sideways:** [SDK_AI_SURFACE.md](../../docs/SDK_AI_SURFACE.md) · [INTEGRATOR_SCOPE.md](./INTEGRATOR_SCOPE.md) · [MCP_AUTH_SESSION_PERSISTENCE_DECOMPOSITION.md](../../docs/plans/MCP_AUTH_SESSION_PERSISTENCE_DECOMPOSITION.md) · [API_KEY_SERVICE_CAPS.md](../../docs/API_KEY_SERVICE_CAPS.md)

AgentStack clients authenticate through **distinct planes**. Each plane uses a different token shape, storage, and refresh path. Pick one plane per integration; do not mix bearer sources on the same channel without understanding refresh semantics.

---

## Plane map

| Plane | Who | SDK entry | Token | Refresh | `X-Project-ID` |
|-------|-----|-----------|-------|---------|----------------|
| **SPA session** | Human in AgentStack UI | `sdk.platform.auth.login({ email, password })` | Session JWT (+ JTI card) | `refresh_inplace` via Session OS | Active workspace / route scope |
| **Agent PAT (API key)** | Scripts, CI, headless agents | `sdk.platform.auth.useApiKey(key, projectId?)` | `user_api_key` / project PAT | None — rotate key | Constructor `projectId` or `sdk.updateProjectId` |
| **Device Code → PAT** | IDE agents (Cursor bridge) | `sdk.platform.auth.loginWithDeviceCode({ client_id })` | Minted PAT in env / `mcp.json` | Re-authorize; old PAT revoked on rotate | `context.project_id` on MCP batches |
| **Plugin Connect (OAuth)** | Native Cursor MCP (G-A174) | Not in npm SDK — IDE **Connect** | Short-lived JWT + refresh | `/mcp/.well-known/oauth-token` | `context.project_id` on execute |

**Hosted workspace** (`/s/{pid}/{bucket}/`): browser **hosted cookie** + workspace PID — not operator MCP auth. Use `@agentstack/hosted-wire` / tenant facades; see [HOSTED_WORKSPACE_INTEGRATOR.md](../../docs/sdk/HOSTED_WORKSPACE_INTEGRATOR.md).

---

## Decision (top-down)

1. **Tenant app in browser** → SPA session (`login` / existing Session OS bootstrap).
2. **Automation against one project** → API key + `useApiKey` (preferred over password login).
3. **Cursor / IDE MCP operator** → Plugin Connect when native tools are required; else Device Code Bearer in `~/.cursor/mcp.json` and `mcpExecute` / `sdk.mcp.execute` bridge.
4. **Never** embed admin `/api/admin/*` in integrator SDK (`sdkAudience: 'integrator'` default).

---

## SDK examples

### Headless agent (recommended)

```typescript
import { AgentStackSDK, mcpExecute, resolveMcpUrl } from '@agentstack/sdk';

const projectId = Number(process.env.AGENTSTACK_PROJECT_ID!);
const apiKey = process.env.AGENTSTACK_API_KEY!;

const sdk = new AgentStackSDK({
  apiBase: 'https://agentstack.tech/api',
  apiKey,
  projectId,
});
sdk.platform.auth.useApiKey(apiKey, projectId);

const profile = await sdk.platform.auth.getProfile(); // session_ready probe
await mcpExecute(
  [{ action: 'discovery.list', params: {} }],
  { token: apiKey, projectId, mcpUrl: resolveMcpUrl('https://agentstack.tech/api') },
);
```

### Human SPA

```typescript
await sdk.platform.auth.login({ email, password });
sdk.updateProjectId(activeProjectId);
const projects = await sdk.platform.api.getProjects();
```

### Device Code (CLI / scripts)

```typescript
const result = await sdk.platform.auth.loginWithDeviceCode({
  client_id: 'cursor-plugin', // or product client_id from ops
});
// Persist result.token; Reload IDE window if rotating an old PAT
```

---

## MCP `credential_plane` vs app auth

| Concern | Plane |
|---------|--------|
| Cursor plugin unsigned / `service_cap_denied` | Operator **credential_plane** — widen caps or Connect |
| End-user sign-in inside a tenant product | MCP `auth.login` / REST `/api/auth/*` — **app auth**, not plugin OAuth |

`auth.get_profile` on MCP returns `credential_plane` metadata (key preview, caps, effective `project_id`). Use it before `agents.plan_get` / writes when JWT default pid is ecosystem `1`.

---

## Failure modes (SDK-aligned)

| Symptom | Likely plane | Recovery |
|---------|--------------|----------|
| REST 401 after MCP works | Connect JWT expired; SPA session cold | Reload + Connect, or switch bridge to PAT |
| `not_authenticated` on plugin MCP | Connect not completed | https://agentstack.tech/mcp/connect |
| `authorization_pending` | Device Code in progress | Poll activate URL |
| `service_cap_denied` | PAT too narrow | `apikeys.create` with `full_project` or preset from [API_KEY_SERVICE_CAPS.md](../../docs/API_KEY_SERVICE_CAPS.md) |
| Wrong tenant data | `project_id` drift | Set `sdk.updateProjectId` and MCP `context.project_id` to the tenant PID |

Classify client errors with [AI_ERROR_ACTION_MATRIX.md](./AI_ERROR_ACTION_MATRIX.md) (`classifyAuthFailure` parity in `@agentstack/sdk`).

---

## Observability

- **`auth.get_profile`** (MCP) or **`sdk.platform.auth.getProfile()`** (REST) — session probe; `tools/list` alone is not sufficient for cap-gated execute.
- Log **plane name** in integrator diagnostics (PAT vs session vs Device Code), never raw tokens.

---

## Related ops (not SDK)

| Doc | Role |
|-----|------|
| [CURSOR_MCP_OPERATOR_AUTH_RUNBOOK.md](../../docs/operations/CURSOR_MCP_OPERATOR_AUTH_RUNBOOK.md) | Connect vs Device Code for operators |
| [MCP_OPERATOR_AUTH_ACCESS_MODEL.md](../../docs/operations/MCP_OPERATOR_AUTH_ACCESS_MODEL.md) | Three IDE/VPS/product channels |