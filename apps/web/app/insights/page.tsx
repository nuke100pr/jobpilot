"use client";

import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { api, fmtDay, STATUS_LABEL } from "@/lib/api";

interface Insights {
  byStatus: Array<{ status: string; n: number }>;
  bySource: Array<{ source: string; applied: number; responded: number; interviews: number; responseRate: number | null }>;
  appliedPerWeek: Array<{ week: string; applied: number }>;
  avgDaysToFirstReply: number | null;
}

function Bars({ rows }: { rows: Array<{ label: string; value: number; suffix?: string }> }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="bars">
      {rows.map((r) => (
        <div key={r.label} className="bar">
          <span>{r.label}</span>
          <div className="fill" style={{ width: `${(100 * r.value) / max}%` }} />
          <span>
            {r.value}
            {r.suffix}
          </span>
        </div>
      ))}
    </div>
  );
}

export default function InsightsPage() {
  const [d, setD] = useState<Insights | null>(null);
  useEffect(() => {
    api<Insights>("/insights").then(setD);
  }, []);
  if (!d) return <Shell>{null}</Shell>;
  return (
    <Shell>
      <h1>Insights</h1>
      <p className="muted">{d.avgDaysToFirstReply !== null ? `Companies take ${d.avgDaysToFirstReply} days on average to reply.` : "Not enough replies yet to measure response time."}</p>
      <div className="grid2">
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Pipeline</h2>
          <Bars rows={d.byStatus.map((s) => ({ label: STATUS_LABEL[s.status] ?? s.status, value: s.n }))} />
        </div>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Response rate by source</h2>
          <Bars rows={d.bySource.filter((s) => s.applied > 0).map((s) => ({ label: `${s.source} (${s.applied})`, value: s.responseRate ?? 0, suffix: "%" }))} />
        </div>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Applications per week</h2>
          <Bars rows={d.appliedPerWeek.map((w) => ({ label: fmtDay(w.week), value: w.applied }))} />
        </div>
      </div>
    </Shell>
  );
}
