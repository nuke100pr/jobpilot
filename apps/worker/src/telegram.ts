/**
 * Telegram bot via long polling (getUpdates). No public URL needed, so it
 * works on a laptop. In production, a webhook is the drop-in alternative.
 */
export async function pollTelegram(
  token: string,
  onMessage: (msg: { provider: "telegram"; externalId: string; text: string }) => Promise<string>,
): Promise<never> {
  const base = `https://api.telegram.org/bot${token}`;
  let offset = 0;
  for (;;) {
    try {
      const res = await fetch(`${base}/getUpdates?timeout=50&offset=${offset}`, { signal: AbortSignal.timeout(60_000) });
      const data = (await res.json()) as { result?: Array<{ update_id: number; message?: { chat: { id: number }; text?: string } }> };
      for (const update of data.result ?? []) {
        offset = update.update_id + 1;
        const msg = update.message;
        if (!msg?.text) continue;
        const chatId = String(msg.chat.id);
        void fetch(`${base}/sendChatAction`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, action: "typing" }) });
        const reply = await onMessage({ provider: "telegram", externalId: chatId, text: msg.text }).catch((e) => {
          console.error("telegram handler", e);
          return "Sorry, something went wrong. Please try again.";
        });
        await fetch(`${base}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text: reply }) });
      }
    } catch (err) {
      console.error("telegram poll", (err as Error).message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
