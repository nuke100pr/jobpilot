// Reads the job on the current tab (only when the user opens the popup) and saves it.

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

/**
 * Runs inside the page. Known sites get precise selectors; everything else
 * falls back to the page title and visible text, which the API's JD parser reads.
 */
function readJobFromPage() {
  const text = (sel) => document.querySelector(sel)?.textContent?.trim() || undefined;
  const host = location.hostname;
  let title;
  let company;
  if (host.includes("linkedin.com")) {
    title = text(".job-details-jobs-unified-top-card__job-title, .top-card-layout__title, h1");
    company = text(".job-details-jobs-unified-top-card__company-name, .topcard__org-name-link");
  } else if (host.includes("greenhouse.io")) {
    title = text(".app-title, h1");
    company = text(".company-name")?.replace(/^at\s+/i, "");
  } else if (host === "jobs.lever.co") {
    title = text(".posting-headline h2");
    company = document.title.split(" - ")[0];
  } else if (host.includes("naukri.com")) {
    title = text("h1");
    company = text("[class*='jd-header-comp-name'] a, .jd-header-comp-name");
  } else {
    title = text("h1") || document.title;
  }
  const main = document.querySelector("main, [role='main'], article") || document.body;
  return { url: location.href, title, company, pageText: main.innerText.slice(0, 60000) };
}

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function init() {
  const status = await send({ type: "status" });
  if (!status.signedIn) {
    $("signedOut").hidden = false;
    $("signIn").onclick = async () => {
      // The web app's /extension page signs in and sends the session back to this extension.
      await chrome.tabs.create({ url: `${status.webUrl}/extension?id=${chrome.runtime.id}` });
      window.close();
    };
    return;
  }
  $("signedIn").hidden = false;
  const tab = await currentTab();
  if (!tab?.url?.startsWith("http")) {
    $("msg").textContent = "Open a job posting to save it.";
    return;
  }

  const lookup = await send({ type: "lookup", url: tab.url });
  if (lookup.ok && lookup.data.saved) {
    showSaved(lookup.data.application);
    return;
  }

  let job;
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readJobFromPage });
    job = result;
  } catch {
    job = { url: tab.url, title: tab.title, pageText: "" };
  }
  $("form").hidden = false;
  $("company").value = job.company || "";
  $("title").value = job.title || "";
  $("save").onclick = async () => {
    $("save").disabled = true;
    const res = await send({
      type: "save",
      job: { url: job.url, pageText: job.pageText, company: $("company").value || undefined, title: $("title").value || undefined },
    });
    if (!res.ok) {
      $("msg").className = "error";
      $("msg").textContent = res.data.error || "Could not save.";
      $("save").disabled = false;
      return;
    }
    $("form").hidden = true;
    showSaved({ applicationId: res.data.applicationId, status: res.data.status, company: $("company").value, title: $("title").value }, true);
  };
}

function showSaved(app, justSaved = false) {
  const box = $("already");
  box.hidden = false;
  box.innerHTML = "";
  const head = document.createElement("div");
  head.className = "ok";
  head.textContent = justSaved ? "Saved to JobPilot" : "Already saved";
  const name = document.createElement("div");
  name.className = "co";
  name.textContent = [app.title, app.company].filter(Boolean).join(" at ");
  const st = document.createElement("div");
  st.className = "muted";
  st.textContent = `Status: ${app.status}${app.nextAction ? ` · next: ${app.nextAction}` : ""}`;
  box.append(head, name, st);
  if (app.status === "saved") {
    $("applied").hidden = false;
    $("applied").onclick = async () => {
      const r = await send({ type: "markApplied", applicationId: app.applicationId });
      $("applied").hidden = true;
      $("msg").textContent = r.ok ? "Marked as applied. JobPilot will watch your inbox for replies." : r.data.error;
    };
  }
}

init();
