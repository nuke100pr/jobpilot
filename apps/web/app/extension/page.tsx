"use client";

import { useEffect, useState } from "react";
import { API_URL, getToken } from "@/lib/api";

declare const chrome: { runtime?: { sendMessage: (id: string, msg: unknown, cb: (r: { ok: boolean } | undefined) => void) => void } } | undefined;

/** Opened by the extension's "Sign in" button: hands the session to the extension. */
export default function ConnectExtension() {
  const [state, setState] = useState("Connecting...");
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("id");
    const token = getToken();
    if (!token) {
      location.href = `/login`;
      return;
    }
    if (!id || typeof chrome === "undefined" || !chrome.runtime) {
      setState("Open this page from the JobPilot extension's Sign in button (Chrome only).");
      return;
    }
    chrome.runtime.sendMessage(id, { type: "jobpilot-session", token, apiUrl: API_URL }, (r) => {
      setState(r?.ok ? "The extension is signed in. You can close this tab." : "The extension did not accept the session. Check its Web app URL setting.");
    });
  }, []);
  return <p style={{ padding: 40 }}>{state}</p>;
}
