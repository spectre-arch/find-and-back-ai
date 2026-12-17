/* =====================================================================
   Find and Back AI – Part 2: photo preview and form handling
   ---------------------------------------------------------------------
   What this file does:
     1. Shows a preview of the photo you pick (or drag in).
     2. Checks the form before sending: empty fields, bad email,
        dates in the future, files that aren't images or are too big.
     3. Shows friendly error messages under the fields that need fixing.
     4. When everything is fine, collects the answers into one "report"
        object and shows a summary card.
   Nothing is saved yet. Saving to a database comes in Part 4.
   Part 3 added: the map location check, and a "lost between" date range.
   Part 4 added: saving to Supabase through save.js, with a "Saving…"
   state and an error message if it fails.
   ===================================================================== */

const MAX_PHOTO_MB = 10;                       // biggest photo we accept

// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------

// Turns 2483921 bytes into "2.4 MB" so people can read it
function formatSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

// Today's date as "YYYY-MM-DD", the format <input type="date"> uses
function todayString() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Every field sits inside a <div class="field">. This finds that div and
// makes sure it has a <p class="error-msg"> we can write into.
function errorBox(input) {
  const field = input.closest(".field");
  let box = field.querySelector(".error-msg");
  if (!box) {
    box = document.createElement("p");
    box.className = "error-msg";
    box.setAttribute("aria-live", "polite");   // screen readers read new errors aloud
    field.appendChild(box);
  }
  return box;
}

function showError(input, message) {
  errorBox(input).textContent = message;
  input.closest(".field").classList.toggle("invalid", Boolean(message));
  input.setAttribute("aria-invalid", message ? "true" : "false");
}

// ---------------------------------------------------------------------
// 1. PHOTO PREVIEW
// ---------------------------------------------------------------------

// Checks one photo file. Returns an error message, or "" if it's fine.
function checkPhoto(file) {
  if (!file.type.startsWith("image/")) return "That file isn't an image. Please pick a JPG or PNG.";
  if (file.size > MAX_PHOTO_MB * 1024 * 1024) return `That photo is ${formatSize(file.size)}. The limit is ${MAX_PHOTO_MB} MB.`;
  return "";
}

function setupDropzone(zone) {
  const input   = zone.querySelector('input[type="file"]');
  const img     = zone.querySelector(".dz-preview img");
  const nameEl  = zone.querySelector(".dz-name");
  const sizeEl  = zone.querySelector(".dz-size");
  const remove  = zone.querySelector(".dz-remove");
  let previewUrl = null;   // a temporary link to the photo, kept so we can free it later

  function clear() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);   // free the memory the preview used
    previewUrl = null;
    input.value = "";                                   // forget the chosen file
    img.removeAttribute("src");
    zone.classList.remove("has-photo");
  }

  function show(file) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    // createObjectURL gives the browser a temporary address for a file on
    // your computer, so an <img> can show it without uploading anything.
    previewUrl = URL.createObjectURL(file);
    img.src = previewUrl;
    nameEl.textContent = file.name;
    sizeEl.textContent = formatSize(file.size);
    zone.classList.add("has-photo");
  }

  // Runs whenever a file is chosen, by clicking or by dropping it on the box
  input.addEventListener("change", () => {
    const file = input.files[0];
    if (!file) { clear(); return; }

    const problem = checkPhoto(file);
    if (problem) { clear(); showError(input, problem); return; }

    showError(input, "");
    show(file);
  });

  remove.addEventListener("click", () => {
    clear();
    input.focus();
  });

  // Highlight the box while a file is dragged over it.
  // (The invisible file input covers the box, so the drop itself just works.)
  input.addEventListener("dragenter", () => zone.classList.add("dragging"));
  input.addEventListener("dragleave", () => zone.classList.remove("dragging"));
  input.addEventListener("drop",      () => zone.classList.remove("dragging"));

  // Let the form reset this box after a successful submit
  zone.clearPhoto = clear;
  zone.photoUrl = () => previewUrl;
}

// ---------------------------------------------------------------------
// 2. CHECKING THE FORM
// ---------------------------------------------------------------------

