/* =====================================================================
   Find and Back AI – Part 3: the map
   ---------------------------------------------------------------------
   What this file does:
     1. Puts a real map (Leaflet + OpenStreetMap) in each form.
     2. "Use my location": asks the browser where you are and drops a pin.
     3. Tap the map to drop a pin, drag it to adjust.
     4. Search box: suggestions appear as you type (like Google Maps),
        typos are forgiven, and places near the map's view come first.
     5. Lost form only: a radius slider for "it was somewhere around here".
     6. Saves the spot into hidden fields (lat, lng, radius, place) so
        form.js can include it in the report.

   Why the location matters for the AI: in Part 8, a lost item is only
   compared with found items near it. That stops a black phone in Delhi
   from "matching" an identical-looking black phone in Mumbai.

   Services used (both free):
     - Map tiles: tile.openstreetmap.org (OpenStreetMap volunteers)
     - Place search and address lookup: photon.komoot.io (Photon, run by
       komoot). It searches OpenStreetMap data, allows search-as-you-type
       and handles spelling mistakes. The public server is meant for
       moderate use, so we wait until the user pauses typing before
       asking, and cancel requests that are no longer needed.
   ===================================================================== */

const MAP_START = { center: [22.6, 79.0], zoom: 5 };   // all of India; change for another country
const PIN_ZOOM = 16;                                    // how close to zoom when a pin is dropped
const PHOTON = "https://photon.komoot.io";
const TYPING_PAUSE_MS = 300;                            // wait this long after the last key before searching

// ---------------------------------------------------------------------
// Warn if the page was opened as a file. OpenStreetMap refuses map
// tiles for file:// pages (the browser sends no "Referer" header there),
// and "Use my location" needs a proper web address too.
// ---------------------------------------------------------------------
if (location.protocol === "file:") {
  const warn = document.createElement("div");
  warn.className = "file-warning";
  warn.innerHTML = 'The map needs the site to run on a local server. In Terminal, run <code>python3 -m http.server 8000</code> inside the project folder, then open <code>http://localhost:8000</code>.';
  document.body.prepend(warn);
}

// ---------------------------------------------------------------------
// Talking to Photon
// ---------------------------------------------------------------------
// signal: lets us cancel a request if the user keeps typing (AbortController)
async function photon(path, params, signal) {
  const url = `${PHOTON}/${path}?` + new URLSearchParams(params);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("Place search failed (" + res.status + ")");
  return (await res.json()).features || [];
}

// Photon gives each result as separate pieces (name, street, city...).
// This turns them into a bold title line and a smaller address line,
// like Google Maps: "India Gate" / "Rajpath, New Delhi, Delhi, India"
function describePlace(props) {
  const street = [props.street, props.housenumber].filter(Boolean).join(" ");
  const parts = [street, props.locality, props.district, props.city, props.county, props.state, props.country];
  const title = props.name || street || props.city || props.state || "Unnamed place";
  // Drop empty parts, repeats, and the title itself
  const seen = new Set([title]);
  const rest = parts.filter(p => p && !seen.has(p) && seen.add(p));
  return { title, detail: rest.slice(0, 4).join(", ") };
}

// Short version for the status line and the report: "India Gate, New Delhi"
function shortPlace(props) {
  const { title, detail } = describePlace(props);
  const area = detail.split(", ").filter(Boolean)[0];
  return area ? `${title}, ${area}` : title;
}

function formatDistance(metres) {
  return metres >= 1000 ? (metres / 1000).toFixed(1).replace(/\.0$/, "") + " km" : Math.round(metres) + " m";
}

