/* =====================================================================
   Find and Back AI – Parts 8 and 9: matches, claims, chat, notifications
   ---------------------------------------------------------------------
   What this file does:
     1. Draws the "Possible matches" list under each of your reports.
     2. Owner of a LOST item:  "This is mine" (with proof) or "Not mine".
        Finder of a FOUND item: sees the owner's proof next to their own
        private detail and decides "Yes, it's theirs" / "No".
     3. Once the finder accepts: a private chat between the two people to
        plan the meet-up (emails stay hidden), and "We met, it's returned".
     4. The bell in the top bar: new matches, claims, decisions, messages.

   All the real checks happen in the database (supabase/part9-claims.sql):
   this page can only ask, the database decides who may do what.
   auth.js calls renderMatchList() and startBell() / stopBell().
   ===================================================================== */

(() => {
  if (typeof db === "undefined" || !db) return;

  let me = null;             // the signed-in user (set by startBell)
  let reloadReports = null;  // auth.js's loadMyReports, to refresh after actions

  const niceDate = d => new Date(d + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  // Small helper: make an element with a class and text (text is always
  // set with textContent, so nothing typed by users can run as code)
  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, className, onClick) {
    const b = el("button", "btn-small " + (className || ""), label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  // Calls a database function and shows its error message if it refuses
  async function callDb(fn, args, buttonEl) {
    if (buttonEl) buttonEl.disabled = true;
    const { error } = await db.rpc(fn, args);
    if (buttonEl) buttonEl.disabled = false;
    if (error) { alert(error.message || "Something went wrong. Please try again."); return false; }
    if (reloadReports) await reloadReports();
    refreshBell();
    return true;
  }

  // -------------------------------------------------------------------
  // 1. The list of matches under one report
  // -------------------------------------------------------------------
  function matchLabel(score) {
    if (score >= 0.8) return ["Strong match", "strong"];
    if (score >= 0.65) return ["Good match", "good"];
    return ["Possible match", "possible"];
  }

  window.renderMatchList = function (report, found, photoUrls, reload) {
    reloadReports = reload;
    const box = el("div", "match-list");

    if (found.length === 0) {
      box.appendChild(el("p", "match-heading", report.type === "lost"
        ? "No matches yet. We'll keep checking every new found report."
        : "No matches yet. We'll keep checking every new lost report."));
      return box;
    }
    box.appendChild(el("p", "match-heading", `${found.length} possible match${found.length === 1 ? "" : "es"}`));
    for (const m of found) box.appendChild(matchRow(m, photoUrls));
    return box;
  };

  function matchRow(m, photoUrls) {
    const row = el("div", "match-row");

    // Photo: a pixelated preview until the claim is accepted
    const url = photoUrls[m.other_photo_path];
    const thumb = el(url ? "img" : "div", "thumb small" + (m.photo_is_preview ? " pixelated" : ""), url ? null : "No photo");
    if (url) {
      thumb.src = url;
      thumb.alt = (m.photo_is_preview ? "Blurred preview of " : "Photo of ") + m.other_name;
      if (m.photo_is_preview) thumb.title = "Blurred until the claim is accepted, to protect private details";
    }

    const info = el("div", "info");
    const [label, cls] = matchLabel(m.score);
    info.append(el("span", "match-pill " + cls, `${label} · ${Math.round(m.score * 100)}%`));
    // Part 9b: the other side is a trusted organisation (e.g. a security desk)
    if (m.other_verified) {
      const badge = el("span", "verified", `✓ Verified: ${m.other_verified}`);
      badge.title = "An official lost-and-found desk, checked by Find and Back";
      info.appendChild(badge);
    }
    info.appendChild(el("h4", null, `${m.other_type === "found" ? "Found" : "Lost"}: ${m.other_name}`));
    const when = m.other_date_from === m.other_date_to ? niceDate(m.other_date_from)
               : `${niceDate(m.other_date_from)} – ${niceDate(m.other_date_to)}`;
    info.appendChild(el("p", null, [when, m.other_place, `about ${m.distance_km} km from your pin`].filter(Boolean).join(" · ")));
    if (m.other_description) info.appendChild(el("p", "match-desc", `"${m.other_description}"`));

    info.appendChild(actionsFor(m));
    row.append(thumb, info);
    return row;
  }

  // What you can do with a match depends on your role and its status
  function actionsFor(m) {
    const box = el("div", "match-actions");
    const owner = m.my_role === "owner";

    if (m.status === "suggested" && owner) {
      box.append(
        button("This is mine", "primary", () => openClaim(m)),
        button("Not mine", "", e => {
          if (confirm("Hide this match? It won't be suggested again.")) callDb("dismiss_match", { p_match_id: m.match_id }, e.target);
        })
      );
    } else if (m.status === "suggested") {
      box.append(
        el("p", "match-state", "Waiting for the owner to say whether it's theirs."),
        button("Not a match", "", e => {
          if (confirm("Hide this match? It won't be suggested again.")) callDb("dismiss_match", { p_match_id: m.match_id }, e.target);
        })
      );
    } else if (m.status === "claimed" && owner) {
      box.append(el("p", "match-state", "Claim sent. Waiting for the finder to check your answer:"),
                 el("p", "quote", m.claim_proof));
    } else if (m.status === "claimed") {
      // The finder compares the owner's answer with their own private detail
      const review = el("div", "review");
      review.append(
        el("p", "match-state strong", "Someone says this is theirs. Does their answer fit?"),
        el("p", "quote-label", "Their answer"), el("p", "quote", m.claim_proof),
        el("p", "quote-label", "Your private detail"),
        el("p", "quote mine", m.my_secret || "(You didn't add one. Judge from their answer and the item.)")
      );
      const buttons = el("div", "match-actions");
      buttons.append(
        button("Yes, it's theirs", "primary", e => {
          if (confirm("Accept? You'll both be able to chat to arrange a meet-up, and they'll see your display name and photo."))
            callDb("decide_claim", { p_match_id: m.match_id, p_accept: true }, e.target);
        }),
        button("No, doesn't match", "", e => {
          if (confirm("Reject this claim? The match will be hidden for both of you."))
            callDb("decide_claim", { p_match_id: m.match_id, p_accept: false }, e.target);
        })
      );
      review.appendChild(buttons);
      box.appendChild(review);
    } else if (m.status === "confirmed") {
      box.append(
        el("p", "match-state strong", `Claim accepted. Chat with ${m.contact_name} to arrange the handover.`),
        button("Open chat", "primary", () => openChat(m)),
        button(owner ? "I got it back" : "Handed it back", "", e => {
          if (confirm("Mark this item as returned? Both reports and the chat will close."))
            callDb("mark_returned", { p_match_id: m.match_id }, e.target);
        })
      );
    }
    return box;
  }

  // -------------------------------------------------------------------
  // 2. The "This is mine" window
  // -------------------------------------------------------------------
  const claimDialog = document.querySelector(".claim-dialog");
  const claimText = claimDialog.querySelector("textarea");
  const claimError = claimDialog.querySelector(".form-error");
  const claimSend = claimDialog.querySelector('button[type="submit"]');
  let claimingMatch = null;

  function openClaim(m) {
    claimingMatch = m;
    claimDialog.querySelector(".claim-item").textContent = m.other_name;
    claimText.value = "";
    claimError.textContent = "";
    claimDialog.showModal();
    claimText.focus();
  }

  claimDialog.querySelector("[data-close]").addEventListener("click", () => claimDialog.close());
  claimDialog.querySelector("form").addEventListener("submit", async e => {
    e.preventDefault();
    const proof = claimText.value.trim();
    if (proof.length < 10) { claimError.textContent = "Please write at least 10 characters."; return; }
    claimSend.disabled = true;
    claimSend.textContent = "Sending…";
    const { error } = await db.rpc("claim_match", { p_match_id: claimingMatch.match_id, p_proof: proof });
    claimSend.disabled = false;
    claimSend.textContent = "Send to the finder";
    if (error) { claimError.textContent = error.message; return; }
    claimDialog.close();
    if (reloadReports) await reloadReports();
  });

  // -------------------------------------------------------------------
  // 3. The chat
  // -------------------------------------------------------------------
  const chatDialog = document.querySelector(".chat-dialog");
  const chatTitle = chatDialog.querySelector(".chat-title");
  const chatList = chatDialog.querySelector(".chat-messages");
  const chatForm = chatDialog.querySelector("form");
  const chatInput = chatForm.querySelector("textarea");
  const chatError = chatDialog.querySelector(".form-error");
  let chatMatch = null;
  let chatChannel = null;
  const shown = new Set();   // message ids already on screen (avoids doubles)

  // Which side wrote a message: the owner (lost report) or the finder
  // (found report). The database records it with every message (Part 9c).
  function addMessage(msg) {
    if (shown.has(msg.id)) return;
    shown.add(msg.id);
    const myRole = chatMatch ? chatMatch.my_role : null;
    const mine = msg.sender_role ? msg.sender_role === myRole : msg.sender_id === me.id;
    const theirRole = myRole === "owner" ? "Finder" : "Owner";
    const label = mine ? `You · ${myRole === "owner" ? "Owner" : "Finder"}`
                       : `${chatMatch && chatMatch.contact_name ? chatMatch.contact_name + " · " : ""}${theirRole}`;
    const bubble = el("div", "bubble " + (mine ? "mine" : "theirs"));
    bubble.append(el("span", "who", label), el("p", null, msg.body),
      el("span", "time", new Date(msg.created_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })));
    chatList.appendChild(bubble);
    chatList.scrollTop = chatList.scrollHeight;
  }

  async function openChat(m) {
    chatMatch = m;
    shown.clear();
    chatList.innerHTML = "";
    chatError.textContent = "";
    chatTitle.textContent = `Chat with ${m.contact_name} about the ${m.other_name}`;
    chatDialog.showModal();
    chatInput.focus();

    // Earlier messages
    const { data, error } = await db.from("messages")
      .select("id, sender_id, sender_role, body, created_at")
      .eq("match_id", m.match_id)
      .order("created_at");
    // Closed (or switched to another chat) while loading? Then stop here,
    // otherwise we'd open a live connection nobody ever closes.
    if (chatMatch !== m) return;
    if (error) { chatError.textContent = "Couldn't load the chat."; return; }
    if (data.length === 0) chatList.appendChild(el("p", "chat-empty", "Say hello and suggest a time and a busy public place to meet."));
    data.forEach(addMessage);

    // New messages appear instantly (Supabase Realtime). The database only
    // sends messages from chats you're allowed to read.
    chatChannel = db.channel("chat-" + m.match_id)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `match_id=eq.${m.match_id}` },
          payload => { chatList.querySelector(".chat-empty")?.remove(); addMessage(payload.new); })
      .subscribe();
    markChatRead(m.match_id);
  }

  function closeChat() {
    if (chatChannel) { db.removeChannel(chatChannel); chatChannel = null; }
    chatMatch = null;
  }
  chatDialog.addEventListener("close", closeChat);
  chatDialog.querySelector("[data-close]").addEventListener("click", () => chatDialog.close());

  chatForm.addEventListener("submit", async e => {
    e.preventDefault();
    const body = chatInput.value.trim();
    if (!body || !chatMatch) return;
    chatInput.value = "";
    const { data, error } = await db.from("messages")
      // Say which side we're writing as (the database double-checks it)
      .insert({ match_id: chatMatch.match_id, body, sender_role: chatMatch.my_role })
      .select("id, sender_id, sender_role, body, created_at")
      .single();
    if (error) {
      chatInput.value = body;   // give the text back so nothing is lost
      chatError.textContent = error.code === "42501"
        ? "You're sending messages too fast. Please wait a few minutes."
        : "Couldn't send. Please try again.";
      return;
    }
    chatError.textContent = "";
    chatList.querySelector(".chat-empty")?.remove();
    addMessage(data);
  });
  // Enter sends, Shift+Enter makes a new line
  chatInput.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); chatForm.requestSubmit(); }
  });

  // -------------------------------------------------------------------
  // 4. The bell
  // -------------------------------------------------------------------
  const bell = document.querySelector(".bell");
  const bellCount = bell.querySelector(".bell-count");
  const bellPanel = document.querySelector(".bell-panel");
  const bellList = bellPanel.querySelector(".bell-list");
  let bellTimer = null;

  const timeAgo = iso => {
    const mins = Math.round((Date.now() - new Date(iso)) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    if (mins < 1440) return `${Math.round(mins / 60)} h ago`;
    return `${Math.round(mins / 1440)} d ago`;
  };

  async function refreshBell() {
    if (!me) return;
    const { data } = await db.from("notifications")
      .select("id, kind, message, read_at, created_at, match_id")
      .order("created_at", { ascending: false })
      .limit(15);
    const items = data || [];
    const unread = items.filter(n => !n.read_at).length;
    bellCount.textContent = unread > 9 ? "9+" : unread;
    bellCount.hidden = unread === 0;
    bell.setAttribute("aria-label", unread ? `Notifications, ${unread} new` : "Notifications");

    bellList.innerHTML = "";
    if (items.length === 0) bellList.appendChild(el("li", "bell-empty", "Nothing yet. We'll tell you here when there's a match."));
    for (const n of items) {
      const li = el("li", n.read_at ? "" : "unread");
      const b = el("button", null);
      b.type = "button";
      b.append(el("span", "bell-text", n.message), el("span", "bell-time", timeAgo(n.created_at)));
      b.addEventListener("click", () => {
        bellPanel.hidden = true;
        // Notifications are about your reports: show them on the My reports page
        const list = document.getElementById("my-reports");
        if (list) list.scrollIntoView({ behavior: "smooth" });
        else location.href = "my-reports.html";
      });
      li.appendChild(b);
      bellList.appendChild(li);
    }
  }

  async function markAllRead() {
    await db.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    refreshBell();
  }

  async function markChatRead(matchId) {
    await db.from("notifications").update({ read_at: new Date().toISOString() })
      .eq("match_id", matchId).eq("kind", "new_message").is("read_at", null);
    refreshBell();
  }

  bell.addEventListener("click", () => {
    bellPanel.hidden = !bellPanel.hidden;
    bell.setAttribute("aria-expanded", String(!bellPanel.hidden));
    if (!bellPanel.hidden) markAllRead();
  });
  document.addEventListener("click", e => {
    if (!bellPanel.hidden && !bellPanel.contains(e.target) && !bell.contains(e.target)) bellPanel.hidden = true;
  });

  window.startBell = function (user) {
    me = user;
    refreshBell();
    clearInterval(bellTimer);
    bellTimer = setInterval(() => {
      if (document.hidden) return;   // tab in the background: don't use data for nothing
      refreshBell();
      // Redrawing the list replaces its buttons, so wait while a window
      // (claim, chat, profile) is open or the person is busy with a match.
      const busy = document.querySelector("dialog[open]") || document.activeElement?.closest?.(".match-list");
      if (reloadReports && !busy) reloadReports();
    }, 30000);
  };
  window.stopBell = function () {
    me = null;
    clearInterval(bellTimer);
    bellPanel.hidden = true;
  };
})();
