-- Per-job switch for scheduled-run email notifications (see
-- lib/server/email/scheduled-run-notify.ts). On by default; the account-wide
-- Settings.emailScheduledRuns preference decides which runs actually email.
ALTER TABLE "ScheduledJob" ADD COLUMN "emailNotifications" BOOLEAN NOT NULL DEFAULT true;
