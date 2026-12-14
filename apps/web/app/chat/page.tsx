"use client";

import { useEffect, useRef, useState } from "react";
import { Shell } from "@/components/Shell";
import { chatStream } from "@/lib/api";

type Line = { kind: "user" | "assistant"; text: string } | { kind: "tool"; text: string };

const THREAD = "web";
const EXAMPLES = ["What's pending this week?", "Got an interview for Razorpay SDE on 18th at 3pm, recruiter is Priya", "How is my response rate by source?"];

export default function Chat() {
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  async function send(message: string) {
    if (!message.trim() || busy) return;
    setBusy(true);
    setInput("");
    setLines((l) => [...l, { kind: "user", text: message }, { kind: "assistant", text: "" }]);
    const appendText = (t: string) =>
      setLines((l) => {
        const copy = [...l];
        const lastIdx = copy.map((x) => x.kind).lastIndexOf("assistant");
        const last = copy[lastIdx] as { kind: "assistant"; text: string };
        copy[lastIdx] = { ...last, text: last.text + t };
        return copy;
      });
    try {
      for await (const ev of chatStream(THREAD, message)) {
        if (ev.type === "text") appendText(ev.text);
        else if (ev.type === "tool_call") setLines((l) => [...l.slice(0, -1), { kind: "tool", text: `using ${ev.name.replace(/_/g, " ")}...` }, l[l.length - 1]!]);
        else if (ev.type === "error") appendText(ev.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <div className="chat">
        <h1>Chat</h1>
        <div className="log" ref={logRef}>
          {lines.length === 0 && (
            <div className="stack">
              <span className="muted">Tell JobPilot what happened, or ask about your search.</span>
              <div className="row">
                {EXAMPLES.map((e) => (
                  <button key={e} className="btn small" onClick={() => send(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}
          {lines.map((l, i) =>
            l.kind === "tool" ? (
              <div key={i} className="tool">
                {l.text}
              </div>
            ) : (
              <div key={i} className={`bubble ${l.kind}`}>
                {l.text || (busy && i === lines.length - 1 ? "..." : "")}
              </div>
            ),
          )}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="e.g. mark the Zepto backend role as rejected" disabled={busy} />
          <button className="btn primary" disabled={busy || !input.trim()}>
            Send
          </button>
        </form>
      </div>
    </Shell>
  );
}
