"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { api, fmtDay, STATUS_LABEL } from "@/lib/api";

interface Item {
  id: string;
  status: string;
  company: string;
  title: string;
  location: string | null;
  appliedAt: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  parseStatus: string;
}

const COLUMNS = ["saved", "applied", "assessment", "interview", "offer", "rejected"];

export default function Board() {
  const [items, setItems] = useState<Item[]>([]);
  const [q, setQ] = useState("");
  const [url, setUrl] = useState("");
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api<{ items: Item[] }>(`/applications?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`)
      .then((r) => setItems(r.items))
      .catch((e) => setError(e.message));
  }, [q]);

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  async function move(id: string, status: string) {
    const before = items;
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, status } : x))); // optimistic
    try {
      await api(`/applications/${id}/status`, { method: "POST", body: { status } });
    } catch (e) {
      setItems(before);
      setError((e as Error).message);
    }
  }

  async function addJob(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/jobs", { method: "POST", body: { url } });
      setUrl("");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Shell>
      <div className="row spread" style={{ marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>Applications</h1>
        <div className="row">
          <input placeholder="Search company or role" value={q} onChange={(e) => setQ(e.target.value)} />
          <form onSubmit={addJob} className="row">
            <input placeholder="Paste a job URL" value={url} onChange={(e) => setUrl(e.target.value)} style={{ width: 260 }} />
            <button className="btn primary" disabled={!url}>
              Save job
            </button>
          </form>
        </div>
      </div>
      {error && <p className="error small">{error}</p>}
      <div className="board">
        {COLUMNS.map((col) => {
          const colItems = items.filter((i) => i.status === col || (col === "rejected" && (i.status === "ghosted" || i.status === "withdrawn")));
          return (
            <div
              key={col}
              className={`column ${dragOver === col ? "drop" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(col);
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => {
                setDragOver(null);
                const id = e.dataTransfer.getData("text/plain");
                if (id) void move(id, col);
              }}
            >
              <h3>
                <span>{col === "rejected" ? "Closed" : STATUS_LABEL[col]}</span>
                <span>{colItems.length}</span>
              </h3>
              {colItems.map((i) => (
                <Link key={i.id} href={`/applications/${i.id}`} className="job" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", i.id)}>
                  <div className="co">{i.company}</div>
                  <div>{i.title}</div>
                  <div className="meta">
                    {i.parseStatus === "pending" && "Reading job page... "}
                    {i.nextAction && i.nextActionAt ? `${i.nextAction} · ${fmtDay(i.nextActionAt)}` : i.appliedAt ? `Applied ${fmtDay(i.appliedAt)}` : (i.location ?? "")}
                    {(i.status === "ghosted" || i.status === "withdrawn") && ` · ${i.status}`}
                  </div>
                </Link>
              ))}
            </div>
          );
        })}
      </div>
    </Shell>
  );
}
