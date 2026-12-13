/* =====================================================================
   Find and Back AI – Part 5: accounts (sign in with Google)
   ---------------------------------------------------------------------
   What this file does:
     1. "Sign in with Google" button. Supabase sends you to Google, Google
        asks "allow Find and Back to see your name and email?", then sends
        you back here signed in. We never see your Google password.
     2. Shows your name and photo in the top bar, with a Sign out option.
     3. Only lets you fill in a report once you're signed in, and fills in
        your email for you.
     4. "My reports": the reports you've made, with their photos and
        status, and a button to close a report (e.g. once you get it back).
   The database rules (supabase/part5-accounts.sql) are what really
   protect the data. This file just makes the page match them.
   ===================================================================== */

(() => {
  // db comes from save.js. If Supabase isn't set up, accounts are switched off.
  if (typeof db === "undefined" || !db) return;

  const body       = document.body;
  const account    = document.querySelector(".account");
  const nameEl     = account.querySelector(".user-name");
  const avatarEl   = account.querySelector(".avatar");
  const myReports  = document.getElementById("my-reports");
  const listEl     = myReports.querySelector(".report-list");
  const AFTER_SIGNIN = "fab:after-signin";   // remembers where to scroll after coming back from Google

  body.classList.add("accounts-on");
  account.hidden = false;

  // -------------------------------------------------------------------
  // Signing in and out
  // -------------------------------------------------------------------
  async function signIn() {
    sessionStorage.setItem(AFTER_SIGNIN, "report");
    const { error } = await db.auth.signInWithOAuth({
      provider: "google",
      options: {
        // Come back to this same page (Supabase must allow it: see README)
        redirectTo: location.origin + location.pathname,
        // Always show Google's "Choose an account" list, so people with
        // several Google accounts (personal, college...) pick the right one
        queryParams: { prompt: "select_account" }
      }
    });
    if (error) alertBox("Couldn't start Google sign-in: " + error.message);
  }

  async function signOut() {
    await db.auth.signOut();
    account.querySelector("details").open = false;
  }

  document.querySelectorAll("[data-signin]").forEach(b => b.addEventListener("click", signIn));
  document.querySelectorAll("[data-signout]").forEach(b => b.addEventListener("click", signOut));

  // A small message under the top bar, for sign-in problems
  function alertBox(text) {
    let box = document.querySelector(".auth-alert");
    if (!box) {
      box = document.createElement("p");
      box.className = "auth-alert";
      box.setAttribute("role", "alert");
      document.querySelector(".nav").after(box);
    }
    box.textContent = text;
  }

  // If Google or Supabase sent us back with an error (e.g. you pressed
  // Cancel), it's in the address bar. Show it and tidy the address.
  const params = new URLSearchParams(location.hash.slice(1) || location.search);
  if (params.get("error_description")) {
    // The message arrives URL-encoded ("%3A" for ":"), so turn it back into normal text
    let reason = params.get("error_description").replace(/\+/g, " ");
    try { reason = decodeURIComponent(reason); } catch { /* keep it as it is */ }
    alertBox("Sign-in didn't finish: " + reason + ". Please try again.");
    history.replaceState(null, "", location.pathname);
  }

  // -------------------------------------------------------------------
  // Update the page whenever you sign in or out
  // -------------------------------------------------------------------
  function showUser(user) {
    body.classList.toggle("signed-in", Boolean(user));
    body.classList.toggle("signed-out", !user);
    myReports.hidden = !user;
    window.currentUserEmail = user ? user.email || "" : "";   // form.js uses this after "Report another item"

    if (!user) { listEl.innerHTML = ""; return; }

    const meta = user.user_metadata || {};
    nameEl.textContent = meta.full_name || meta.name || user.email;
    if (meta.avatar_url) { avatarEl.src = meta.avatar_url; avatarEl.hidden = false; }
    else avatarEl.hidden = true;

    // Fill in the email boxes with your account email (you can still change them)
    document.querySelectorAll('input[name="contact"]').forEach(input => {
      if (!input.value) input.value = user.email || "";
    });

    loadMyReports();

    // Just came back from Google? Jump to the report form.
    if (sessionStorage.getItem(AFTER_SIGNIN)) {
      sessionStorage.removeItem(AFTER_SIGNIN);
      setTimeout(() => document.getElementById("report").scrollIntoView({ behavior: "smooth" }), 300);
    }
  }

  // Runs once when the page loads (INITIAL_SESSION), and again on every
  // sign-in or sign-out. Supabase remembers you between visits.
  db.auth.onAuthStateChange((event, session) => {
    // Supabase recommends not calling it again from inside this callback,
    // so do the work right after.
    setTimeout(() => showUser(session ? session.user : null), 0);
  });

  // -------------------------------------------------------------------
  // My reports
  // -------------------------------------------------------------------
  const STATUS_TEXT = { open: "Open", matched: "Match found", returned: "Returned", closed: "Closed" };
  const niceDate = d => new Date(d + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  async function loadMyReports() {
    listEl.innerHTML = '<p class="muted">Loading your reports…</p>';

    // The database rules only ever return YOUR reports, so no filter is needed
    const { data: reports, error } = await db
      .from("reports")
      .select("id, type, name, category, date_from, date_to, place, photo_path, status, created_at")
      .order("created_at", { ascending: false });

    if (error) { listEl.innerHTML = '<p class="muted">Couldn\'t load your reports. Refresh to try again.</p>'; return; }
    if (reports.length === 0) { listEl.innerHTML = '<p class="muted">You haven\'t reported anything yet.</p>'; return; }

    // Photos are private, so ask for temporary links (valid 1 hour)
    const paths = reports.map(r => r.photo_path).filter(Boolean);
    const photoUrls = {};
    if (paths.length) {
      const { data: signed } = await db.storage.from("report-photos").createSignedUrls(paths, 3600);
      (signed || []).forEach(s => { if (s.signedUrl) photoUrls[s.path] = s.signedUrl; });
    }

    listEl.innerHTML = "";
    for (const r of reports) listEl.appendChild(reportCard(r, photoUrls[r.photo_path]));
  }

  function reportCard(r, photoUrl) {
    const card = document.createElement("article");
    card.className = `report-card ${r.type}`;

    const thumb = document.createElement(photoUrl ? "img" : "div");
    thumb.className = "thumb";
    if (photoUrl) { thumb.src = photoUrl; thumb.alt = "Photo of " + r.name; }
    else thumb.textContent = "No photo";

    const info = document.createElement("div");
    info.className = "info";
    const badge = document.createElement("span");
    badge.className = "badge " + r.type;
    badge.textContent = r.type === "lost" ? "Lost" : "Found";
    const title = document.createElement("h3");
    title.textContent = r.name;                         // textContent: safe for anything typed
    const when = r.date_from === r.date_to ? niceDate(r.date_from) : `${niceDate(r.date_from)} – ${niceDate(r.date_to)}`;
    const meta = document.createElement("p");
    meta.textContent = [r.category, when, r.place].filter(Boolean).join(" · ");
    const status = document.createElement("span");
    status.className = "status " + r.status;
    status.textContent = STATUS_TEXT[r.status] || r.status;
    info.append(badge, title, meta, status);

    card.append(thumb, info);

    if (r.status === "open") {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "btn-small";
      close.textContent = r.type === "lost" ? "I got it back" : "Close report";
      close.addEventListener("click", async () => {
        if (!confirm("Close this report? It won't be matched any more.")) return;
        close.disabled = true;
        const { error } = await db.from("reports")
          .update({ status: r.type === "lost" ? "returned" : "closed" })
          .eq("id", r.id);
        if (error) { close.disabled = false; alert("Couldn't close it. Please try again."); return; }
        loadMyReports();
      });
      card.appendChild(close);
    }
    return card;
  }

  // form.js announces each saved report, so the list updates straight away
  document.addEventListener("report:saved", loadMyReports);
})();
