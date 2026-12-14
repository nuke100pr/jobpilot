// Holds the session and talks to the API. The popup never sees the token.

const DEFAULTS = { apiUrl: "http://localhost:4000", webUrl: "http://localhost:3000", token: "" };

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(["apiUrl", "webUrl", "token"])) };
}

async function callApi(method, path, body) {
  const { apiUrl, token } = await settings();
  if (!token) return { ok: false, status: 401, data: { error: "not signed in" } };
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) await chrome.storage.local.remove("token");
  return { ok: res.ok, status: res.status, data };
}

// Messages from the popup.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    if (msg.type === "status") {
      const s = await settings();
      reply({ signedIn: Boolean(s.token), webUrl: s.webUrl });
    } else if (msg.type === "lookup") {
      reply(await callApi("GET", `/jobs/lookup?url=${encodeURIComponent(msg.url)}`));
    } else if (msg.type === "save") {
      reply(await callApi("POST", "/jobs", msg.job));
    } else if (msg.type === "markApplied") {
      reply(await callApi("POST", `/applications/${msg.applicationId}/status`, { status: "applied" }));
    } else if (msg.type === "signOut") {
      await chrome.storage.local.remove("token");
      reply({ ok: true });
    }
  })();
  return true; // async reply
});

// The web app hands over a session after sign-in (see apps/web/app/extension/page.tsx).
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  (async () => {
    const { webUrl } = await settings();
    if (msg?.type !== "jobpilot-session" || !sender.url?.startsWith(webUrl) || typeof msg.token !== "string") {
      reply({ ok: false });
      return;
    }
    await chrome.storage.local.set({ token: msg.token, ...(msg.apiUrl ? { apiUrl: msg.apiUrl } : {}) });
    reply({ ok: true });
  })();
  return true;
});
