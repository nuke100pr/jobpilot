const fields = ["apiUrl", "webUrl"];
const defaults = { apiUrl: "http://localhost:4000", webUrl: "http://localhost:3000" };

const stored = await chrome.storage.local.get(fields);
for (const f of fields) document.getElementById(f).value = stored[f] || defaults[f];

document.getElementById("save").onclick = async () => {
  const values = Object.fromEntries(fields.map((f) => [f, document.getElementById(f).value.trim().replace(/\/+$/, "")]));
  await chrome.storage.local.set(values);
  document.getElementById("msg").textContent = "Saved. Remember to allow these hosts in manifest.json for production builds.";
};
