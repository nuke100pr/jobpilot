"use client";

import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { API_URL, api, fmtDay } from "@/lib/api";

const SCOPES = ["applications:read", "applications:write", "resume:write"];
const SAMPLE_RESUME = {
  name: "Your Name",
  headline: "Software Engineer",
  skills: ["TypeScript", "Python", "PostgreSQL"],
  sections: [{ heading: "Experience", title: "Software Engineer, Company", bullets: [{ id: "b1", text: "Built REST APIs in Node.js serving 1M requests a day" }] }],
};

export default function Settings() {
  const [me, setMe] = useState<any>(null);
  const [tokens, setTokens] = useState<any[]>([]);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [scopes, setScopes] = useState<string[]>(["applications:read", "applications:write"]);
  const [code, setCode] = useState<string | null>(null);
  const [resume, setResume] = useState("");
  const [msg, setMsg] = useState("");

  const load = () => {
    api("/me").then(setMe);
    api<{ items: any[] }>("/tokens").then((r) => setTokens(r.items));
    api("/profile").then((p) => setResume(JSON.stringify(p.masterResume ?? SAMPLE_RESUME, null, 2)));
  };
  useEffect(load, []);

  async function createToken() {
    const r = await api<{ token: string }>("/tokens", { method: "POST", body: { name: "MCP client", scopes } });
    setNewToken(r.token);
    load();
  }

  async function saveResume() {
    try {
      await api("/profile", { method: "PUT", body: { masterResume: JSON.parse(resume) } });
      setMsg("Resume saved.");
    } catch (e) {
      setMsg(`Could not save: ${(e as Error).message}`);
    }
  }

  return (
    <Shell>
      <h1>Settings</h1>
      {me && (
        <p className="muted">
          Signed in as {me.email} · Gmail {me.gmailConnected ? "connected" : "not connected"}
        </p>
      )}

      <h2>Gmail</h2>
      <div className="card stack small">
        <span>JobPilot reads recruiting emails (read-only) to update your applications automatically.</span>
        <a className="btn" style={{ alignSelf: "start" }} href={`${API_URL}/auth/google/start?gmail=1`}>
          {me?.gmailConnected ? "Reconnect Gmail" : "Connect Gmail"}
        </a>
      </div>

      <h2>Chat apps</h2>
      <div className="card stack small">
        <span>Get reminders and a morning digest on Telegram, and update applications by chatting.</span>
        {code ? (
          <span>
            Send <code>/link {code}</code> to the JobPilot bot within 10 minutes.
          </span>
        ) : (
          <button className="btn" style={{ alignSelf: "start" }} onClick={() => api("/chat-links/code", { method: "POST" }).then((r) => setCode(r.code))}>
            Get a link code
          </button>
        )}
      </div>

      <h2>Access tokens (Claude, Cursor, scripts)</h2>
      <div className="card stack small">
        <span>Use a token with the JobPilot MCP server. It can only do what its scopes allow.</span>
        <div className="row">
          {SCOPES.map((s) => (
            <label key={s} className="row" style={{ gap: 4 }}>
              <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes((xs) => (e.target.checked ? [...xs, s] : xs.filter((x) => x !== s)))} />
              {s}
            </label>
          ))}
          <button className="btn primary" disabled={!scopes.length} onClick={createToken}>
            Create token
          </button>
        </div>
        {newToken && (
          <>
            <span>Copy it now; it won't be shown again:</span>
            <code className="token">{newToken}</code>
          </>
        )}
        {tokens.map((t) => (
          <div key={t.id} className="row spread">
            <span>
              {t.name} · {t.scopes.join(", ")} · expires {fmtDay(t.expiresAt)}
            </span>
            <button className="btn small" onClick={() => api(`/tokens/${t.id}`, { method: "DELETE" }).then(load)}>
              Revoke
            </button>
          </div>
        ))}
      </div>

      <h2>Master resume</h2>
      <div className="card stack small">
        <span>The resume tailor only reorders and rephrases these bullets; it never adds claims. Give each bullet a unique id.</span>
        <textarea rows={16} value={resume} onChange={(e) => setResume(e.target.value)} style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }} />
        <div className="row">
          <button className="btn primary" onClick={saveResume}>
            Save resume
          </button>
          <span className="muted">{msg}</span>
        </div>
      </div>

      <h2>Danger zone</h2>
      <button
        className="btn"
        onClick={() => {
          if (confirm("Delete your account and all your data? This cannot be undone.")) void api("/me", { method: "DELETE" }).then(() => (location.href = "/login"));
        }}
      >
        Delete my account and data
      </button>
    </Shell>
  );
}
