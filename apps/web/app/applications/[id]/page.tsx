"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Shell, StatusBadge } from "@/components/Shell";
import { AGENTS_URL, api, fmtDate, STATUSES, STATUS_LABEL } from "@/lib/api";

interface Event {
  id: number;
  type: string;
  payload: Record<string, any>;
  source: string;
  confidence: number | null;
  undoneAt: string | null;
  createdAt: string;
}
interface Detail {
  id: string;
  status: string;
  company: string;
  title: string;
  location: string | null;
  salary: string | null;
  skills: string[];
  summary: string;
  url: string;
  matchScore: number | null;
  nextAction: string | null;
  nextActionAt: string | null;
  events: Event[];
  emails: Array<{ id: string; sender: string; subject: string; receivedAt: string; classification: string; linkedBy: string }>;
  contacts: Array<{ id: string; name: string; email: string | null; role: string | null }>;
}

function describe(e: Event): string {
  const p = e.payload;
  switch (e.type) {
    case "saved":
      return "Saved";
    case "status_changed":
      return `${STATUS_LABEL[p.from] ?? p.from} → ${STATUS_LABEL[p.to] ?? p.to}${p.note ? ` · ${p.note}` : ""}`;
    case "note":
      return `Note: ${p.text}`;
    case "email":
      return `Email: ${p.subject || "(no subject)"}${p.reasons?.length ? ` · matched by ${p.reasons.join(", ")}` : ""}`;
    case "reminder_set":
      return `Reminder: ${p.text} (${fmtDate(p.at)})`;
    case "contact_added":
      return `Contact: ${p.name}${p.role ? `, ${p.role}` : ""}`;
    case "resume_tailored":
      return `Resume tailored · match ${p.matchScore}`;
    case "undo":
      return "Undid a change";
    default:
      return e.type;
  }
}

export default function ApplicationPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [app, setApp] = useState<Detail | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [tailoring, setTailoring] = useState(false);
  const [tailored, setTailored] = useState<any>(null);

  const load = useCallback(() => {
    api<Detail>(`/applications/${id}`).then(setApp).catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  async function tailor() {
    setTailoring(true);
    setError("");
    try {
      setTailored(await api(`/resume/tailor`, { method: "POST", base: AGENTS_URL, body: { applicationId: id } }));
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTailoring(false);
    }
  }

  if (!app) return <Shell>{error ? <p className="error">{error}</p> : <p className="muted">Loading...</p>}</Shell>;

  return (
    <Shell>
      <div className="row spread">
        <div>
          <h1 style={{ marginBottom: 4 }}>
            {app.title} <span className="muted">at</span> {app.company}
          </h1>
          <div className="row small muted">
            <StatusBadge status={app.status} />
            {app.location && <span>{app.location}</span>}
            {app.salary && <span>{app.salary}</span>}
            {app.matchScore !== null && <span>Resume match {app.matchScore}</span>}
            {app.url.startsWith("http") && (
              <a href={app.url} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>
                Job post
              </a>
            )}
          </div>
        </div>
        <div className="row">
          <select value={app.status} onChange={(e) => act(() => api(`/applications/${id}/status`, { method: "POST", body: { status: e.target.value } }))}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          <button className="btn" onClick={tailor} disabled={tailoring}>
            {tailoring ? "Tailoring..." : "Tailor resume"}
          </button>
          <button
            className="btn"
            onClick={() => {
              if (confirm(`Delete ${app.title} at ${app.company}? This cannot be undone.`)) void api(`/applications/${id}`, { method: "DELETE" }).then(() => router.push("/"));
            }}
          >
            Delete
          </button>
        </div>
      </div>
      {error && <p className="error small">{error}</p>}
      {app.nextAction && (
        <p className="card small">
          Next: <strong>{app.nextAction}</strong> {fmtDate(app.nextActionAt)}
        </p>
      )}

      <div className="grid2" style={{ marginTop: 16 }}>
        <div>
          <h2>Timeline</h2>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => api(`/applications/${id}/notes`, { method: "POST", body: { text: note } })).then(() => setNote(""));
            }}
          >
            <input style={{ flex: 1 }} placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn" disabled={!note}>
              Add
            </button>
          </form>
          <ul className="timeline">
            {app.events.map((e) => (
              <li key={e.id} className={e.undoneAt ? "undone" : ""}>
                <div>
                  <div>{describe(e)}</div>
                  <div className="small muted">
                    {fmtDate(e.createdAt)} · {e.source}
                    {e.confidence !== null && e.source === "email" ? ` · confidence ${Math.round(e.confidence * 100)}%` : ""}
                  </div>
                </div>
                {e.type === "status_changed" && !e.undoneAt && (
                  <button className="btn small" onClick={() => act(() => api(`/events/${e.id}/undo`, { method: "POST" }))}>
                    Undo
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2>About the role</h2>
          <div className="card small">
            <p style={{ marginTop: 0 }}>{app.summary || <span className="muted">No summary yet.</span>}</p>
            {app.skills.length > 0 && <p className="muted">Skills: {app.skills.join(", ")}</p>}
          </div>
          {tailored && (
            <>
              <h2>Tailored resume · match {tailored.resume.matchScore}</h2>
              <div className="card small stack">
                <div>
                  <strong>Strengths:</strong> {tailored.resume.strengths.join("; ")}
                </div>
                <div>
                  <strong>Gaps:</strong> {tailored.resume.gaps.join("; ") || "none"}
                </div>
                {tailored.resume.sections.map((s: any) => (
                  <div key={s.heading}>
                    <strong>{s.heading}</strong>
                    <ul>
                      {s.bullets.map((b: any) => (
                        <li key={b.sourceId}>{b.text}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                {tailored.correctedBullets > 0 && <span className="muted">{tailored.correctedBullets} bullet(s) were reset to your original wording because the rewrite added claims.</span>}
              </div>
            </>
          )}
          <h2>Emails</h2>
          <div className="stack">
            {app.emails.length === 0 && <span className="muted small">No emails linked yet.</span>}
            {app.emails.map((m) => (
              <div key={m.id} className="card small">
                <div className="row spread">
                  <strong>{m.subject || "(no subject)"}</strong>
                  <span className="badge">{m.classification}</span>
                </div>
                <div className="muted">
                  {m.sender} · {fmtDate(m.receivedAt)} · {m.linkedBy === "auto" ? "linked automatically" : "linked by you"}
                </div>
              </div>
            ))}
          </div>
          <h2>Contacts</h2>
          {app.contacts.length === 0 ? (
            <span className="muted small">None yet. Tell the chat "recruiter is Priya" to add one.</span>
          ) : (
            app.contacts.map((c) => (
              <div key={c.id} className="small">
                {c.name}
                {c.role ? `, ${c.role}` : ""} {c.email && <span className="muted">· {c.email}</span>}
              </div>
            ))
          )}
        </div>
      </div>
    </Shell>
  );
}
