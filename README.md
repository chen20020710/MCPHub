# MCPHub Gateway

An MCP (Model Context Protocol) gateway and management platform, and a
**secondary development (fork) product of mcphub-gateway / MCPHub** with
additional enterprise-grade security and observability features.

| | |
| --- | --- |
| **Current version** | `v1.1.1` (this fork) |
| **Upstream base** | MCPHub `v1.3.9+` (`295a7114`) — [samanhappy/mcphub](https://github.com/samanhappy/mcphub) |
| **Repository** | [chen20020710/MCPHub](https://github.com/chen20020710/MCPHub) |
| **Maintenance** | Actively maintained fork with its own release line |

MCPHub lets you aggregate multiple MCP servers behind a single gateway, expose
them through a unified OpenAPI-compatible `/mcp` endpoint, manage API keys, and
observe every tool call. This fork builds on the upstream gateway and adds
multi-factor authentication, a login captcha with configurable IP banning,
file-backed call activity logging with rich filtering, and an interactive tool
playground — see [Added in this fork](#added-in-this-fork) below.

## ✨ Features

### Core (from upstream MCPHub)
- **Unified MCP gateway** — aggregate stdio, SSE, and HTTP MCP servers behind one endpoint.
- **Bearer key management** — issue API keys with granular per-server / per-group / per-tool access.
- **Server & group management** — organize servers, enable/disable tools, and apply routing policies.
- **Dashboard & search** — browse, search, and call tools from a clean React UI.
- **Smart routing & tool policies** — allow/deny rules and AI-assisted result compression.
- **OAuth applications** — let users authorize third-party apps against the gateway.

### Added in this fork
1. **Multi-Factor Authentication (TOTP)** — users can enroll a time-based one-time password
   (Google Authenticator, 1Password, Authy, etc.) with a scannable QR code and one-time backup
   codes. When enabled, signing in requires the password **and** a valid second factor.
2. **Login graphic captcha + IP brute-force ban** — the login form issues a server-rendered SVG
   captcha. After a configurable number of failed attempts from the same IP, that IP is banned
   for a configurable duration. Both the captcha toggle, the failure threshold, and the ban
   window are adjustable by an administrator in **Settings → Access → Login Security**.
3. **MCP call activity log** — every tool invocation is recorded with its input arguments, raw
   output, status, duration, the API key that was used, the username, and the source IP. The
   **Activity** page supports filtering by server, tool, status, group, username, API key
   (credential), and a minute-precise time range. This works out of the box in file-based mode
   (a database is not required).
4. **MCP Playground** — a dedicated page where you can pick any server and tool, fill in the
   parameters through an auto-generated form (derived from the tool's input schema), run the
   call, and inspect the formatted output. Every playground call is also written to the activity
   log.
5. **Market catalog from the official MCP Registry** — the Market page is proxied through the
   backend to `registry.modelcontextprotocol.io`, with schema mapping for list/search/pagination,
   featured placements, detail pages, and install methods (HTTP / npm / uvx / docker). The previous
   upstream `mcphub.app` registry endpoint is no longer reachable.

### Version history

Current fork release: **`v1.1.1`** (upstream base: MCPHub `v1.3.9+`).

| Version | Highlights |
| --- | --- |
| `v1.1.1` | Release build: the dashboard and login page now report the packaged version (`v1.1.1`) instead of the `dev` placeholder. |
| `v1.1.0` | Rebased on upstream `v1.3.9+`: same feature set re-applied on the latest gateway code — TOTP MFA, captcha + IP ban, file-mode activity log, playground, and a market catalog backed by the official MCP Registry. |
| `v1.0.0` | Initial secondary-development release: TOTP multi-factor authentication, login captcha with configurable per-IP brute-force ban, file-backed activity log (input/output, credential and minute-precise time filtering), MCP Playground, captcha input/image layout, and MFA login reliability fixes. |

## 🧱 Tech Stack

- **Backend**: Node.js + TypeScript (ESM)
- **Frontend**: React 19 + Vite + Tailwind CSS
- **Storage**: file-based JSON by default; optional Postgres / SQLite (`DB_URL`)
- **Auth**: JWT session tokens, TOTP (this fork), upstream BetterAuth integration

## 🚀 Quick Start with Docker

The easiest way to run MCPHub is with Docker:

```bash
docker build -f Dockerfile.deploy -t mcphub-custom .

docker run -d \
  --name mcphub \
  --restart unless-stopped \
  -p 18080:3000 \
  -v /opt/mcphub-data:/app/data \
  -e NODE_ENV=production \
  -e MCPHUB_SETTING_PATH=/app/data/mcp_settings.json \
  -e ADMIN_PASSWORD='YourStrongAdminPassword' \
  mcphub-custom
```

Then open <http://localhost:18080> and sign in with `admin` / the password you set.

Notes:
- `ADMIN_PASSWORD` is only applied on the **first** start, when no users exist yet.
- All persistent data (settings, users, API keys, MFA state, activity log, security settings)
  is stored under the mounted data directory (`/app/data` by default).
- The container exposes port `3000` internally; map it to any host port you like.

## 🛠️ Development

```bash
# Install dependencies
pnpm install

# Build the backend (tsc) and the MCP client
pnpm backend:build

# Build the frontend (Vite)
pnpm frontend:build

# Build everything
pnpm build

# Run
pnpm start
# or, in watch/development mode:
pnpm dev
```

## ⚙️ Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `MCPHUB_SETTING_PATH` | `/app/data/mcp_settings.json` | Path to the settings file; its directory holds all other data files. |
| `ADMIN_PASSWORD` | _(none)_ | Seeds the initial admin password on first start. |
| `DB_URL` | _(none)_ | When set, switches to database-backed storage. Leave unset for file-based mode. |
| `NODE_ENV` | `development` | Set to `production` for deployments. |

Login-security defaults (tunable in the admin UI):

| Setting | Default | Meaning |
| --- | --- | --- |
| Captcha enabled | `true` | Require a graphic captcha to sign in. |
| Max failed attempts | `5` | Failed logins from one IP before a ban kicks in. |
| Ban duration | `15` minutes | How long a banned IP must wait. |

## 🔌 Exposing the Gateway

MCP tools can be consumed programmatically through bearer keys:

```bash
# List tools
curl -H "Authorization: Bearer <your-key>" http://localhost:18080/mcp/v1/tools

# Call a tool
curl -X POST http://localhost:18080/mcp/v1/tools/<server>/<tool> \
  -H "Authorization: Bearer <your-key>" \
  -H "Content-Type: application/json" \
  -d '{"arguments": {"key": "value"}}'
```

All such calls are logged on the **Activity** page and can be filtered by the key name and time.

## 📄 License

This project retains the license of the upstream repository. See the upstream
[MCPHub](https://github.com/samanhappy/mcphub) for the original source and license terms.
