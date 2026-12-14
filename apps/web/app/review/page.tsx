"use client";

import { useCallback, useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { api, fmtDate } from "@/lib/api";

interface ReviewItem {
  id: string;
  sender: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  classification: string;
  matchCandidates: Array<{ applicationId: string; score: number; reasons: string[]; company: string; title: string }>;
}

/** Emails JobPilot could not confidently link: the user picks, and JobPilot learns from the answer. */
export default function Review() {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<{ items: ReviewItem[] }>("/review").then((r) => setItems(r.items));
  }, []);
  useEffect(load, [load]);

  async function resolve(emailId: string, applicationIds: string[]) {
    try {
      await api(`/review/${emailId}`, { method: "POST", body: { applicationIds } });
      setItems((xs) => xs.filter((x) => x.id !== emailId));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Shell>
      <h1>Which application is this about?</h1>
      <p className="muted small">These emails matched more than one application equally. Your answer also teaches JobPilot: later emails in the same thread will link on their own.</p>
      {error && <p className="error small">{error}</p>}
      {items.length === 0 && <p className="muted">All caught up.</p>}
      <div className="stack">
        {items.map((m) => (
          <div key={m.id} className="card stack">
            <div className="row spread">
              <strong>{m.subject || "(no subject)"}</strong>
              <span className="badge">{m.classification.replace("_", " ")}</span>
            </div>
            <div className="small muted">
              {m.sender} · {fmtDate(m.receivedAt)}
            </div>
            <div className="small">{m.snippet}</div>
            <div className="row">
              {m.matchCandidates.map((c) => (
                <button key={c.applicationId} className="btn" title={c.reasons.join(", ")} onClick={() => resolve(m.id, [c.applicationId])}>
                  {c.title} at {c.company}
                </button>
              ))}
              {m.matchCandidates.length > 1 && (
                <button className="btn" onClick={() => resolve(m.id, m.matchCandidates.map((c) => c.applicationId))}>
                  All of these
                </button>
              )}
              <button className="btn" onClick={() => resolve(m.id, [])}>
                None
              </button>
            </div>
          </div>
        ))}
      </div>
    </Shell>
  );
}
