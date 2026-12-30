import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // Transpile workspace packages (source imports)
  // NOTE: @background-agents/claude-credentials removed — it imports @daytonaio/sdk which
  // pulls in @opentelemetry/@grpc with Node-only modules. Client code only needs
  // the string constants, which webpack can tree-shake when not transpiled.
  transpilePackages: [
    "@background-agents/sdk",
    "@background-agents/agent-configuration",
    "@background-agents/common",
  ],
  // Keep @daytonaio/sdk on the server side
  serverExternalPackages: ["@daytonaio/sdk"],
  // Silences turbopack warning since we're using webpack
  turbopack: {},
  // Next.js 16.5 auto-writes/regenerates an AGENTS.md with AI-agent reading
  // instructions on every `next dev`/`next build`. This repo already has its
  // own AGENTS.md (root) with real contribution rules — disable both
  // generators so `packages/web/AGENTS.md` isn't recreated as noise.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
}

export default nextConfig
