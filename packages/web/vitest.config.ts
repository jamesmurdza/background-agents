import { defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { dirname } from "node:path"

const webRequire = createRequire(import.meta.url)

// Mirror the `@/*` -> `./*` path alias from tsconfig.json so unit tests can
// import modules that use the `@/` alias.
export default defineConfig({
  test: {
    // Keep the renderer on the web app's exact React version when npm hoists
    // react-dom beside a different React version used by another workspace.
    deps: { optimizer: { web: { enabled: true, include: ["react-dom/client"] } } },
    // `e2e/` holds Playwright specs (run via `npm run test:e2e`); they must not
    // be collected by vitest.
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"],
  },
  resolve: {
    alias: {
      react: dirname(webRequire.resolve("react/package.json")),
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // Next.js special-cases the `server-only` import at build time; it isn't
      // a real package in node_modules for Vitest to resolve on its own.
      // Point it at Next's vendored no-op so server-only modules can be unit
      // tested outside the Next.js build pipeline.
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  },
})
