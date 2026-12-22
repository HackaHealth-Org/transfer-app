// HackaHealth file handover app.
// Runs only in the browser. Talks to the Google Drive API v3 directly.
//
// Modes:
//   (default)      An owner hands over the files they own under ROOT_FOLDER_IDS to TARGET.
//   ?mode=accept   Signed in as TARGET: accept all pending ownership requests under ROOT_FOLDER_IDS.
// The scan also starts at EXTRA_START_IDS and CHECKED_ITEM_IDS (inside the roots), for
// owners who can open their project folder but not the root above it.
// Safeguards: only items under ROOT_FOLDER_IDS; list before any change; MAX_ITEMS cap;
// DRY_RUN; an item is skipped if TARGET can't edit its folder (else Google moves it out
// of the folder and leaves only a shortcut).

(() => {
  "use strict";

  const API = "https://www.googleapis.com/drive/v3";
  const SCOPE = "https://www.googleapis.com/auth/drive";
  const FOLDER = "application/vnd.google-apps.folder";
  const SHORTCUT = "application/vnd.google-apps.shortcut";
  const PARENTS_PER_QUERY = 25; // folders per files.list query
  const WORKERS = 3;            // parallel write requests

  // ---------- settings ----------
  const params = new URLSearchParams(location.search);
  const cfg = window.HH_CONFIG;
  const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const runName = params.get("run") || (isLocal ? "local" : cfg.DEFAULT_RUN);
  const run = cfg.RUNS[runName];
  const mode = params.get("mode") === "accept" ? "accept" : "handover";
  const dryRun = !!(run && (run.DRY_RUN || params.get("dry") === "1"));
  // ?n=<count> from the owner email: how many items we expect this owner to have.
  const expectedRaw = Number(params.get("n"));
  const expected = Number.isInteger(expectedRaw) && expectedRaw > 0 && expectedRaw <= 100000 ? expectedRaw : 0;

  // ---------- small helpers ----------
  const $ = (id) => document.getElementById(id);
  const steps = ["step-intro", "step-scan", "step-list", "step-run", "step-done", "step-error"];
  function show(id) {
    steps.forEach((s) => { $(s).hidden = s !== id; });
    const h = $(id).querySelector("h1");
    if (h) { h.setAttribute("tabindex", "-1"); h.focus(); }
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function fail(msg) {
    $("error-text").textContent = msg;
    show("step-error");
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function typeName(mime) {
    if (mime === FOLDER) return "Folder";
    if (mime.startsWith("application/vnd.google-apps.")) {
      const t = mime.split(".").pop();
      return { document: "Google Doc", spreadsheet: "Google Sheet", presentation: "Google Slides", form: "Google Form", drawing: "Google Drawing" }[t] || "Google file";
    }
    if (mime === "application/pdf") return "PDF";
    if (mime.startsWith("image/")) return "Image";
    if (mime.startsWith("video/")) return "Video";
    return "File";
  }

  // ---------- state ----------
  let token = null;
  let me = null;          // { emailAddress, permissionId, displayName }
  let ready = [];         // items to act on
  let blocked = [];       // items skipped by the parent check
  let failed = [];        // items that failed in the run
  let rootsMissed = 0;    // root folders this account couldn't open
  const folderPath = new Map();   // folderId -> "A / B / C"
  const parentOk = new Map();     // folderId -> Promise<{ok, reason}>
  const doneKey = () => `hh-handover:${runName}:${mode}:${me && me.emailAddress}`;

  // ---------- Drive API ----------
  async function api(path, { method = "GET", query = {}, body } = {}) {
    const url = new URL(API + path);
    Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.ok) return res.status === 204 ? null : res.json();
      let err = {};
      try { err = (await res.json()).error || {}; } catch (_) { /* no body */ }
      const reason = (err.errors && err.errors[0] && err.errors[0].reason) || "";
      const retry = res.status === 429 || res.status >= 500 ||
        (res.status === 403 && /rateLimitExceeded|userRateLimitExceeded|sharingRateLimitExceeded/.test(reason));
      if (retry && attempt < 6) {
        await sleep(Math.min(32000, 1000 * 2 ** attempt) + Math.random() * 500);
        continue;
      }
      if (res.status === 401) throw new Error("Your Google sign-in has expired. Please reload the page and sign in again.");
      const e = new Error(err.message || `HTTP ${res.status}`);
      e.status = res.status; e.reason = reason;
      throw e;
    }
  }

  async function listAll(query) {
    const out = [];
    let pageToken;
    do {
      const q = { ...query, pageSize: 1000, supportsAllDrives: "true", includeItemsFromAllDrives: "true" };
      if (pageToken) q.pageToken = pageToken;
      const r = await api("/files", { query: q });
      out.push(...(r.files || []));
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }

  // ---------- scan ----------
  // Walk down from the root folders, then from the extra start points (project folders
  // and checked items that owners can open even when they can't open the roots).
  // Returns every item below them with its folder path. Sets rootsMissed.
  async function scan(onProgress) {
    const fields = "nextPageToken, files(id, name, mimeType, ownedByMe, parents, owners(emailAddress), capabilities(canAcceptOwnership))";
    const items = [];
    const seen = new Set(); // an item with two parents in scope, or reached twice, is listed once
    let foldersSeen = 0;
    rootsMissed = 0;

    // Open one start point (folder or file). Returns false if this account can't open it,
    // else the IDs of folders to walk down from (none for a file or one already seen).
    async function openStart(id) {
      if (seen.has(id)) return [];
      let f;
      try {
        f = await api(`/files/${id}`, { query: { fields: "id, name, mimeType, ownedByMe, parents, owners(emailAddress), capabilities(canAcceptOwnership)", supportsAllDrives: "true" } });
      } catch (e) {
        if (e.status !== 404 && e.status !== 403) throw e; // no access: nothing of yours there
        return false;
      }
      if (seen.has(f.id)) return [];
      seen.add(f.id);
      items.push({ ...f, path: "" });
      if (f.mimeType !== FOLDER || folderPath.has(f.id)) return [];
      folderPath.set(f.id, f.name);
      foldersSeen++;
      return [f.id];
    }

    async function walk(frontier) {
      while (frontier.length) {
        const next = [];
        for (let i = 0; i < frontier.length; i += PARENTS_PER_QUERY) {
          const chunk = frontier.slice(i, i + PARENTS_PER_QUERY);
          const q = `(${chunk.map((id) => `'${id}' in parents`).join(" or ")}) and trashed = false`;
          const files = await listAll({ q, fields });
          for (const f of files) {
            if (seen.has(f.id)) continue;
            seen.add(f.id);
            const parent = (f.parents || []).find((p) => folderPath.has(p));
            const path = parent ? folderPath.get(parent) : "";
            items.push({ ...f, path, parent });
            if (f.mimeType === FOLDER && !folderPath.has(f.id)) {
              folderPath.set(f.id, path ? `${path} / ${f.name}` : f.name);
              next.push(f.id);
              foldersSeen++;
            }
          }
          onProgress(foldersSeen, items.length);
        }
        frontier = next;
      }
    }

    // 1. The roots, walked together as before.
    const rootFolders = [];
    for (const id of run.ROOT_FOLDER_IDS) {
      const r = await openStart(id);
      if (r === false) rootsMissed++; else rootFolders.push(...r);
    }
    await walk(rootFolders);
    // 2. The extra start points. Anything already found from a root is skipped.
    for (const id of [...(run.EXTRA_START_IDS || []), ...(run.CHECKED_ITEM_IDS || [])]) {
      const r = await openStart(id);
      if (r) await walk(r);
    }
    onProgress(foldersSeen, items.length);
    return items;
  }

  // Can TARGET edit this folder? Checked once per folder.
  function checkParent(folderId) {
    if (!folderId) return Promise.resolve({ ok: false, reason: "Folder unknown" });
    if (!parentOk.has(folderId)) {
      parentOk.set(folderId, (async () => {
        const target = run.TARGET.toLowerCase();
        try {
          let pageToken;
          do {
            const q = { fields: "nextPageToken, permissions(type, role, emailAddress)", pageSize: 100, supportsAllDrives: "true" };
            if (pageToken) q.pageToken = pageToken;
            const r = await api(`/files/${folderId}/permissions`, { query: q });
            const hit = (r.permissions || []).find((p) => p.type === "user" && (p.emailAddress || "").toLowerCase() === target);
            if (hit) {
              return ["owner", "organizer", "fileOrganizer", "writer"].includes(hit.role)
                ? { ok: true } : { ok: false, reason: "The handover account can only view this folder" };
            }
            pageToken = r.nextPageToken;
          } while (pageToken);
          return { ok: false, reason: "The handover account has no access to this folder" };
        } catch (e) {
          return { ok: false, reason: "We couldn't check this folder's sharing" };
        }
      })());
    }
    return parentOk.get(folderId);
  }

  // ---------- actions ----------
  // Owner: make TARGET a pending owner (adds TARGET as editor first if needed).
  // Some files have "limited access" (they don't take over the folder's sharing), and
  // TARGET may already be a direct viewer there. A single PATCH to writer + pendingOwner
  // then answers OK without keeping the request (seen in Test 2). So: change the role
  // first, then ask for ownership, read the file back, and fall back to a fresh share.
  async function targetPermission(fileId) {
    const target = run.TARGET.toLowerCase();
    const r = await api(`/files/${fileId}/permissions`, { query: { fields: "permissions(id, type, role, emailAddress, pendingOwner)", supportsAllDrives: "true" } });
    return (r.permissions || []).find((x) => x.type === "user" && (x.emailAddress || "").toLowerCase() === target);
  }

  async function addPendingOwner(fileId) {
    await api(`/files/${fileId}/permissions`, {
      method: "POST",
      query: { sendNotificationEmail: "false" },
      body: { type: "user", role: "writer", emailAddress: run.TARGET, pendingOwner: true },
    });
  }

  async function requestOwnership(item) {
    let p = await targetPermission(item.id);
    if (p && p.pendingOwner) return; // already requested
    if (!p) {
      await addPendingOwner(item.id);
    } else {
      if (p.role !== "writer") {
        await api(`/files/${item.id}/permissions/${p.id}`, { method: "PATCH", body: { role: "writer" } });
      }
      await api(`/files/${item.id}/permissions/${p.id}`, { method: "PATCH", body: { role: "writer", pendingOwner: true } });
    }
    p = await targetPermission(item.id);
    if (p && p.pendingOwner) return;
    // Fallback: remove TARGET's share on this file and add it again as pending owner.
    try {
      if (p) await api(`/files/${item.id}/permissions/${p.id}`, { method: "DELETE" });
      await addPendingOwner(item.id);
      p = await targetPermission(item.id);
    } catch (_) {
      p = null;
    }
    if (!(p && p.pendingOwner)) {
      throw new Error("Google didn't keep the handover for this file. We'll look at it with you.");
    }
  }

  // TARGET: accept a pending ownership request, then check that it took effect.
  async function acceptOwnership(item) {
    await api(`/files/${item.id}/permissions/${me.permissionId}`, {
      method: "PATCH",
      query: { transferOwnership: "true" },
      body: { role: "owner" },
    });
    const f = await api(`/files/${item.id}`, { query: { fields: "owners(emailAddress)", supportsAllDrives: "true" } });
    const owners = (f.owners || []).map((o) => (o.emailAddress || "").toLowerCase());
    if (!owners.includes(run.TARGET.toLowerCase())) {
      throw new Error("Google didn't change the owner of this file. Try again later.");
    }
  }

  // Keep the screen on while a run is going, so a phone doesn't lock and pause it.
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && "wakeLock" in navigator && document.visibilityState === "visible") {
        wakeLock = await navigator.wakeLock.request("screen");
      } else if (!on && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch (_) { /* not supported or not allowed: the run still works */ }
  }

  // ---------- flow ----------
  function setupIntro() {
    document.querySelectorAll(".contact").forEach((a) => { a.href = `mailto:${cfg.CONTACT}`; a.textContent = cfg.CONTACT; });
    $("info-link").href = cfg.INFO_URL;
    if (!run) return fail(`Unknown run "${runName}". Please use the link from the email.`);
    $("target-intro").textContent = run.TARGET;
    if (mode === "accept") {
      $("h-intro").textContent = "Accept handed-over files";
      $("step-intro").querySelectorAll("p, ol").forEach((el) => { if (!el.id) el.hidden = true; });
      $("info-link").closest("p").hidden = true;
      const p = document.createElement("p");
      p.innerHTML = `For HackaHealth admins. Sign in as <code>${esc(run.TARGET)}</code> to accept all pending ownership requests in the HackaHealth folders.`;
      $("h-intro").after(p);
      $("h-list").textContent = "Pending ownership requests";
      $("h-run").textContent = "Accepting files";
      $("btn-go").textContent = "Accept all";
    }
    const banner = [];
    if (run.LABEL) banner.push(run.LABEL);
    if (dryRun) banner.push("dry run, nothing is changed");
    if (mode === "accept") banner.push("accept mode");
    if (banner.length) { $("run-banner").textContent = banner.join(" · "); $("run-banner").hidden = false; }
    if (!run.ROOT_FOLDER_IDS.length) return fail("This page isn't set up yet: no folders are configured.");
    if (cfg.CLIENT_ID.startsWith("REPLACE")) return fail("This page isn't set up yet: the Google sign-in isn't configured.");
    waitForGoogle();
  }

  function waitForGoogle(tries = 0) {
    if (window.google && google.accounts && google.accounts.oauth2) {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: cfg.CLIENT_ID,
        scope: SCOPE,
        callback: (resp) => {
          if (resp.error) return fail(`Google sign-in didn't finish (${resp.error}). Please try again.`);
          if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
            return fail("The page needs access to your Google Drive to hand over your files. Please sign in again and tick the Drive box.");
          }
          token = resp.access_token;
          start().catch((e) => fail(e.message));
        },
      });
      $("btn-signin").disabled = false;
      $("signin-hint").hidden = true;
      $("btn-signin").addEventListener("click", () => client.requestAccessToken({ prompt: "consent" }));
    } else if (tries < 50) {
      setTimeout(() => waitForGoogle(tries + 1), 200);
    } else {
      $("signin-hint").textContent = "Google sign-in didn't load. Please check your connection or browser blockers and reload the page.";
    }
  }

  async function start() {
    const about = await api("/about", { query: { fields: "user(emailAddress, permissionId, displayName)" } });
    me = about.user;
    document.querySelectorAll(".who").forEach((el) => { el.textContent = me.emailAddress; });
    if (mode === "accept" && me.emailAddress.toLowerCase() !== run.TARGET.toLowerCase()) {
      return fail(`You're signed in as ${me.emailAddress}. Accept mode needs ${run.TARGET}. Please sign out and use that account.`);
    }
    if (mode === "handover" && me.emailAddress.toLowerCase() === run.TARGET.toLowerCase()) {
      return fail(`You're signed in as the handover account ${run.TARGET}. Please use the account that owns the files.`);
    }
    show("step-scan");
    const items = await scan((folders, n) => {
      $("scan-status").textContent = `Checked ${plural(folders, "folder", "folders")}, ${plural(n, "item", "items")} so far …`;
    });

    const done = new Set(JSON.parse(localStorage.getItem(doneKey()) || "[]"));
    const mine = items.filter((f) => f.mimeType !== SHORTCUT &&
      (mode === "accept" ? f.capabilities && f.capabilities.canAcceptOwnership : f.ownedByMe));
    const already = mine.filter((f) => done.has(f.id));
    const todo = mine.filter((f) => !done.has(f.id));

    $("scan-status").textContent = `Checking folder access for ${plural(todo.length, "item", "items")} …`;
    ready = []; blocked = [];
    // Items in CHECKED_ITEM_IDS: the owner can't open their folder, and transfer@'s access to it
    // was checked by hand. Every other item keeps the folder check.
    const checked = new Set(run.CHECKED_ITEM_IDS || []);
    const checks = await Promise.all(todo.map((f) => checked.has(f.id)
      ? { ok: true }
      : checkParent(f.parent || (f.parents || [])[0])));
    todo.forEach((f, i) => (checks[i].ok ? ready : blocked).push({ ...f, reason: checks[i].reason }));

    let capped = 0;
    if (run.MAX_ITEMS > 0 && ready.length > run.MAX_ITEMS) {
      capped = ready.length - run.MAX_ITEMS;
      ready = ready.slice(0, run.MAX_ITEMS);
    }
    renderList(already.length, capped);
  }

  function renderList(alreadyCount, capped) {
    const accept = mode === "accept";
    const lines = [];
    if (ready.length) {
      lines.push(accept
        ? `<p><strong>${plural(ready.length, "item is", "items are")} waiting for you to accept.</strong></p>`
        : `<p><strong>You own ${plural(ready.length, "item", "items")} that can be handed over now.</strong></p>`);
    } else {
      lines.push(accept
        ? "<p><strong>No pending requests right now.</strong></p>"
        : "<p><strong>There's nothing for you to hand over right now.</strong></p>");
    }
    if (!accept) {
      const found = ready.length + blocked.length + alreadyCount + capped;
      const contact = `<a href="mailto:${esc(cfg.CONTACT)}">${esc(cfg.CONTACT)}</a>`;
      if (!found) {
        lines.push(`<p>You're signed in as <strong>${esc(me.emailAddress)}</strong>. If our email went to a different Google account, sign out below and sign in with that one.</p>`);
      }
      if (expected && found < expected / 2) {
        lines.push(`<p>Our email mentioned about ${plural(expected, "item", "items")}, but we found ${found}. We may have missed files. Please reply to our email or write to ${contact}.</p>`);
      } else if (!found && rootsMissed > 0) {
        lines.push(`<p>This account can't open some of our folders, so we may have missed files. If you got an email from us, please reply to it or write to ${contact}.</p>`);
      }
    }
    if (alreadyCount) lines.push(`<p>${plural(alreadyCount, "item was", "items were")} already done earlier from this browser.</p>`);
    if (blocked.length) lines.push(`<p>${plural(blocked.length, "item", "items")} can't be handed over yet, see below. We'll take care of the folders.</p>`);
    if (capped) lines.push(`<p>This run is limited to ${run.MAX_ITEMS} items; ${capped} more will follow in a later run.</p>`);
    $("list-summary").innerHTML = `<div class="summary-box">${lines.join("")}</div>`;

    $("list-ready").innerHTML = ready.map((f) =>
      `<tr><td>${esc(f.name)}</td><td>${typeName(f.mimeType)}</td><td class="path">${esc(f.path || "–")}</td></tr>`).join("");
    $("list-ready-wrap").hidden = !ready.length;
    $("list-blocked").innerHTML = blocked.map((f) =>
      `<tr><td>${esc(f.name)}</td><td class="path">${esc(f.path || "–")}</td><td>${esc(f.reason)}</td></tr>`).join("");
    $("list-blocked-wrap").hidden = !blocked.length;

    const go = $("btn-go");
    go.textContent = accept ? `Accept ${plural(ready.length, "item", "items")}` : `Hand over ${plural(ready.length, "item", "items")}`;
    go.disabled = !ready.length || dryRun;
    go.hidden = !ready.length;
    $("dry-note").hidden = !dryRun;
    show("step-list");
  }

  async function runAll(list) {
    show("step-run");
    failed = [];
    const done = new Set(JSON.parse(localStorage.getItem(doneKey()) || "[]"));
    const action = mode === "accept" ? acceptOwnership : requestOwnership;
    // Accept folders first, so their contents sit in folders the target already owns.
    const queue = mode === "accept"
      ? [...list.filter((f) => f.mimeType === FOLDER), ...list.filter((f) => f.mimeType !== FOLDER)]
      : [...list];
    const total = queue.length;
    let finished = 0;
    const bar = $("run-progress");
    bar.max = total;
    const report = () => {
      bar.value = finished;
      // Announce every 10 items and at the end, not every item.
      if (finished === total || finished % 10 === 0) {
        $("run-status").textContent = `${finished} of ${total} done${failed.length ? `, ${failed.length} with errors` : ""}.`;
      }
    };
    report();
    let running = true;
    await keepAwake(true);
    const onVisible = () => { if (running && document.visibilityState === "visible") keepAwake(true); };
    document.addEventListener("visibilitychange", onVisible);
    async function worker() {
      while (queue.length) {
        const item = queue.shift();
        try {
          await action(item);
          done.add(item.id);
          localStorage.setItem(doneKey(), JSON.stringify([...done]));
        } catch (e) {
          failed.push({ ...item, error: e.message });
        }
        finished++;
        report();
      }
    }
    await Promise.all(Array.from({ length: Math.min(WORKERS, total) }, worker));
    running = false;
    document.removeEventListener("visibilitychange", onVisible);
    await keepAwake(false);
    renderDone(total);
  }

  function renderDone(total) {
    const ok = total - failed.length;
    const accept = mode === "accept";
    const lines = [`<p><strong>${plural(ok, "item", "items")} ${accept ? "accepted" : "handed over"}.</strong></p>`];
    if (!accept && ok) {
      lines.push(`<p>The association's handover account accepts them in the next days. Until then you still see yourself as owner. You don't need to do anything else.</p>`);
    }
    if (blocked.length) lines.push(`<p>${plural(blocked.length, "item", "items")} couldn't be handed over yet because of folder access. We'll fix that and ask you again.</p>`);
    lines.push("<p>Thank you!</p>");
    $("done-summary").innerHTML = `<div class="summary-box">${lines.join("")}</div>`;
    $("list-failed").innerHTML = failed.map((f) =>
      `<tr><td>${esc(f.name)}</td><td class="path">${esc(f.path || "–")}</td><td>${esc(f.error)}</td></tr>`).join("");
    $("done-failed").hidden = !failed.length;
    show("step-done");
  }

  function downloadCsv() {
    const rows = [["id", "name", "folder", "error"], ...failed.map((f) => [f.id, f.name, f.path, f.error])];
    const csv = rows.map((r) => r.map((c) => `"${String(c || "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "hackahealth-handover-errors.csv";
    a.click();
  }

  function signOut() {
    const finish = () => { token = null; location.reload(); };
    if (token && window.google) google.accounts.oauth2.revoke(token, finish); else finish();
  }

  // ---------- wire up ----------
  document.addEventListener("DOMContentLoaded", () => {
    $("btn-go").addEventListener("click", () => { if (!dryRun) runAll(ready).catch((e) => fail(e.message)); });
    $("btn-retry").addEventListener("click", () => runAll(failed.slice()).catch((e) => fail(e.message)));
    $("btn-csv").addEventListener("click", downloadCsv);
    $("btn-signout").addEventListener("click", signOut);
    $("btn-signout2").addEventListener("click", signOut);
    setupIntro();
  });
})();
