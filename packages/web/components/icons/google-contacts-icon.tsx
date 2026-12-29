/** Google Contacts-style person badge in Google blue. Brand colors are fixed, so it ignores text color. */
export function GoogleContactsIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill="#4285f4" />
      <circle cx="12" cy="9.5" r="3.5" fill="#ffffff" />
      <path fill="#ffffff" d="M5.5 18.2c1.3-2.4 3.8-3.7 6.5-3.7s5.2 1.3 6.5 3.7A8.9 8.9 0 0 1 12 21a8.9 8.9 0 0 1-6.5-2.8z" />
    </svg>
  )
}
