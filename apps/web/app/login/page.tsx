"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { API_URL, api, setToken } from "@/lib/api";

export default function Login() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");

  async function devLogin(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { token } = await api<{ token: string }>("/auth/dev-login", { method: "POST", body: { email } });
      setToken(token);
      router.replace("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div style={{ maxWidth: 380, margin: "12vh auto" }} className="stack">
      <h1>JobPilot</h1>
      <p className="muted">Save jobs in one click. JobPilot tracks every application from your inbox and tells you what to do next.</p>
      <a className="btn primary" href={`${API_URL}/auth/google/start`} style={{ textAlign: "center" }}>
        Sign in with Google
      </a>
      <form onSubmit={devLogin} className="card stack">
        <span className="small muted">Local development sign-in</span>
        <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <button className="btn">Continue</button>
        {error && <span className="error small">{error}</span>}
      </form>
    </div>
  );
}
