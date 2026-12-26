# @background-agents/sandbox-terminal

WebSocket-based PTY terminal for Daytona sandboxes. Provides a full interactive terminal experience using xterm.js, with automatic server setup inside the sandbox.

## Features

- **Full PTY support**: Run interactive programs like vim, htop, ssh, etc.
- **Real-time streaming**: Instant I/O via WebSocket
- **Terminal emulation**: Full ANSI color support, cursor positioning, scrollback
- **Resize handling**: Terminal automatically resizes to fit container
- **Web links**: Clickable URLs in terminal output
- **Theming**: Pass a custom color theme (e.g. light or dark)
- **Zero-friction setup**: Server auto-installed in sandbox

## Installation

```bash
npm install @background-agents/sandbox-terminal @daytonaio/sdk
```

## Quick Start

```typescript
import { Daytona } from "@daytonaio/sdk"
import { setupTerminal, WebSocketTerminal } from "@background-agents/sandbox-terminal"

// 1. Create sandbox and set up terminal
const daytona = new Daytona({ apiKey: process.env.DAYTONA_API_KEY })
const sandbox = await daytona.create()
const { websocketUrl, status } = await setupTerminal(sandbox)

// 2. Use the WebSocket URL in your React component
if (status === "running" && websocketUrl) {
  return <WebSocketTerminal websocketUrl={websocketUrl} />
}
```

## API Reference

### Sandbox Setup Functions

#### `setupTerminal(sandbox, options?)`

Sets up and starts the PTY terminal server in a Daytona sandbox. Auto-installs dependencies (ws, node-pty) if needed.

```typescript
import { setupTerminal } from "@background-agents/sandbox-terminal"

const result = await setupTerminal(sandbox, {
  expiresIn: 3600,  // URL expiry in seconds (default: 3600)
  port: 44777,      // Preview URL port to request a signed URL for (default: 44777).
                     // The PTY server itself always listens on 44777 — it does not
                     // read this option, so only the default currently works.
})

// Result:
// {
//   status: "running" | "starting" | "stopped" | "error",
//   websocketUrl?: string,  // wss:// URL for terminal connection
//   httpsUrl?: string,      // https:// URL for health checks
//   port: number,
//   error?: string,
//   details?: string,
// }
```

#### `getTerminalStatus(sandbox, options?)`

Check if the terminal server is running and get its URL.

```typescript
import { getTerminalStatus } from "@background-agents/sandbox-terminal"

const { status, websocketUrl } = await getTerminalStatus(sandbox)
```

#### `stopTerminal(sandbox)`

Stop the terminal server.

```typescript
import { stopTerminal } from "@background-agents/sandbox-terminal"

await stopTerminal(sandbox)
```

#### `httpsToWss(httpsUrl)`

Convert an `https://` URL to the equivalent `wss://` URL. Used internally by `setupTerminal`/`getTerminalStatus` to derive `websocketUrl` from the signed preview URL; exported as a standalone utility.

```typescript
import { httpsToWss } from "@background-agents/sandbox-terminal"

httpsToWss("https://3000-abc123.proxy.daytona.work") // "wss://3000-abc123.proxy.daytona.work"
```

### React Component

#### `WebSocketTerminal`

```tsx
import { WebSocketTerminal } from '@background-agents/sandbox-terminal'

<WebSocketTerminal
  websocketUrl={websocketUrl}
  onConnect={(pid) => console.log('Connected, PID:', pid)}
  onDisconnect={() => console.log('Disconnected')}
  onError={(err) => console.error('Error:', err)}
  fontSize={14}
  theme={{
    background: '#1e1e1e',
    foreground: '#d4d4d4',
    cursor: '#ffffff',
    selection: 'rgba(255, 255, 255, 0.3)',
  }}
/>
```

#### Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `websocketUrl` | `string` | required | WebSocket URL to connect to |
| `className` | `string` | `''` | CSS class for container |
| `onConnect` | `(pid: number) => void` | - | Called when connected |
| `onDisconnect` | `(code?, reason?) => void` | - | Called when disconnected |
| `onError` | `(error: Error) => void` | - | Called on error |
| `theme` | `object` | - | Terminal color theme |
| `fontSize` | `number` | `13` | Font size in pixels |
| `fontFamily` | `string` | `'Menlo, Monaco, "Courier New", monospace'` | Font family |

### Server Code (Advanced)

For custom deployments, you can access the raw server code:

```typescript
import { getPtyServerCode, getPtyServerPackageJson, PTY_SERVER_PORT } from "@background-agents/sandbox-terminal/server"

// Get the Node.js server code as a string
const serverCode = getPtyServerCode()

// Get the package.json for dependencies
const packageJson = getPtyServerPackageJson()

// Default port
console.log(PTY_SERVER_PORT) // 44777
```

## Protocol

Messages are JSON-encoded:

### Client -> Server

```typescript
// Send input to PTY
{ type: 'input', payload: 'ls -la\n' }

// Resize terminal
{ type: 'resize', cols: 80, rows: 24 }

// Keepalive ping (not currently sent by WebSocketTerminal, but a custom server may reply to it)
{ type: 'ping' }
```

### Server -> Client

```typescript
// PTY output
{ type: 'data', payload: '...' }

// Connection ready
{ type: 'ready', pid: 12345 }

// Process exited (handled by WebSocketTerminal, but not sent by the bundled PTY server)
{ type: 'exit', exitCode: 0 }

// Keepalive response (handled by WebSocketTerminal, but not sent by the bundled PTY server)
{ type: 'pong' }
```

`WebSocketTerminal` understands all of the message types above, but the bundled PTY server (`getPtyServerCode()`) only ever sends `data`/`ready` and only handles `input`/`resize` — `ping`, `pong`, and `exit` are there for custom server implementations to use.

## Architecture

```
┌─────────────────┐     ┌──────────────────────────────────────┐
│   Your App      │     │          Daytona Sandbox             │
│                 │     │  ┌─────────────────────────────────┐ │
│  setupTerminal()│────▶│  │  PTY Server (auto-installed)    │ │
│                 │     │  │  - node-pty for PTY             │ │
│  <WebSocket     │◀───▶│  │  - ws for WebSocket             │ │
│   Terminal />   │     │  └─────────────────────────────────┘ │
└─────────────────┘     └──────────────────────────────────────┘
```

## Requirements

- Node.js >= 20.9.0
- React >= 18
- `@daytonaio/sdk` >= 0.217.0 (for sandbox setup functions)

## Tests

```bash
npm run typecheck
npm run test -w @background-agents/sandbox-terminal   # no-op without DAYTONA_API_KEY (the only suite is integration-gated)
DAYTONA_API_KEY=... npm run test:e2e -w @background-agents/sandbox-terminal  # + integration (creates a sandbox)
```

## License

Apache-2.0
