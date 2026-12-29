/**
 * Application configuration constants
 */

const APP_NAME = "Background Agents"

/**
 * Generate a page title with consistent formatting
 * @param parts - Title parts to join (e.g., ["Chat Name", "Scheduled Jobs"])
 * @returns Formatted title like "Chat Name · Background Agents"
 */
export function formatPageTitle(...parts: (string | null | undefined)[]): string {
  const filtered = parts.filter(Boolean) as string[]
  if (filtered.length === 0) {
    return APP_NAME
  }
  return `${filtered.join(" · ")} · ${APP_NAME}`
}

/**
 * Base URL of this deployment (no trailing slash), for building absolute
 * URLs such as OAuth redirect URIs and links in emails. Defaults to the
 * local dev server when NEXTAUTH_URL isn't set.
 */
export function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL ?? "http://localhost:4000").replace(/\/$/, "")
}