// Checks one input and returns an error message, or "" if it's fine.
// We use the browser's own checks (input.validity) where we can.
function checkField(input) {
  const value = input.value.trim();

  // The map stores the chosen spot in a hidden "lat" field (see map.js)
  if (input.type === "hidden" && input.name === "lat") {
    return value ? "" : "Please mark the spot on the map: tap it, search for the place, or use your location.";
  }

  if (input.type === "file") {
    if (input.required && input.files.length === 0) return "Please add a photo. It's what the AI uses to find a match.";
    return input.files[0] ? checkPhoto(input.files[0]) : "";
  }

  if (input.required && value === "") {
    if (input.tagName === "SELECT") return "Please choose a category.";
    if (input.type === "date") return "Please pick a date.";
    if (input.type === "email") return "Please add your email so we can tell you about a match.";
    return "This field is required.";
  }

  if (input.type === "email" && input.validity.typeMismatch) return "That doesn't look like an email address.";
  if (input.type === "date" && value > todayString()) return "The date can't be in the future.";
  if (input.name === "dateTo") {
    const from = input.form.querySelector('[name="dateFrom"]').value;
    if (from && value < from) return "The latest day can't be before the earliest day.";
  }
  if (input.name === "name" && value.length > 0 && value.length < 2) return "Please write a little more.";

  return "";
}