// ---------------------------------------------------------------------
// One map per form
// ---------------------------------------------------------------------
function setupMap(field) {
  const kind     = field.dataset.map;                  // "lost" or "found"
  const form     = field.closest("form");
  const color    = kind === "lost" ? "#ff5a6e" : "#2fd08f";
  const mapEl    = field.querySelector(".map");
  const status   = field.querySelector(".map-status");
  const search   = field.querySelector(".map-search");
  const locateBt = field.querySelector(".map-locate");
  const results  = field.querySelector(".map-results");
  const slider   = field.querySelector('input[type="range"]');   // only on the lost form
  const output   = field.querySelector("output");
  const latIn    = field.querySelector('input[name="lat"]');
  const lngIn    = field.querySelector('input[name="lng"]');
  const placeIn  = field.querySelector('input[name="place"]');

  // 1. Create the map
  const map = L.map(mapEl, { scrollWheelZoom: false })   // so scrolling the page doesn't zoom the map
    .setView(MAP_START.center, MAP_START.zoom);
  mapEl.addEventListener("focus", () => map.scrollWheelZoom.enable());
  mapEl.addEventListener("blur",  () => map.scrollWheelZoom.disable());
  map.on("click", () => map.scrollWheelZoom.enable());

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    // Credit is required by OpenStreetMap's rules
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  // A pin drawn with CSS in our own colours (red for lost, green for found)
  const pinIcon = L.divIcon({
    className: "",
    html: `<svg width="30" height="42" viewBox="0 0 30 42" aria-hidden="true">
             <path d="M15 1C7.3 1 1 7.2 1 14.9 1 25.3 15 41 15 41s14-15.7 14-26.1C29 7.2 22.7 1 15 1z" fill="${color}" stroke="#070b14" stroke-width="2"/>
             <circle cx="15" cy="15" r="5.5" fill="#070b14"/>
           </svg>`,
    iconSize: [30, 42],
    iconAnchor: [15, 41]          // the tip of the pin is the exact spot
  });

  let marker = null;   // the pin
  let circle = null;   // lost: the "somewhere in here" area. found: GPS accuracy.

  // 2. Drop or move the pin. Everything that places a pin comes through here.
  //    accuracy = how many metres off the GPS might be (only from "Use my location")
  //    bounds   = the area of a searched place (a whole city, say) to fit in view
  function placePin(latlng, { zoom = true, accuracy = null, placeName = null, bounds = null } = {}) {
    // The world repeats sideways on the map, so a tap can give a longitude
    // like 200. The database only accepts -180 to 180, so bring it back.
    latlng = L.latLng(latlng).wrap();
    if (!marker) {
      marker = L.marker(latlng, { icon: pinIcon, draggable: true, keyboard: true, title: "Chosen spot (drag to move)" }).addTo(map);
      marker.on("drag", () => circle && circle.setLatLng(marker.getLatLng()));
      marker.on("dragend", () => placePin(marker.getLatLng(), { zoom: false }));
    } else {
      marker.setLatLng(latlng);
    }

    // Lost: if the GPS is less precise than the chosen radius, widen the radius to match
    if (slider && accuracy && accuracy > slider.value) {
      slider.value = Math.min(slider.max, Math.ceil(accuracy / 100) * 100);
    }
    drawCircle(accuracy);

    if (zoom) {
      // Fit everything that matters in view: the searched place's area (if any),
      // and on the lost form the whole "somewhere around here" circle.
      let view = bounds ? L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast()).extend(latlng) : null;
      if (circle && kind === "lost") view = view ? view.extend(circleBounds()) : circleBounds();
      if (view) map.fitBounds(view, { maxZoom: PIN_ZOOM, padding: [20, 20] });
      else map.setView(latlng, Math.max(map.getZoom(), PIN_ZOOM));
    }

    // Save into the hidden fields (6 decimal places is about 10 cm, plenty)
    latIn.value = latlng.lat.toFixed(6);
    lngIn.value = latlng.lng.toFixed(6);
    placeIn.value = placeName || "";
    updateRadiusLabel();
    clearMapError();

    const coords = `${latIn.value}, ${lngIn.value}`;
    status.textContent = placeName ? `Pinned: ${placeName}` : `Pinned at ${coords}. Looking up the address…`;
    if (!placeName) lookUpAddress(latlng);
  }

  // The area the circle covers, worked out from the pin and the radius in
  // metres. (Leaflet's own circle.getBounds() can be badly off right after
  // the map jumps from a zoomed-out view, which cut the circle off.)
  function circleBounds() {
    return marker.getLatLng().toBounds(circle.getRadius() * 2);
  }

  function drawCircle(accuracy) {
    const radius = slider ? Number(slider.value) : accuracy;
    if (!radius) { if (circle) { circle.remove(); circle = null; } return; }
    const style = slider
      ? { color, weight: 2, fillColor: color, fillOpacity: 0.12 }              // lost: search area
      : { color, weight: 1, dashArray: "4 6", fillColor: color, fillOpacity: 0.06 }; // found: GPS accuracy
    if (!circle) circle = L.circle(marker.getLatLng(), { radius, ...style }).addTo(map);
    else circle.setLatLng(marker.getLatLng()).setRadius(radius);
  }

  // Turns the pin's position into a readable address ("reverse geocoding")
  let lookupId = 0;
  async function lookUpAddress(latlng) {
    const id = ++lookupId;                // if the pin moves again, ignore older answers
    try {
      const found = await photon("reverse", { lat: latlng.lat, lon: latlng.lng, lang: "en" });
      if (id !== lookupId) return;
      const name = found.length ? shortPlace(found[0].properties) : "";
      placeIn.value = name;
      status.textContent = name ? `Pinned: ${name}` : `Pinned at ${latIn.value}, ${lngIn.value}`;
    } catch {
      if (id === lookupId) status.textContent = `Pinned at ${latIn.value}, ${lngIn.value}`;
    }
  }

  // 3. Tap the map to drop the pin
  map.on("click", e => placePin(e.latlng, { zoom: false }));

  // 4. "Use my location"
  locateBt.addEventListener("click", () => {
    if (!("geolocation" in navigator)) { status.textContent = "This browser can't share your location. Tap the map instead."; return; }
    locateBt.disabled = true;
    status.textContent = "Finding you… (your browser may ask for permission)";
    navigator.geolocation.getCurrentPosition(
      pos => {
        locateBt.disabled = false;
        placePin(L.latLng(pos.coords.latitude, pos.coords.longitude), { accuracy: pos.coords.accuracy });
      },
      err => {
        locateBt.disabled = false;
        status.textContent = err.code === err.PERMISSION_DENIED
          ? "Location permission was blocked. You can allow it in the browser's address bar, or tap the map instead."
          : "Couldn't get your location. Try again, search for the place, or tap the map.";
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  });

  // 5. Place search, with suggestions as you type
  //    The search box and list follow the "combobox" pattern, so arrow
  //    keys, Enter and Escape work and screen readers announce the options.
  let suggestions = [];    // the places currently in the list
  let active = -1;         // which one is highlighted with the arrow keys
  let typingTimer = null;
  let inFlight = null;     // the request in progress, so we can cancel it

  function closeList() {
    results.hidden = true;
    search.setAttribute("aria-expanded", "false");
    search.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function showMessage(text) {
    suggestions = [];
    results.innerHTML = "";
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = text;
    results.appendChild(li);
    results.hidden = false;
    search.setAttribute("aria-expanded", "true");
  }

  function highlight(i) {
    const items = results.querySelectorAll('[role="option"]');
    items.forEach((li, n) => li.setAttribute("aria-selected", n === i ? "true" : "false"));
    active = i;
    if (items[i]) {
      search.setAttribute("aria-activedescendant", items[i].id);
      items[i].scrollIntoView({ block: "nearest" });
    }
  }

  function choose(i) {
    const place = suggestions[i];
    if (!place) return;
    const [lng, lat] = place.geometry.coordinates;          // GeoJSON order is longitude, latitude
    const ext = place.properties.extent;                    // the area of a city/region, if any
    const bounds = ext ? L.latLngBounds([ext[1], ext[0]], [ext[3], ext[2]]) : null;
    search.value = describePlace(place.properties).title;
    closeList();
    placePin(L.latLng(lat, lng), { placeName: shortPlace(place.properties), bounds });
  }

  async function runSearch() {
    const q = search.value.trim();
    if (q.length < 2) { closeList(); return; }

    if (inFlight) inFlight.abort();        // the user typed more, so the older search is useless
    inFlight = new AbortController();

    // Prefer places near what the map is showing. When zoomed out to the
    // whole country, the bias is weak; when zoomed into a city, it's strong.
    const centre = map.getCenter();
    const params = {
      q, limit: 6, lang: "en",
      lat: centre.lat.toFixed(4), lon: centre.lng.toFixed(4),
      zoom: Math.max(map.getZoom(), 6),
      location_bias_scale: 0.3
    };

    try {
      const found = await photon("api", params, inFlight.signal);
      suggestions = found;
      results.innerHTML = "";
      if (found.length === 0) {
        showMessage("No matches. Try another spelling, or zoom in and tap the spot on the map.");
        return;
      }
      found.forEach((place, i) => {
        const { title, detail } = describePlace(place.properties);
        const li = document.createElement("li");
        li.id = `${kind}-place-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        const b = document.createElement("b"); b.textContent = title;        // textContent: safe for any text
        const small = document.createElement("small"); small.textContent = detail;
        li.append(b, small);
        // pointerdown + preventDefault keeps focus in the search box while clicking
        li.addEventListener("pointerdown", e => e.preventDefault());
        li.addEventListener("click", () => choose(i));
        results.appendChild(li);
      });
      results.hidden = false;
      search.setAttribute("aria-expanded", "true");
      active = -1;
    } catch (err) {
      if (err.name === "AbortError") return;   // we cancelled it ourselves, nothing to show
      showMessage("Search isn't working right now. Zoom in and tap the spot on the map instead.");
    }
  }

  // Wait for a short pause in typing, then search
  search.addEventListener("input", () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(runSearch, TYPING_PAUSE_MS);
  });

  search.addEventListener("keydown", e => {
    const count = suggestions.length;
    if (e.key === "ArrowDown" && count) { e.preventDefault(); results.hidden = false; highlight((active + 1) % count); }
    else if (e.key === "ArrowUp" && count) { e.preventDefault(); highlight((active - 1 + count) % count); }
    else if (e.key === "Escape") { closeList(); }
    else if (e.key === "Enter") {
      e.preventDefault();                  // never submit the whole form from the search box
      if (!results.hidden && count) choose(active >= 0 ? active : 0);   // Enter picks the top result
      else { clearTimeout(typingTimer); runSearch(); }
    }
  });

  // Close the list when focus leaves the search box
  search.addEventListener("blur", () => setTimeout(closeList, 150));
  search.addEventListener("focus", () => { if (suggestions.length) { results.hidden = false; search.setAttribute("aria-expanded", "true"); } });

  // 6. Radius slider (lost form)
  function updateRadiusLabel() {
    if (!slider) return;
    output.textContent = formatDistance(slider.value);
  }
  if (slider) {
    slider.addEventListener("input", () => { updateRadiusLabel(); if (marker) drawCircle(); });
    slider.addEventListener("change", () => { if (circle) map.fitBounds(circleBounds(), { maxZoom: PIN_ZOOM, padding: [20, 20] }); });
  }

  function clearMapError() {
    field.classList.remove("invalid");
    const err = field.querySelector(".error-msg");
    if (err) err.textContent = "";
  }

  // Maps drawn inside a hidden tab get the wrong size, so refresh it
  // whenever its tab is opened.
  document.querySelectorAll(".tab-radio").forEach(radio =>
    radio.addEventListener("change", () => setTimeout(() => map.invalidateSize(), 0)));
  form.addEventListener("map:refresh", () => map.invalidateSize());

  // Used by form.js when "Report another item" is clicked
  form.resetMap = () => {
    if (marker) { marker.remove(); marker = null; }
    if (circle) { circle.remove(); circle = null; }
    latIn.value = lngIn.value = placeIn.value = "";
    if (slider) { slider.value = 500; updateRadiusLabel(); }
    closeList();
    suggestions = [];
    search.value = "";
    status.textContent = "No spot chosen yet.";
    map.setView(MAP_START.center, MAP_START.zoom);
    setTimeout(() => map.invalidateSize(), 0);
  };
}

if (window.L) {
  document.querySelectorAll("[data-map]").forEach(setupMap);
} else {
  // Leaflet didn't load (no internet?). Say so instead of failing silently.
  document.querySelectorAll("[data-map] .map-status").forEach(p =>
    (p.textContent = "The map couldn't load. Check your internet connection and refresh."));
}
