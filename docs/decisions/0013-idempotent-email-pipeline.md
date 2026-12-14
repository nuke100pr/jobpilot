# An idempotent email pipeline

Gmail sync runs every 10 minutes, jobs are retried on failure, and a worker can crash at any line. An email must never turn into two events, and none may be skipped.

## Decision
- `process-email` jobs use the Gmail message id as a singleton key, so an email is queued at most once.
- `emails` has a unique `(user_id, gmail_id)`; the insert is `ON CONFLICT DO NOTHING`, and a second delivery returns `duplicate` without touching anything.
- The match-and-link step runs in one transaction: the email, links, signals, events and status change all commit, or none do.
- The sync cursor (`historyId`) is saved only after every new message is queued. A crash before that re-scans, and re-scanned messages hit the singleton key and the unique index.
- Status changes from email move forward only, so out-of-order delivery cannot regress an application.