// Checks the whole form. Returns true if everything is fine.
function checkForm(form) {
  let firstBad = null;
  // Fields we check: normal inputs, dropdowns, text boxes, the photo, and the
  // map's hidden "lat" field. (Not the tab radios, the radius slider, the
  // place search box, or the other hidden map fields.)
  const fields = form.querySelectorAll(
    'input:not([type=radio]):not([type=hidden]):not([type=range]):not([type=search]), select, textarea, input[type=hidden][name="lat"]');
  for (const input of fields) {
    const message = checkField(input);
    showError(input, message);
    if (message && !firstBad) firstBad = input;
  }
  if (firstBad) {
    // Jump to the first thing that needs fixing. A hidden field can't be
    // focused, so for the map we focus the map itself.
    const target = firstBad.type === "hidden" ? firstBad.closest(".field").querySelector(".map") : firstBad;
    target.focus();
    target.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  return !firstBad;
}

// ---------------------------------------------------------------------
// 3. COLLECTING THE ANSWERS AND SHOWING THE SUMMARY
// ---------------------------------------------------------------------

// FormData reads every field that has a name="" attribute.
// We turn it into a plain object, which is what we'll send to the
// database in Part 4.
function collectReport(form, type) {
  const data = Object.fromEntries(new FormData(form));
  const photo = data.photo && data.photo.size > 0 ? data.photo : null;

  return {
    type,                                   // "lost" or "found"
    name: data.name.trim(),
    category: data.category,
    description: (data.description || "").trim(),
    secret: (data.secret || "").trim(),     // only on the found form
    // Lost reports have a range ("lost between"), found reports one day.
    // Both are stored as a range so the matching in Part 8 can treat them the same way.
    dateFrom: data.dateFrom || data.date,
    dateTo: data.dateTo || data.date,
    contact: data.contact.trim(),
    photo,                                  // the actual image file (or null)
    location: {                             // from the map (map.js)
      lat: Number(data.lat),
      lng: Number(data.lng),
      radius: Number(data.radius) || 0,     // lost: "somewhere within X metres". found: 0 = exact spot
      place: data.place || ""               // readable address, if we found one
    },
    createdAt: new Date().toISOString()
  };
}

// saved: { id } if the report was stored in Supabase, or null if Supabase isn't set up yet
function showSummary(form, report, photoUrl, saved) {
  const card = document.createElement("div");
  card.className = "success " + report.type;
  card.setAttribute("tabindex", "-1");      // lets us move keyboard focus to it

  const title = report.type === "lost" ? "Your lost report is ready" : "Thanks for reporting what you found";
  const niceDate = d => new Date(d + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  const loc = report.location;
  const where = (loc.place || `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`) +
    (loc.radius ? ` (within ${loc.radius >= 1000 ? loc.radius / 1000 + " km" : loc.radius + " m"})` : "");
  const rows = [
    ["Item", report.name],
    ["Category", report.category],
    ["Date", report.dateFrom === report.dateTo ? niceDate(report.dateFrom) : `${niceDate(report.dateFrom)} to ${niceDate(report.dateTo)}`],
    ["Where", where],
    ["Email", report.contact]
  ];
  if (report.description) rows.push(["Description", report.description]);
  if (report.secret) rows.push(["Private detail", "Saved, hidden from others"]);

  // Build the card. textContent is used for anything the user typed,
  // so their text can never be treated as HTML (this keeps the page safe).
  card.innerHTML = `
    <h3></h3>
    <p class="saved-note"></p>
    <div class="summary"><dl></dl></div>
    <button type="button" class="btn ${report.type === "lost" ? "btn-lost" : "btn-found"}">Report another item</button>
    ${saved ? '<a class="see-reports" href="my-reports.html">See it in My reports →</a>' : ""}`;
  card.querySelector("h3").textContent = title;
  card.querySelector(".saved-note").textContent = saved
    ? `Saved. Your reference is ${saved.id.slice(0, 8).toUpperCase()}. Keep it in case you need to contact us about this report.`
    : "Supabase isn't connected yet (see config.js), so this report was not saved. It only exists in this browser tab.";

  const summary = card.querySelector(".summary");
  if (photoUrl) {
    const img = document.createElement("img");
    img.src = photoUrl;
    img.alt = "Photo of " + report.name;
    summary.prepend(img);
  }
  const dl = card.querySelector("dl");
  for (const [label, value] of rows) {
    const dt = document.createElement("dt"); dt.textContent = label;
    const dd = document.createElement("dd"); dd.textContent = value;
    dl.append(dt, dd);
  }

  // "Report another item": remove the card, empty the form, show it again
  card.querySelector("button").addEventListener("click", () => {
    card.remove();
    form.reset();
    // Put your account email back after clearing the form
    form.querySelector('input[name="contact"]').value = window.currentUserEmail || "";
    form.querySelectorAll(".dropzone").forEach(zone => zone.clearPhoto());
    if (form.resetMap) form.resetMap();
    form.querySelectorAll(".field").forEach(f => f.classList.remove("invalid"));
    form.querySelectorAll(".error-msg").forEach(p => (p.textContent = ""));
    setDateLimits(form);
    form.hidden = false;
    form.querySelector("input, select, textarea").focus();
  });

  form.hidden = true;
  form.after(card);
  card.focus();
}

// ---------------------------------------------------------------------
// 4. CONNECTING EVERYTHING
// ---------------------------------------------------------------------

function setDateLimits(form) {
  for (const date of form.querySelectorAll('input[type="date"]')) {
    date.max = todayString();               // the date picker greys out future days
    if (!date.value) date.value = todayString();
  }
  // "Lost between" range: the latest day can't be picked before the earliest day
  const from = form.querySelector('[name="dateFrom"]');
  const to = form.querySelector('[name="dateTo"]');
  if (from && to) {
    to.min = from.value;
    from.addEventListener("change", () => {
      to.min = from.value;
      if (to.value && to.value < from.value) to.value = from.value;
    });
  }
}

function setupForm(form, type) {
  form.noValidate = true;   // turn off the browser's popups; we show our own messages
  setDateLimits(form);
  form.querySelectorAll(".dropzone").forEach(setupDropzone);

  // Once a field has shown an error, re-check it as the user types,
  // so the message disappears as soon as it's fixed.
  form.addEventListener("input", e => {
    const field = e.target.closest(".field");
    if (field && field.classList.contains("invalid") && e.target.type !== "file") {
      showError(e.target, checkField(e.target));
    }
    // Changing the earliest day can fix (or break) the latest day
    if (e.target.name === "dateFrom") {
      const to = form.querySelector('[name="dateTo"]');
      if (to.closest(".field").classList.contains("invalid")) showError(to, checkField(to));
    }
  });

  const button = form.querySelector('button[type="submit"]');
  const buttonText = button.textContent;
  // A message box next to the submit button, for "couldn't save" errors
  const formError = document.createElement("p");
  formError.className = "form-error";
  formError.setAttribute("role", "alert");          // read out immediately by screen readers
  button.before(formError);

  // "async" lets us "await" the upload: the code pauses there until
  // Supabase answers, without freezing the page.
  form.addEventListener("submit", async e => {
    e.preventDefault();     // stop the page from reloading
    if (button.disabled) return;                    // already saving: ignore double clicks
    formError.textContent = "";
    if (!checkForm(form)) return;

    const report = collectReport(form, type);
    console.log("New report:", report);             // open DevTools > Console to see it

    let saved = null;
    if (window.saveReport) {
      button.disabled = true;
      button.textContent = "Saving…";
      try {
        saved = await window.saveReport(report);
      } catch (err) {
        formError.textContent = err.message;        // e.g. "The photo couldn't be uploaded…"
        return;                                     // keep the form so nothing is lost
      } finally {
        button.disabled = false;
        button.textContent = buttonText;
      }
    }

    const zone = form.querySelector(".dropzone");
    showSummary(form, report, zone.photoUrl(), saved);
    if (saved) document.dispatchEvent(new CustomEvent("report:saved"));   // auth.js refreshes "My reports"
  });
}

setupForm(document.getElementById("lost-form"), "lost");
setupForm(document.getElementById("found-form"), "found");

// The "I lost something" / "I found something" buttons at the top
// now also open the matching tab, not just scroll down.
document.querySelectorAll("[data-open-tab]").forEach(button => {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.openTab).checked = true;
  });
});

// Coming from the My reports page with index.html?tab=lost (or found):
// open that tab straight away.
const tabFromLink = new URLSearchParams(location.search).get("tab");
if (tabFromLink === "lost" || tabFromLink === "found") {
  document.getElementById("tab-" + tabFromLink).checked = true;
}
