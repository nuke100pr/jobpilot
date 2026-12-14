# Postgres as the job queue

Background work: parse saved pages, sync mailboxes, process each email, send reminders and digests.

## Options
1. **Redis + BullMQ.** Fast and popular; one more service to run and back up.
2. **Kafka / RabbitMQ.** Built for far higher throughput than this needs.
3. **pg-boss on the existing Postgres (chosen).** Jobs are rows; `SKIP LOCKED` hands each job to one worker.

## Decision
pg-boss with queues `parse-job`, `gmail-sync` (cron), `process-email`, `reminders` (cron) and `daily-digest` (cron, Asia/Kolkata).

## Why
- No new infrastructure: backups, monitoring and connection settings already exist for Postgres.
- Retries with exponential backoff, singleton keys (the same email is never queued twice) and cron schedules are built in.
- At JobPilot's volume (thousands of jobs per hour at most) Postgres is far from its limits.

## Trade-offs
- Polling adds a little latency compared with Redis pub/sub.
- At very high volume the queue tables compete with application tables; the move then is a separate Postgres or a dedicated broker.
