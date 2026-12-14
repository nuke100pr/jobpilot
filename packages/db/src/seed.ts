/**
 * Seed data.
 *   pnpm db:seed            -> a demo user with a realistic handful of applications
 *   pnpm db:seed --load N   -> N synthetic users' worth of data for load tests (k6, EXPLAIN ANALYZE)
 */
import { connect } from "./index";

const COMPANIES = ["Razorpay", "Zepto", "CRED", "Swiggy", "Flipkart", "Meesho", "Groww", "Zerodha", "PhonePe", "Atlassian", "Postman", "Freshworks"];
const TITLES = ["SDE 1", "Backend Engineer", "Associate Engineer", "Software Engineer", "AI Engineer", "Platform Engineer"];
const STATUSES = ["saved", "applied", "applied", "applied", "assessment", "interview", "rejected", "rejected", "ghosted", "offer"];

async function demo() {
  const sql = connect();
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, name) VALUES ('demo@jobpilot.dev', 'Demo User')
    ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  const userId = user!.id;
  const demoJobs = [
    { company: "Razorpay", title: "Associate Engineer", source: "greenhouse", ext: "5521874", status: "applied" },
    { company: "Razorpay", title: "SDE 1", source: "linkedin", ext: "3981234567", status: "applied" },
    { company: "Zepto", title: "Backend Engineer", source: "lever", ext: "zepto/8f1c2a", status: "interview" },
    { company: "CRED", title: "Software Engineer", source: "linkedin", ext: "3990000001", status: "saved" },
  ];
  for (const j of demoJobs) {
    const [job] = await sql<{ id: string }[]>`
      INSERT INTO jobs (user_id, source, external_id, fingerprint, url, company, company_norm, title, skills)
      VALUES (${userId}, ${j.source}, ${j.ext}, ${`${j.source}:${j.ext}`}, ${`https://example.com/${j.source}/${j.ext}`},
              ${j.company}, ${j.company.toLowerCase()}, ${j.title}, ${["TypeScript", "PostgreSQL"]})
      ON CONFLICT (user_id, source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET updated_at = now()
      RETURNING id`;
    await sql`
      INSERT INTO applications (user_id, job_id, status, applied_at)
      VALUES (${userId}, ${job!.id}, ${j.status}, ${j.status === "saved" ? null : new Date(Date.now() - 5 * 864e5)})
      ON CONFLICT (job_id) DO NOTHING`;
  }
  console.log(`demo user ready: demo@jobpilot.dev (${userId})`);
  await sql.end();
}

/** Bulk data generated inside Postgres with generate_series: 100k rows in seconds, no round trips. */
async function load(users: number) {
  const sql = connect();
  const perUser = 200;
  console.log(`creating ${users} users x ${perUser} applications = ${users * perUser} rows...`);
  await sql`
    INSERT INTO users (email, name)
    SELECT 'load' || g || '@jobpilot.dev', 'Load ' || g FROM generate_series(1, ${users}) g
    ON CONFLICT (email) DO NOTHING`;
  await sql`
    INSERT INTO jobs (user_id, source, external_id, fingerprint, url, company, company_norm, title)
    SELECT u.id, 'linkedin', u.id::text || '-' || g, md5(u.id::text || g), 'https://example.com/' || g,
           (${COMPANIES}::text[])[1 + (g % ${COMPANIES.length})],
           lower((${COMPANIES}::text[])[1 + (g % ${COMPANIES.length})]),
           (${TITLES}::text[])[1 + (g % ${TITLES.length})]
    FROM users u, generate_series(1, ${perUser}) g
    WHERE u.email LIKE 'load%@jobpilot.dev'
    ON CONFLICT DO NOTHING`;
  await sql`
    INSERT INTO applications (user_id, job_id, status, applied_at, status_changed_at, next_action_at)
    SELECT j.user_id, j.id, (${STATUSES}::text[])[1 + (abs(hashtext(j.id::text)) % ${STATUSES.length})],
           now() - (abs(hashtext(j.id::text)) % 90) * interval '1 day',
           now() - (abs(hashtext(j.id::text)) % 60) * interval '1 day',
           CASE WHEN abs(hashtext(j.id::text)) % 5 = 0 THEN now() + (abs(hashtext(j.id::text)) % 14 - 7) * interval '1 day' END
    FROM jobs j JOIN users u ON u.id = j.user_id
    WHERE u.email LIKE 'load%@jobpilot.dev'
    ON CONFLICT (job_id) DO NOTHING`;
  await sql`
    INSERT INTO match_signals (user_id, application_id, kind, value, source)
    SELECT a.user_id, a.id, 'domain', lower(j.company_norm) || '.com', 'seed'
    FROM applications a JOIN jobs j ON j.id = a.job_id JOIN users u ON u.id = a.user_id
    WHERE u.email LIKE 'load%@jobpilot.dev'
    ON CONFLICT DO NOTHING`;
  await sql`ANALYZE`;
  const rows = await sql<{ count: string }[]>`SELECT count(*) FROM applications`;
  console.log(`done: ${rows[0]?.count} applications in total`);
  await sql.end();
}

const idx = process.argv.indexOf("--load");
if (idx >= 0) {
  load(Number(process.argv[idx + 1] ?? 500)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  demo().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
