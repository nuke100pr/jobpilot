"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { api, fmtDate } from "@/lib/api";

interface Pending {
  due: Array<{ id: string; status: string; nextAction: string; nextActionAt: string; company: string; title: string }>;
  reminders: Array<{ id: string; dueAt: string; text: string; applicationId: string | null }>;
  emailsToReview: number;
}

export default function Today() {
  const [p, setP] = useState<Pending | null>(null);
  useEffect(() => {
    api<Pending>("/pending?days=7").then(setP);
  }, []);
  if (!p) return <Shell>{null}</Shell>;
  const overdue = p.due.filter((d) => new Date(d.nextActionAt) < new Date());
  const upcoming = p.due.filter((d) => new Date(d.nextActionAt) >= new Date());
  return (
    <Shell>
      <h1>This week</h1>
      {p.emailsToReview > 0 && (
        <Link href="/review" className="card row spread" style={{ marginBottom: 12 }}>
          <span>{p.emailsToReview} recruiter email(s) need you to pick the application</span>
          <span className="badge warn">Review</span>
        </Link>
      )}
      {[
        ["Overdue", overdue],
        ["Coming up", upcoming],
      ].map(([label, list]) => (
        <div key={label as string}>
          <h2>{label as string}</h2>
          <div className="stack">
            {(list as Pending["due"]).length === 0 && <span className="muted small">Nothing here.</span>}
            {(list as Pending["due"]).map((d) => (
              <Link key={d.id} href={`/applications/${d.id}`} className="card row spread">
                <span>
                  <strong>{d.nextAction}</strong> · {d.title} at {d.company}
                </span>
                <span className="muted small">{fmtDate(d.nextActionAt)}</span>
              </Link>
            ))}
          </div>
        </div>
      ))}
      <h2>Reminders</h2>
      <div className="stack">
        {p.reminders.length === 0 && <span className="muted small">No reminders.</span>}
        {p.reminders.map((r) => (
          <div key={r.id} className="card row spread">
            <span>{r.text}</span>
            <span className="muted small">{fmtDate(r.dueAt)}</span>
          </div>
        ))}
      </div>
    </Shell>
  );
}
