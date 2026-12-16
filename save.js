/* =====================================================================
   Find and Back AI – Part 4: saving reports to Supabase
   ---------------------------------------------------------------------
   What this file does:
     1. Connects to your Supabase project (details in config.js).
     2. Shrinks each photo before upload: max 1600 px on the long side,
        saved as JPEG. That makes uploads fast on mobile data, and
        re-drawing the photo also REMOVES its hidden data (EXIF), which
        can include the GPS location where the photo was taken.
     3. Uploads the photo to the private "report-photos" bucket.
     4. Saves the report as a row in the "reports" table. The database
        adds your account id to it automatically (Part 5).
   form.js calls saveReport(report) when a form is submitted.
   ===================================================================== */

const PHOTO_MAX_SIDE = 1600;    // pixels; plenty for the AI in Part 6
const PHOTO_QUALITY = 0.85;     // JPEG quality, 0 to 1

// ---------------------------------------------------------------------
// Connect (only if config.js has been filled in)
// ---------------------------------------------------------------------
const isConfigured =
  typeof SUPABASE_URL === "string" && SUPABASE_URL.startsWith("https://") &&
  typeof SUPABASE_PUBLISHABLE_KEY === "string" && !SUPABASE_PUBLISHABLE_KEY.startsWith("YOUR_");

// "supabase" is the library loaded from the CDN; "db" is our connection to the project.
// Since Part 5 it also remembers who is signed in (between visits too).
const db = isConfigured && window.supabase
  ? supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
  : null;

if (!db) console.info("Supabase isn't set up yet: fill in config.js. Reports will only be shown, not saved.");

// ---------------------------------------------------------------------
// Shrink a photo and turn it into a JPEG
// ---------------------------------------------------------------------
async function shrinkPhoto(file) {
  // createImageBitmap decodes the image and turns it the right way up
  // (phones store a "rotate me" flag instead of rotating the pixels)
  let image;
  try {
    image = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("This browser can't read that photo format. Please use a JPG or PNG.");
  }

  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";                         // PNGs with transparency get a white background
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (image.close) image.close();                    // free the memory

  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("Couldn't prepare the photo."))), "image/jpeg", PHOTO_QUALITY));
}

// ---------------------------------------------------------------------
// Save one report. Returns { id } on success, throws an Error on failure.
// ---------------------------------------------------------------------
async function saveReport(report) {
  // Since Part 5 you must be signed in (the database refuses otherwise)
  const { data: { session } } = await db.auth.getSession();
  if (!session) throw new Error("You've been signed out. Please sign in again and resubmit.");

  // A random id made here, so the photo can be named after the report
  const id = crypto.randomUUID();
  let photoPath = null;

  // 1. Upload the photo first (the found-report rules need it to exist)
  if (report.photo) {
    const jpeg = await shrinkPhoto(report.photo);
    photoPath = `reports/${id}.jpg`;
    const { error } = await db.storage
      .from("report-photos")
      .upload(photoPath, jpeg, { contentType: "image/jpeg", upsert: false });
    if (error) {
      console.error("Photo upload failed:", error);
      throw new Error("The photo couldn't be uploaded. Check your connection and try again.");
    }
  }

  // 2. Save the report. The names on the left are the table's column names.
  const { error } = await db.from("reports").insert({
    id,
    type: report.type,
    name: report.name,
    category: report.category,
    description: report.description,
    secret: report.secret,
    date_from: report.dateFrom,
    date_to: report.dateTo,
    contact_email: report.contact,
    lat: report.location.lat,
    lng: report.location.lng,
    radius_m: report.location.radius,
    place: (report.location.place || "").slice(0, 300),   // the database allows 300 characters
    photo_path: photoPath
  });
  // Note: no .select() after insert. The security rules don't let the
  // website read reports back, not even its own.

  if (error) {
    console.error("Saving the report failed:", error);
    // 42501 = the security rules said no. For a signed-in person that means
    // the daily report limit (set in the app_settings table) has been reached.
    if (error.code === "42501") throw new Error("You've reached today's report limit. Please try again tomorrow.");
    // 23514 = a database check failed (e.g. something too long, or a bad email)
    if (error.code === "23514") throw new Error("Some of the details weren't accepted. Check the email address and keep the text shorter, then try again.");
    throw new Error("Your report couldn't be saved. Please try again in a moment.");
  }
  // 3. Ask the AI service (Part 7) to process the report. We don't wait for
  //    it: if the AI is off, it catches up the next time it starts.
  notifyAI(id, session.access_token);

  return { id };
}

function notifyAI(reportId, token) {
  if (typeof AI_SERVICE_URL !== "string" || !AI_SERVICE_URL) return;
  // "localhost" means the visitor's OWN computer. If the AI runs on
  // localhost but this page doesn't, the visitor can't reach it (and some
  // browsers would ask them about "local network access"), so skip it:
  // the AI service checks for new reports by itself every 30 seconds.
  const isLocal = host => ["localhost", "127.0.0.1", "[::1]"].includes(host);
  try {
    if (isLocal(new URL(AI_SERVICE_URL).hostname) && !isLocal(location.hostname)) return;
  } catch { return; }
  fetch(`${AI_SERVICE_URL}/reports/${reportId}/embed`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }
  })
    .then(res => res.ok ? res.json() : Promise.reject(res.status))
    .then(result => {
      console.log("AI processed the report:", result);
      document.dispatchEvent(new CustomEvent("report:ai-done"));   // refreshes "My reports"
    })
    .catch(() => console.info("AI service not reachable right now; it will catch up when it starts."));
}

// form.js checks this: null means "not connected, just show the summary"
window.saveReport = db ? saveReport : null;
