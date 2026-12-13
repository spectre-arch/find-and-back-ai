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
     5. (Part 5b) "Edit profile": choose the name shown on the site, and
        whether to show your Google photo or just your initial.
     6. (Part 8) "Possible matches" under each report: reports from other
        people that the AI thinks may be the same item.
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
  const initialEl  = account.querySelector(".avatar-initial");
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

    if (!user) { listEl.innerHTML = ""; currentUser = null; profile = null; return; }

    // Show the Google name straight away, then the chosen profile once it loads
    const meta = user.user_metadata || {};
    currentUser = user;
    profile = { display_name: meta.full_name || meta.name || user.email, show_photo: true };
    renderIdentity();
    loadProfile();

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
  // Profile: display name and photo choice (Part 5b)
  // -------------------------------------------------------------------
  let currentUser = null;
  let profile = null;    // { display_name, show_photo }

  // The same person always gets the same colour for their initial circle
  function colourFor(id) {
    const colours = ["#4c8dff", "#2fd08f", "#ff5a6e", "#b47cff", "#ffb547", "#29c4d8"];
    let sum = 0;
    for (const ch of id) sum = (sum + ch.charCodeAt(0)) % 997;
    return colours[sum % colours.length];
  }

  // Draws a name + photo-or-initial into a pair of <img> and <span> elements
  function paintAvatar(img, initial, name, showPhoto) {
    const photoUrl = (currentUser.user_metadata || {}).avatar_url;
    const usePhoto = showPhoto && Boolean(photoUrl);
    img.hidden = !usePhoto;
    initial.hidden = usePhoto;
    if (usePhoto) { img.src = photoUrl; img.alt = ""; }
    // First letter, done this way so letters like "Ā" or emoji stay whole
    initial.textContent = ([...name.trim()][0] || "?").toUpperCase();
    initial.style.background = colourFor(currentUser.id);
  }

  function renderIdentity() {
    nameEl.textContent = profile.display_name;
    paintAvatar(avatarEl, initialEl, profile.display_name, profile.show_photo);
  }

  async function loadProfile() {
    // The rules only ever return your own profile
    const { data, error } = await db.from("profiles").select("display_name, show_photo").maybeSingle();
    if (error || !data) return;          // keep showing the Google name
    profile = data;
    renderIdentity();
  }

  // ----- The Edit profile window -----
  const dialog     = document.querySelector(".profile-dialog");
  const pForm      = dialog.querySelector("form");
  const pName      = dialog.querySelector("#profile-name");
  const pPhoto     = dialog.querySelector("#profile-photo");
  const pError     = dialog.querySelector(".profile-error");
  const pPreviewN  = dialog.querySelector(".preview-name");
  const pPreviewI  = dialog.querySelector(".avatar.big");
  const pPreviewC  = dialog.querySelector(".avatar-initial.big");
  const pSave      = dialog.querySelector('button[type="submit"]');

  function updatePreview() {
    const name = pName.value.trim() || profile.display_name;
    pPreviewN.textContent = name;
    paintAvatar(pPreviewI, pPreviewC, name, pPhoto.checked);
  }

  // Same rules as the database, so mistakes show up before saving
  function nameProblem(name) {
    if (name.length < 2) return "Please use at least 2 characters.";
    if (name.length > 40) return "Please keep it to 40 characters or fewer.";
    if (/[<>]/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) return "Please don't use < or > or hidden characters.";
    return "";
  }

  document.querySelectorAll("[data-edit-profile]").forEach(btn => btn.addEventListener("click", () => {
    account.querySelector("details").open = false;
    pName.value = profile.display_name;
    pPhoto.checked = profile.show_photo;
    // No Google photo at all? Then the switch has nothing to show.
    pPhoto.disabled = !(currentUser.user_metadata || {}).avatar_url;
    pError.textContent = "";
    updatePreview();
    dialog.showModal();                 // a real pop-up window: focus stays inside until closed
    pName.focus();
    pName.select();
  }));

  pName.addEventListener("input", () => { pError.textContent = ""; updatePreview(); });
  pPhoto.addEventListener("change", updatePreview);
  dialog.querySelector("[data-close-profile]").addEventListener("click", () => dialog.close());

  pForm.addEventListener("submit", async e => {
    e.preventDefault();
    const name = pName.value.trim().replace(/\s+/g, " ");   // tidy double spaces
    const problem = nameProblem(name);
    if (problem) { pError.textContent = problem; pName.focus(); return; }

    pSave.disabled = true;
    pSave.textContent = "Saving…";
    const { error } = await db.from("profiles")
      .update({ display_name: name, show_photo: pPhoto.checked })
      .eq("id", currentUser.id);
    pSave.disabled = false;
    pSave.textContent = "Save";

    if (error) { pError.textContent = "Couldn't save your profile. Please try again."; return; }
    profile = { display_name: name, show_photo: pPhoto.checked };
    renderIdentity();
    dialog.close();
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
      .select("id, type, name, category, date_from, date_to, place, photo_path, status, created_at, embedded_at")
      .order("created_at", { ascending: false });

    if (error) { listEl.innerHTML = '<p class="muted">Couldn\'t load your reports. Refresh to try again.</p>'; return; }
    if (reports.length === 0) { listEl.innerHTML = '<p class="muted">You haven\'t reported anything yet.</p>'; return; }

    // Part 8: possible matches for all my reports in one go. my_matches()
    // only ever returns safe details about the other person's report.
    const { data: matches } = await db.rpc("my_matches");
    const matchesByReport = {};
    for (const m of matches || []) (matchesByReport[m.my_report_id] ||= []).push(m);

    // Photos are private, so ask for temporary links (valid 1 hour).
    // That includes photos of matched reports, which the rules allow.
    const paths = [...reports.map(r => r.photo_path), ...(matches || []).map(m => m.other_photo_path)].filter(Boolean);
    const photoUrls = {};
    if (paths.length) {
      const { data: signed } = await db.storage.from("report-photos").createSignedUrls(paths, 3600);
      (signed || []).forEach(s => { if (s.signedUrl) photoUrls[s.path] = s.signedUrl; });
    }

    listEl.innerHTML = "";
    for (const r of reports) {
      const card = reportCard(r, photoUrls[r.photo_path]);
      const found = matchesByReport[r.id] || [];
      if (r.status === "open" && r.embedded_at) card.appendChild(matchList(r, found, photoUrls));
      listEl.appendChild(card);
    }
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
    // Part 7: has the AI looked at this report yet?
    const ai = document.createElement("span");
    ai.className = "ai-status " + (r.embedded_at ? "done" : "waiting");
    ai.textContent = r.embedded_at ? "AI ready" : "Waiting for AI";
    ai.title = r.embedded_at ? "The AI has processed this report and it can be matched."
                             : "The AI will process this as soon as the AI service is running.";
    info.append(badge, title, meta, status, " ", ai);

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


  // ----- Part 8: the "Possible matches" list under a report -----
  function matchLabel(score) {
    if (score >= 0.8) return ["Strong match", "strong"];
    if (score >= 0.65) return ["Good match", "good"];
    return ["Possible match", "possible"];
  }

  function matchList(report, found, photoUrls) {
    const box = document.createElement("div");
    box.className = "match-list";
    const heading = document.createElement("p");
    heading.className = "match-heading";

    if (found.length === 0) {
      heading.textContent = report.type === "lost"
        ? "No matches yet. We'll keep checking every new found report."
        : "No matches yet. We'll keep checking every new lost report.";
      box.appendChild(heading);
      return box;
    }

    heading.textContent = `${found.length} possible match${found.length === 1 ? "" : "es"}`;
    box.appendChild(heading);

    for (const m of found) {
      const row = document.createElement("div");
      row.className = "match-row";

      const url = photoUrls[m.other_photo_path];
      const thumb = document.createElement(url ? "img" : "div");
      thumb.className = "thumb small";
      if (url) { thumb.src = url; thumb.alt = "Photo of " + m.other_name; }
      else thumb.textContent = "No photo";

      const info = document.createElement("div");
      info.className = "info";
      const [label, cls] = matchLabel(m.score);
      const pill = document.createElement("span");
      pill.className = "match-pill " + cls;
      pill.textContent = `${label} · ${Math.round(m.score * 100)}%`;
      const name = document.createElement("h4");
      name.textContent = `${m.other_type === "found" ? "Found" : "Lost"}: ${m.other_name}`;
      const when = m.other_date_from === m.other_date_to ? niceDate(m.other_date_from)
                 : `${niceDate(m.other_date_from)} – ${niceDate(m.other_date_to)}`;
      const meta = document.createElement("p");
      meta.textContent = [when, m.other_place, `about ${m.distance_km} km from your pin`].filter(Boolean).join(" · ");
      info.append(pill, name, meta);
      if (m.other_description) {
        const desc = document.createElement("p");
        desc.className = "match-desc";
        desc.textContent = `"${m.other_description}"`;
        info.appendChild(desc);
      }
      row.append(thumb, info);
      box.appendChild(row);
    }

    const note = document.createElement("p");
    note.className = "match-note";
    note.textContent = "Contact details stay hidden for now. Claiming an item and proving it's yours comes next.";
    box.appendChild(note);
    return box;
  }

  // form.js announces each saved report, so the list updates straight away
  document.addEventListener("report:saved", loadMyReports);
  document.addEventListener("report:ai-done", loadMyReports);
})();
