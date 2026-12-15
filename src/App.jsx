import { useState, useEffect, useRef, lazy, Suspense } from "react";
import { registryAccess } from "./registryRules.js";
import { REGISTRY_CSS, GuestRegistry, AdminRegistry } from "./Registry.jsx";
import { DEFAULT_ROOM, roomOf, metres, layoutExtent, layoutBounds, snapUpHalfM, snapDownHalfM, UNITS_PER_M, ROOM_MIN, ROOM_MAX, clamp, tableDims, triangleVertices, getSeatPositionsLocal, tableAngle, featureDims, featureAngle, isLineObject, objectDepth, textColorOn, FLOOR_COLORS, CHAIR_COLORS, DEFAULT_CHAIR_COLOR } from "./seatingGeometry.js";
// The 3D venue view (and three.js) is split into its own file and only
// downloaded the first time someone switches to 3D.
const FloorPlan3D = lazy(() => import("./FloorPlan3D.jsx"));

/* =========================================================
   CONFIG — edit this block to personalise the invitation
   ========================================================= */
// Landing photo intro (EXPERIMENTAL). Plays full-screen over the seal page the
// first time a guest opens their invite, then fades away to reveal the seal.
// The admin picks the photos, their order and the optional text in Settings →
// Landing photos (saved as siteSettings.landingIntro); no photos = no intro.
//   photos[].caption  small line over that photo (e.g. "Adelaide, 2021")
//   title / subtitle  shown over the last photo (e.g. names and the date)
const INTRO_SPEEDS = [[3.4, "Slow"], [2.6, "Normal"], [2, "Quick"]];
const INTRO_MAX_PHOTOS = 12;
const introPhotoUrl = id => `/photos/intro/${id}`;
function landingIntroFrom(settings) {
  const li = settings?.landingIntro;
  if (!li || !Array.isArray(li.photos) || li.photos.length === 0) return null;
  return {
    photos: li.photos.map(p => ({ src: introPhotoUrl(p.id), caption: p.caption || "" })),
    title: li.title || "", subtitle: li.subtitle || "",
    secondsPerPhoto: Number(li.secondsPerPhoto) || 2.6,
  };
}
const INTRO_SEEN_KEY = code => `introSeen:${code}`;
function introSeen(code) { try { return localStorage.getItem(INTRO_SEEN_KEY(code)) === "1"; } catch { return false; } }
function markIntroSeen(code) { try { localStorage.setItem(INTRO_SEEN_KEY(code), "1"); } catch { /* private mode */ } }

const CONFIG = {
  coupleNames: "Daniel & Faith",
  // DEFAULTS only: the admin edits each event's name, date, start time, time
  // zone, venue and address in Settings → Event details (saved in the
  // database, no redeploy). Read events via eventsList()/eventById(), never
  // CONFIG.events directly. The ids are linked to every invitation/RSVP, so
  // adding or removing an event is still a code change (also update EVENTS in
  // functions/_lib/config.js). date = 'YYYY-MM-DD', time = 24h 'HH:MM', both
  // local to timeZone; display text and the countdown are derived from them.
  events: [
    // dressCode / dressNote: optional, shown under that event on the guest Details page and in RSVP confirmations.
    { id: "engagement", name: "Engagement Party", date: "2027-02-20", time: "14:30", timeZone: "Australia/Adelaide", venue: "SUNDAY", address: "", dressCode: "", dressNote: "" },
    // seated: true = this event has the reception seating plan (Find My Seat, and its
    // capacity in admin Settings is the total of the seating tables' capacities).
    { id: "wedding", seated: true, name: "Wedding Ceremony & Reception", date: "2027-08-06", time: "15:30", timeZone: "Australia/Adelaide", venue: "Longview Vineyard", address: "", dressCode: "", dressNote: "" }
  ],
  // The site's usual time zone. An event in a different zone shows its time
  // with a label, e.g. "3:30 PM (Perth time)". Keep in sync with TIME_ZONE in functions/_lib/config.js.
  timeZone: "Australia/Adelaide",
  // RSVP deadlines are set per event by the admin (Settings tab), not here — see design.md §11.
  dietaryOptions: ["Vegetarian", "Vegan", "Gluten-free", "Dairy-free", "Nut allergy", "Other"],
  // Admin password now lives server-side only (a Cloudflare Pages secret) — see functions/api/admin.js.
  // Where this app will live once hosted (used to build QR codes / invite links).
  // Leave blank to fall back to the current browser URL.
  siteBaseUrl: "https://daniel-and-faith.com",
  // DEFAULT guest information items for the Details page; the admin edits them in Settings → Guest information.
  details: [
    { title: "Dress Code", body: "Cocktail / semi-formal attire." },
    { title: "Gifts", body: "Your presence is the only present we need — details will follow closer to the date if you'd still like to contribute." }
  ]
};

/* =========================================================
   PURE HELPERS
   ========================================================= */
function genId() { return Math.random().toString(36).slice(2, 9); }
function defaultAttending(invitedEvents) {
  const o = {};
  (invitedEvents || []).forEach(id => (o[id] = true));
  return o;
}
// The effective events and guest-information items: the admin's saved
// settings over the CONFIG defaults. App() refreshes these from
// state.siteSettings at the top of every render (applySiteSettings), so every
// component below reads current values without threading them through props.
let currentEvents = CONFIG.events;
let currentGuestInfo = CONFIG.details;
function applySiteSettings(site) {
  currentEvents = CONFIG.events.map(e => ({ ...e, ...(site?.events?.[e.id] || {}), id: e.id, seated: e.seated }));
  currentGuestInfo = Array.isArray(site?.guestInfo) ? site.guestInfo : CONFIG.details;
}
function eventsList() { return currentEvents; }
function guestInfoList() { return currentGuestInfo; }
function eventById(id) { return currentEvents.find(e => e.id === id); }
// A shorter label for tight spots (dropdowns): "Wedding Ceremony & Reception" -> "Wedding Ceremony".
function eventShortName(ev) { return ev.name.split(/ & | and | — | - /)[0]; }
// Only households invited to the seated event (the reception) have a seat to find or be given.
function invitedToSeatedEvent(rec) { return rec.invitedEvents.some(id => eventById(id)?.seated); }

// Dates are plain 'YYYY-MM-DD' strings and times 24h 'HH:MM', always local to
// a named IANA time zone. The weekday and display text are derived, never
// typed, so they can't drift out of sync. Uses only the browser's built-in
// Intl time-zone data (no library).
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function parseYmd(ymd) { const [y, m, d] = ymd.split("-").map(Number); return { y, m, d }; }
function formatYmd(ymd) {
  const { y, m, d } = parseYmd(ymd);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}
function isValidTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
// Minutes the zone is ahead of UTC at a given instant (e.g. +630 for Adelaide in summer).
function tzOffsetMinutes(utcMs, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
  }).formatToParts(new Date(utcMs)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}
// The exact instant of a local date + time in a zone (handles daylight saving).
function zonedToUtcMs(ymd, hm, tz) {
  const { y, m, d } = parseYmd(ymd);
  const [h, mi] = (hm || "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let ms = guess - tzOffsetMinutes(guess, tz) * 60000;
  ms = guess - tzOffsetMinutes(ms, tz) * 60000; // second pass for dates that straddle a DST change
  return ms;
}
function todayYmdIn(tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
// Whole days from "today in tz" to ymd (0 = today, negative = past). A reply-by
// date therefore passes at the end of that day in the event's own time zone,
// wherever the guest is.
function daysUntilYmd(ymd, tz = CONFIG.timeZone) {
  const a = parseYmd(ymd), b = parseYmd(todayYmdIn(tz));
  return Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / 86400000);
}
// 'YYYY-MM-DD' -> "20 Jan" (or "Sat 20 Feb 2027" with long = true), for compact summaries.
function formatYmdShort(ymd, long = false) {
  const { y, m, d } = parseYmd(ymd);
  return long ? `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()].slice(0, 3)} ${d} ${MONTHS[m - 1].slice(0, 3)} ${y}` : `${d} ${MONTHS[m - 1].slice(0, 3)}`;
}
function formatTime12(hm) {
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
// "Australia/Adelaide" -> "Adelaide", "America/Los_Angeles" -> "Los Angeles"
function tzCity(tz) { return tz.split("/").pop().replace(/_/g, " "); }
// e.g. "UTC+10:30" and "ACDT" for a zone on a particular date (for the admin's time zone picker).
function tzOffsetLabel(ymd, hm, tz) {
  const ms = zonedToUtcMs(ymd, hm, tz);
  const off = tzOffsetMinutes(ms, tz), sign = off < 0 ? "-" : "+", a = Math.abs(off);
  const abbr = new Intl.DateTimeFormat("en-AU", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms)).find(p => p.type === "timeZoneName")?.value || "";
  const utc = `UTC${sign}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""}`;
  return abbr && !abbr.startsWith("GMT") && !abbr.startsWith("UTC") ? `${abbr}, ${utc}` : utc;
}
// Guest-facing text for an event, derived from its saved fields.
function eventDateText(ev) { return formatYmd(ev.date); }
function eventTimeText(ev) {
  const t = formatTime12(ev.time);
  return ev.timeZone && ev.timeZone !== CONFIG.timeZone ? `${t} (${tzCity(ev.timeZone)} time)` : t;
}
function eventStartMs(ev) { return zonedToUtcMs(ev.date, ev.time, ev.timeZone || CONFIG.timeZone); }
// The event's own local calendar date.
function eventYmd(ev) { return ev.date || null; }
function eventTz(id) { return eventById(id)?.timeZone || CONFIG.timeZone; }
// Maps search: the address when the admin has entered one (a venue name alone, e.g. "SUNDAY", may not find the place).
function mapQuery(ev) { return ev.address ? `${ev.venue}, ${ev.address}` : ev.venue; }
function deadlineFor(site, eventId) { return site?.deadlines?.[eventId] || null; }

// The "Kindly reply by…" sentence for a household, covering only the events
// they're invited to. Late replies are always accepted (nothing is locked),
// so a passed deadline softens the wording rather than closing anything.
function rsvpDeadlineSentence(eventIds, site) {
  const items = eventIds.map(id => ({ ev: eventById(id), ymd: deadlineFor(site, id) })).filter(x => x.ev && x.ymd);
  if (items.length === 0) return null;
  const upcoming = items.filter(x => daysUntilYmd(x.ymd, x.ev.timeZone) >= 0);
  const passed = items.filter(x => daysUntilYmd(x.ymd, x.ev.timeZone) < 0);
  if (upcoming.length === 0) return "The reply date has passed, but we'd still love to hear from you.";
  let out = new Set(upcoming.map(x => x.ymd)).size === 1 && passed.length === 0
    ? `Kindly reply by ${formatYmd(upcoming[0].ymd)}.`
    : `Kindly reply by ${upcoming.map(x => `${formatYmd(x.ymd)} for the ${x.ev.name}`).join(" and ")}.`;
  if (passed.length) out += ` The reply date for the ${passed.map(x => x.ev.name).join(" and ")} has passed, but late replies are welcome.`;
  return out;
}
function inviteUrl(code) {
  const base = CONFIG.siteBaseUrl || (window.location.origin + window.location.pathname);
  return `${base}?invite=${code}`;
}
function qrSrc(code) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=${encodeURIComponent(inviteUrl(code))}`;
}
// CSV injection guard: several exported fields (guest name, dietary note,
// household message) are guest-controlled via the public RSVP form. Excel/
// Sheets treats a cell starting with =, +, -, @, tab, or CR as a live
// formula regardless of CSV quoting, so a guest name like
// =HYPERLINK("http://evil.com") would execute the moment the admin opens
// the export. Prefixing with a leading apostrophe forces the cell to be
// read as literal text instead.
function csvSafe(v) {
  const s = String(v ?? "");
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

// Calls fn every intervalMs, but only while the page is actually on screen.
// A locked phone, background tab or other app makes no requests (each one
// counts towards Cloudflare's free-plan limit of 100,000 Function requests a
// day). Coming back on screen refreshes straight away if one is due.
// immediate: also call it on start (false when the caller has just loaded).
function useVisiblePolling(fn, intervalMs, { enabled = true, immediate = true } = {}) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let last = immediate ? 0 : Date.now(), id = null;
    const run = () => { last = Date.now(); fnRef.current(); };
    const start = () => {
      if (id) return;
      if (Date.now() - last >= intervalMs) run();
      id = setInterval(run, intervalMs);
    };
    const stop = () => { clearInterval(id); id = null; };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { stop(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [enabled, immediate, intervalMs]);
}

/* =========================================================
   BACKEND — Cloudflare Pages Functions under /api
   ========================================================= */
async function apiGetInvite(code) {
  const res = await fetch(`/api/invite?code=${encodeURIComponent(code)}`);
  if (!res.ok) return null;
  return await res.json();
}
async function apiSubmitRsvp(payload) {
  const res = await fetch("/api/rsvp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error("submit failed");
  return await res.json();
}
async function apiGetSeating(code) {
  const res = await fetch(`/api/seating?code=${encodeURIComponent(code)}`);
  if (!res.ok) return null;
  return await res.json();
}
async function apiAdmin(password, action, payload) {
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password, action, payload })
  });
  if (res.status === 401) { const e = new Error("Unauthorized"); e.code = 401; throw e; }
  if (!res.ok) { const e = new Error("admin request failed"); e.status = res.status; e.detail = await res.text().catch(() => ""); throw e; }
  return await res.json();
}

// Landing photos: shrink in the browser before upload (long edge 1600 px,
// JPEG). Re-encoding also drops EXIF, so no GPS location leaves the phone.
const INTRO_MAX_EDGE = 1600;
async function compressIntroPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("unreadable"));
      i.src = url;
    });
    const scale = Math.min(1, INTRO_MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.82, 0.7, 0.55]) {
      const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", q));
      if (blob && (blob.size <= 600_000 || q === 0.55)) return blob;
    }
    throw new Error("encode failed");
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* =========================================================
   COUNTDOWN
   Finds the next upcoming event (optionally scoped to a
   household's invitedEvents) and ticks down to it.
   ========================================================= */
function getNextEvent(eventIds) {
  const now = Date.now();
  const ids = eventIds && eventIds.length ? eventIds : eventsList().map(e => e.id);
  const upcoming = ids
    .map(id => eventById(id))
    .filter(e => e && e.date && e.time)
    .map(e => ({ ...e, ts: eventStartMs(e) }))
    .filter(e => !isNaN(e.ts) && e.ts > now)
    .sort((a, b) => a.ts - b.ts);
  return upcoming[0] || null;
}

function CountdownWidget({ eventIds }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const next = getNextEvent(eventIds);
  if (!next) {
    return (
      <div className="countdown">
        <div className="countdown-label"><strong>{CONFIG.coupleNames}</strong> — thank you for celebrating with us!</div>
      </div>
    );
  }
  const diff = Math.max(0, next.ts - now);
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const mins = Math.floor((diff % 3600000) / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  const Unit = ({ val, label }) => (
    <div className="countdown-unit">
      <span className="countdown-num">{String(val).padStart(2, "0")}</span>
      <span className="countdown-unit-label">{label}</span>
    </div>
  );
  return (
    <div className="countdown">
      <div className="countdown-label">Counting down to the <strong>{next.name}</strong></div>
      <div className="countdown-grid">
        <Unit val={days} label="Days" />
        <Unit val={hours} label="Hrs" />
        <Unit val={mins} label="Min" />
        <Unit val={secs} label="Sec" />
      </div>
    </div>
  );
}

/* =========================================================
   STYLES (ported invitation-stationery design system)
   ========================================================= */
const CSS = `
:root{
  --ink:#202B22; --ink-soft:#4A5148; --paper:#FBF7EF; --paper-2:#F3EDDF;
  --gold:#A9814C; --gold-soft:#D8C8A5; --sage:#6E7F63; --sage-dark:#57654E;
  --rose:#C98F86; --error:#B6503F; --shadow:0 18px 40px -20px rgba(32,43,34,0.35);
  --display:'Cormorant Garamond',serif; --body:'Work Sans',-apple-system,BlinkMacSystemFont,sans-serif;
}
.rsvp-root *{box-sizing:border-box;}
/* overflow-x:clip stops any stray wide element from making the whole page scroll sideways
   (unlike overflow:hidden it doesn't create a scroll container, so position:sticky still works). */
/* Safe areas: on the iPhone Home Screen app (viewport-fit=cover + black-translucent status
   bar, see index.html) the page runs under the clock/Dynamic Island and the home bar. The
   root pads itself clear of them, and a fixed dark green strip sits behind the status bar so
   its white text always has a dark background. Each screen pads its own content clear of the
   side insets (iPhone in landscape), so its background still reaches the edges. Every inset
   is 0 in a normal browser tab, so nothing changes there. --full-h is a full screen's height
   below the top inset. */
.rsvp-root{--sat:env(safe-area-inset-top,0px);--sab:env(safe-area-inset-bottom,0px);--sal:env(safe-area-inset-left,0px);--sar:env(safe-area-inset-right,0px);--full-h:calc(100dvh - var(--sat));
  box-sizing:border-box;padding-top:var(--sat);font-family:var(--body);color:var(--ink);background:var(--paper);min-height:100vh;min-height:100dvh;overflow-x:clip;}
.rsvp-root::before{content:"";position:fixed;top:0;left:0;right:0;height:var(--sat);background:var(--ink);z-index:100;pointer-events:none;}
.rsvp-root button{font-family:inherit;cursor:pointer;}
.rsvp-root input,.rsvp-root textarea{font-family:inherit;}
.eyebrow{font-size:11px;letter-spacing:.22em;text-transform:uppercase;font-weight:600;}
.hero{min-height:100vh;min-height:100dvh;background:radial-gradient(ellipse at 50% -10%,rgba(169,129,76,.18),transparent 60%),var(--ink);color:var(--paper);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:calc(32px + var(--sat)) calc(20px + var(--sar)) 32px calc(20px + var(--sal));margin-top:calc(-1 * var(--sat));position:relative;overflow:hidden;}
/* The full-screen dark hero runs up behind the clock and Dynamic Island itself (no strip, so
   its gold glow has no seam); its inner frame starts below them. */
.rsvp-root:has(> .hero)::before{display:none;}
.hero::before{content:"";position:absolute;inset:calc(18px + var(--sat)) 18px 18px;border:1px solid rgba(216,200,165,.35);pointer-events:none;}
.hero .eyebrow{color:var(--gold-soft);margin-bottom:18px;}
.hero h1{font-family:var(--display);font-weight:500;font-size:clamp(36px,8vw,68px);line-height:1.05;margin:0 0 10px;}
.hero .sub{font-family:var(--display);font-style:italic;font-size:clamp(15px,3vw,19px);color:var(--gold-soft);margin:0 0 30px;}
.note-quote{max-width:420px;font-family:var(--display);font-style:italic;font-size:18px;line-height:1.5;color:var(--paper);opacity:.92;margin:0 0 34px;position:relative;padding:0 10px;}
.seal{width:108px;height:108px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#C79A5E,var(--gold) 55%,#8A6636 100%);border:none;display:flex;align-items:center;justify-content:center;font-family:var(--display);font-size:32px;color:var(--ink);box-shadow:0 10px 30px -8px rgba(0,0,0,.55),inset 0 2px 4px rgba(255,255,255,.35);transition:transform .3s cubic-bezier(.34,1.56,.64,1);}
.seal:hover{transform:scale(1.06) rotate(-3deg);}
.seal-caption{margin-top:16px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--gold-soft);font-weight:500;}
.stage{min-height:100vh;min-height:var(--full-h);background:linear-gradient(180deg,var(--ink) 0,var(--ink) 120px,var(--paper) 120px);display:flex;justify-content:center;padding:36px calc(16px + var(--sar)) 80px calc(16px + var(--sal));}
.card{width:100%;max-width:620px;background:var(--paper);border:1px solid var(--gold-soft);box-shadow:var(--shadow);position:relative;}
.card::before{content:"";position:absolute;inset:8px;border:1px solid rgba(169,129,76,.35);pointer-events:none;}
.card-inner{padding:38px 26px 32px;}
@media(min-width:560px){.card-inner{padding:52px 56px 44px;}}
.card-eyebrow{color:var(--gold);text-align:center;margin-bottom:6px;}
.card h2{font-family:var(--display);font-weight:500;font-size:clamp(24px,4.5vw,32px);text-align:center;margin:0 0 6px;}
.card .lede{text-align:center;color:var(--ink-soft);font-size:14.5px;margin:0 0 24px;line-height:1.55;}
.countdown{border:1px solid var(--gold-soft);background:var(--paper-2);padding:18px 16px 16px;margin-bottom:24px;text-align:center;}
.countdown-label{font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;font-weight:600;color:var(--ink-soft);margin-bottom:14px;}
.countdown-label strong{color:var(--gold);font-weight:600;}
/* Four equal columns that shrink to fit, so days/hrs/min/sec stay on one row even on a 320px-wide phone. */
.countdown-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;max-width:300px;margin:0 auto;}
.countdown-unit{min-width:0;padding:6px 2px;}
.countdown-num{display:block;font-family:var(--display);font-size:28px;font-weight:600;color:var(--ink);line-height:1;}
.countdown-unit-label{display:block;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-soft);margin-top:5px;}
.personal-note-box{background:var(--paper-2);border-left:3px solid var(--gold);padding:14px 16px;font-family:var(--display);font-style:italic;font-size:16px;line-height:1.5;margin-bottom:26px;}
.choice-grid{display:grid;gap:14px;}
.choice-card{border:1px solid var(--gold-soft);background:#fff;padding:20px 18px;text-align:left;display:flex;align-items:center;gap:14px;width:100%;}
.choice-card .ic{width:42px;height:42px;border-radius:50%;background:var(--paper-2);flex-shrink:0;display:flex;align-items:center;justify-content:center;font-family:var(--display);font-size:20px;color:var(--gold);}
.choice-card h3{margin:0 0 3px;font-family:var(--display);font-size:19px;font-weight:600;}
.choice-card p{margin:0;font-size:13px;color:var(--ink-soft);}
/* Seating plan levels (ground floor / lofts) */
.level-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin:0 0 10px;}
.level-bar .segmented{margin:0;flex-wrap:wrap;}
.level-bar .segmented button{flex:0 1 auto;padding:0 14px;}
.loft-panel{background:#fff;border:1px solid var(--gold-soft);border-left:3px solid var(--gold);padding:12px 14px;margin:0 0 10px;}
.loft-panel-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 16px;}
.loft-size{display:flex;flex-direction:column;gap:2px;padding-bottom:8px;}
.loft-size strong{font-size:15px;}
.loft-delete{flex:none !important;color:var(--error) !important;border-color:var(--error) !important;padding:10px 14px !important;}
.level-tag{display:inline-block;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;font-weight:600;color:#fff;background:var(--gold);padding:1px 6px;border-radius:3px;margin-left:6px;vertical-align:2px;}
/* Seating plan keyboard/mouse tips: only on devices with a mouse */
.seating-shortcuts{display:none;font-size:12.5px;line-height:1.6;color:var(--ink-soft);margin:-8px 0 16px;}
@media (hover:hover) and (pointer:fine){.seating-shortcuts{display:block;}}
.seating-shortcuts kbd{font-family:inherit;font-size:11.5px;background:#fff;border:1px solid var(--gold-soft);border-bottom-width:2px;border-radius:4px;padding:0 5px;color:var(--ink);}
.ev-dress{display:flex;flex-direction:column;gap:1px;margin-top:14px;padding-left:10px;border-left:2px solid var(--gold-soft);}
.ev-dress-label{font-size:10.5px;letter-spacing:.16em;text-transform:uppercase;font-weight:600;color:var(--gold);}
.ev-dress-code{font-family:var(--display);font-size:17px;font-weight:600;color:var(--ink);line-height:1.25;}
.ev-dress-note{font-size:12.5px;color:var(--ink-soft);line-height:1.45;white-space:pre-line;}
.settings-note{font-size:13px;line-height:1.5;color:#7A5B21;background:#F7EFDD;border-radius:10px;padding:10px 12px;margin:0 0 14px;}
textarea.settings-input.settings-input-short{min-height:64px;}
.steps{display:flex;justify-content:center;gap:10px;margin-bottom:28px;}
.step-dot{width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-family:var(--display);font-size:13px;font-weight:600;border:1px solid var(--gold-soft);color:var(--ink-soft);background:transparent;}
.step-dot.active{background:var(--sage);border-color:var(--sage);color:var(--paper);}
.step-dot.done{background:var(--gold);border-color:var(--gold);color:var(--ink);}
.step-line{width:24px;height:1px;background:var(--gold-soft);align-self:center;margin-top:14px;}
.field{margin-bottom:18px;}
.field label{display:block;font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--ink-soft);margin-bottom:7px;}
.field input[type=text],.field input[type=email],.field input[type=tel],.field input[type=number],.field textarea{width:100%;padding:12px 13px;border:1px solid var(--gold-soft);background:#fff;font-size:15.5px;color:var(--ink);border-radius:2px;}
.field input:focus,.field textarea:focus{outline:none;border-color:var(--sage);box-shadow:0 0 0 3px rgba(110,127,99,.15);}
.field textarea{resize:vertical;min-height:74px;}
.field .err{color:var(--error);font-size:12.5px;margin-top:6px;}
.field.has-err input,.field.has-err textarea{border-color:var(--error);}
.helptext{font-size:12.5px;color:var(--ink-soft);margin-top:4px;}
.attend-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid var(--gold-soft);background:#fff;margin-bottom:10px;}
.attend-row .ev-name{font-size:14.5px;font-weight:500;}
.attend-row .ev-meta{font-size:12px;color:var(--ink-soft);margin-top:2px;}
.toggle-pair{display:flex;border:1px solid var(--gold-soft);border-radius:20px;overflow:hidden;flex-shrink:0;}
.toggle-btn{padding:7px 15px;font-size:12.5px;font-weight:600;background:#fff;border:none;color:var(--ink-soft);}
.toggle-btn.yes.on{background:var(--sage);color:#fff;}
.toggle-btn.no.on{background:#EADEDA;color:var(--error);}
.tag-row{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;}
.tag{padding:6px 13px;border:1px solid var(--gold-soft);border-radius:16px;font-size:12.5px;background:#fff;color:var(--ink-soft);font-weight:500;border-style:solid;}
.tag.on{background:var(--rose);border-color:var(--rose);color:#fff;}
.member{border:1px solid var(--gold-soft);background:var(--paper-2);padding:18px 16px;margin-bottom:16px;}
.member-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;}
.member-head .mname{font-family:var(--display);font-size:19px;font-weight:600;}
.remove-link{background:none;border:none;color:var(--error);font-size:12px;text-decoration:underline;padding:4px;}
.add-member-btn{width:100%;padding:13px;border:1px dashed var(--gold);background:transparent;color:var(--sage-dark);font-weight:600;font-size:13.5px;}
.btn-row{display:flex;gap:12px;margin-top:28px;}
/* Edit panels have up to four buttons: let them wrap on a phone rather than run off the edge. */
.table-editor-panel .btn-row{flex-wrap:wrap;}
.table-editor-panel .btn-row .btn{flex:1 1 auto;min-width:96px;}
.btn{flex:1;padding:14px 18px;border:none;font-size:14px;font-weight:600;letter-spacing:.03em;}
.btn:active{transform:scale(.98);}
.btn-primary{background:var(--sage);color:#fff;}
.btn-primary:hover{background:var(--sage-dark);}
.btn-ghost{background:transparent;color:var(--ink-soft);border:1px solid var(--gold-soft);}
.btn:disabled{opacity:.5;cursor:not-allowed;}
.btn-link{background:none;border:none;color:var(--sage-dark);font-size:13px;text-decoration:underline;padding:6px;}
.confirm-wrap{text-align:center;padding-top:4px;}
.stamp{width:116px;height:116px;border-radius:50%;margin:0 auto 20px;border:3px solid var(--sage);color:var(--sage);display:flex;align-items:center;justify-content:center;flex-direction:column;transform:rotate(-8deg);}
.stamp .s1{font-family:var(--display);font-weight:600;font-size:16px;}
.stamp .s2{font-size:9px;letter-spacing:.18em;text-transform:uppercase;margin-top:3px;}
.summary{background:var(--paper-2);border:1px solid var(--gold-soft);padding:16px 18px;text-align:left;margin:18px 0;}
.summary .srow{padding:8px 0;font-size:13.5px;border-bottom:1px solid rgba(169,129,76,.25);}
.summary .srow:last-child{border-bottom:none;}
/* Details page: more room between events */
.ev-summary .srow{padding:18px 0;}
.ev-summary .srow:first-child{padding-top:6px;}
.ev-summary .srow:last-child{padding-bottom:6px;}
.ev-summary .srow.no-note{padding-bottom:8px;}
.ev-summary .srow.no-note .ev-dress{gap:0;}
.summary .slabel{color:var(--ink-soft);}
.login-stage{min-height:100vh;min-height:var(--full-h);display:flex;align-items:center;justify-content:center;padding:40px calc(16px + var(--sar)) 40px calc(16px + var(--sal));position:relative;overflow:hidden;background:radial-gradient(ellipse at 50% 0%,rgba(110,127,99,.18),transparent 60%),radial-gradient(ellipse at 50% 100%,rgba(169,129,76,.14),transparent 55%),var(--paper);}
.login-stage::before,.login-stage::after{content:"";position:absolute;left:50%;top:58%;border-radius:50%;border:1px solid rgba(169,129,76,.22);transform:translate(-50%,-50%);pointer-events:none;}
.login-stage::before{width:min(1100px,170vw);height:min(1100px,170vw);}
.login-stage::after{width:min(1400px,220vw);height:min(1400px,220vw);border-color:rgba(169,129,76,.12);}
.login-box{position:relative;z-index:1;width:100%;max-width:400px;background:linear-gradient(180deg,#EEF1E8 0,#fff 42%);border:1px solid rgba(216,200,165,.7);border-radius:24px;padding:40px 32px 30px;box-shadow:0 30px 60px -30px rgba(32,43,34,.35),0 0 0 6px rgba(255,255,255,.5);text-align:center;}
.login-icon{width:56px;height:56px;margin:0 auto 20px;border-radius:16px;background:#fff;display:flex;align-items:center;justify-content:center;color:var(--ink);box-shadow:0 10px 24px -12px rgba(32,43,34,.4),inset 0 0 0 1px rgba(216,200,165,.5);}
.login-box h2{font-family:var(--display);font-weight:600;font-size:30px;margin:4px 0 6px;color:var(--ink);}
.login-sub{color:var(--ink-soft);font-size:14.5px;line-height:1.5;margin:0 0 26px;}
.login-input{display:flex;align-items:center;gap:10px;background:var(--paper-2);border:1px solid transparent;border-radius:14px;padding:0 6px 0 14px;transition:border-color .15s,box-shadow .15s;}
.login-input:focus-within{border-color:var(--sage);box-shadow:0 0 0 3px rgba(110,127,99,.15);background:#fff;}
.login-input.has-err{border-color:var(--error);}
.login-input > svg{flex:none;color:var(--ink-soft);}
.login-input input{flex:1;min-width:0;border:none;background:transparent;padding:14px 0;font-size:15.5px;color:var(--ink);outline:none;}
.login-eye{flex:none;width:40px;height:40px;display:flex;align-items:center;justify-content:center;border:none;background:none;color:var(--ink-soft);border-radius:10px;cursor:pointer;}
.login-eye:hover{color:var(--ink);background:rgba(32,43,34,.06);}
.login-eye:focus-visible{outline:2px solid var(--sage);outline-offset:1px;}
.login-err{color:var(--error);font-size:13px;text-align:left;margin:8px 4px 0;}
.login-submit{width:100%;margin-top:22px;padding:15px 18px;border:none;border-radius:14px;background:var(--ink);color:#fff;font-size:15px;font-weight:600;letter-spacing:.02em;box-shadow:0 10px 20px -10px rgba(32,43,34,.6),inset 0 1px 0 rgba(255,255,255,.12);cursor:pointer;}
.login-submit:hover{background:#2C3A2F;}
.login-submit:active{transform:scale(.99);}
.login-submit:disabled{opacity:.6;cursor:not-allowed;}
.login-back{margin-top:16px;background:none;border:none;color:var(--ink-soft);font-size:13.5px;cursor:pointer;padding:6px;}
.login-back:hover{color:var(--ink);text-decoration:underline;}
.footer-link{position:fixed;bottom:calc(10px + var(--sab));right:calc(12px + var(--sar));font-size:11px;color:rgba(75,81,72,.4);background:none;border:none;text-decoration:underline;z-index:5;}
.preview-banner{position:sticky;top:var(--sat);background:var(--gold);color:var(--ink);padding:10px 16px;text-align:center;font-size:13px;font-weight:600;z-index:20;}
.preview-banner button{margin-left:10px;background:var(--ink);color:#fff;border:none;padding:5px 12px;border-radius:14px;font-size:12px;}

/* admin */
.admin-shell{min-height:100vh;min-height:var(--full-h);background:var(--paper-2);padding:0 0 60px;}
.admin-topbar{background:var(--ink);color:var(--paper);padding:18px calc(22px + var(--sar)) 18px calc(22px + var(--sal));display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;position:sticky;top:var(--sat);z-index:10;}
.admin-topbar h2{font-family:var(--display);font-weight:500;font-size:20px;margin:0;}
.admin-topbar .btn-link{color:var(--gold-soft);}
.admin-wrap{max-width:1020px;margin:0 auto;padding:26px calc(18px + var(--sar)) 26px calc(18px + var(--sal));}
.tabs{display:flex;gap:8px;margin-bottom:22px;}
.tab-btn{padding:9px 18px;border:1px solid var(--gold-soft);background:#fff;color:var(--ink-soft);font-size:13px;font-weight:600;border-radius:18px;}
.tab-btn.active{background:var(--ink);color:var(--paper);border-color:var(--ink);}
.stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:24px;}
.stat-card{background:#fff;border:1px solid var(--gold-soft);padding:16px;text-align:center;}
.stat-card .num{font-family:var(--display);font-size:28px;font-weight:600;color:var(--sage-dark);}
.stat-card .lbl{font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--ink-soft);margin-top:2px;}
.admin-controls{display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;}
.admin-controls input{flex:1;min-width:180px;padding:10px 12px;border:1px solid var(--gold-soft);font-size:14px;}
.row-card{background:#fff;border:1px solid var(--gold-soft);margin-bottom:10px;}
.row-head{padding:14px 16px;display:flex;justify-content:space-between;align-items:center;cursor:pointer;gap:10px;flex-wrap:wrap;}
.row-head .rname{font-weight:600;font-size:15px;}
.row-head .rmeta{font-size:12px;color:var(--ink-soft);margin-top:2px;}
.pill{padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600;white-space:nowrap;}
.pill.yes{background:#E4EBDF;color:var(--sage-dark);}
.pill.no{background:#F3E1DD;color:var(--error);}
.pill.pending{background:#EFE7D6;color:var(--gold);}
.row-body{padding:0 16px 16px;border-top:1px solid var(--paper-2);}
.row-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;}
.row-actions button{padding:6px 12px;font-size:12px;border:1px solid var(--gold-soft);background:var(--paper-2);border-radius:14px;color:var(--ink-soft);font-weight:600;}
.member-detail{padding:10px 0;border-bottom:1px dashed var(--gold-soft);font-size:13.5px;}
.member-detail:last-child{border-bottom:none;}
.empty-state{text-align:center;padding:60px 20px;color:var(--ink-soft);}
.empty-state .em-ic{font-family:var(--display);font-size:44px;color:var(--gold-soft);margin-bottom:10px;}
.checkbox-row{display:flex;align-items:center;gap:8px;padding:9px 0;font-size:14px;}
.qr-modal-backdrop{position:fixed;inset:0;background:rgba(32,43,34,.6);display:flex;align-items:center;justify-content:center;z-index:50;padding:20px;}
.qr-modal{background:#fff;border-radius:4px;padding:28px;max-width:340px;width:100%;text-align:center;box-shadow:var(--shadow);}
.qr-modal img{width:100%;max-width:220px;border:1px solid var(--gold-soft);padding:8px;background:#fff;}
.link-box{background:var(--paper-2);border:1px solid var(--gold-soft);padding:9px 11px;font-size:12px;word-break:break-all;margin:14px 0;text-align:left;}
.spinner{width:16px;height:16px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;display:inline-block;animation:spin .7s linear infinite;vertical-align:-3px;margin-right:6px;}
@keyframes spin{to{transform:rotate(360deg);}}
.toast{position:fixed;bottom:calc(20px + var(--sab));left:50%;transform:translateX(-50%);background:var(--ink);color:var(--paper);padding:12px 20px;border-radius:4px;font-size:13.5px;box-shadow:var(--shadow);z-index:60;}
.intro-admin-item{display:flex;gap:14px;align-items:flex-start;}
.intro-thumb{width:72px;height:96px;object-fit:cover;border-radius:8px;flex:none;background:var(--paper-2);}
.intro-admin-fields{flex:1;min-width:0;}
.spinner.dark{border-color:rgba(0,0,0,.2);border-top-color:var(--ink);}
/* landing photo intro */
.intro{position:fixed;inset:0;z-index:80;background:var(--ink);overflow:hidden;cursor:pointer;transition:opacity 1.3s ease;-webkit-tap-highlight-color:transparent;}
.intro.leaving{opacity:0;pointer-events:none;}
.intro.leaving.fast{transition-duration:.45s;}
.intro-photo{position:absolute;inset:0;opacity:0;transition:opacity 1.4s ease;}
.intro-photo img{width:100%;height:100%;object-fit:cover;display:block;transform-origin:50% 40%;}
.intro-photo.on{opacity:1;}
.intro-photo.on img{animation:intro-zoom var(--intro-zoom,4.5s) ease-out forwards;}
@keyframes intro-zoom{from{transform:scale(1);}to{transform:scale(1.1);}}
.intro-shade{position:absolute;inset:0;background:linear-gradient(to bottom,rgba(20,26,21,.25),transparent 35%,transparent 55%,rgba(20,26,21,.65));pointer-events:none;}
.intro-text{position:absolute;left:0;right:0;bottom:calc(64px + var(--sab));padding:0 28px;text-align:center;color:var(--paper);pointer-events:none;}
.intro-caption{font-family:var(--display);font-style:italic;font-size:clamp(17px,4vw,22px);opacity:0;transform:translateY(8px);transition:opacity 1s ease .5s,transform 1s ease .5s;text-shadow:0 1px 12px rgba(0,0,0,.45);}
.intro-title{font-family:var(--display);font-weight:500;font-size:clamp(34px,9vw,60px);line-height:1.05;opacity:0;transform:translateY(10px);transition:opacity 1.2s ease .6s,transform 1.2s ease .6s;text-shadow:0 2px 18px rgba(0,0,0,.5);}
.intro-sub{margin-top:10px;font-size:13px;letter-spacing:.22em;text-transform:uppercase;color:var(--gold-soft);opacity:0;transition:opacity 1.2s ease 1.1s;}
.intro-text.show .intro-caption,.intro-text.show .intro-title{opacity:1;transform:none;}
.intro-text.show .intro-sub{opacity:1;}
.intro-skip{position:absolute;right:calc(18px + var(--sar));bottom:calc(18px + var(--sab));font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:rgba(255,255,255,.6);pointer-events:none;}
@media(prefers-reduced-motion:reduce){.intro-photo.on img{animation:none;}.intro-caption,.intro-title{transform:none;}}
@media(prefers-reduced-motion:reduce){.seal{transition:none;}}

/* seat map */
.seating-layout{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap;}
.seating-sidebar{width:220px;flex-shrink:0;background:#fff;border:1px solid var(--gold-soft);padding:14px;max-height:640px;overflow-y:auto;}
.seating-main{flex:1;min-width:280px;}
.seating-sidebar h4{margin:0 0 4px;font-family:var(--display);font-size:16px;font-weight:600;}
.seating-sidebar .helptext{margin:0 0 12px;}
.household-group{margin-bottom:14px;}
.household-group .hname{font-size:11px;text-transform:uppercase;letter-spacing:.08em;font-weight:600;color:var(--ink-soft);margin-bottom:6px;}
.guest-chip{display:block;width:100%;text-align:left;padding:8px 10px;margin-bottom:6px;border:1px solid var(--gold-soft);background:var(--paper-2);font-size:13px;font-weight:500;cursor:grab;border-radius:3px;}
.guest-chip:active{cursor:grabbing;}
.guest-chip.armed{background:var(--sage);color:#fff;border-color:var(--sage);}
.seating-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;}
.seating-canvas-wrap{position:relative;width:100%;border:1px solid var(--gold-soft);background:#fff;}
.seating-canvas-wrap canvas{display:block;width:100%;height:auto;touch-action:none;}
.seating-canvas-wrap.mode-3d{aspect-ratio:1000/700;}
.seating-canvas-wrap.mode-3d canvas{width:100%;height:100%;}
.view-toggle{display:inline-flex;border:1px solid var(--gold-soft);border-radius:3px;overflow:hidden;}
.view-toggle button{padding:4px 12px;font-size:11.5px;font-weight:600;letter-spacing:.04em;background:#fff;color:var(--ink-soft);border:none;}
.view-toggle button.active{background:var(--sage);color:var(--paper);}
.seating-canvas-wrap.dragover{outline:3px solid var(--sage);outline-offset:-3px;}
.table-editor-panel{background:#fff;border:1px solid var(--gold-soft);padding:16px 18px;margin-top:14px;}
/* Seating: Add to room menu (dropdown on wide screens, bottom sheet on phones) */
.room-menu{position:relative;}
.room-menu-scrim{position:fixed;inset:0;background:rgba(32,43,34,.35);z-index:40;touch-action:none;}

/* Phones: a bottom sheet sized to the visible screen (dvh — Safari's toolbars excluded), with a
   fixed header (✕ and swipe-down handle) and its own scroll area that doesn't drag the page. */
.room-menu-sheet{position:fixed;left:0;right:0;bottom:0;z-index:41;background:#fff;border-radius:18px 18px 0 0;max-height:80vh;max-height:85dvh;display:flex;flex-direction:column;box-shadow:0 -10px 30px rgba(0,0,0,.18);transition:transform .2s ease;}
.room-menu-head{flex:none;padding:8px 8px 6px 16px;touch-action:none;cursor:grab;}
.room-menu-grab{width:40px;height:5px;border-radius:3px;background:#D9D3C6;margin:0 auto 6px;}
.room-menu-title{display:flex;align-items:center;justify-content:space-between;gap:8px;}
.room-menu-title h3{font-family:var(--display);font-size:24px;font-weight:600;margin:0;}
.room-menu-close{flex:none;width:44px;height:44px;border-radius:50%;border:none;background:var(--paper-2);color:var(--ink);font-size:17px;line-height:1;}
.room-menu-body{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;padding:0 16px calc(22px + env(safe-area-inset-bottom, 0px));}
.room-menu-sec{font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--gold);font-weight:600;margin:14px 0 8px;}
.room-menu-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;}
.room-menu-tile{border:1px solid #EAE2D2;background:var(--paper);border-radius:12px;padding:10px 4px 8px;font-size:12px;font-weight:500;color:var(--ink);display:flex;flex-direction:column;align-items:center;gap:5px;min-height:76px;text-align:center;touch-action:manipulation;}
.room-menu-tile:hover,.room-menu-tile:focus-visible{border-color:var(--sage);background:#EEF2EA;outline:none;}
.room-menu-tile svg{width:30px;height:30px;fill:none;stroke:var(--ink);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;}
@media(prefers-reduced-motion:reduce){.room-menu-sheet{transition:none;}}
@media(min-width:700px){
  .room-menu-scrim{background:transparent;touch-action:auto;}
  .room-menu > .btn{position:relative;z-index:42;} /* desktop: the toggle stays above the (invisible) scrim, so it closes the menu too */
  .room-menu-sheet{position:absolute;left:0;right:auto;bottom:auto;top:calc(100% + 8px);width:540px;border-radius:14px;border:1px solid var(--gold-soft);max-height:none;box-shadow:0 18px 40px -12px rgba(32,43,34,.35);}
  .room-menu-head{padding:12px 12px 4px 18px;cursor:default;touch-action:auto;}
  .room-menu-grab{display:none;}
  .room-menu-body{overflow:visible;padding:0 18px 20px;}
  .room-menu-grid{grid-template-columns:repeat(6,minmax(0,1fr));}
}
/* Seating: colour swatches, rotation and the venue chair row */
.swatches{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
.swatch{width:30px;height:30px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px var(--gold-soft);padding:0;cursor:pointer;position:relative;flex:none;}
.swatch.on{box-shadow:0 0 0 2px var(--ink);}
.swatch-none{width:auto;min-width:30px;border-radius:15px;padding:0 10px;background:var(--paper);font-size:12px;font-weight:600;color:var(--ink-soft);}
.swatch-custom{display:inline-flex;align-items:center;justify-content:center;background:conic-gradient(#e6b8b0,#e6d5b5,#a9b89c,#7e9483,#2b3550,#c99a93,#e6b8b0);color:#fff;font-weight:700;overflow:hidden;}
.swatch-custom input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%;}
.swatch-custom span{text-shadow:0 1px 2px rgba(0,0,0,.4);font-size:16px;line-height:1;}
.style-field{margin:0 0 14px;}
.style-field > label{display:block;margin-bottom:8px;}
.rotate-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
.chip-btn{border:1px solid var(--gold-soft);background:#fff;border-radius:18px;min-height:36px;padding:0 13px;font-size:13px;font-weight:600;color:var(--ink);}
.rotate-value{min-width:42px;text-align:center;font-weight:600;font-size:14px;}
.apply-all{margin-top:8px;font-size:13px;}
.room-size{margin:0 0 12px;}
.room-size-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;}
.room-size-value{font-size:15px;font-weight:600;}
.room-size-tip{flex-basis:100%;margin:0;}
.room-size-form{background:#fff;border:1px solid var(--gold-soft);padding:14px 16px;margin-top:10px;max-width:520px;}
.room-size-fields{display:flex;align-items:flex-end;gap:10px;}
.room-size-fields .field{flex:1;margin-bottom:8px;}
.room-size-x{padding-bottom:22px;font-weight:600;color:var(--ink-soft);}
.room-notice{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-top:8px;padding:9px 14px;background:#E4EBDF;border-radius:10px;font-size:13.5px;font-weight:500;color:var(--sage-dark);}
.room-style{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin:0 0 12px;}
.room-style-label{font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:600;color:var(--ink-soft);}
.table-editor-panel h4{margin:0 0 14px;font-family:var(--display);font-size:18px;}
.table-editor-row{display:flex;gap:10px;margin-bottom:12px;flex-wrap:wrap;}
.table-editor-row .field{flex:1;min-width:120px;margin-bottom:0;}
.seated-list{list-style:none;margin:0 0 14px;padding:0;}
.seated-list li{display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px dashed var(--gold-soft);font-size:13.5px;}
.seated-list li:last-child{border-bottom:none;}
.unseat-btn{background:none;border:none;color:var(--error);font-size:12px;text-decoration:underline;padding:2px;}
.seat-row{padding:12px 10px !important;}
.seat-row.empty{color:var(--ink-soft);}
.seat-row.empty:hover{background:var(--paper-2);cursor:pointer;}
.seat-row.filled{font-weight:500;}
.zoom-controls{position:absolute;bottom:10px;right:10px;display:flex;flex-direction:column;gap:6px;}
.zoom-controls button{width:34px;height:34px;border-radius:50%;border:1px solid var(--gold-soft);background:#fff;font-size:16px;font-weight:600;color:var(--ink);box-shadow:0 4px 10px rgba(0,0,0,.12);}
.seat-legend{margin-top:14px;}
.seat-legend-row{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:13.5px;}
.seat-legend-dot{width:12px;height:12px;border-radius:50%;flex-shrink:0;}
.seat-empty{text-align:center;padding:50px 20px;color:var(--ink-soft);}
.seat-empty .em-ic{font-family:var(--display);font-size:40px;color:var(--gold-soft);margin-bottom:10px;}
@media(max-width:720px){.seating-sidebar{width:100%;max-height:220px;}}

/* venue display */
.venue-display{min-height:100vh;min-height:var(--full-h);background:var(--paper);}
.venue-header{background:radial-gradient(ellipse at 50% -20%,rgba(169,129,76,.22),transparent 60%),var(--ink);color:var(--paper);text-align:center;padding:48px 40px 34px;position:relative;overflow:hidden;}
.venue-header::before{content:"";position:absolute;inset:14px;border:1px solid rgba(216,200,165,.32);pointer-events:none;}
.venue-header .eyebrow{font-size:12px;letter-spacing:.26em;text-transform:uppercase;font-weight:600;color:var(--gold-soft);margin:0 0 14px;}
.venue-header h1{font-family:var(--display);font-weight:500;font-style:italic;font-size:clamp(34px,5vw,54px);line-height:1.05;margin:0 0 8px;}
.venue-header .sub{font-family:var(--display);font-size:clamp(14px,1.6vw,17px);color:var(--gold-soft);margin:0;}
.venue-exit{position:absolute;top:20px;right:24px;background:none;border:1px solid rgba(216,200,165,.5);color:var(--gold-soft);font-size:12.5px;padding:8px 14px;border-radius:16px;}
.venue-main{max-width:1360px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:0;}
.venue-panel{padding:36px 40px;min-width:0;}
.venue-panel + .venue-panel{border-left:1px solid var(--gold-soft);}
.venue-panel .panel-head{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;margin-bottom:18px;gap:10px 16px;}
.venue-controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;}
.venue-panel .panel-head h2{font-family:var(--display);font-weight:600;font-size:24px;margin:0;}
.venue-panel .panel-head .count{font-size:12px;color:var(--ink-soft);white-space:nowrap;}
.venue-search input{width:100%;font-size:15px;padding:11px 16px;border:1px solid var(--gold-soft);border-radius:3px;margin-bottom:22px;background:#fff;}
.venue-search input:focus{outline:none;border-color:var(--sage);box-shadow:0 0 0 3px rgba(110,127,99,.15);}
.venue-columns{column-count:2;column-gap:32px;}
.venue-columns .letter-group{break-inside:avoid;margin-bottom:18px;}
.venue-columns .letter-group h3{font-family:var(--display);font-size:14px;font-weight:600;color:var(--gold);text-transform:uppercase;letter-spacing:.14em;margin:0 0 6px;border-bottom:1px solid var(--gold-soft);padding-bottom:3px;}
.venue-guest-row{display:flex;width:100%;align-items:baseline;gap:6px;padding:4px 0;font-size:13.5px;background:none;border:none;text-align:left;color:var(--ink);}
.venue-guest-row .guest-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.venue-guest-row .leader{flex:1;border-bottom:1px dotted var(--gold-soft);height:1em;transform:translateY(-3px);min-width:8px;}
.venue-guest-row .badge{flex-shrink:0;font-size:11px;font-weight:600;color:var(--ink);background:var(--paper-2);border:1px solid var(--gold-soft);border-radius:11px;padding:2.5px 9px;}
.venue-guest-row.active .badge{background:var(--gold);color:#fff;border-color:var(--gold);}
.venue-guest-row.active .guest-name{color:var(--sage-dark);font-weight:600;}
.no-match{text-align:center;color:var(--ink-soft);font-style:italic;padding:20px 0;}
@media(max-width:880px){.venue-main{grid-template-columns:minmax(0,1fr);}.venue-panel + .venue-panel{border-left:none;border-top:1px solid var(--gold-soft);}.venue-columns{column-count:1;}}
/* Phone-width fixes only — .venue-exit and .zoom-controls keep their
   desktop absolute-overlay positioning above this breakpoint untouched. */
@media(max-width:600px){
  .venue-header{padding:20px 16px 26px;}
  .venue-panel{padding:26px 16px;}
  .venue-guest-row .badge{max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .venue-exit{position:static;display:block;margin:0 auto 18px;width:max-content;}
  .seating-canvas-wrap .zoom-controls{position:static;flex-direction:row;justify-content:center;margin-top:10px;}
}
/* Guest: per-event RSVP deadline chip (Details page) */
.deadline-chip{display:inline-block;margin-top:7px;font-size:12px;font-weight:600;color:var(--gold);background:#F6EEDC;border:1px solid var(--gold-soft);border-radius:12px;padding:3px 10px;}
.deadline-chip.passed{color:var(--ink-soft);background:var(--paper-2);}
/* Guest: admin-set announcement card on the menu page */
.announcement{background:#fff;border:1px solid var(--gold-soft);border-radius:10px;padding:14px 16px;margin-bottom:18px;text-align:left;}
.announcement-eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:600;color:var(--gold);margin-bottom:6px;}
.announcement-body{font-size:14.5px;line-height:1.55;white-space:pre-line;overflow-wrap:anywhere;}
/* Guest: "N days left to RSVP" nudge on the menu page */
.reminder-banner{display:flex;flex-wrap:wrap;align-items:center;gap:12px;background:#FBF1DE;border:1px solid var(--gold-soft);border-left:3px solid var(--gold);padding:14px 16px;margin-bottom:20px;font-size:14px;line-height:1.5;}
.reminder-lines{flex:1 1 220px;}
.reminder-lines > div + div{margin-top:4px;}
.reminder-cta{flex:none;min-height:44px;padding:0 18px;border:none;border-radius:22px;background:var(--ink);color:#fff;font-size:14px;font-weight:600;}
/* Admin: Settings accordion (see AdminSettings) */
.settings-intro{margin-bottom:14px;}
.settings-intro h3{font-family:var(--display);font-size:28px;font-weight:600;margin:0 0 4px;}
.settings-intro p{margin:0;font-size:13.5px;color:var(--ink-soft);line-height:1.5;}
.acc{background:#fff;border:1px solid var(--gold-soft);border-radius:14px;margin-bottom:12px;}
.acc-h{margin:0;font:inherit;}
.acc-head{display:flex;align-items:center;gap:12px;width:100%;min-height:72px;padding:14px 16px;background:none;border:0;border-radius:14px;text-align:left;color:var(--ink);font:inherit;cursor:pointer;}
.acc-head:focus-visible{outline:2px solid var(--sage);outline-offset:-2px;}
.acc-ic{flex:none;width:40px;height:40px;border-radius:50%;background:var(--paper-2);display:flex;align-items:center;justify-content:center;color:var(--gold);}
.acc-text{flex:1;min-width:0;}
.acc-title{display:block;font-family:var(--display);font-size:21px;font-weight:600;line-height:1.2;}
.acc-sum{display:block;font-size:12.5px;color:var(--ink-soft);margin-top:3px;line-height:1.4;overflow-wrap:anywhere;}
.acc-dirty{display:inline-block;margin-left:8px;vertical-align:3px;font-family:var(--body);font-size:11px;font-weight:600;color:var(--gold);background:#F6EEDC;border:1px solid var(--gold-soft);border-radius:10px;padding:1px 8px;}
.acc-chev{flex:none;color:var(--ink-soft);transition:transform .2s;}
.acc.open .acc-chev{transform:rotate(180deg);}
@media(prefers-reduced-motion:reduce){.acc-chev{transition:none;}}
.acc-body{padding:0 16px 16px;}
.acc .settings-card{background:var(--paper);}
.settings-events-grid{display:grid;gap:14px;}
@media(min-width:600px){.acc-head{padding:16px 22px;}.acc-body{padding:0 22px 22px;}}
@media(min-width:860px){.settings-events-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}
.settings-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 10px;}
/* Narrow phones: date and time each get a full row, so the date isn't squeezed into its picker icon. */
@media(max-width:439px){.settings-two{grid-template-columns:1fr;}}
/* Inside the white accordion cards the floating Save bar fades to white, not the page's beige. */
.acc .settings-actions.dirty{background:linear-gradient(rgba(255,255,255,0),#fff 35%);}
.settings-label-row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:7px;}
.settings-label-row label{margin-bottom:0;}
.settings-badge{font-size:11.5px;font-weight:600;color:var(--sage-dark);background:#E4EBDF;border-radius:10px;padding:2px 9px;white-space:nowrap;}
.settings-preview{background:#fff;border-radius:10px;padding:10px 12px;font-size:13.5px;line-height:1.45;}
.settings-preview span{color:var(--ink-soft);}
.settings-item-actions{display:flex;flex-wrap:wrap;gap:8px;}
.settings-item-actions .settings-clear{min-height:40px;}
.settings-clear:disabled{opacity:.45;cursor:not-allowed;}
.settings-clear.danger{color:var(--error);}
.settings-add{width:100%;min-height:46px;margin-bottom:6px;border:1px dashed var(--gold-soft);border-radius:12px;background:#fff;color:var(--ink-soft);font-size:14px;font-weight:600;}
/* Admin: Email guests panel */
.email-panel{padding:18px;margin-bottom:22px;border-radius:12px;}
.email-panel h3{font-family:var(--display);font-size:22px;font-weight:600;margin:0 0 12px;}
.segmented{display:flex;background:var(--paper-2);border-radius:12px;padding:4px;margin-bottom:14px;}
.segmented button{flex:1;min-height:40px;border:none;background:none;border-radius:9px;font-size:14px;font-weight:600;color:var(--ink-soft);}
.segmented button.on{background:#fff;color:var(--ink);box-shadow:0 1px 3px rgba(32,43,34,.15);}
select.settings-input{-webkit-appearance:auto;appearance:auto;}
.email-summary{font-size:13.5px;margin-top:8px;color:var(--ink-soft);}
.email-panel-head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:12px;}
.email-panel-head h3{margin:0;}
.email-quota{font-size:12px;font-weight:600;color:var(--sage-dark);background:#E4EBDF;border-radius:10px;padding:2px 9px;white-space:nowrap;}
.email-quota.low{color:var(--error);background:#F4E2DE;}
/* Admin: Settings → Email notifications */
.switch-row{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;}
.switch-text{flex:1;min-width:0;margin:0;cursor:pointer;}
.switch-title{display:block;font-size:15px;font-weight:600;color:var(--ink);}
.switch{flex:none;-webkit-appearance:none;appearance:none;position:relative;width:52px;height:30px;margin:2px 0 0;border-radius:15px;background:#CFCBC2;cursor:pointer;transition:background .2s;}
.switch::after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s;}
.switch:checked{background:var(--sage);}
.switch:checked::after{transform:translateX(22px);}
.switch:focus-visible{outline:2px solid var(--sage);outline-offset:2px;}
@media(prefers-reduced-motion:reduce){.switch,.switch::after{transition:none;}}
.email-quota-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-top:16px;padding-top:14px;border-top:1px solid var(--gold-soft);font-size:13.5px;color:var(--ink-soft);}
.email-quota-row strong{color:var(--ink);text-align:right;font-weight:600;}
.email-quota-row strong.low{color:var(--error);}
.email-quota-row.msg{flex-direction:column;gap:4px;}
.email-quota-row.msg strong{text-align:left;font-weight:500;color:var(--ink-soft);}
.email-summary strong{color:var(--ink);}
.email-skipped{font-size:13px;margin-top:6px;color:var(--ink-soft);}
.email-skipped summary{cursor:pointer;color:var(--sage-dark);text-decoration:underline;min-height:32px;display:flex;align-items:center;}
.email-list{margin:6px 0 0;padding-left:20px;font-size:13px;line-height:1.6;}
.email-send{width:100%;min-height:48px;border-radius:12px;}
@media(min-width:600px){.email-send{width:auto;min-width:240px;}}
.email-status{margin-top:14px;padding:12px 14px;background:var(--paper-2);border-radius:10px;font-size:14px;}
/* Guest Find My Seat: Map / 3D switch, and a taller 3D view on phones */
.seat-view-switch{display:flex;background:var(--paper-2);border-radius:12px;padding:4px;margin:0 auto 12px;max-width:280px;}
.seat-view-switch button{flex:1;min-height:40px;border:none;background:none;border-radius:9px;font-size:14px;font-weight:600;color:var(--ink-soft);}
.seat-level-note{text-align:center;font-size:14px;color:var(--ink);background:#F7EFDD;border-radius:10px;padding:9px 12px;margin:0 0 12px;}
.seat-view-switch button.on{background:#fff;color:var(--ink);box-shadow:0 1px 3px rgba(32,43,34,.15);}
@media(max-width:600px){.seating-canvas-wrap.guest-3d{aspect-ratio:4/5;}}
/* 3D view: Walk around / Overview button and hint (rendered by FloorPlan3D) */
.fp3d-wrap{position:relative;width:100%;height:100%;}
.fp3d-mode{position:absolute;top:10px;left:10px;right:10px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;pointer-events:none;z-index:3;}
.fp3d-mode button{pointer-events:auto;min-height:40px;padding:0 16px;border:1px solid var(--gold-soft);border-radius:20px;background:#fff;color:var(--ink);font-size:13.5px;font-weight:600;box-shadow:0 4px 10px rgba(0,0,0,.12);}
.fp3d-hint{background:rgba(32,43,34,.78);color:#FBF7EF;font-size:12px;line-height:1.35;padding:6px 10px;border-radius:8px;max-width:260px;}
.fp3d-hint{transition:opacity .4s;}
.fp3d-hint.hidden{opacity:0;}
@media(prefers-reduced-motion:reduce){.fp3d-hint{transition:none;}}
/* 3D view placeholder while its code downloads (FloorPlan3D is lazy-loaded) */
.fp3d-loading{display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-height:200px;color:var(--ink-soft);font-size:14px;}
/* Admin tabs scroll sideways on a phone rather than wrapping/overflowing */
.tabs{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:none;-webkit-overflow-scrolling:touch;}
.tabs::-webkit-scrollbar{display:none;}
.tab-btn{flex:none;white-space:nowrap;}
/* Admin: Settings tab. Inputs are 16px so iOS Safari doesn't zoom the page on focus. */
.settings-section{margin-bottom:30px;}
.settings-section > h3{font-family:var(--display);font-size:24px;font-weight:600;margin:0 0 6px;}
.settings-help{font-size:13.5px;color:var(--ink-soft);line-height:1.55;margin:0 0 16px;}
.settings-card{background:#fff;border:1px solid var(--gold-soft);border-radius:12px;padding:16px;margin-bottom:14px;}
.settings-card-head{margin-bottom:12px;}
.settings-ev-name{font-weight:600;font-size:16px;}
.settings-ev-meta{font-size:12.5px;color:var(--ink-soft);margin-top:2px;}
.settings-grid{display:grid;grid-template-columns:1fr;gap:0 14px;}
@media(min-width:600px){.settings-grid{grid-template-columns:1fr 1fr;}}
.settings-card .field{margin-bottom:14px;}
.settings-input{display:block;width:100%;min-height:46px;padding:10px 12px;border:1px solid var(--gold-soft);border-radius:10px;background:#fff;font-size:16px;color:var(--ink);-webkit-appearance:none;appearance:none;}
.field input.settings-input,.field textarea.settings-input,.field select.settings-input{border-radius:10px;font-size:16px;padding:10px 12px;}
.settings-input:focus{outline:none;border-color:var(--sage);box-shadow:0 0 0 3px rgba(110,127,99,.15);}
.settings-input::-webkit-date-and-time-value{text-align:left;}
textarea.settings-input{min-height:96px;resize:vertical;line-height:1.5;}
.settings-input-row{display:flex;gap:8px;align-items:center;}
.settings-input-row .settings-input{flex:1;min-width:0;}
.settings-clear{flex:none;min-height:46px;padding:0 12px;border:1px solid var(--gold-soft);border-radius:10px;background:var(--paper-2);color:var(--ink-soft);font-size:13px;font-weight:600;}
.settings-derived{min-height:46px;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;padding:12px;background:var(--paper-2);border-radius:10px;font-weight:600;font-size:16px;}
.settings-derived span{font-weight:400;font-size:13px;color:var(--ink-soft);}
.settings-warn{color:var(--error);font-size:12.5px;margin-top:6px;}
.headcount{border-top:1px dashed var(--gold-soft);padding-top:12px;}
.headcount-row{display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px 12px;font-size:14px;}
.headcount-row .sub{color:var(--ink-soft);font-size:12.5px;}
.headcount-bar{height:8px;background:var(--paper-2);border-radius:4px;overflow:hidden;margin-top:9px;}
.headcount-bar > div{height:100%;background:var(--sage);border-radius:4px;}
.headcount-bar > div.over{background:var(--error);}
.settings-actions{padding:12px 0 4px;}
/* Only pinned to the bottom of the screen while there are unsaved changes, so it never covers content otherwise. */
.settings-actions.dirty{position:sticky;bottom:0;padding-bottom:calc(4px + var(--sab));background:linear-gradient(rgba(243,237,223,0),var(--paper-2) 35%);z-index:2;}
.settings-actions .btn{width:100%;min-height:48px;border-radius:12px;}
@media(min-width:600px){.settings-actions .btn{width:auto;min-width:220px;}}
`;

/* =========================================================
   VIEW COMPONENTS
   Defined at module scope (not inside App) on purpose: a
   component defined inside another component's render body
   gets a brand-new function identity every render, which
   makes React tear down and remount its whole DOM subtree
   (losing focus, mid-typing) instead of just updating it.
   These take `state` and an `actions` bag (all the handlers
   from App) as props instead of closing over them.
   ========================================================= */

function StepDots({ current }) {
  const labels = ["Details", "Events & Dietary", "Review"];
  return (
    <div className="steps">
      {labels.map((l, i) => {
        const n = i + 1;
        const cls = n < current ? "done" : n === current ? "active" : "";
        return (
          <span key={l} style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className={`step-dot ${cls}`} title={l}>{n}</span>
            {i < labels.length - 1 && <span className="step-line" />}
          </span>
        );
      })}
    </div>
  );
}

function NoInvite() {
  return (
    <div className="hero">
      <div className="eyebrow">{CONFIG.coupleNames}</div>
      <h1>You're Invited</h1>
      <div className="sub">Engagement Party &amp; Wedding</div>
      <p style={{ maxWidth: 380, fontSize: 14, color: "var(--gold-soft)", lineHeight: 1.6 }}>
        This RSVP is personal to each guest. Please use the link or QR code from your invitation to open it —
        or get in touch with {CONFIG.coupleNames} if you can't find yours.
      </p>
    </div>
  );
}

function InvalidInvite() {
  return (
    <div className="hero">
      <div className="eyebrow">{CONFIG.coupleNames}</div>
      <h1 style={{ fontSize: "clamp(28px,6vw,44px)" }}>Invite not found</h1>
      <p style={{ maxWidth: 380, fontSize: 14, color: "var(--gold-soft)", lineHeight: 1.6 }}>
        We couldn't match this link to an invitation. Double-check the QR code or link you were sent, or reach out
        to {CONFIG.coupleNames} directly.
      </p>
    </div>
  );
}

function LandingIntro({ intro, onDone }) {
  const photos = intro.photos;
  const last = photos.length - 1;
  const perMs = intro.secondsPerPhoto * 1000;
  const hasTitle = !!(intro.title || intro.subtitle);
  const [i, setI] = useState(0);
  const [started, setStarted] = useState(false);
  const [leaving, setLeaving] = useState(null); // null | "slow" | "fast"
  const doneRef = useRef(false);
  const finish = speed => {
    if (doneRef.current) return;
    doneRef.current = true;
    setLeaving(speed);
    setTimeout(onDone, speed === "fast" ? 450 : 1300);
  };
  // Start once the first photo has loaded (or after 2.5 s, so a slow
  // connection never leaves the guest staring at a blank screen).
  useEffect(() => {
    let off = false;
    const go = () => { if (!off) setStarted(true); };
    const img = new Image();
    img.onload = img.onerror = go;
    img.src = photos[0].src;
    const t = setTimeout(go, 2500);
    return () => { off = true; clearTimeout(t); };
  }, []);
  useEffect(() => {
    if (!started) return;
    // The last photo lingers a little longer when it carries the title.
    const t = setTimeout(() => (i < last ? setI(i + 1) : finish("slow")), i === last && hasTitle ? perMs + 1600 : perMs);
    return () => clearTimeout(t);
  }, [i, started]);
  return (
    <div className={`intro${leaving ? " leaving" : ""}${leaving === "fast" ? " fast" : ""}`} style={{ "--intro-zoom": `${(perMs + 1400) / 1000}s` }}
      onClick={() => finish("fast")} role="button" tabIndex={0} aria-label="Skip intro"
      onKeyDown={e => { if (e.key === "Enter" || e.key === " " || e.key === "Escape") finish("fast"); }}>
      {photos.map((p, j) => (
        <div key={j} className={`intro-photo${started && j <= i ? " on" : ""}`}>
          <img src={p.src} alt="" draggable={false} />
        </div>
      ))}
      <div className="intro-shade" />
      {photos.map((p, j) => p.caption && j !== last && (
        <div key={j} className={`intro-text${started && j === i ? " show" : ""}`}><div className="intro-caption">{p.caption}</div></div>
      ))}
      <div className={`intro-text${started && i === last ? " show" : ""}`}>
        {photos[last].caption && <div className="intro-caption" style={hasTitle ? { marginBottom: 10 } : undefined}>{photos[last].caption}</div>}
        {intro.title && <div className="intro-title">{intro.title}</div>}
        {intro.subtitle && <div className="intro-sub">{intro.subtitle}</div>}
      </div>
      <div className="intro-skip">Tap to skip</div>
    </div>
  );
}

function GuestLanding({ state, actions }) {
  const rec = state.currentRecord;
  return (
    <div className="hero">
      {state.previewMode && (
        <div className="preview-banner" style={{ position: "absolute", top: "var(--sat)", left: 0, right: 0 }}>
          Previewing {rec.householdName}'s invite <button onClick={actions.exitPreview}>Exit preview</button>
        </div>
      )}
      <div className="eyebrow">Dear {rec.householdName}</div>
      <h1>You're Invited</h1>
      <div className="sub">{rec.invitedEvents.map(id => eventById(id)?.name).join(" & ")}</div>
      {rec.personalNote && <p className="note-quote">&ldquo;{rec.personalNote}&rdquo;</p>}
      <div>
        <button className="seal" onClick={() => actions.patch({ view: "guest-menu" })}>{rec.householdName.split(/[&,]/)[0].trim()[0] || "♥"}</button>
        <div className="seal-caption">Break the seal to continue</div>
      </div>
    </div>
  );
}

function GuestMenu({ state, actions }) {
  const rec = state.currentRecord;
  const registry = registryAccess(rec, state.siteSettings.registry);
  const registryEvents = (state.siteSettings.registry?.event === "both" ? rec.invitedEvents : [state.siteSettings.registry?.event]).filter(id => rec.invitedEvents.includes(id));
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <div className="card-eyebrow eyebrow" style={{ textAlign: "center" }}>{rec.householdName}</div>
      <GuestAnnouncement state={state} />
      <RsvpReminderBanner state={state} actions={actions} />
      <CountdownWidget eventIds={rec.invitedEvents} />
      <h2>Welcome</h2>
      <p className="lede">We can't wait to celebrate with you. What would you like to do?</p>
      <div className="choice-grid">
        <button className="choice-card" onClick={actions.startGuestForm}>
          <div className="ic">✎</div>
          <div><h3>RSVP</h3><p>{rec.response ? "View or update your response." : "Let us know who's coming and any dietary needs."}</p></div>
        </button>
        <button className="choice-card" onClick={() => actions.patch({ view: "guest-location" })}>
          <div className="ic">⚑</div>
          <div><h3>Location</h3><p>Venue details and directions.</p></div>
        </button>
        <button className="choice-card" onClick={() => actions.patch({ view: "guest-details" })}>
          <div className="ic">✦</div>
          <div><h3>Details</h3><p>Dates, times, dress code and other info.</p></div>
        </button>
        {registry === "visible" && (
          <button className="choice-card" onClick={() => actions.patch({ view: "guest-registry" })}>
            <div className="ic">❦</div>
            <div><h3>Gift Registry</h3><p>{registryEvents.length === 1 ? `For the ${eventById(registryEvents[0])?.name || "celebration"}. ` : ""}A few things we'd love, if you'd like to bring a gift.</p></div>
          </button>
        )}
        {invitedToSeatedEvent(rec) && (
          <button className="choice-card" onClick={() => actions.patch({ view: "guest-seating" })}>
            <div className="ic">◈</div>
            <div><h3>Find My Seat</h3><p>See your table for the reception.</p></div>
          </button>
        )}
      </div>
      {state.previewMode && (
        <div style={{ textAlign: "center", marginTop: 20 }}>
          <button className="btn-link" onClick={actions.exitPreview}>Exit preview</button>
        </div>
      )}
    </div></div></div>
  );
}

function GuestLocation({ state, actions }) {
  const rec = state.currentRecord;
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <h2>Location &amp; Directions</h2>
      <p className="lede">Where to find us.</p>
      {rec.invitedEvents.map(id => {
        const ev = eventById(id);
        return (
          <div className="member" style={{ marginBottom: 20 }} key={id}>
            <div className="member-head"><span className="mname">{ev.name}</span></div>
            <div className="ev-meta" style={{ marginBottom: 12 }}>{eventDateText(ev)} · {eventTimeText(ev)}</div>
            <div style={{ fontSize: 14.5, fontWeight: 500, marginBottom: ev.address ? 4 : 12 }}>{ev.venue}</div>
            {ev.address && <div className="ev-meta" style={{ marginBottom: 12 }}>{ev.address}</div>}
            <div style={{ border: "1px solid var(--gold-soft)", overflow: "hidden", marginBottom: 12 }}>
              <iframe title={`Map to ${ev.venue}`} src={`https://maps.google.com/maps?q=${encodeURIComponent(mapQuery(ev))}&z=14&output=embed`}
                width="100%" height="220" style={{ border: 0, display: "block" }} loading="lazy" />
            </div>
            <a className="btn btn-ghost" style={{ display: "block", textAlign: "center", textDecoration: "none", boxSizing: "border-box" }}
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(ev))}`} target="_blank" rel="noopener noreferrer">Get Directions</a>
          </div>
        );
      })}
      <div style={{ textAlign: "center", marginTop: 10 }}>
        <button className="btn-link" onClick={() => actions.patch({ view: "guest-menu" })}>&larr; Back</button>
      </div>
    </div></div></div>
  );
}

// Guests who haven't replied see a nudge on their menu page once a deadline
// is this many days away or closer (and only until it passes).
const REMINDER_WINDOW_DAYS = 7;

function rsvpReminders(rec, site) {
  if (rec.response) return [];
  return rec.invitedEvents
    .map(id => ({ ev: eventById(id), ymd: deadlineFor(site, id) }))
    .filter(x => x.ev && x.ymd)
    .map(x => ({ ...x, days: daysUntilYmd(x.ymd, x.ev.timeZone) }))
    .filter(x => x.days >= 0 && x.days <= REMINDER_WINDOW_DAYS)
    .sort((a, b) => a.days - b.days);
}

function activeAnnouncement(site) {
  const a = site?.announcement;
  if (!a?.message) return null;
  if (a.until && daysUntilYmd(a.until) < 0) return null;
  return a.message;
}

function GuestAnnouncement({ state }) {
  const message = activeAnnouncement(state.siteSettings);
  if (!message) return null;
  return (
    <div className="announcement" role="note">
      <div className="announcement-eyebrow">A note from {CONFIG.coupleNames}</div>
      <div className="announcement-body">{message}</div>
    </div>
  );
}

function RsvpReminderBanner({ state, actions }) {
  const items = rsvpReminders(state.currentRecord, state.siteSettings);
  if (items.length === 0) return null;
  return (
    <div className="reminder-banner" role="status">
      <div className="reminder-lines">
        {items.map(x => (
          <div key={x.ev.id}>
            {x.days === 0
              ? <>Today is the last day to RSVP for the <strong>{x.ev.name}</strong>.</>
              : <><strong>{x.days} day{x.days === 1 ? "" : "s"} left</strong> to RSVP for the {x.ev.name} (by {formatYmd(x.ymd)}).</>}
          </div>
        ))}
      </div>
      <button className="reminder-cta" onClick={actions.startGuestForm}>RSVP now</button>
    </div>
  );
}

function DeadlineChip({ ymd, tz }) {
  if (!ymd) return null;
  const passed = daysUntilYmd(ymd, tz) < 0;
  return (
    <div className={`deadline-chip ${passed ? "passed" : ""}`}>
      {passed ? `RSVP date passed (${formatYmd(ymd)}) — late replies welcome` : `RSVP by ${formatYmd(ymd)}`}
    </div>
  );
}

function GuestDetails({ state, actions }) {
  const rec = state.currentRecord;
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <h2>Event Details</h2>
      <p className="lede">Everything you need to know.</p>
      <div className="summary ev-summary">
        {rec.invitedEvents.map(id => {
          const ev = eventById(id);
          return (
            <div className={`srow ${ev.dressCode && !ev.dressNote ? "no-note" : ""}`} key={id}>
              <div style={{ fontWeight: 600 }}>{ev.name}</div>
              <div className="slabel" style={{ fontSize: 12.5 }}>{eventDateText(ev)} · {eventTimeText(ev)}</div>
              <div className="slabel" style={{ fontSize: 12.5 }}>{ev.venue}</div>
              {ev.dressCode && (
                <div className="ev-dress">
                  <span className="ev-dress-label">Dress code</span>
                  <span className="ev-dress-code">{ev.dressCode}</span>
                  {ev.dressNote && <span className="ev-dress-note">{ev.dressNote}</span>}
                </div>
              )}
              <DeadlineChip ymd={deadlineFor(state.siteSettings, id)} tz={ev.timeZone} />
            </div>
          );
        })}
      </div>
      {guestInfoList().length > 0 && (
        <div className="summary">
          {guestInfoList().map(d => (
            <div className="srow" key={d.title}>
              <div style={{ fontWeight: 600 }}>{d.title}</div>
              <div className="slabel" style={{ fontSize: 12.5 }}>{d.body}</div>
            </div>
          ))}
        </div>
      )}
      {rec.personalNote && <p className="note-quote" style={{ color: "var(--ink)", margin: "0 0 20px" }}>&ldquo;{rec.personalNote}&rdquo;</p>}
      <div style={{ textAlign: "center", marginTop: 6 }}>
        <button className="btn-link" onClick={() => actions.patch({ view: "guest-menu" })}>&larr; Back</button>
      </div>
    </div></div></div>
  );
}

// Short labels for a household's seat pins in 3D: first names ("Alice"). If two
// people share a first name, add a surname initial ("Sam B." / "Sam C."); if
// that still clashes, the full name; identical full names get their seat number.
function shortGuestNames(people) {
  const words = n => (n || "").trim().split(/\s+/).filter(Boolean);
  const first = n => words(n)[0] || "Guest";
  const withInitial = n => { const w = words(n); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0].toUpperCase()}.` : first(n); };
  const clashes = (list, i) => list.filter(x => x.toLowerCase() === list[i].toLowerCase()).length > 1;
  let labels = people.map(p => first(p.name));
  labels = labels.map((l, i) => (clashes(labels, i) ? withInitial(people[i].name) : l));
  labels = labels.map((l, i) => (clashes(labels, i) ? words(people[i].name).join(" ") || l : l));
  return labels.map((l, i) => (clashes(labels, i) ? `${l} (seat ${people[i].seatIndex + 1})` : l));
}

function GuestSeating({ state, actions }) {
  const [seating, setSeating] = useState(null);
  const [transform, setTransform] = useState({ panX: 0, panY: 0, zoom: 1 });
  const [fitted, setFitted] = useState(false);
  // "map" (2D, the default) or "3d". The 3D view and three.js only download if a guest taps 3D.
  const [view, setView] = useState("map");
  const floorPlan3DRef = useRef(null);
  const lastJsonRef = useRef("");

  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  // Light polling so a last-minute reassignment on the day shows up: every 60s,
  // only while this page is on screen (see useVisiblePolling), so a room full of
  // guests can't run through Cloudflare's daily request allowance.
  useVisiblePolling(() => {
    apiGetSeating(state.inviteCode).then(data => {
      if (!aliveRef.current) return;
      const next = data || { tables: [], mySeats: [], objects: [] };
      // Only update when something actually changed, so a poll doesn't rebuild the 3D room for nothing.
      const json = JSON.stringify(next);
      if (json !== lastJsonRef.current) { lastJsonRef.current = json; setSeating(next); }
    });
  }, 60000);

  // The room now includes every table, not just the guest's own — but the
  // default/recenter view should still zoom to *their* seat, not fit the
  // whole room, or "find your seat" turns back into "find it yourself."
  const myTableIds = new Set((seating?.mySeats || []).map(s => s.tableId));
  const myTables = (seating?.tables || []).filter(t => myTableIds.has(t.id));
  // Lofts: the map opens on the level the household's table is on (a switch if they're on two).
  const levels = seating?.levels || [];
  const levelName = id => levels.find(l => l.id === id)?.name || "";
  const myLevels = [...new Set(myTables.map(t => (levels.some(l => l.id === t.level) ? t.level : null)))];
  const [levelChoice, setLevelChoice] = useState(undefined);
  const shownLevel = levelChoice !== undefined ? levelChoice : (myLevels[0] ?? null);
  const shownLoft = levels.find(l => l.id === shownLevel) || null;
  const onShown = it => (levels.some(l => l.id === it.level) ? it.level : null) === shownLevel;
  const onShownGround = it => levels.some(l => l.id === it.level); // true = on a loft (so not shown faintly as ground)

  useEffect(() => {
    if (seating && myTables.length > 0 && !fitted) {
      setTransform(fitSeatTransform(myTables, seating.room));
      setFitted(true);
    }
  }, [seating, fitted]);

  // Colors keyed by sorted table id (not array order) so they stay stable across polls.
  const highlightColors = {};
  const highlightSeatIndices = {};
  const sortedTableIds = [...myTableIds].sort();
  sortedTableIds.forEach((tid, i) => { highlightColors[tid] = colorForIndex(i); });
  (seating?.mySeats || []).forEach(s => {
    if (!highlightSeatIndices[s.tableId]) highlightSeatIndices[s.tableId] = new Set();
    highlightSeatIndices[s.tableId].add(s.seatIndex);
  });
  // For the 3D view: a named pin over each of this household's chairs.
  const mySeatList = seating?.mySeats || [];
  const pinNames = shortGuestNames(mySeatList.map(s => ({ name: s.memberName, seatIndex: s.seatIndex })));
  const seatMarkers = mySeatList.map((s, i) => ({ tableId: s.tableId, seatIndex: s.seatIndex, label: pinNames[i], color: highlightColors[s.tableId] }));

  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <h2>Find Your Seat</h2>
      <p className="lede">Your reception table for the day.</p>
      {seating === null && <p className="helptext" style={{ textAlign: "center" }}>Loading…</p>}
      {seating && seating.locked && (
        <div className="seat-empty"><div className="em-ic">✦</div>
          {seating.revealAt
            ? `Seating opens ${new Date(seating.revealAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} — check back then!`
            : "Seating hasn't opened yet — check back closer to the big day!"}
        </div>
      )}
      {seating && !seating.locked && seating.mySeats.length === 0 && (
        <div className="seat-empty"><div className="em-ic">✦</div>Seating hasn't been finalised yet — check back closer to the big day!</div>
      )}
      {seating && seating.mySeats.length > 0 && (
        <>
          <div className="seat-view-switch" role="tablist" aria-label="Seating view">
            <button role="tab" aria-selected={view === "map"} className={view === "map" ? "on" : ""} onClick={() => setView("map")}>Map</button>
            <button role="tab" aria-selected={view === "3d"} className={view === "3d" ? "on" : ""} onClick={() => setView("3d")}>3D view</button>
          </div>
          {myLevels.length > 1 && view === "map" && (
            <div className="seat-view-switch" role="group" aria-label="Level">
              {myLevels.map(id => <button key={id || "ground"} type="button" className={shownLevel === id ? "on" : ""} aria-pressed={shownLevel === id} onClick={() => setLevelChoice(id)}>{id ? levelName(id) : "Ground floor"}</button>)}
            </div>
          )}
          {shownLoft && myTables.some(t => t.level === shownLoft.id) && (
            <p className="seat-level-note">Upstairs, in the <strong>{shownLoft.name}</strong>. Follow the stairs up.</p>
          )}
          {view === "map" ? (
            <div className="seating-canvas-wrap">
              <SeatingCanvas tables={seating.tables.filter(onShown)} objects={seating.objects.filter(onShown)} chairColor={seating.chairColor} room={seating.room} highlightColors={highlightColors} highlightSeatIndices={highlightSeatIndices} dimOthers viewTransform={transform} onViewTransformChange={setTransform}
                levels={levels} currentLevel={shownLoft} ghostTables={shownLoft ? seating.tables.filter(t => !onShownGround(t)) : []} ghostObjects={shownLoft ? seating.objects.filter(o => !onShownGround(o)) : []} />
              <div className="zoom-controls">
                <button onClick={() => setTransform(t => zoomSeatTransform(t, 1.25, seating.room))} aria-label="Zoom in">+</button>
                <button onClick={() => setTransform(t => zoomSeatTransform(t, 1 / 1.25, seating.room))} aria-label="Zoom out">−</button>
                <button onClick={() => setTransform(fitSeatTransform(myTables, seating.room))} aria-label="Recenter">⦿</button>
              </div>
            </div>
          ) : (
            <div className="seating-canvas-wrap mode-3d guest-3d">
              <Suspense fallback={<div className="fp3d-loading" role="status">Loading 3D view…</div>}>
                <FloorPlan3D
                  ref={floorPlan3DRef}
                  tables={seating.tables}
                  objects={seating.objects}
                  levels={levels}
                  chairColor={seating.chairColor}
                  room={seating.room}
                  key={seating.room ? `${seating.room.w}x${seating.room.h}` : "room"}
                  focusTableId={sortedTableIds[0] || null}
                  focusColor={highlightColors[sortedTableIds[0]]}
                  seatMarkers={seatMarkers}
                />
              </Suspense>
              <div className="zoom-controls">
                <button onClick={() => floorPlan3DRef.current?.zoomIn()} aria-label="Zoom in">+</button>
                <button onClick={() => floorPlan3DRef.current?.zoomOut()} aria-label="Zoom out">−</button>
                <button onClick={() => floorPlan3DRef.current?.recenter()} aria-label="Show whole room">⦿</button>
              </div>
            </div>
          )}
          {view === "3d" && <p className="helptext" style={{ textAlign: "center", marginTop: 8 }}>Drag to look around · pinch or use + / − to zoom</p>}
          <div className="seat-legend">
            {seating.mySeats.map(s => {
              const t = seating.tables.find(tt => tt.id === s.tableId);
              return (
                <div className="seat-legend-row" key={s.memberId}>
                  <span className="seat-legend-dot" style={{ background: highlightColors[s.tableId] }} />
                  <span>{s.memberName} — <strong>{t ? t.label : "Table"}</strong>{t && levelName(t.level) ? ` (${levelName(t.level)})` : ""}, seat {s.seatIndex + 1}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
      <div style={{ textAlign: "center", marginTop: 16 }}>
        <button className="btn-link" onClick={() => actions.patch({ view: "guest-menu" })}>&larr; Back</button>
      </div>
    </div></div></div>
  );
}

function GuestFormStep1({ state, actions }) {
  const d = state.draft, e = state.errors, rec = state.currentRecord;
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <div className="card-eyebrow eyebrow" style={{ textAlign: "center" }}>{rec.householdName}</div>
      <h2>Confirm your details</h2>
      <p className="lede">{rsvpDeadlineSentence(rec.invitedEvents, state.siteSettings) || "Let us know who's coming."}</p>
      <StepDots current={1} />
      {d.members.map((m, i) => (
        <div className="field" key={m.id} style={i === 0 ? {} : { marginBottom: 10 }}>
          <label>{i === 0 ? "Guest 1" : `Guest ${i + 1}`}</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input type="text" value={m.name} placeholder="Guest name"
              onChange={ev => actions.updateMember(i, "name", ev.target.value)} />
            {i >= rec.members.length && (
              <button className="remove-link" onClick={() => actions.removeExtraGuest(i)}>Remove</button>
            )}
          </div>
          {e["m" + i] && <div className="err">{e["m" + i]}</div>}
        </div>
      ))}
      {rec.allowPlusOne && (
        <button className="add-member-btn" onClick={actions.addExtraGuest} style={{ marginBottom: 20 }}>+ Add a guest</button>
      )}
      <div className={`field ${e.email ? "has-err" : ""}`}>
        <label>Email address</label>
        <input type="email" value={d.contactEmail} placeholder="you@example.com"
          onChange={ev => actions.updateDraft("contactEmail", ev.target.value)} />
        {e.email ? <div className="err">{e.email}</div> : <div className="helptext">So we can reach you if plans change.</div>}
      </div>
      <div className="field">
        <label>Phone (optional)</label>
        <input type="tel" value={d.contactPhone} placeholder="04xx xxx xxx"
          onChange={ev => actions.updateDraft("contactPhone", ev.target.value)} />
      </div>
      <div className="btn-row">
        <button className="btn btn-ghost" onClick={() => actions.patch({ view: "guest-menu" })}>Back</button>
        <button className="btn btn-primary" onClick={() => {
          const errs = actions.validateGuestStep1();
          if (Object.keys(errs).length) { actions.patch({ errors: errs }); return; }
          actions.patch({ step: 2, errors: {} });
        }}>Continue</button>
      </div>
    </div></div></div>
  );
}

function GuestFormStep2({ state, actions }) {
  const d = state.draft, rec = state.currentRecord;
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <h2>Events &amp; dietary needs</h2>
      <p className="lede">You're invited to the following — let us know who's coming and any dietary requirements.</p>
      <StepDots current={2} />
      {d.members.map((m, i) => (
        <div className="member" key={m.id}>
          <div className="member-head"><span className="mname">{m.name || `Guest ${i + 1}`}</span></div>
          {rec.invitedEvents.map(id => {
            const ev = eventById(id);
            return (
              <div className="attend-row" key={id}>
                <div>
                  <div className="ev-name">{ev.name}</div>
                  <div className="ev-meta">{eventDateText(ev)} · {ev.venue}</div>
                </div>
                <div className="toggle-pair">
                  <button className={`toggle-btn yes ${m.attending[id] ? "on" : ""}`} onClick={() => actions.toggleAttend(i, id)}>Yes</button>
                  <button className={`toggle-btn no ${!m.attending[id] ? "on" : ""}`} onClick={() => actions.toggleAttend(i, id)}>No</button>
                </div>
              </div>
            );
          })}
          <div style={{ marginTop: 14 }}>
            <label style={{ display: "block", fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", fontWeight: 600, color: "var(--ink-soft)", marginBottom: 8 }}>Dietary requirements</label>
            <div className="tag-row">
              {CONFIG.dietaryOptions.map(tag => (
                <button key={tag} className={`tag ${m.dietaryTags.includes(tag) ? "on" : ""}`} onClick={() => actions.toggleDiet(i, tag)}>{tag}</button>
              ))}
            </div>
            <textarea placeholder="Any details we should know…" value={m.dietaryNote}
              onChange={ev => actions.updateMember(i, "dietaryNote", ev.target.value)} />
          </div>
        </div>
      ))}
      <div className="btn-row">
        <button className="btn btn-ghost" onClick={() => actions.patch({ step: 1 })}>Back</button>
        <button className="btn btn-primary" onClick={() => actions.patch({ step: 3 })}>Continue</button>
      </div>
    </div></div></div>
  );
}

function GuestFormStep3({ state, actions }) {
  const d = state.draft, rec = state.currentRecord;
  return (
    <div className="stage"><div className="card"><div className="card-inner">
      <h2>Review &amp; send</h2>
      <p className="lede">Please check everything before sending.</p>
      <StepDots current={3} />
      <div className="summary">
        <div className="srow"><span className="slabel">Email</span><br />{d.contactEmail}</div>
        {d.contactPhone && <div className="srow"><span className="slabel">Phone</span><br />{d.contactPhone}</div>}
      </div>
      <div className="summary">
        {d.members.map(m => {
          const diet = [...m.dietaryTags];
          const dietStr = diet.length ? diet.join(", ") + (m.dietaryNote ? " — " + m.dietaryNote : "") : (m.dietaryNote || "None specified");
          return (
            <div className="srow" key={m.id}>
              <div style={{ fontWeight: 600 }}>{m.name}</div>
              <div className="slabel" style={{ fontSize: 12.5 }}>
                {rec.invitedEvents.map(id => `${eventById(id).name}: ${m.attending[id] ? "Attending" : "Not attending"}`).join(" · ")}
              </div>
              <div className="slabel" style={{ fontSize: 12.5 }}>Dietary: {dietStr}</div>
            </div>
          );
        })}
      </div>
      <div className="field">
        <label>Message for {CONFIG.coupleNames.split("&")[0].trim()} &amp; {CONFIG.coupleNames.split("&")[1]?.trim()} (optional)</label>
        <textarea placeholder="Song requests, well wishes, anything else…" value={d.notes}
          onChange={ev => actions.updateDraft("notes", ev.target.value)} />
      </div>
      <div className="btn-row">
        <button className="btn btn-ghost" onClick={() => actions.patch({ step: 2 })}>Back</button>
        <button className="btn btn-primary" onClick={actions.submitGuestRSVP} disabled={state.loading}>
          {state.loading ? <><span className="spinner" />Sending…</> : (rec.response ? "Update RSVP" : "Send RSVP")}
        </button>
      </div>
    </div></div></div>
  );
}

function GuestConfirm({ state, actions }) {
  const rec = state.currentRecord;
  const showRegistry = registryAccess(rec, state.siteSettings.registry) === "visible";
  const anyYes = rec.response.members.some(m => rec.invitedEvents.some(id => m.attending[id]));
  return (
    <div className="stage"><div className="card"><div className="card-inner confirm-wrap">
      <div className="stamp"><div className="s1">RSVP</div><div className="s2">Confirmed</div></div>
      <h2>Thank you!</h2>
      <p className="lede">{anyYes ? "We can't wait to celebrate with you." : "Thank you for letting us know — you'll be missed."}</p>
      <div className="summary" style={{ textAlign: "left" }}>
        {rec.response.members.map(m => (
          <div className="srow" key={m.id}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>{m.name}</span>
              <span className="slabel">{rec.invitedEvents.filter(id => m.attending[id]).map(id => eventById(id).name).join(", ") || "Not attending"}</span>
            </div>
          </div>
        ))}
      </div>
      {showRegistry && (
        <div className="btn-row" style={{ marginTop: 18 }}>
          <button className="btn btn-primary" onClick={() => actions.patch({ view: "guest-registry" })}>View our gift registry</button>
        </div>
      )}
      <p className="helptext">You can reopen this same link anytime to update your response.</p>
    </div></div></div>
  );
}

function AdminLogin({ state, actions }) {
  const [showPassword, setShowPassword] = useState(false);
  const iconProps = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
  return (
    <div className="login-stage">
      <form className="login-box" onSubmit={e => { e.preventDefault(); actions.submitAdminLogin(); }}>
        <div className="login-icon">
          <svg {...iconProps} width={24} height={24}><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /></svg>
        </div>
        <div className="eyebrow" style={{ color: "var(--gold)" }}>{CONFIG.coupleNames}</div>
        <h2>Admin Sign In</h2>
        <p className="login-sub">Enter the admin password to manage guests, seating and RSVPs.</p>
        <div className={`login-input ${state.adminError ? "has-err" : ""}`}>
          <svg {...iconProps}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          <input type={showPassword ? "text" : "password"} autoComplete="current-password" value={state.adminInput}
            onChange={e => actions.patch({ adminInput: e.target.value })}
            placeholder="Password" aria-label="Admin password"
            aria-invalid={!!state.adminError} aria-describedby={state.adminError ? "admin-login-err" : undefined} />
          <button type="button" className="login-eye" onClick={() => setShowPassword(s => !s)}
            aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>
            {showPassword
              ? <svg {...iconProps}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
              : <svg {...iconProps}><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.6M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="M3 3l18 18" /></svg>}
          </button>
        </div>
        {state.adminError && <div className="login-err" id="admin-login-err" role="alert">{state.adminError}</div>}
        <button type="submit" className="login-submit" disabled={state.loading}>
          {state.loading ? <><span className="spinner" />Checking…</> : "Sign in"}
        </button>
        <button type="button" className="login-back" onClick={actions.exitToPublic}>← Back to the site</button>
      </form>
    </div>
  );
}

function HouseholdEditor({ state, actions }) {
  const d = state.householdDraft;
  const ref = useRef(null);
  // Editing opens in place of the guest's row. Nudge the page only if the
  // form's heading would sit under the sticky dashboard bar or below the screen.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const barBottom = document.querySelector(".admin-topbar")?.getBoundingClientRect().bottom || 0;
    const top = el.getBoundingClientRect().top;
    if (top < barBottom + 8 || top > window.innerHeight - 160) window.scrollBy({ top: top - barBottom - 12, behavior: "smooth" });
  }, [state.editingCode]);
  return (
    <div ref={ref} className="row-card" style={{ padding: 18, marginBottom: state.editingCode ? 12 : 22, borderColor: "var(--sage)" }}>
      <h3 style={{ fontFamily: "var(--display)", fontSize: 20, marginTop: 0 }}>{state.editingCode ? "Edit household" : "Add a household"}</h3>
      <div className="field">
        <label>Household name (optional — auto-filled from guest names)</label>
        <input type="text" value={d.householdName} placeholder="e.g. The Smith Family"
          onChange={e => actions.updateHouseholdField("householdName", e.target.value)} />
      </div>
      {d.members.map((m, i) => (
        <div className="field" key={m.id} style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <label>{i === 0 ? "Guest 1" : `Guest ${i + 1}`}</label>
            <input type="text" value={m.name} placeholder="Guest name" onChange={e => actions.updateHMemberName(i, e.target.value)} />
          </div>
          {d.members.length > 1 && <button className="remove-link" onClick={() => actions.removeHMember(i)}>Remove</button>}
        </div>
      ))}
      <button className="add-member-btn" onClick={actions.addHMember} style={{ marginBottom: 18 }}>+ Add guest to household</button>

      <label style={{ display: "block", fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", fontWeight: 600, color: "var(--ink-soft)", marginBottom: 6 }}>Invited to</label>
      {eventsList().map(ev => (
        <label className="checkbox-row" key={ev.id}>
          <input type="checkbox" checked={d.invitedEvents.includes(ev.id)} onChange={() => actions.toggleHEvent(ev.id)} />
          {ev.name}
        </label>
      ))}
      <label className="checkbox-row">
        <input type="checkbox" checked={d.allowPlusOne} onChange={e => actions.updateHouseholdField("allowPlusOne", e.target.checked)} />
        Allow this household to add an extra guest
      </label>
      <div className="field" style={{ marginTop: 14 }}>
        <label>Contact email (optional)</label>
        <input type="email" value={d.contactEmail} placeholder="name@example.com" autoComplete="off"
          onChange={e => actions.updateHouseholdField("contactEmail", e.target.value)} />
        <div className="helptext">Lets you email this household reminders and updates before they reply. Pre-fills their RSVP form.</div>
      </div>
      <div className="field">
        <label>Contact phone (optional)</label>
        <input type="tel" value={d.contactPhone} placeholder="04xx xxx xxx" autoComplete="off"
          onChange={e => actions.updateHouseholdField("contactPhone", e.target.value)} />
      </div>
      <div className="field">
        <label>Personal note (shown on their RSVP page)</label>
        <textarea placeholder="We're so excited to have you at the ceremony!" value={d.personalNote}
          onChange={e => actions.updateHouseholdField("personalNote", e.target.value)} />
      </div>
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-ghost" onClick={actions.cancelHouseholdDraft}>Cancel</button>
        <button className="btn btn-primary" onClick={actions.saveHousehold} disabled={state.loading}>
          {state.loading ? <><span className="spinner" />Saving…</> : "Save household"}
        </button>
      </div>
    </div>
  );
}

function QrModal({ state, actions }) {
  if (!state.qrModalCode) return null;
  const code = state.qrModalCode;
  const rec = state.guestList[code];
  return (
    <div className="qr-modal-backdrop" onClick={() => actions.patch({ qrModalCode: null })}>
      <div className="qr-modal" onClick={e => e.stopPropagation()}>
        <h3 style={{ fontFamily: "var(--display)", marginTop: 0 }}>{rec.householdName}</h3>
        <img src={qrSrc(code)} alt={`QR code for ${rec.householdName}`} />
        <div className="link-box">{inviteUrl(code)}</div>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button className="btn btn-ghost" onClick={() => actions.copyLink(code)}>Copy link</button>
          <button className="btn btn-primary" onClick={() => actions.patch({ qrModalCode: null })}>Done</button>
        </div>
      </div>
    </div>
  );
}

function AdminGuestList({ state, actions }) {
  const records = Object.entries(state.guestList);
  return (
    <>
      {!state.householdDraft && (
        <button className="btn btn-primary" style={{ marginBottom: 20 }} onClick={actions.startAddHousehold}>+ Add household</button>
      )}
      {state.householdDraft && !state.editingCode && <HouseholdEditor state={state} actions={actions} />}
      {records.length === 0 && !state.householdDraft && (
        <div className="empty-state"><div className="em-ic">✦</div>No households yet — add one to generate its QR code.</div>
      )}
      {records.map(([code, rec]) => {
        const open = !!state.openRows[code];
        const status = !rec.response ? "pending" : (rec.response.members.some(m => rec.invitedEvents.some(id => m.attending[id])) ? "yes" : "no");
        // Edit opens right where the household is, not at the top of the list.
        if (state.householdDraft && state.editingCode === code) return <HouseholdEditor key={code} state={state} actions={actions} />;
        return (
          <div className="row-card" key={code}>
            <div className="row-head" onClick={() => actions.toggleRow(code)}>
              <div>
                <div className="rname">{rec.householdName} <span style={{ color: "var(--ink-soft)", fontWeight: 400 }}>({rec.members.length} guest{rec.members.length > 1 ? "s" : ""})</span></div>
                <div className="rmeta">Invited: {rec.invitedEvents.map(id => eventById(id)?.name).join(", ")} · code {code}</div>
              </div>
              <span className={`pill ${status}`}>{status === "pending" ? "Awaiting reply" : status === "yes" ? "Attending" : "Not attending"}</span>
            </div>
            {open && (
              <div className="row-body">
                {rec.personalNote && <div className="member-detail"><em>Note shown to guest:</em> "{rec.personalNote}"</div>}
                {rec.members.map(m => <div className="member-detail" key={m.id}>{m.name}</div>)}
                {(rec.contactEmail || rec.contactPhone) && <div className="member-detail">Contact (entered by you): {[rec.contactEmail, rec.contactPhone].filter(Boolean).join(" · ")}</div>}
                {rec.response && <div className="member-detail">Contact (from their RSVP): {rec.response.contactEmail} {rec.response.contactPhone ? "· " + rec.response.contactPhone : ""}</div>}
                <div className="row-actions">
                  <button onClick={() => actions.patch({ qrModalCode: code })}>Show QR code</button>
                  <button onClick={() => actions.copyLink(code)}>Copy link</button>
                  <button onClick={() => actions.previewInvite(code)}>Preview as guest</button>
                  <button onClick={() => actions.startEditHousehold(code)}>Edit</button>
                  <button onClick={() => actions.deleteHousehold(code)} style={{ color: "var(--error)" }}>Delete</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      <QrModal state={state} actions={actions} />
    </>
  );
}

// Admin "Email guests": who an email goes to. A household's address is its
// own RSVP email once it has replied, otherwise the contact email the admin
// entered for it (households with neither are skipped and listed).
function recipientEmail(rec) { return rec.response?.contactEmail || rec.contactEmail || ""; }
function emailAudiences() {
  return [
    { id: "all", label: "Everyone", match: () => true },
    { id: "not-replied", label: "Haven't replied yet", match: r => !r.response },
    { id: "replied", label: "Have replied", match: r => !!r.response },
    ...eventsList().flatMap(ev => [
      { id: `invited:${ev.id}`, label: `Invited — ${eventShortName(ev)}`, match: r => r.invitedEvents.includes(ev.id) },
      { id: `attending:${ev.id}`, label: `Attending — ${eventShortName(ev)}`, match: r => !!r.response && r.invitedEvents.includes(ev.id) && r.response.members.some(m => m.attending?.[ev.id]) },
    ]),
  ];
}
// Reminder emails only ever go to households that haven't replied.
function reminderAudiences() {
  return [
    { id: "not-replied", label: "Everyone who hasn't replied", match: r => !r.response },
    ...eventsList().map(ev => ({ id: `not-replied:${ev.id}`, label: `Not replied — ${eventShortName(ev)}`, match: r => !r.response && r.invitedEvents.includes(ev.id) })),
  ];
}
// Must match EMAIL_BATCH_SIZE in functions/api/admin.js (the server rejects larger batches).
const EMAIL_BATCH_SIZE = 10;
// Gmail (via the Apps Script relay) allows roughly 100 recipients a day on a personal account.
const GMAIL_DAILY_LIMIT = 100;

function EmailSendStatus({ state, actions, retryPayload }) {
  if (state.emailProgress) {
    const { done, total } = state.emailProgress;
    return (
      <div className="email-status" role="status">
        <div>Sending… {done} of {total}</div>
        <div className="headcount-bar"><div style={{ width: `${Math.round((done / total) * 100)}%` }} /></div>
        <div className="helptext">Keep this page open until it finishes.</div>
      </div>
    );
  }
  const r = state.emailResult;
  if (!r) return null;
  return (
    <div className="email-status" role="status">
      <div><strong>Sent to {r.sent} household{r.sent === 1 ? "" : "s"}.</strong>{r.failed.length ? ` ${r.failed.length} didn't go through:` : ""}</div>
      {r.failed.length > 0 && (
        <>
          <ul className="email-list">
            {r.failed.map(f => <li key={f.code}>{state.guestList[f.code]?.householdName || f.code}{f.reason === "no email" ? " — no email on file" : f.reason === "already replied" ? " — replied in the meantime, so skipped" : ""}</li>)}
          </ul>
          {r.failed.some(f => f.status === "failed") && retryPayload && (
            <button className="btn btn-ghost" style={{ marginTop: 8 }} disabled={state.emailSending}
              onClick={() => actions.sendGuestEmails(r.failed.filter(f => f.status === "failed").map(f => f.code), retryPayload)}>Retry the ones that failed</button>
          )}
        </>
      )}
    </div>
  );
}

function EmailGuestsPanel({ state, actions }) {
  const reminder = state.emailKind === "reminder";
  useEffect(() => { actions.loadEmailStatus(); }, []);
  const left = state.emailStatus?.remaining;
  return (
    <div className="row-card email-panel">
      <div className="email-panel-head">
        <h3>Email guests</h3>
        {Number.isFinite(left) && <span className={`email-quota ${left < 10 ? "low" : ""}`}>{left} email{left === 1 ? "" : "s"} left today</span>}
      </div>
      <div className="segmented" role="tablist" aria-label="Email type">
        <button role="tab" aria-selected={!reminder} className={!reminder ? "on" : ""} disabled={state.emailSending}
          onClick={() => actions.patch({ emailKind: "update", emailResult: null })}>Update</button>
        <button role="tab" aria-selected={reminder} className={reminder ? "on" : ""} disabled={state.emailSending}
          onClick={() => actions.patch({ emailKind: "reminder", emailResult: null })}>RSVP reminder</button>
      </div>
      {reminder ? <ReminderEmailForm state={state} actions={actions} /> : <UpdateEmailForm state={state} actions={actions} />}
    </div>
  );
}

function AudienceSummary({ state, withEmail, noEmail, skippedLabel = "no email" }) {
  const left = state.emailStatus?.remaining;
  const known = Number.isFinite(left);
  return (
    <>
      <div className="email-summary">
        <strong>{withEmail.length}</strong> household{withEmail.length === 1 ? "" : "s"} will receive this
        {noEmail.length > 0 && <> · {noEmail.length} {noEmail.length === 1 ? "has" : "have"} {skippedLabel} and will be skipped</>}
      </div>
      {noEmail.length > 0 && (
        <details className="email-skipped">
          <summary>Show who'll be skipped</summary>
          <ul className="email-list">{noEmail.map(([code, r]) => <li key={code}>{r.householdName}</li>)}</ul>
        </details>
      )}
      {known ? withEmail.length > left && (
        <div className="settings-warn">Gmail can only send {left} more email{left === 1 ? "" : "s"} today — {withEmail.length - left} of these won't go through. Use "Retry" tomorrow for any that don't.</div>
      ) : withEmail.length > GMAIL_DAILY_LIMIT && (
        <div className="settings-warn">Gmail only sends to about {GMAIL_DAILY_LIMIT} people a day — some of these may fail. Use "Retry" tomorrow for any that do.</div>
      )}
    </>
  );
}

function ReminderEmailForm({ state, actions }) {
  const audiences = reminderAudiences();
  const aud = audiences.find(a => a.id === state.reminderAudience) || audiences[0];
  const matched = Object.entries(state.guestList).filter(([, r]) => aud.match(r));
  const withEmail = matched.filter(([, r]) => recipientEmail(r));
  const noEmail = matched.filter(([, r]) => !recipientEmail(r));
  const payload = { kind: "reminder", subject: state.reminderSubject.trim(), message: state.reminderNote.trim() };
  const deadlines = state.siteSettings.deadlines || {};
  return (
    <>
      <p className="settings-help">
        A personal nudge to households that haven't replied. Each one gets its own event list with the reply-by dates from
        Settings{Object.keys(deadlines).length === 0 ? " (none set yet)" : ""}, and an "Open your invitation" button that
        goes straight to their RSVP. Anyone who replies before you send is skipped automatically.
      </p>
      <div className="field">
        <label htmlFor="reminder-audience">Send to</label>
        <select id="reminder-audience" className="settings-input" value={aud.id} disabled={state.emailSending}
          onChange={e => actions.patch({ reminderAudience: e.target.value, emailResult: null })}>
          {audiences.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <AudienceSummary state={state} withEmail={withEmail} noEmail={noEmail} />
      </div>
      <div className="field">
        <label htmlFor="reminder-subject">Subject</label>
        <input id="reminder-subject" className="settings-input" type="text" maxLength={200} value={state.reminderSubject}
          onChange={e => actions.patch({ reminderSubject: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="reminder-note">Personal note (optional)</label>
        <textarea id="reminder-note" className="settings-input" maxLength={2000} value={state.reminderNote} placeholder="e.g. We're finalising numbers with the venue soon!"
          onChange={e => actions.patch({ reminderNote: e.target.value })} />
      </div>
      <button className="btn btn-primary email-send" disabled={state.emailSending || withEmail.length === 0 || !payload.subject}
        onClick={() => actions.sendGuestEmails(withEmail.map(([code]) => code), payload)}>
        {state.emailSending ? <><span className="spinner" />Sending…</> : `Send reminder to ${withEmail.length} household${withEmail.length === 1 ? "" : "s"}`}
      </button>
      <EmailSendStatus state={state} actions={actions} retryPayload={payload} />
    </>
  );
}

function UpdateEmailForm({ state, actions }) {
  const audiences = emailAudiences();
  const aud = audiences.find(a => a.id === state.emailAudience) || audiences[0];
  const matched = Object.entries(state.guestList).filter(([, r]) => aud.match(r));
  const withEmail = matched.filter(([, r]) => recipientEmail(r));
  const noEmail = matched.filter(([, r]) => !recipientEmail(r));
  const payload = { kind: "update", subject: state.emailSubject.trim(), message: state.emailMessage.trim() };
  return (
    <>
      <p className="settings-help">
        Send an update to a group of households. Households that have replied get it at their RSVP email; the rest at the
        contact email you entered for them on the Guest List.
      </p>
      <div className="field">
        <label htmlFor="email-audience">Send to</label>
        <select id="email-audience" className="settings-input" value={aud.id} disabled={state.emailSending}
          onChange={e => actions.patch({ emailAudience: e.target.value, emailResult: null })}>
          {audiences.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <AudienceSummary state={state} withEmail={withEmail} noEmail={noEmail} />
      </div>
      <div className="field">
        <label htmlFor="email-subject">Subject</label>
        <input id="email-subject" className="settings-input" type="text" maxLength={200} value={state.emailSubject} placeholder="An update from us"
          onChange={e => actions.patch({ emailSubject: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="email-message">Message</label>
        <textarea id="email-message" className="settings-input" maxLength={5000} value={state.emailMessage} placeholder="Write your update here…" style={{ minHeight: 130 }}
          onChange={e => actions.patch({ emailMessage: e.target.value })} />
      </div>
      <button className="btn btn-primary email-send" disabled={state.emailSending || withEmail.length === 0 || !payload.subject || !payload.message}
        onClick={() => actions.sendGuestEmails(withEmail.map(([code]) => code), payload)}>
        {state.emailSending ? <><span className="spinner" />Sending…</> : `Send to ${withEmail.length} household${withEmail.length === 1 ? "" : "s"}`}
      </button>
      <EmailSendStatus state={state} actions={actions} retryPayload={payload} />
    </>
  );
}

function AdminResponses({ state, actions }) {
  const all = state.guestList;
  let records = Object.entries(all);
  const q = state.adminSearch.trim().toLowerCase();
  if (q) records = records.filter(([code, rec]) => (rec.householdName + " " + rec.members.map(m => m.name).join(" ")).toLowerCase().includes(q));

  let totalHouseholds = Object.keys(all).length, responded = 0, totalGuests = 0;
  const eventCounts = {}; eventsList().forEach(e => (eventCounts[e.id] = { yes: 0 }));
  const dietaryCounts = {};
  Object.values(all).forEach(rec => {
    totalGuests += rec.members.length;
    if (rec.response) {
      responded++;
      rec.response.members.forEach(m => {
        rec.invitedEvents.forEach(id => { if (m.attending[id]) eventCounts[id].yes++; });
        (m.dietaryTags || []).forEach(t => (dietaryCounts[t] = (dietaryCounts[t] || 0) + 1));
      });
    }
  });
  const dietSummary = Object.keys(dietaryCounts).length ? Object.entries(dietaryCounts).map(([k, v]) => `${k}: ${v}`).join("  ·  ") : "None recorded yet";

  return (
    <>
      <div className="stat-grid">
        <div className="stat-card"><div className="num">{totalHouseholds}</div><div className="lbl">Households invited</div></div>
        <div className="stat-card"><div className="num">{responded}</div><div className="lbl">Responded</div></div>
        <div className="stat-card"><div className="num">{totalGuests}</div><div className="lbl">Total guests</div></div>
        {eventsList().map(ev => (
          <div className="stat-card" key={ev.id}><div className="num">{eventCounts[ev.id].yes}</div><div className="lbl">{ev.name} — attending</div></div>
        ))}
      </div>
      <div className="summary" style={{ marginBottom: 22 }}><strong style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: ".08em", color: "var(--ink-soft)" }}>Dietary summary&nbsp; </strong>{dietSummary}</div>
      <EmailGuestsPanel state={state} actions={actions} />
      <div className="admin-controls">
        <input type="text" placeholder="Search by name…" value={state.adminSearch} onChange={e => actions.patch({ adminSearch: e.target.value })} />
        <button className="btn btn-ghost" style={{ flex: "none" }} onClick={actions.exportCSV}>Export CSV</button>
      </div>
      {records.length === 0 && <div className="empty-state"><div className="em-ic">✦</div>No RSVPs match yet.</div>}
      {records.map(([code, rec]) => {
        const open = !!state.openRows["r" + code];
        const status = !rec.response ? "pending" : (rec.response.members.some(m => rec.invitedEvents.some(id => m.attending[id])) ? "yes" : "no");
        return (
          <div className="row-card" key={code}>
            <div className="row-head" onClick={() => actions.patch({ openRows: { ...state.openRows, ["r" + code]: !open } })}>
              <div>
                <div className="rname">{rec.householdName}</div>
                <div className="rmeta">{rec.response ? rec.response.contactEmail : "No response yet"} {rec.response?.submittedAt ? "· " + new Date(rec.response.submittedAt).toLocaleDateString() : ""}</div>
              </div>
              <span className={`pill ${status}`}>{status === "pending" ? "Awaiting reply" : status === "yes" ? "Attending" : "Not attending"}</span>
            </div>
            {open && (
              <div className="row-body">
                {(rec.response ? rec.response.members : rec.members).map(m => (
                  <div className="member-detail" key={m.id || m.name}>
                    <strong>{m.name}</strong><br />
                    {rec.response
                      ? rec.invitedEvents.map(id => `${eventById(id).name}: ${m.attending[id] ? "Yes" : "No"}`).join("  ·  ")
                      : rec.invitedEvents.map(id => eventById(id).name).join(", ") + " — awaiting reply"}
                    {rec.response && <><br />Dietary: {(m.dietaryTags || []).join(", ") || "—"}{m.dietaryNote ? " — " + m.dietaryNote : ""}</>}
                  </div>
                ))}
                {rec.response?.notes && <div className="member-detail"><em>Message:</em> {rec.response.notes}</div>}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/* =========================================================
   SEAT MAP
   Canvas-drawn reception floor plan. Logical coordinate space
   is fixed at LW x LH regardless of on-screen size — the canvas
   is rendered at that resolution (scaled for devicePixelRatio)
   and stretched to fit its container via CSS, so all hit-testing
   and drag math works in the same fixed units as the drawing.
   ========================================================= */
const SEAT_PALETTE = ["#A9814C", "#6E7F63", "#C98F86", "#57654E", "#B6503F", "#8A6636"];
function colorForIndex(i) { return SEAT_PALETTE[i % SEAT_PALETTE.length]; }
const SEAT_GRID = 50; // floor-plan units — also the spacing of the faint background dot grid, so the two visibly agree
function snapToGrid(v) { return Math.round(v / SEAT_GRID) * SEAT_GRID; }
function snapClamp(v, min, max) { return snapToGrid(clamp(v, min, max)); }
function hexWithAlpha(hex, alpha) {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16), g = parseInt(h.substring(2, 4), 16), b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function seatToLogical(e, canvas, room = DEFAULT_ROOM) {
  const rect = canvas.getBoundingClientRect();
  const evt = e.touches && e.touches[0] ? e.touches[0] : e;
  return {
    x: (evt.clientX - rect.left) * (room.w / rect.width),
    y: (evt.clientY - rect.top) * (room.h / rect.height)
  };
}
function hitTestTable(tables, x, y) {
  for (let i = tables.length - 1; i >= 0; i--) {
    const t = tables[i];
    // Into the table's own frame, so rotated tables hit-test on their real outline.
    const a = -tableAngle(t), rx = x - t.x, ry = y - t.y;
    const dx = rx * Math.cos(a) - ry * Math.sin(a), dy = rx * Math.sin(a) + ry * Math.cos(a);
    const { w, h, round } = tableDims(t);
    if (round) {
      if ((dx * dx) / ((w / 2) * (w / 2)) + (dy * dy) / ((h / 2) * (h / 2)) <= 1) return t;
    } else if (Math.abs(dx) <= w / 2 && Math.abs(dy) <= h / 2) return t;
  }
  return null;
}
// Floor objects (bar, doors, walls...): geometry shared by drawing and hit-testing.
function triSign(p1, p2, p3) { return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]); }
function pointInTriangle(px, py, pts) {
  const p = [px, py];
  const d1 = triSign(p, pts[0], pts[1]), d2 = triSign(p, pts[1], pts[2]), d3 = triSign(p, pts[2], pts[0]);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0, hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}
function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
const FLOOR_ITEM_NAMES = {
  circle: "circle", rect: "rectangle", triangle: "triangle", line: "wall / barrier", fireplace: "fireplace",
  stairs: "stairs", curtain: "curtains", window: "window", pillar: "pillar", post: "timber post"
};

// Returns null (no hit), "body" (move the whole shape), or for lines "p1"/"p2"
// (drag just that endpoint) so a wall/barrier can be stretched, not just moved.
function hitTestObject(o, x, y, room) {
  if (isLineObject(o)) {
    if (Math.hypot(x - o.x, y - o.y) <= 10) return "p1";
    if (Math.hypot(x - o.x2, y - o.y2) <= 10) return "p2";
    return pointToSegmentDistance(x, y, o.x, o.y, o.x2, o.y2) <= 8 ? "body" : null;
  }
  const dx = x - o.x, dy = y - o.y;
  if (o.type === "fireplace" || o.type === "stairs") {
    // Rotate the point into the item's own frame, then test its w×d footprint.
    const { w, d } = featureDims(o), a = featureAngle(o, room) - Math.PI / 2;
    const lx = dx * Math.cos(-a) - dy * Math.sin(-a), ly = dx * Math.sin(-a) + dy * Math.cos(-a);
    return Math.abs(lx) <= w / 2 && Math.abs(ly) <= d / 2 ? "body" : null;
  }
  if (o.type === "circle" || o.type === "pillar") return dx * dx + dy * dy <= (o.size / 2) * (o.size / 2) ? "body" : null;
  if (o.type === "triangle") return pointInTriangle(x, y, triangleVertices(o)) ? "body" : null;
  return Math.abs(dx) <= o.size / 2 && Math.abs(dy) <= objectDepth(o) / 2 ? "body" : null; // rect (width × depth)
}
function hitTestObjects(objects, x, y, room) {
  for (let i = objects.length - 1; i >= 0; i--) {
    const handle = hitTestObject(objects[i], x, y, room);
    if (handle) return { object: objects[i], handle };
  }
  return null;
}
function fitSeatTransform(tables, room = DEFAULT_ROOM) {
  const { w: RW, h: RH } = roomOf(room);
  if (!tables.length) return { panX: 0, panY: 0, zoom: 1 };
  const pad = 70;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  tables.forEach(t => {
    const half = t.size / 2;
    minX = Math.min(minX, t.x - half); maxX = Math.max(maxX, t.x + half);
    minY = Math.min(minY, t.y - half); maxY = Math.max(maxY, t.y + half);
  });
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const boxW = Math.max(1, maxX - minX), boxH = Math.max(1, maxY - minY);
  const zoom = clamp(Math.min(RW / boxW, RH / boxH), 0.6, 2.5);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return { zoom, panX: RW / 2 - cx * zoom, panY: RH / 2 - cy * zoom };
}
function zoomSeatTransform(t, factor, room = DEFAULT_ROOM) {
  const { w: RW, h: RH } = roomOf(room);
  const zoom = clamp((t.zoom || 1) * factor, 0.5, 3);
  const cx = (RW / 2 - (t.panX || 0)) / (t.zoom || 1);
  const cy = (RH / 2 - (t.panY || 0)) / (t.zoom || 1);
  return { zoom, panX: RW / 2 - cx * zoom, panY: RH / 2 - cy * zoom };
}

// Draws one frame into an already-transformed ctx (translated/scaled to the
// current pan/zoom) in floor-plan units. Shared by the live canvas and the
// PNG export so the two can never visually drift apart.
function drawFloorPlan(ctx, opts) {
  const {
    tables, objects, editable, selectedTableId, selectedObjectId, groupSelection = null,
    occupancy, occupiedSeats, highlightColors, highlightSeatIndices, zoom = 1, showGrid = true, dimOthers = false, chairColor = null,
    room = DEFAULT_ROOM, showScale = false
  } = opts;
  const { w: SEAT_LW, h: SEAT_LH } = roomOf(room);

  if (showGrid) {
    const dotGrid = new Path2D();
    for (let gx = SEAT_GRID; gx < SEAT_LW; gx += SEAT_GRID) {
      for (let gy = SEAT_GRID; gy < SEAT_LH; gy += SEAT_GRID) {
        dotGrid.moveTo(gx + 1.6, gy);
        dotGrid.arc(gx, gy, 1.6, 0, Math.PI * 2);
      }
    }
    ctx.fillStyle = "rgba(169,129,76,.18)";
    ctx.fill(dotGrid);
  }

  ctx.strokeStyle = "rgba(169,129,76,.4)";
  ctx.lineWidth = 2 / zoom;
  ctx.strokeRect(10, 10, SEAT_LW - 20, SEAT_LH - 20);
  if (showScale) {
    // A 5 m scale bar in the bottom-left corner (2 m in a small room).
    const m = SEAT_LW >= 700 ? 5 : 2, len = m * UNITS_PER_M, x0 = 24, y0 = SEAT_LH - 24;
    ctx.save();
    ctx.strokeStyle = "rgba(74,81,72,.75)"; ctx.lineWidth = 2; ctx.beginPath();
    ctx.moveTo(x0, y0 - 5); ctx.lineTo(x0, y0); ctx.lineTo(x0 + len, y0); ctx.lineTo(x0 + len, y0 - 5); ctx.stroke();
    ctx.fillStyle = "rgba(74,81,72,.9)"; ctx.font = "600 11px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    ctx.fillText(`${m} m`, x0 + len / 2, y0 - 4);
    ctx.restore();
  }

  // Floor objects draw first (background layer) so tables visually sit on top of them.
  // Several things selected (desktop): each gets the selected outline; a wall's end handles only
  // show when it's selected on its own.
  const groupT = new Set(groupSelection?.tables || []), groupO = new Set(groupSelection?.objects || []);
  objects.forEach(o => {
    const isSelected = editable && (selectedObjectId === o.id || groupO.has(o.id));
    const showHandles = editable && selectedObjectId === o.id;
    ctx.save();
    if (o.type === "window") {
      // Architect's window symbol: a framed strip with the glazing line down the middle.
      const dx = o.x2 - o.x, dy = o.y2 - o.y, L = Math.hypot(dx, dy) || 1;
      ctx.translate(o.x, o.y); ctx.rotate(Math.atan2(dy, dx));
      ctx.fillStyle = "#EEF3F1"; ctx.strokeStyle = isSelected ? "#6E7F63" : (o.color || "#3A3F37"); ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.fillRect(0, -5, L, 10); ctx.strokeRect(0, -5, L, 10);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(L, 0); ctx.lineWidth = 1; ctx.stroke();
      for (let k = 1; k < Math.max(2, Math.round(L / 45)); k++) { const x = (L * k) / Math.max(2, Math.round(L / 45)); ctx.beginPath(); ctx.moveTo(x, -5); ctx.lineTo(x, 5); ctx.stroke(); }
      if (showHandles) [[0, 0], [L, 0]].forEach(([px, py]) => { ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fillStyle = "#6E7F63"; ctx.fill(); });
      if (o.label) {
        ctx.rotate(-Math.atan2(dy, dx));
        ctx.fillStyle = "#202B22"; ctx.font = "600 12px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(o.label, dx / 2 - (dy / L) * 18, dy / 2 + (dx / L) * 18);
      }
    } else if (o.type === "post") {
      // A square timber post seen from above.
      const h = o.size / 2;
      ctx.translate(o.x, o.y);
      ctx.fillStyle = o.color || "#8A6A48"; ctx.strokeStyle = isSelected ? "#6E7F63" : "rgba(43,32,20,.7)"; ctx.lineWidth = isSelected ? 3 : 1.5;
      ctx.fillRect(-h, -h, h * 2, h * 2); ctx.strokeRect(-h, -h, h * 2, h * 2);
      ctx.strokeStyle = "rgba(255,255,255,.25)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(-h, -h); ctx.lineTo(h, h); ctx.moveTo(h, -h); ctx.lineTo(-h, h); ctx.stroke();
      if (o.label) { ctx.fillStyle = "#202B22"; ctx.font = "600 12px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillText(o.label, 0, h + 5); }
    } else if (o.type === "curtain") {
      // A soft wavy drape line on its rail.
      const dx = o.x2 - o.x, dy = o.y2 - o.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
      ctx.strokeStyle = isSelected ? "#6E7F63" : (o.color || "#B9776E"); ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      for (let i = 0; i <= Math.ceil(L / 2); i++) {
        const t = Math.min(1, (i * 2) / L), w = Math.sin(t * L / 14 * Math.PI * 2) * 4;
        const px = o.x + dx * t + nx * w, py = o.y + dy * t + ny * w;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.stroke();
      ctx.strokeStyle = "#6B4A2E"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(o.x - nx * 6, o.y - ny * 6); ctx.lineTo(o.x2 - nx * 6, o.y2 - ny * 6); ctx.stroke();
      if (o.label) {
        ctx.fillStyle = "#202B22"; ctx.font = "600 12px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(o.label, (o.x + o.x2) / 2 + nx * 18, (o.y + o.y2) / 2 + ny * 18);
      }
    } else if (o.type === "pillar") {
      // A round column seen from above: its base ring with the shaft inside.
      const r = o.size / 2;
      ctx.translate(o.x, o.y);
      ctx.fillStyle = "#CFC6B6"; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = isSelected ? "#6E7F63" : "#8F8576"; ctx.lineWidth = isSelected ? 3 : 1.5; ctx.stroke();
      ctx.fillStyle = o.color || "#E4DDD0"; ctx.beginPath(); ctx.arc(0, 0, r * 0.68, 0, Math.PI * 2); ctx.fill(); ctx.lineWidth = 1; ctx.stroke();
      if (o.label) {
        ctx.fillStyle = "#202B22"; ctx.font = "600 12px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top";
        ctx.fillText(o.label, 0, r + 5);
      }
    } else if (o.type === "fireplace" || o.type === "stairs") {
      // Rotated footprint drawings (see featureDims/featureAngle).
      const { w, d } = featureDims(o), a = featureAngle(o, room);
      ctx.translate(o.x, o.y); ctx.rotate(a - Math.PI / 2);
      if (o.type === "fireplace") {
        ctx.fillStyle = "#E4DDD0"; ctx.strokeStyle = isSelected ? "#6E7F63" : "#8F8576"; ctx.lineWidth = isSelected ? 3 : 1.5;
        roundRectPath(ctx, -w / 2, -d / 2, w, d * 0.62, 3); ctx.fill(); ctx.stroke();              // chimney breast + surround
        ctx.fillStyle = "#CFC6B6"; roundRectPath(ctx, -w * 0.4, d * 0.12, w * 0.8, d * 0.38, 2); ctx.fill(); ctx.stroke(); // hearth
        ctx.fillStyle = "#3A2E26"; ctx.fillRect(-w * 0.26, -d * 0.12, w * 0.52, d * 0.24);          // firebox, open to the hearth
        ctx.fillStyle = "#E8893A"; ctx.beginPath();                                                  // flame
        ctx.moveTo(0, d * 0.02); ctx.bezierCurveTo(d * 0.14, d * 0.12, d * 0.08, d * 0.2, 0, d * 0.2); ctx.bezierCurveTo(-d * 0.08, d * 0.2, -d * 0.14, d * 0.12, 0, d * 0.02); ctx.fill();
      } else {
        const n = 8;
        ctx.fillStyle = "rgba(216,200,165,.35)"; ctx.strokeStyle = isSelected ? "#6E7F63" : "rgba(74,81,72,.6)"; ctx.lineWidth = isSelected ? 3 : 1.5;
        roundRectPath(ctx, -w / 2, -d / 2, w, d, 2); ctx.fill(); ctx.stroke();
        ctx.lineWidth = 1; ctx.strokeStyle = "rgba(74,81,72,.45)";
        for (let i = 1; i < n; i++) { const y = -d / 2 + (d * i) / n; ctx.beginPath(); ctx.moveTo(-w / 2, y); ctx.lineTo(w / 2, y); ctx.stroke(); }
        ctx.strokeStyle = "#202B22"; ctx.fillStyle = "#202B22"; ctx.lineWidth = 2;                  // "up" arrow
        ctx.beginPath(); ctx.moveTo(0, -d * 0.36); ctx.lineTo(0, d * 0.34); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, d * 0.42); ctx.lineTo(-6, d * 0.3); ctx.lineTo(6, d * 0.3); ctx.closePath(); ctx.fill();
      }
      if (o.label) {
        ctx.setTransform(ctx.getTransform().rotateSelf(0, 0, -(a - Math.PI / 2) * 180 / Math.PI));
        ctx.fillStyle = "#202B22"; ctx.font = "600 12px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        const off = (o.type === "fireplace" ? d / 2 + 12 : -d / 2 - 12);
        ctx.fillText(o.label, Math.cos(a) * off, Math.sin(a) * off);
      }
    } else if (o.type === "line") {
      ctx.strokeStyle = isSelected ? "#6E7F63" : "#3A3F37";
      ctx.lineWidth = isSelected ? 7 : 5;
      ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x2, o.y2); ctx.stroke();
      if (showHandles) {
        [[o.x, o.y], [o.x2, o.y2]].forEach(([px, py]) => {
          ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2);
          ctx.fillStyle = "#6E7F63"; ctx.fill();
        });
      }
      if (o.label) {
        ctx.fillStyle = "#202B22";
        ctx.font = "600 12px 'Work Sans', sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(o.label, (o.x + o.x2) / 2, (o.y + o.y2) / 2 - 8);
      }
    } else {
      ctx.translate(o.x, o.y);
      ctx.fillStyle = o.color ? hexWithAlpha(o.color, 0.75) : "rgba(216,200,165,.4)";
      ctx.strokeStyle = isSelected ? "#6E7F63" : "rgba(74,81,72,.5)";
      ctx.lineWidth = isSelected ? 3 : 1.5;
      if (o.type === "circle") {
        ctx.beginPath(); ctx.arc(0, 0, o.size / 2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else if (o.type === "triangle") {
        const pts = triangleVertices(o);
        ctx.beginPath();
        pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px - o.x, py - o.y) : ctx.lineTo(px - o.x, py - o.y)));
        ctx.closePath(); ctx.fill(); ctx.stroke();
      } else {
        const d = objectDepth(o);
        roundRectPath(ctx, -o.size / 2, -d / 2, o.size, d, 4); ctx.fill(); ctx.stroke();
        // Selected on its own: a corner handle to drag it bigger or smaller (see SeatingCanvas).
        if (showHandles) { ctx.fillStyle = "#6E7F63"; ctx.fillRect(o.size / 2 - 6, d / 2 - 6, 12, 12); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(o.size / 2 - 6, d / 2 - 6, 12, 12); }
      }
      if (o.label) {
        ctx.fillStyle = o.color ? textColorOn(o.color) : "#202B22";
        ctx.font = "600 12px 'Work Sans', sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(o.label, 0, 0);
      }
    }
    ctx.restore();
  });

  tables.forEach(t => {
    const isSelected = editable && (selectedTableId === t.id || groupT.has(t.id));
    const hlColor = !editable && highlightColors ? highlightColors[t.id] : null;
    // "Find my seat" always highlights the guest's own table(s), so any other
    // table is fair game to mute — otherwise one that happens to clip the
    // edge of that tightly-zoomed crop reads as an unexplained blank white
    // shape instead of clearly-someone-else's-table. Venue display leaves
    // dimOthers off: it's meant to show the whole room clearly at all times.
    const dim = dimOthers && !hlColor;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(tableAngle(t)); // body and chairs turn with the table; the name below stays upright
    ctx.lineWidth = hlColor ? 4 : (isSelected ? 3 : 1.5);
    ctx.strokeStyle = hlColor || (isSelected ? "#6E7F63" : dim ? "rgba(216,200,165,.55)" : "#D8C8A5");
    ctx.fillStyle = hlColor ? hexWithAlpha(hlColor, 0.2) : dim ? "rgba(216,200,165,.25)" : (t.color || "#ffffff");
    if (hlColor) { ctx.shadowColor = hlColor; ctx.shadowBlur = 18; }

    const dims = tableDims(t);
    if (dims.round) {
      ctx.beginPath(); ctx.ellipse(0, 0, dims.w / 2, dims.h / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else {
      roundRectPath(ctx, -dims.w / 2, -dims.h / 2, dims.w, dims.h, 6); ctx.fill(); ctx.stroke();
    }
    ctx.shadowBlur = 0;

    const occSet = occupiedSeats ? occupiedSeats[t.id] : null;
    const hlSet = highlightSeatIndices ? highlightSeatIndices[t.id] : null;
    getSeatPositionsLocal(t).forEach((pos, i) => {
      const isFilled = occSet && occSet.has(i);
      const isHlSeat = hlSet && hlSet.has(i);
      const seatR = isHlSeat ? 8 : 4;
      ctx.beginPath(); ctx.arc(pos.x, pos.y, seatR, 0, Math.PI * 2);
      if (isHlSeat) {
        ctx.fillStyle = hlColor; ctx.shadowColor = hlColor; ctx.shadowBlur = 10; ctx.fill(); ctx.shadowBlur = 0;
      } else if (isFilled) {
        ctx.fillStyle = "rgba(74,81,72,.6)"; ctx.fill();
      } else {
        ctx.fillStyle = "#FBF7EF"; ctx.fill();
        const chair = t.chairColor || chairColor;
        ctx.lineWidth = chair ? 1.8 : 1.2; ctx.strokeStyle = chair ? hexWithAlpha(chair, 0.85) : "rgba(74,81,72,.35)"; ctx.stroke();
      }
    });

    ctx.rotate(-tableAngle(t));
    // With a seat counter, the name moves up a little and the counter sits
    // inside the table beneath it — below the table it collided with the
    // bottom chair (chairs are drawn 12 units outside the edge).
    ctx.fillStyle = t.color && !hlColor && !dim ? textColorOn(t.color) : "#202B22";
    ctx.font = "600 15px 'Work Sans', sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(t.label, 0, occupancy ? -7 : 0);

    if (occupancy) {
      const count = occupancy[t.id] || 0;
      ctx.font = "600 11px 'Work Sans', sans-serif";
      ctx.fillStyle = count > t.capacity ? "#B6503F" : t.color && textColorOn(t.color) !== "#202B22" ? "#E4EBDF" : "#57654E";
      ctx.fillText(`${count}/${t.capacity}`, 0, 10);
    }
    ctx.restore();
  });
}

// Renders the current floor plan to a labeled PNG and triggers a download —
// something the couple can hand to a venue or caterer, so it deliberately
// shows table capacity/occupancy (useful for a headcount) but not the grid
// (a snap aid, not something a venue needs to see) or any selection state.
// One level of the plan. On a loft (currentLevel set) the ground floor shows faintly underneath
// for reference and everything outside the loft is washed out; on the ground floor each loft is a
// dashed outline marked "… above". Shared by the live canvas, guests' Find My Seat and the PNG export.
function drawLevelView(ctx, opts) {
  const { levels = [], currentLevel = null, ghostTables = [], ghostObjects = [], room = DEFAULT_ROOM, zoom = 1, editable = false, levelPreview = null } = opts;
  const R = roomOf(room);
  const loft = currentLevel && (levelPreview || currentLevel);
  if (loft) {
    ctx.save(); ctx.globalAlpha = 0.22;
    drawFloorPlan(ctx, { tables: ghostTables, objects: ghostObjects, editable: false, room, zoom, showGrid: false, chairColor: opts.chairColor });
    ctx.restore();
    ctx.save();
    ctx.fillStyle = "rgba(244,239,227,.8)";
    ctx.beginPath(); ctx.rect(0, 0, R.w, R.h); ctx.rect(loft.x, loft.y, loft.w, loft.h); ctx.fill("evenodd");
    ctx.fillStyle = "rgba(169,129,76,.05)"; ctx.fillRect(loft.x, loft.y, loft.w, loft.h);
    ctx.restore();
  }
  drawFloorPlan(ctx, { ...opts, showGrid: loft ? false : opts.showGrid });
  for (const l of levels) {
    const on = !!loft && l.id === currentLevel.id;
    if (loft && !on) continue;
    const r = on ? loft : l;
    ctx.save();
    ctx.setLineDash(on ? [] : [9, 6]);
    ctx.strokeStyle = on ? "#A9814C" : "rgba(169,129,76,.9)"; ctx.lineWidth = (on ? 2.5 : 2) / zoom;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
    const grip = on && editable;
    const text = on ? l.name : `${l.name} above`;
    ctx.font = "600 12px 'Work Sans', sans-serif";
    const tx = r.x + 6 + (grip ? 28 : 0), tw = ctx.measureText(text).width + 14;
    ctx.fillStyle = on ? "#A9814C" : "rgba(251,247,239,.95)"; ctx.fillRect(tx, r.y + 6, tw, 20);
    if (!on) { ctx.strokeStyle = "rgba(169,129,76,.9)"; ctx.lineWidth = 1; ctx.strokeRect(tx, r.y + 6, tw, 20); }
    ctx.fillStyle = on ? "#fff" : "#7A5B21"; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(text, tx + 7, r.y + 16.5);
    if (grip) {
      // Move grip (top-left) and resize handle (bottom-right): see SeatingCanvas.
      ctx.fillStyle = "#A9814C"; ctx.fillRect(r.x + 6, r.y + 6, 22, 20);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.6; ctx.beginPath();
      const cx = r.x + 17, cy = r.y + 16;
      ctx.moveTo(cx - 6, cy); ctx.lineTo(cx + 6, cy); ctx.moveTo(cx, cy - 6); ctx.lineTo(cx, cy + 6); ctx.stroke();
      ctx.fillStyle = "#A9814C"; ctx.fillRect(r.x + r.w - 16, r.y + r.h - 16, 14, 14);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(r.x + r.w - 16, r.y + r.h - 16, 14, 14);
    }
    ctx.restore();
  }
}
// Where a loft's move grip and resize handle are (plan units), for hit-testing.
const loftGripAt = l => ({ x: l.x + 17, y: l.y + 16 });
const loftResizeAt = l => ({ x: l.x + l.w - 9, y: l.y + l.h - 9 });

function exportFloorPlanPNG(tables, objects, occupancy, title, chairColor = null, room = DEFAULT_ROOM, levelOpts = {}) {
  const { w: SEAT_LW, h: SEAT_LH } = roomOf(room);
  const scale = Math.min(1.6, 3200 / Math.max(SEAT_LW, SEAT_LH)), margin = 40, titleH = 70; // capped for very large rooms
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(SEAT_LW * scale + margin * 2);
  canvas.height = Math.round(SEAT_LH * scale + margin * 2 + titleH);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#FBF7EF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#202B22";
  ctx.font = "600 30px Georgia, 'Cormorant Garamond', serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(title, canvas.width / 2, titleH / 2 + 10);

  ctx.save();
  ctx.translate(margin, titleH + margin / 2);
  ctx.scale(scale, scale);
  drawLevelView(ctx, { tables, objects, occupancy, zoom: scale, showGrid: false, chairColor, room, showScale: true, ...levelOpts });
  ctx.restore();

  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = "reception-floor-plan.png";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

const ROOM_HANDLE = 22; // the corner resize handle's size, in plan units

// Editor overlays for resizing the room: the bottom-right corner handle, the new edge while it's
// dragged (a dashed outline when shrinking), and a "grows to …" banner when an item is dragged past
// the edge or the room is being enlarged.
function drawRoomResizeUI(ctx, room, roomDrag, growTo) {
  const { w, h } = room;
  ctx.save();
  // corner handles: diagonal grip lines in rounded squares, bottom-right ◢ and top-left ◤
  const handle = (hx, hy, flip, active) => {
    ctx.fillStyle = active ? "#6E7F63" : "rgba(255,255,255,.95)"; ctx.strokeStyle = "#6E7F63"; ctx.lineWidth = 1.5;
    roundRectPath(ctx, hx, hy, ROOM_HANDLE, ROOM_HANDLE, 5); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = active ? "#fff" : "#6E7F63"; ctx.lineWidth = 1.6; ctx.beginPath();
    for (const k of [7, 13]) {
      if (flip) { ctx.moveTo(hx + 4, hy + ROOM_HANDLE - k); ctx.lineTo(hx + ROOM_HANDLE - k, hy + 4); }
      else { ctx.moveTo(hx + ROOM_HANDLE - 4, hy + k); ctx.lineTo(hx + k, hy + ROOM_HANDLE - 4); }
    }
    ctx.stroke();
  };
  handle(w - ROOM_HANDLE - 4, h - ROOM_HANDLE - 4, false, roomDrag?.corner === "br");
  handle(4, 4, true, roomDrag?.corner === "tl");
  const target = roomDrag || growTo;
  if (target) {
    const sx = target.shiftX || 0, sy = target.shiftY || 0;
    // In today's coordinates the new room spans x -sx .. target.w - sx, y -sy .. target.h - sy.
    const L = -sx, T = -sy, R = target.w - sx, Bm = target.h - sy;
    ctx.setLineDash([8, 6]); ctx.strokeStyle = "#6E7F63"; ctx.lineWidth = 2.5;
    if (R < w) { ctx.beginPath(); ctx.moveTo(R, Math.max(0, T)); ctx.lineTo(R, Math.min(h, Bm)); ctx.stroke(); }
    if (Bm < h) { ctx.beginPath(); ctx.moveTo(Math.max(0, L), Bm); ctx.lineTo(Math.min(w, R), Bm); ctx.stroke(); }
    if (L > 0) { ctx.beginPath(); ctx.moveTo(L, Math.max(0, T)); ctx.lineTo(L, Math.min(h, Bm)); ctx.stroke(); }
    if (T > 0) { ctx.beginPath(); ctx.moveTo(Math.max(0, L), T); ctx.lineTo(Math.min(w, R), T); ctx.stroke(); }
    ctx.setLineDash([]);
    // edges that grow get a glow band
    ctx.fillStyle = "rgba(110,127,99,.22)";
    if (R > w) ctx.fillRect(w - 14, 0, 14, h);
    if (Bm > h) ctx.fillRect(0, h - 14, w, 14);
    if (L < 0) ctx.fillRect(0, 0, 14, h);
    if (T < 0) ctx.fillRect(0, 0, w, 14);
    const grow = target.w > w || target.h > h;
    const label = `${grow && !roomDrag ? "Room grows to " : ""}${metres(target.w)} × ${metres(target.h)}`;
    ctx.font = "600 15px 'Work Sans', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const tw = ctx.measureText(label).width + 28, cx = w / 2, cy = 34;
    ctx.fillStyle = "#202B22"; roundRectPath(ctx, cx - tw / 2, cy - 16, tw, 32, 16); ctx.fill();
    ctx.fillStyle = "#FBF7EF"; ctx.fillText(label, cx, cy + 1);
  }
  ctx.restore();
}

function SeatingCanvas({
  tables, objects, editable, selectedTableId, onSelectTable, onDragTableEnd, occupancy,
  occupiedSeats, highlightColors, highlightSeatIndices, dimOthers, chairColor,
  selectedObjectId, onSelectObject, onObjectDragEnd,
  viewTransform, onViewTransformChange, room: roomProp, onResizeRoom,
  groupSelection, onToggleSelect, onBoxSelect, onGroupDragEnd,
  // Lofts: `levels` (all of them), `currentLevel` (the loft being shown, or null for the ground
  // floor), the other level's things drawn faintly (`ghostTables/ghostObjects`), `onLevelEdit`
  // (move/resize the current loft) and `extent` (everything on every level, for room-size limits).
  levels = [], currentLevel = null, ghostTables = [], ghostObjects = [], onLevelEdit, extent
}) {
  const room = roomOf(roomProp);
  const { w: SEAT_LW, h: SEAT_LH } = room;
  const canvasRef = useRef(null);
  // Room resizing in the editor: dragging the corner handle, or dragging an item past the right/bottom
  // edge (the room grows to fit it on release). `roomDrag` is the size being previewed while dragging.
  const [roomDrag, setRoomDrag] = useState(null); // { w, h } | null
  const dragStartRef = useRef(null);
  const panStartRef = useRef(null);
  const [liveDrag, setLiveDrag] = useState(null); // { kind: "table"|"object", id, x, y, x2, y2 } | { kind: "group", dx, dy }
  const [box, setBox] = useState(null); // selection box being dragged on the empty floor (mouse): { x0, y0, x1, y1 }
  const [levelPreview, setLevelPreview] = useState(null); // the current loft while it's being moved/resized: { x, y, w, h, dx, dy }
  const vtRef = useRef(viewTransform);
  const roomRef = useRef(room);
  roomRef.current = room;
  const cbRef = useRef(onViewTransformChange);
  vtRef.current = viewTransform;
  cbRef.current = onViewTransformChange;

  const objs = objects || [];
  // Everything else in the room (other levels' things, and the lofts themselves): counted when the
  // room's size is worked out, so it never shrinks or shifts out from under them.
  const extra = extent || { tables: [], objects: [] };
  // On a loft, its things stay on it: positions are kept inside its outline.
  const loftBox = currentLevel && (levelPreview || currentLevel);
  // What's selected: several things (groupSelection, desktop) or the one open table/item.
  const selT = new Set(groupSelection ? groupSelection.tables : selectedTableId ? [selectedTableId] : []);
  const selO = new Set(groupSelection ? groupSelection.objects : selectedObjectId ? [selectedObjectId] : []);
  const shiftBy = (it, dx, dy) => ({ ...it, x: it.x + dx, y: it.y + dy, ...(it.x2 != null && { x2: it.x2 + dx, y2: it.y2 + dy }) });
  const groupDrag = liveDrag?.kind === "group";
  const draggedTables = liveDrag?.kind === "table" ? tables.map(t => (t.id === liveDrag.id ? { ...t, x: liveDrag.x, y: liveDrag.y } : t))
    : groupDrag ? tables.map(t => (selT.has(t.id) ? shiftBy(t, liveDrag.dx, liveDrag.dy) : t)) : tables;
  const draggedObjects = liveDrag?.kind === "object"
    ? objs.map(o => (o.id === liveDrag.id ? { ...o, ...(liveDrag.x != null && { x: liveDrag.x, y: liveDrag.y }), ...(liveDrag.x2 != null && { x2: liveDrag.x2, y2: liveDrag.y2 }), ...(liveDrag.size != null && { size: liveDrag.size, depth: liveDrag.depth }) } : o))
    : groupDrag ? objs.map(o => (selO.has(o.id) ? shiftBy(o, liveDrag.dx, liveDrag.dy) : o)) : objs;
  // Dragged past the right/bottom edge: the room will grow to this size on release (never shrinks here).
  // Only when the dragged item itself pokes out of the room — moving something that's merely near an
  // edge must never resize the room.
  // Past the left/top edge, the room grows on that side: everything shifts right/down by
  // shiftX/shiftY (the plan's coordinates start at the top-left corner).
  const growTo = editable && liveDrag && onResizeRoom ? (() => {
    const item = groupDrag ? draggedTables.filter(t => selT.has(t.id)) : liveDrag.kind === "table" ? draggedTables.filter(t => t.id === liveDrag.id) : [];
    const itemObjs = groupDrag ? draggedObjects.filter(o => selO.has(o.id)) : liveDrag.kind === "object" ? draggedObjects.filter(o => o.id === liveDrag.id) : [];
    const ib = layoutBounds(item, itemObjs);
    const outR = snapUpHalfM(ib.maxX) > SEAT_LW, outB = snapUpHalfM(ib.maxY) > SEAT_LH, outL = ib.minX < 0, outT = ib.minY < 0;
    if (!outR && !outB && !outL && !outT) return null;
    const all = layoutBounds([...draggedTables, ...extra.tables], [...draggedObjects, ...extra.objects]);
    const shiftX = outL ? snapUpHalfM(-all.minX + UNITS_PER_M) : 0, shiftY = outT ? snapUpHalfM(-all.minY + UNITS_PER_M) : 0;
    const w = Math.min(ROOM_MAX, Math.max(SEAT_LW, outR ? snapUpHalfM(all.maxX + UNITS_PER_M) : SEAT_LW) + shiftX);
    const h = Math.min(ROOM_MAX, Math.max(SEAT_LH, outB ? snapUpHalfM(all.maxY + UNITS_PER_M) : SEAT_LH) + shiftY);
    return { w, h, shiftX, shiftY };
  })() : null;
  // Until release, an item past an edge is drawn pinned at that edge (the canvas can't show beyond it).
  const pin = (x, y) => [clamp(x, 8, SEAT_LW - 8), clamp(y, 8, SEAT_LH - 8)];
  const loftShift = levelPreview && (levelPreview.dx || levelPreview.dy) ? levelPreview : null;
  const isLive = (kind, id) => (groupDrag ? (kind === "table" ? selT : selO).has(id) : liveDrag?.kind === kind && liveDrag.id === id);
  const effectiveTables = loftShift ? tables.map(t => shiftBy(t, loftShift.dx, loftShift.dy)) : liveDrag ? draggedTables.map(t => (isLive("table", t.id) ? { ...t, ...(([x, y]) => ({ x, y }))(pin(t.x, t.y)) } : t)) : draggedTables;
  const effectiveObjects = loftShift ? objs.map(o => shiftBy(o, loftShift.dx, loftShift.dy)) : liveDrag ? draggedObjects.map(o => {
    if (!isLive("object", o.id)) return o;
    const [x, y] = pin(o.x, o.y); const p2 = o.x2 != null ? pin(o.x2, o.y2) : [o.x2, o.y2];
    return { ...o, x, y, x2: p2[0], y2: p2[1] };
  }) : draggedObjects;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || editable) return;
    const onWheel = e => {
      e.preventDefault();
      const pt = seatToLogical(e, canvas, roomRef.current);
      const cur = vtRef.current || { panX: 0, panY: 0, zoom: 1 };
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const newZoom = clamp((cur.zoom || 1) * factor, 0.5, 3);
      const worldX = (pt.x - (cur.panX || 0)) / (cur.zoom || 1);
      const worldY = (pt.y - (cur.panY || 0)) / (cur.zoom || 1);
      cbRef.current({ zoom: newZoom, panX: pt.x - worldX * newZoom, panY: pt.y - worldY * newZoom });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [editable]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    // The bitmap is the room's size (×dpr); CSS stretches it to the box's width, so a bigger room draws smaller.
    const targetW = Math.round(SEAT_LW * dpr), targetH = Math.round(SEAT_LH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) { canvas.width = targetW; canvas.height = targetH; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SEAT_LW, SEAT_LH);
    // Soft vignette instead of a flat fill so the room reads as a floor, not a canvas.
    const bgGrad = ctx.createRadialGradient(SEAT_LW / 2, SEAT_LH / 2, 40, SEAT_LW / 2, SEAT_LH / 2, Math.max(SEAT_LW, SEAT_LH) / 1.3);
    bgGrad.addColorStop(0, "#FDFAF3");
    bgGrad.addColorStop(1, "#F3EDDF");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, SEAT_LW, SEAT_LH);

    ctx.save();
    const { panX = 0, panY = 0, zoom = 1 } = viewTransform || {};
    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);
    drawLevelView(ctx, {
      levels, currentLevel, ghostTables, ghostObjects, levelPreview,
      tables: effectiveTables, objects: effectiveObjects, editable, selectedTableId, selectedObjectId, groupSelection,
      occupancy: editable ? occupancy : null, occupiedSeats, highlightColors, highlightSeatIndices, zoom, dimOthers, chairColor,
      room, showScale: editable
    });
    ctx.restore();
    if (editable && onResizeRoom) drawRoomResizeUI(ctx, room, roomDrag, growTo);
    if (box) {
      const x = Math.min(box.x0, box.x1), y = Math.min(box.y0, box.y1), w = Math.abs(box.x1 - box.x0), h = Math.abs(box.y1 - box.y0);
      ctx.save();
      ctx.fillStyle = "rgba(110,127,99,.12)"; ctx.fillRect(x, y, w, h);
      ctx.setLineDash([6, 4]); ctx.strokeStyle = "#6E7F63"; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }, [box, groupSelection, levels, currentLevel, ghostTables, ghostObjects, levelPreview, effectiveTables, effectiveObjects, editable, selectedTableId, selectedObjectId, occupancy, occupiedSeats, highlightColors, highlightSeatIndices, dimOthers, viewTransform, chairColor, SEAT_LW, SEAT_LH, roomDrag, growTo?.w, growTo?.h, growTo?.shiftX, growTo?.shiftY]);

  function handlePointerDown(e) {
    const canvas = canvasRef.current;
    const pt = seatToLogical(e, canvas, room);
    if (editable) {
      // The current loft's move grip and resize handle.
      if (currentLevel && onLevelEdit) {
        const g = loftGripAt(currentLevel), r = loftResizeAt(currentLevel);
        const hit = q => Math.abs(pt.x - q.x) <= 13 && Math.abs(pt.y - q.y) <= 13;
        if (hit(g) || hit(r)) {
          // Resizing can't cut off anything standing on the loft.
          const b = tables.length || objs.length ? layoutBounds(tables, objs) : null;
          dragStartRef.current = { kind: hit(g) ? "loft-move" : "loft-resize", start: { ...currentLevel }, startPtX: pt.x, startPtY: pt.y, items: b };
          setLevelPreview({ ...currentLevel, dx: 0, dy: 0 });
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
      // The room's corner handles (bottom-right ◢, top-left ◤) resize the room.
      const near = (cx, cy) => Math.abs(pt.x - cx) <= ROOM_HANDLE && Math.abs(pt.y - cy) <= ROOM_HANDLE;
      const corner = !onResizeRoom ? null
        : near(SEAT_LW - ROOM_HANDLE / 2 - 4, SEAT_LH - ROOM_HANDLE / 2 - 4) ? "br"
        : near(ROOM_HANDLE / 2 + 4, ROOM_HANDLE / 2 + 4) ? "tl" : null;
      if (corner) {
        const allT = [...tables, ...extra.tables], allO = [...objs, ...extra.objects];
        dragStartRef.current = { kind: "room", corner, startW: SEAT_LW, startH: SEAT_LH, startPtX: pt.x, startPtY: pt.y, min: layoutExtent(allT, allO), bounds: layoutBounds(allT, allO), empty: !allT.length && !allO.length };
        setRoomDrag({ w: SEAT_LW, h: SEAT_LH, shiftX: 0, shiftY: 0, corner });
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      // Mouse only (multi-select is a desktop feature): Shift/⌘/Ctrl-click adds or removes a
      // table/item, dragging anything in a multi-selection moves the whole group, and dragging on
      // the empty floor draws a selection box.
      const mouse = e.pointerType === "mouse" && !!onToggleSelect;
      const additive = mouse && (e.shiftKey || e.metaKey || e.ctrlKey);
      // The selected rectangle's corner handle resizes it (the opposite corner stays put).
      const selRect = !groupSelection && selectedObjectId ? objs.find(o => o.id === selectedObjectId && o.type === "rect") : null;
      if (selRect && Math.abs(pt.x - (selRect.x + selRect.size / 2)) <= 12 && Math.abs(pt.y - (selRect.y + objectDepth(selRect) / 2)) <= 12) {
        dragStartRef.current = { kind: "resize", id: selRect.id, left: selRect.x - selRect.size / 2, top: selRect.y - objectDepth(selRect) / 2 };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      const tableHit = hitTestTable(tables, pt.x, pt.y);
      const objHitAny = tableHit ? null : hitTestObjects(objs, pt.x, pt.y, room);
      if (additive && (tableHit || objHitAny)) {
        onToggleSelect(tableHit ? "table" : "object", tableHit ? tableHit.id : objHitAny.object.id);
        return;
      }
      if (groupSelection && (tableHit ? selT.has(tableHit.id) : objHitAny && selO.has(objHitAny.object.id))) {
        dragStartRef.current = { kind: "group", startPtX: pt.x, startPtY: pt.y };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (tableHit) {
        onSelectTable(tableHit.id);
        onSelectObject(null);
        dragStartRef.current = { kind: "table", id: tableHit.id, startX: tableHit.x, startY: tableHit.y, startPtX: pt.x, startPtY: pt.y };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      const objHit = hitTestObjects(objs, pt.x, pt.y, room);
      if (objHit) {
        onSelectObject(objHit.object.id);
        onSelectTable(null);
        dragStartRef.current = {
          kind: "object", id: objHit.object.id, handle: objHit.handle,
          startX: objHit.object.x, startY: objHit.object.y, startX2: objHit.object.x2, startY2: objHit.object.y2,
          startPtX: pt.x, startPtY: pt.y
        };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (mouse && onBoxSelect) {
        // The box lives in the ref too: a quick click's release can arrive before the re-render.
        dragStartRef.current = { kind: "box", additive, box: { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y } };
        setBox(dragStartRef.current.box);
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      onSelectTable(null);
      onSelectObject(null);
    } else {
      panStartRef.current = { startPanX: (viewTransform?.panX || 0), startPanY: (viewTransform?.panY || 0), startPtX: pt.x, startPtY: pt.y };
      canvas.setPointerCapture(e.pointerId);
    }
  }
  function handlePointerMove(e) {
    const canvas = canvasRef.current;
    const pt = seatToLogical(e, canvas, room);
    const d = dragStartRef.current;
    if (editable && d) {
      const dx = pt.x - d.startPtX, dy = pt.y - d.startPtY;
      if (d.kind === "room") {
        // Corner handles snap to 0.5 m; never smaller than the layout (+1 m) or 6 m, never over 100 m.
        const half = UNITS_PER_M / 2, snap = v => Math.round(v / half) * half;
        if (d.corner === "br") {
          setRoomDrag({ w: clamp(snap(d.startW + dx), Math.max(ROOM_MIN, d.min.w), ROOM_MAX), h: clamp(snap(d.startH + dy), Math.max(ROOM_MIN, d.min.h), ROOM_MAX), shiftX: 0, shiftY: 0, corner: "br" });
        } else {
          // Top-left: growing adds space on the left/top (everything shifts right/down); shrinking
          // removes space there, but never past 1 m in front of the nearest table/item.
          const minShiftX = d.empty ? -(d.startW - ROOM_MIN) : -snapDownHalfM(Math.max(0, d.bounds.minX - UNITS_PER_M));
          const minShiftY = d.empty ? -(d.startH - ROOM_MIN) : -snapDownHalfM(Math.max(0, d.bounds.minY - UNITS_PER_M));
          let shiftX = clamp(snap(-dx), minShiftX, ROOM_MAX - d.startW), shiftY = clamp(snap(-dy), minShiftY, ROOM_MAX - d.startH);
          shiftX = Math.max(shiftX, ROOM_MIN - d.startW); shiftY = Math.max(shiftY, ROOM_MIN - d.startH);
          setRoomDrag({ w: d.startW + shiftX, h: d.startH + shiftY, shiftX, shiftY, corner: "tl" });
        }
        return;
      }
      if (d.kind === "loft-move" || d.kind === "loft-resize") {
        const half = UNITS_PER_M / 2, snap = v => Math.round(v / half) * half, L = d.start;
        if (d.kind === "loft-move") {
          const dx2 = clamp(snap(dx), -L.x, SEAT_LW - L.x - L.w), dy2 = clamp(snap(dy), -L.y, SEAT_LH - L.y - L.h);
          setLevelPreview({ ...L, x: L.x + dx2, y: L.y + dy2, dx: dx2, dy: dy2 });
        } else {
          const minW = Math.max(2 * UNITS_PER_M, d.items ? snap(d.items.maxX - L.x + half / 2) : 0), minH = Math.max(2 * UNITS_PER_M, d.items ? snap(d.items.maxY - L.y + half / 2) : 0);
          setLevelPreview({ ...L, w: clamp(snap(L.w + dx), minW, SEAT_LW - L.x), h: clamp(snap(L.h + dy), minH, SEAT_LH - L.y), dx: 0, dy: 0 });
        }
        return;
      }
      if (d.kind === "resize") {
        // 0.5 m steps, at least 0.5 m each way, never past 100 m.
        const half = UNITS_PER_M / 2, w = clamp(Math.round((pt.x - d.left) / half) * half, half, ROOM_MAX), dd = clamp(Math.round((pt.y - d.top) / half) * half, half, ROOM_MAX);
        setLiveDrag({ kind: "object", id: d.id, x: d.left + w / 2, y: d.top + dd / 2, size: w, depth: dd });
        return;
      }
      if (d.kind === "box") { d.box = { ...d.box, x1: pt.x, y1: pt.y }; setBox(d.box); return; }
      if (d.kind === "group") {
        // Whole grid steps, so everything keeps its spacing (and stays on the grid).
        let gx = snapToGrid(dx), gy = snapToGrid(dy);
        if (loftBox) {
          // Keep the whole group's centres on the loft.
          const cs = [...tables.filter(t => selT.has(t.id)), ...objs.filter(o => selO.has(o.id))];
          const minX = Math.min(...cs.map(c => c.x)), maxX = Math.max(...cs.map(c => c.x)), minY = Math.min(...cs.map(c => c.y)), maxY = Math.max(...cs.map(c => c.y));
          gx = clamp(gx, loftBox.x - minX, loftBox.x + loftBox.w - maxX); gy = clamp(gy, loftBox.y - minY, loftBox.y + loftBox.h - maxY);
        }
        setLiveDrag({ kind: "group", dx: gx, dy: gy });
        return;
      }
      // Items can be dragged past any edge when the room can be resized (it grows on release).
      const lo = onResizeRoom ? -ROOM_MAX : 0, XM = onResizeRoom ? ROOM_MAX : SEAT_LW, YM = onResizeRoom ? ROOM_MAX : SEAT_LH;
      const sx = v => loftBox ? clamp(snapToGrid(v), loftBox.x, loftBox.x + loftBox.w) : snapClamp(v, lo, XM);
      const sy = v => loftBox ? clamp(snapToGrid(v), loftBox.y, loftBox.y + loftBox.h) : snapClamp(v, lo, YM);
      if (d.kind === "table") {
        setLiveDrag({ kind: "table", id: d.id, x: sx(d.startX + dx), y: sy(d.startY + dy) });
      } else if (d.handle === "p1") {
        setLiveDrag({ kind: "object", id: d.id, x: sx(d.startX + dx), y: sy(d.startY + dy) });
      } else if (d.handle === "p2") {
        setLiveDrag({ kind: "object", id: d.id, x2: sx(d.startX2 + dx), y2: sy(d.startY2 + dy) });
      } else if (d.startX2 != null) {
        // dragging a line's body translates both endpoints together
        setLiveDrag({ kind: "object", id: d.id, x: sx(d.startX + dx), y: sy(d.startY + dy), x2: sx(d.startX2 + dx), y2: sy(d.startY2 + dy) });
      } else {
        setLiveDrag({ kind: "object", id: d.id, x: sx(d.startX + dx), y: sy(d.startY + dy) });
      }
    } else if (!editable && panStartRef.current) {
      const p = panStartRef.current;
      onViewTransformChange({ ...(viewTransform || { zoom: 1 }), panX: p.startPanX + (pt.x - p.startPtX), panY: p.startPanY + (pt.y - p.startPtY) });
    }
  }
  function handlePointerUp() {
    const d = dragStartRef.current;
    if (editable && d?.kind === "room") {
      if (roomDrag && (roomDrag.w !== SEAT_LW || roomDrag.h !== SEAT_LH)) onResizeRoom({ w: roomDrag.w, h: roomDrag.h }, { shiftX: roomDrag.shiftX, shiftY: roomDrag.shiftY });
    } else if (editable && (d?.kind === "loft-move" || d?.kind === "loft-resize")) {
      const p = levelPreview;
      if (p && (p.x !== d.start.x || p.y !== d.start.y || p.w !== d.start.w || p.h !== d.start.h)) onLevelEdit({ x: p.x, y: p.y, w: p.w, h: p.h }, p.dx || 0, p.dy || 0);
    } else if (editable && d?.kind === "box") {
      const box = d.box;
      {
        const x0 = Math.min(box.x0, box.x1), x1 = Math.max(box.x0, box.x1), y0 = Math.min(box.y0, box.y1), y1 = Math.max(box.y0, box.y1);
        if (x1 - x0 < 6 && y1 - y0 < 6) {
          // A plain click on the floor: clear the selection (Shift-click on the floor keeps it).
          if (!d.additive) onBoxSelect({ tables: [], objects: [] }, false);
        } else {
          // Anything the box touches is selected.
          const touches = b => b.maxX >= x0 && b.minX <= x1 && b.maxY >= y0 && b.minY <= y1;
          onBoxSelect({
            tables: tables.filter(t => touches(layoutBounds([t], []))).map(t => t.id),
            objects: objs.filter(o => {
              if (!isLineObject(o)) return touches(layoutBounds([], [o]));
              // A wall/curtain/window counts if any point along it is inside the box.
              for (let i = 0; i <= 24; i++) {
                const x = o.x + (o.x2 - o.x) * i / 24, y = o.y + (o.y2 - o.y) * i / 24;
                if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return true;
              }
              return false;
            }).map(o => o.id)
          }, d.additive);
        }
      }
    } else if (editable && d?.kind === "group" && liveDrag) {
      if (liveDrag.dx || liveDrag.dy || growTo) onGroupDragEnd(liveDrag.dx, liveDrag.dy, growTo);
    } else if (editable && d && liveDrag) {
      // `growTo` (if set) is the bigger room this drop needs; the parent saves it with the move.
      if (d.kind === "table") onDragTableEnd(liveDrag.id, liveDrag.x, liveDrag.y, growTo);
      else {
        const changes = {};
        if (liveDrag.x != null) { changes.x = liveDrag.x; changes.y = liveDrag.y; }
        if (liveDrag.x2 != null) { changes.x2 = liveDrag.x2; changes.y2 = liveDrag.y2; }
        if (liveDrag.size != null) { changes.size = liveDrag.size; changes.depth = liveDrag.depth; }
        onObjectDragEnd(liveDrag.id, changes, growTo);
      }
    }
    dragStartRef.current = null;
    panStartRef.current = null;
    setLiveDrag(null);
    setRoomDrag(null);
    setBox(null);
    setLevelPreview(null);
  }
  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
    />
  );
}

function findGuestByMemberId(guestList, memberId) {
  for (const [code, rec] of Object.entries(guestList)) {
    const m = rec.members.find(mm => mm.id === memberId);
    if (m) return { memberId, name: m.name, inviteCode: code };
  }
  return { memberId, name: "Unknown guest", inviteCode: null };
}

// datetime-local inputs work in the viewer's local time with no timezone
// info; we store revealAt as a UTC ISO string, so converting for display in
// the input has to go through local Date components both ways or the
// picker silently shows the wrong wall-clock time.
function isoToLocalInputValue(iso) {
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function SeatingRevealPanel({ state, actions, selectStyle }) {
  const [mode, setMode] = useState(state.seatingRevealMode);
  const [revealAt, setRevealAt] = useState(state.seatingRevealAt ? isoToLocalInputValue(state.seatingRevealAt) : "");

  const isRevealedNow = state.seatingRevealMode === "open" ||
    (state.seatingRevealMode === "scheduled" && state.seatingRevealAt && Date.now() >= new Date(state.seatingRevealAt).getTime());

  const statusText = state.seatingRevealMode === "open"
    ? "🔓 Open — guests can see their seat right now."
    : state.seatingRevealMode === "scheduled" && state.seatingRevealAt
      ? (isRevealedNow
          ? `🔓 Open — the scheduled time (${new Date(state.seatingRevealAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}) has passed, so guests can see their seat now.`
          : `🕐 Scheduled — guests will be able to see their seat starting ${new Date(state.seatingRevealAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`)
      : "🔒 Locked — guests cannot see their seat yet, no matter how they access the page.";

  function save() {
    actions.saveSeatingReveal(mode, mode === "scheduled" && revealAt ? new Date(revealAt).toISOString() : null);
  }

  return (
    <div className="table-editor-panel" style={{ marginTop: 0, marginBottom: 22 }}>
      <h4>Guest seat access</h4>
      <p className="lede" style={{ textAlign: "left", margin: "0 0 16px" }}>{statusText}</p>
      <div className="table-editor-row">
        <div className="field">
          <label>Mode</label>
          <select style={selectStyle} value={mode} onChange={e => setMode(e.target.value)}>
            <option value="locked">Locked — hidden from every guest</option>
            <option value="scheduled">Scheduled — reveal automatically at a set time</option>
            <option value="open">Open now</option>
          </select>
        </div>
        {mode === "scheduled" && (
          <div className="field">
            <label>Reveal at</label>
            <input type="datetime-local" value={revealAt} onChange={e => setRevealAt(e.target.value)} />
          </div>
        )}
      </div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn btn-primary" onClick={save} disabled={state.loading || (mode === "scheduled" && !revealAt)}>Save</button>
      </div>
    </div>
  );
}

/* ---------- Add to room: the catalogue of floor items ----------
   Each entry makes a new floor object around (x, y). Stations are labelled
   shapes: the 3D view styles them by their label (see landmarkKind in
   FloorPlan3D.jsx), so the label is what makes a "Bar" look like a bar. */
const ROOM_ITEM_GROUPS = [
  ["Room features", [
    ["fireplace", "Fireplace", "M5 27V9h22v18M3 9h26M10 27v-9h12v9M16 26c-3 0-3.5-3-1.5-5 .3 1.5 1.5 1.5 1.5 0 2 1 3 5 0 5z", (x, y) => ({ type: "fireplace", label: "Fireplace", x, y, size: 130 })],
    ["curtains", "Curtains", "M3 5h26M6 5c0 8 1 15-1 22h6c-2-7-1-14-1-22M26 5c0 8-1 15 1 22h-6c2-7 1-14 1-22", (x, y) => ({ type: "curtain", label: "", x: x - 120, y, x2: x + 120, y2: y, size: 10, color: "#F3EBDD" })],
    ["stairs", "Stairs", "M4 27h6v-5h6v-5h6v-5h6V7", (x, y) => ({ type: "stairs", label: "Stairs", x, y, size: 140 })],
    ["window", "Window", "M6 5h20v22H6zM16 5v22M6 16h20", (x, y) => ({ type: "window", label: "", x: x - 70, y, x2: x + 70, y2: y, size: 10 })],
    ["pillar", "Pillar", "M9 5h14M11 5v22M21 5v22M9 27h14", (x, y) => ({ type: "pillar", label: "", x, y, size: 30 })],
    ["post", "Timber post", "M13 27V5h6v22M8 9l5 4M24 9l-5 4M7 5h18", (x, y) => ({ type: "post", label: "", x, y, size: 12 })],
    ["entrance", "Entrance", "M8 28V6h16v22M5 28h22M20 17v.5", (x, y) => ({ type: "rect", label: "Entrance", x, y, size: 60 })],
  ]],
  ["Stations", [
    ["bar", "Bar", "M4 12h24v4H4zM7 16v11M25 16v11M10 12V7l3-2 3 2v5", (x, y) => ({ type: "rect", label: "Bar", x, y, size: 80 })],
    ["dance", "Dance floor", "M5 5h22v22H5zM5 16h22M16 5v22", (x, y) => ({ type: "rect", label: "Dance Floor", x, y, size: 140 })],
    ["stage", "Stage / DJ", "M3 20h26v6H3zM11 20v-8M8 9a3 3 0 1 0 6 0 3 3 0 1 0-6 0M21 20V8l5-2", (x, y) => ({ type: "rect", label: "Stage / DJ", x, y, size: 110 })],
    ["cake", "Cake table", "M8 27h16M10 27V20h12v7M12 20v-5h8v5M16 15v-4", (x, y) => ({ type: "circle", label: "Cake", x, y, size: 50 })],
    ["gift", "Gift table", "M6 13h20v14H6zM4 9h24v4H4zM16 9v18M16 9c-3-5-8-3-5 0M16 9c3-5 8-3 5 0", (x, y) => ({ type: "rect", label: "Gifts", x, y, size: 55 })],
    ["photo", "Photo booth", "M4 9h24v16H4zM11 17a5 5 0 1 0 10 0 5 5 0 1 0-10 0M11 9l2-3h6l2 3", (x, y) => ({ type: "rect", label: "Photo booth", x, y, size: 70 })],
    ["buffet", "Buffet", "M3 22h26M7 22a9 9 0 0 1 18 0M16 11V9", (x, y) => ({ type: "rect", label: "Buffet", x, y, size: 90 })],
  ]],
  ["Basic shapes", [
    ["circle", "Circle", "M6 16a10 10 0 1 0 20 0 10 10 0 1 0-20 0", (x, y) => ({ type: "circle", label: "", x, y, size: 60 })],
    ["rect", "Rectangle", "M4 9h24v14H4z", (x, y) => ({ type: "rect", label: "", x, y, size: 100, depth: 50 })],
    ["triangle", "Triangle", "M16 5l11 20H5z", (x, y) => ({ type: "triangle", label: "", x, y, size: 60 })],
    ["wall", "Wall", "M5 26L27 6", (x, y) => ({ type: "line", label: "", x: x - 60, y, x2: x + 60, y2: y, size: 10 })],
  ]],
];

function AddToRoomMenu({ onAdd, disabled }) {
  const [open, setOpen] = useState(false);
  const [dragY, setDragY] = useState(0); // how far the phone sheet is being swiped down
  const swipeRef = useRef(null);
  const close = () => { setOpen(false); setDragY(0); };
  useEffect(() => {
    if (!open) return;
    // Close on Esc. A tap/click outside lands on the scrim (it covers the page, transparent on
    // desktop), which closes the menu and swallows that tap, so nothing underneath gets pressed.
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    // Phones: the page behind mustn't scroll while the sheet is up.
    const html = document.documentElement, prev = html.style.overflow;
    if (window.matchMedia("(max-width: 699px)").matches) html.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); html.style.overflow = prev; };
  }, [open]);
  // Swipe the sheet down by its header to dismiss it (phones).
  const swipe = {
    onPointerDown: e => { if (e.pointerType !== "mouse") swipeRef.current = e.clientY; },
    onPointerMove: e => { if (swipeRef.current != null) setDragY(Math.max(0, e.clientY - swipeRef.current)); },
    onPointerUp: () => { if (swipeRef.current == null) return; swipeRef.current = null; dragY > 70 ? close() : setDragY(0); },
    onPointerCancel: () => { swipeRef.current = null; setDragY(0); },
  };
  return (
    <div className="room-menu">
      <button className={`btn ${open ? "btn-primary" : "btn-ghost"}`} style={{ flex: "none" }} aria-expanded={open} aria-haspopup="dialog"
        onClick={() => (open ? close() : setOpen(true))} disabled={disabled}>+ Add to room ▾</button>
      {open && (
        <>
          <div className="room-menu-scrim" aria-hidden="true" onClick={close} />
          <div className="room-menu-sheet" role="dialog" aria-label="Add to the room"
            style={dragY ? { transform: `translateY(${dragY}px)`, transition: "none" } : undefined}>
            <div className="room-menu-head" {...swipe}>
              <div className="room-menu-grab" aria-hidden="true" />
              <div className="room-menu-title">
                <h3>Add to the room</h3>
                <button type="button" className="room-menu-close" aria-label="Close" onClick={close}>✕</button>
              </div>
            </div>
            <div className="room-menu-body">
              <p className="helptext" style={{ margin: "0 0 4px" }}>Tap an item to drop it in the middle of the plan, then drag it into place.</p>
              {ROOM_ITEM_GROUPS.map(([group, items]) => (
                <div key={group}>
                  <div className="room-menu-sec">{group}</div>
                  <div className="room-menu-grid">
                    {items.map(([key, name, icon, make]) => (
                      <button key={key} type="button" className="room-menu-tile" onClick={() => { close(); onAdd(make); }}>
                        <svg viewBox="0 0 32 32" aria-hidden="true"><path d={icon} /></svg>{name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// A row of colour swatches (+ an optional "none/default" swatch and a custom colour picker).
function ColorSwatches({ value, onChange, options = FLOOR_COLORS, noneLabel, label }) {
  const custom = value && !options.some(([, hex]) => hex.toLowerCase() === value.toLowerCase());
  return (
    <div className="swatches" role="radiogroup" aria-label={label}>
      {noneLabel && (
        <button type="button" role="radio" aria-checked={!value} className={`swatch swatch-none ${!value ? "on" : ""}`} onClick={() => onChange(null)} title={noneLabel}>
          <span>{noneLabel}</span>
        </button>
      )}
      {options.map(([name, hex]) => (
        <button key={hex} type="button" role="radio" aria-checked={value === hex} aria-label={name} title={name}
          className={`swatch ${value === hex ? "on" : ""}`} style={{ background: hex }} onClick={() => onChange(hex)} />
      ))}
      <label className={`swatch swatch-custom ${custom ? "on" : ""}`} title="Custom colour" style={custom ? { background: value } : undefined}>
        <input type="color" aria-label="Custom colour" value={value || "#ffffff"} onChange={e => onChange(e.target.value)} />
        {!custom && <span aria-hidden="true">+</span>}
      </label>
    </div>
  );
}

// Room size: shown as "20 m × 14 m"; "Resize" opens exact width/depth fields (in metres), buttons to
// add space on the left/top (which shifts everything over), and "Fit to layout" (the smallest room
// that still holds everything). The corner handle on the plan and dragging items past the edge do
// the same thing by hand (see SeatingCanvas).
function RoomSizePanel({ state, actions }) {
  const room = roomOf(state.seatingRoom);
  const min = layoutExtent(state.seatingTables, state.seatingObjects);
  const [open, setOpen] = useState(false);
  const [wM, setWM] = useState(""), [hM, setHM] = useState("");
  const startEdit = () => { setWM(String(room.w / UNITS_PER_M)); setHM(String(room.h / UNITS_PER_M)); setOpen(true); };
  const toUnits = v => Math.round(Number(v) * 2) / 2 * UNITS_PER_M; // half-metres
  const w = toUnits(wM), h = toUnits(hM);
  const err = !open ? "" : !(w >= ROOM_MIN && h >= ROOM_MIN && w <= ROOM_MAX && h <= ROOM_MAX) ? "Use between 6 m and 100 m each way."
    : w < min.w || h < min.h ? `Your layout needs at least ${metres(min.w)} × ${metres(min.h)} — move tables in first, or make it bigger.` : "";
  const notice = state.roomNotice;
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => actions.patch({ roomNotice: null }), 10000);
    return () => clearTimeout(id);
  }, [notice]);
  const addSpace = (side) => actions.saveRoom(
    side === "left" ? { w: Math.min(ROOM_MAX, room.w + UNITS_PER_M), h: room.h } : { w: room.w, h: Math.min(ROOM_MAX, room.h + UNITS_PER_M) },
    side === "left" ? { shiftX: UNITS_PER_M } : { shiftY: UNITS_PER_M });
  return (
    <div className="room-size">
      <div className="room-size-row">
        <span className="room-style-label">Room</span>
        <strong className="room-size-value">{metres(room.w)} × {metres(room.h)}</strong>
        {!open && <button type="button" className="chip-btn" onClick={startEdit}>Resize</button>}
        <span className="helptext room-size-tip">Drag the ◤ or ◢ corner of the plan, or drag a table past any edge, to change the room's size.</span>
      </div>
      {notice && (
        <div className="room-notice" role="status">
          <span>{notice.text}</span>
          <button type="button" className="btn-link" onClick={actions.undoRoomGrow} disabled={state.loading}>Undo</button>
        </div>
      )}
      {open && (
        <div className="room-size-form">
          <div className="room-size-fields">
            <div className="field"><label htmlFor="room-w">Width (m)</label>
              <input id="room-w" className="settings-input" type="number" inputMode="decimal" min="6" max="100" step="0.5" value={wM} onChange={e => setWM(e.target.value)} />
            </div>
            <span className="room-size-x" aria-hidden="true">×</span>
            <div className="field"><label htmlFor="room-h">Depth (m)</label>
              <input id="room-h" className="settings-input" type="number" inputMode="decimal" min="6" max="100" step="0.5" value={hM} onChange={e => setHM(e.target.value)} />
            </div>
          </div>
          {err && <div className="settings-warn" style={{ marginTop: 0 }}>{err}</div>}
          <div className="rotate-row" style={{ marginTop: 10 }}>
            <button type="button" className="chip-btn" disabled={state.loading} onClick={() => { setWM(String(min.w / UNITS_PER_M)); setHM(String(min.h / UNITS_PER_M)); }}>Fit to layout</button>
            <button type="button" className="chip-btn" disabled={state.loading || room.w >= ROOM_MAX} onClick={() => addSpace("left")}>+ 1 m on the left</button>
            <button type="button" className="chip-btn" disabled={state.loading || room.h >= ROOM_MAX} onClick={() => addSpace("top")}>+ 1 m at the top</button>
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn btn-ghost" onClick={() => setOpen(false)}>Close</button>
            <button className="btn btn-primary" disabled={state.loading || !!err || (w === room.w && h === room.h)}
              onClick={async () => { if (await actions.saveRoom({ w, h })) setOpen(false); }}>Save size</button>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminSeating({ state, actions }) {
  useEffect(() => { if (!state.seatingLoaded && !state.seatingLoading) actions.loadSeating(); }, [state.seatingLoaded, state.seatingLoading]);

  // Background refresh so a second admin's changes (on another device) show
  // up here within a few seconds, without needing full real-time push infra.
  // Paused while this tab isn't on screen: left open all day it would otherwise
  // use ~17,000 of the 100,000 free daily Function requests.
  useVisiblePolling(() => actions.loadSeating(true), 5000, { enabled: state.seatingLoaded, immediate: false });

  // Keyboard shortcuts on the seating plan (desktop). Never while typing in a field or with the
  // "Add to room" menu open. ⌘ on a Mac, Ctrl elsewhere.
  const keyRef = useRef(null);
  keyRef.current = e => {
    if (e.target?.closest?.("input, textarea, select, [contenteditable='true']") || document.querySelector(".room-menu-sheet")) return;
    const sel = actions.currentSelection(), any = sel.tables.length + sel.objects.length > 0;
    const mod = e.metaKey || e.ctrlKey, k = e.key;
    if (k === "Escape" && any) { actions.clearSelection(); return; }
    if ((k === "Delete" || k === "Backspace") && any && !mod) { e.preventDefault(); actions.deleteSelection(); return; }
    if (mod && !e.altKey && !e.shiftKey) {
      const key = k.toLowerCase();
      if (key === "a") { e.preventDefault(); actions.selectAll(); }
      else if (key === "c" && any && !window.getSelection()?.toString()) { e.preventDefault(); actions.copySelection(); }
      else if (key === "v") { e.preventDefault(); actions.pasteClipboard(); }
      else if (key === "d" && any) { e.preventDefault(); actions.duplicateSelection(); }
      return;
    }
    const step = e.shiftKey ? UNITS_PER_M * 2 : UNITS_PER_M / 2; // 2 m with Shift, otherwise 0.5 m
    const arrow = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
    if (arrow && any && !mod) { e.preventDefault(); actions.nudgeSelection(...arrow); }
  };
  useEffect(() => {
    const onKey = e => keyRef.current(e);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (state.seatingLoading && !state.seatingLoaded) {
    return <div className="empty-state"><div className="em-ic">✦</div>Loading seating chart…</div>;
  }

  const households = Object.entries(state.guestList).filter(([, rec]) => invitedToSeatedEvent(rec)).map(([code, rec]) => ({
    code, name: rec.householdName,
    unseated: rec.members.filter(m => !state.seatingAssignments[m.id])
  })).filter(h => h.unseated.length > 0);

  const occupancy = {};
  const occupiedSeats = {};
  Object.values(state.seatingAssignments).forEach(a => {
    occupancy[a.tableId] = (occupancy[a.tableId] || 0) + 1;
    if (!occupiedSeats[a.tableId]) occupiedSeats[a.tableId] = new Set();
    occupiedSeats[a.tableId].add(a.seatIndex);
  });

  const selectedTable = state.seatingTables.find(t => t.id === state.selectedTableId);
  // Several selected (desktop): only the ones that still exist (another admin may have deleted some).
  const group = state.groupSelection && {
    tables: state.groupSelection.tables.filter(id => state.seatingTables.some(t => t.id === id)),
    objects: state.groupSelection.objects.filter(id => state.seatingObjects.some(o => o.id === id))
  };
  const groupSeated = group ? Object.values(state.seatingAssignments).filter(a => group.tables.includes(a.tableId)).length : 0;
  // Lofts: the plan shows one level at a time (see drawLevelView).
  const loft = state.seatingLevels.find(l => l.id === state.seatingLevel) || null;
  const onLevel = it => (it.level || null) === (loft ? loft.id : null);
  const loftRects = state.seatingLevels.map(l => ({ type: "rect", x: l.x + l.w / 2, y: l.y + l.h / 2, size: l.w, depth: l.h }));
  // Unsaved edits (rotation, colours, size…) show on the plan straight away; Save keeps them.
  const previewTables = state.tableDraft ? state.seatingTables.map(t => (t.id === state.tableDraft.id ? { ...t, ...state.tableDraft, capacity: Math.max(1, Number(state.tableDraft.capacity) || 1) } : t)) : state.seatingTables;
  const previewObjects = state.objectDraft ? state.seatingObjects.map(o => (o.id === state.objectDraft.id ? { ...o, ...state.objectDraft } : o)) : state.seatingObjects;
  const selectedObject = state.seatingObjects.find(o => o.id === state.selectedObjectId);
  const seats = selectedTable
    ? Array.from({ length: selectedTable.capacity }, (_, i) => {
        const entry = Object.entries(state.seatingAssignments).find(([, a]) => a.tableId === selectedTable.id && a.seatIndex === i);
        return { index: i, guest: entry ? findGuestByMemberId(state.guestList, entry[0]) : null };
      })
    : [];

  function handleSeatDrop(e, seatIndex) {
    e.preventDefault();
    const data = e.dataTransfer.getData("text/plain");
    if (!data) return;
    const [memberId, inviteCode] = data.split("|");
    actions.assignSeat(memberId, inviteCode, selectedTable.id, seatIndex);
  }

  const selectStyle = { width: "100%", padding: "12px 13px", border: "1px solid var(--gold-soft)", background: "#fff", fontSize: 15.5, borderRadius: 2 };

  return (
    <>
      <SeatingRevealPanel state={state} actions={actions} selectStyle={selectStyle} />
      <p className="lede" style={{ textAlign: "left", margin: "0 0 16px" }}>
        Tap a table to see its seats. Drag a guest onto an empty seat — or tap a guest, then tap the seat.
        Drag tables and shapes to arrange the room; drag a wall's endpoints to angle or stretch it.
      </p>
      <p className="seating-shortcuts">
        <strong>With a mouse:</strong> Shift-click or drag a box to select several, then drag any of them to move them together.
        <span> <kbd>⌫</kbd> deletes · <kbd>⌘C</kbd> / <kbd>⌘V</kbd> copy and paste · <kbd>⌘D</kbd> duplicates · arrow keys nudge (hold <kbd>Shift</kbd> for 2 m) · <kbd>Esc</kbd> clears. On Windows use Ctrl.</span>
      </p>
      <div className="seating-toolbar">
        <button className="btn btn-primary" style={{ flex: "none" }} onClick={actions.addTable} disabled={state.loading}>+ Add table</button>
        <AddToRoomMenu onAdd={actions.addObject} disabled={state.loading} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginLeft: "auto" }}>
          <button className="btn btn-ghost" style={{ flex: "none" }} onClick={actions.downloadFloorPlan}>⬇ Download floor plan</button>
          <button className="btn btn-ghost" style={{ flex: "none" }} onClick={() => actions.patch({ view: "venue-display" })}>🖥 Open venue display</button>
        </div>
      </div>
      <RoomSizePanel state={state} actions={actions} />
      <div className="room-style">
        <span className="room-style-label">Chairs (whole venue)</span>
        <ColorSwatches label="Venue chair colour" options={CHAIR_COLORS} value={state.seatingChairColor || DEFAULT_CHAIR_COLOR} onChange={c => actions.saveChairColor(c)} />
      </div>
      <div className="seating-layout">
        <div className="seating-sidebar">
          <h4>Unseated guests</h4>
          {households.length === 0 && <p className="helptext">Everyone's seated.</p>}
          {households.map(h => (
            <div className="household-group" key={h.code}>
              <div className="hname">{h.name}</div>
              {h.unseated.map(m => (
                <button key={m.id} className={`guest-chip ${state.armedGuest?.memberId === m.id ? "armed" : ""}`}
                  draggable
                  onDragStart={e => e.dataTransfer.setData("text/plain", `${m.id}|${h.code}`)}
                  onClick={() => actions.armGuest(m.id, h.code)}>
                  {m.name}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="seating-main">
          <div className="level-bar">
            <span className="room-style-label">Level</span>
            <div className="segmented level-switch" role="group" aria-label="Level">
              <button type="button" className={!loft ? "on" : ""} aria-pressed={!loft} onClick={() => actions.selectLevel(null)}>Ground floor</button>
              {state.seatingLevels.map(l => (
                <button key={l.id} type="button" className={loft?.id === l.id ? "on" : ""} aria-pressed={loft?.id === l.id} onClick={() => actions.selectLevel(l.id)}>{l.name}</button>
              ))}
            </div>
            {state.seatingLevels.length < 5 && <button type="button" className="chip-btn" onClick={actions.addLevel} disabled={state.loading}>+ Add loft</button>}
          </div>
          {loft && <LoftPanel key={loft.id + loft.name} loft={loft} state={state} actions={actions} />}
          <div className="seating-canvas-wrap">
            <SeatingCanvas
              tables={previewTables.filter(onLevel)}
              objects={previewObjects.filter(onLevel)}
              levels={state.seatingLevels}
              currentLevel={loft}
              ghostTables={loft ? previewTables.filter(t => !t.level) : []}
              ghostObjects={loft ? previewObjects.filter(o => !o.level) : []}
              onLevelEdit={actions.editLevel}
              extent={{ tables: previewTables.filter(t => !onLevel(t)), objects: [...previewObjects.filter(o => !onLevel(o)), ...loftRects] }}
              chairColor={state.seatingChairColor}
              room={state.seatingRoom}
              onResizeRoom={loft ? undefined : (r, shift) => actions.saveRoom(r, shift)}
              editable
              selectedTableId={state.selectedTableId}
              onSelectTable={actions.selectTable}
              onDragTableEnd={actions.moveTable}
              occupancy={occupancy}
              occupiedSeats={occupiedSeats}
              selectedObjectId={state.selectedObjectId}
              onSelectObject={actions.selectObject}
              onObjectDragEnd={actions.moveObject}
              groupSelection={group}
              onToggleSelect={actions.toggleSelect}
              onBoxSelect={actions.boxSelect}
              onGroupDragEnd={actions.moveGroup}
            />
          </div>
          {group && (
            <div className="table-editor-panel group-panel">
              <h4>{actions.describeSelection(group)} selected</h4>
              <p className="helptext" style={{ margin: "0 0 14px" }}>
                Drag any of them to move them together, or use the arrow keys.
                {groupSeated > 0 && ` ${groupSeated} guest${groupSeated === 1 ? " is" : "s are"} seated at these tables.`}
              </p>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button className="btn btn-ghost" onClick={actions.clearSelection}>Clear selection</button>
                <button className="btn btn-ghost" style={{ color: "var(--error)", borderColor: "var(--error)" }} onClick={actions.deleteSelection} disabled={state.loading}>Delete</button>
                <button className="btn btn-primary" onClick={actions.duplicateSelection} disabled={state.loading}>Duplicate</button>
              </div>
            </div>
          )}
          {selectedTable && state.tableDraft && (
            <div className="table-editor-panel">
              <h4>Edit table{loft && <span className="level-tag">{loft.name}</span>}</h4>
              <div className="table-editor-row">
                <div className="field"><label>Label</label>
                  <input type="text" value={state.tableDraft.label} onChange={e => actions.updateTableDraftField("label", e.target.value)} />
                </div>
                <div className="field"><label>Shape</label>
                  <select style={selectStyle} value={state.tableDraft.shape} onChange={e => actions.setTableShape(e.target.value)}>
                    <option value="round">Round</option>
                    <option value="rect">Rectangular</option>
                    <option value="oval">Oval</option>
                    <option value="banquet">Banquet (long)</option>
                  </select>
                </div>
                <div className="field"><label>{state.tableDraft.shape === "oval" || state.tableDraft.shape === "banquet" ? "Width" : "Size"}</label>
                  <select style={selectStyle} value={state.tableDraft.size} onChange={e => actions.updateTableDraftField("size", Number(e.target.value))}>
                    <option value={70}>Small</option>
                    <option value={90}>Medium</option>
                    <option value={120}>Large</option>
                  </select>
                </div>
                {(state.tableDraft.shape === "oval" || state.tableDraft.shape === "banquet") && (
                  <div className="field"><label>Length</label>
                    <select style={selectStyle} value={state.tableDraft.size2 || 180} onChange={e => actions.updateTableDraftField("size2", Number(e.target.value))}>
                      <option value={140}>Short</option>
                      <option value={180}>Medium</option>
                      <option value={240}>Long</option>
                      <option value={300}>Extra long</option>
                    </select>
                  </div>
                )}
                <div className="field"><label>Capacity</label>
                  <input type="number" min="1" value={state.tableDraft.capacity} onChange={e => actions.updateTableDraftField("capacity", e.target.value)} />
                </div>
              </div>
              <div className="field style-field"><label>Rotation</label>
                <div className="rotate-row">
                  <button type="button" className="chip-btn" aria-label="Turn 15° anticlockwise" onClick={() => actions.updateTableDraftField("rotation", ((Number(state.tableDraft.rotation) || 0) + 345) % 360)}>↺ 15°</button>
                  <span className="rotate-value">{Number(state.tableDraft.rotation) || 0}°</span>
                  <button type="button" className="chip-btn" aria-label="Turn 15° clockwise" onClick={() => actions.updateTableDraftField("rotation", ((Number(state.tableDraft.rotation) || 0) + 15) % 360)}>↻ 15°</button>
                  {(Number(state.tableDraft.rotation) || 0) !== 0 && <button type="button" className="chip-btn" onClick={() => actions.updateTableDraftField("rotation", 0)}>Straighten</button>}
                </div>
              </div>
              <div className="field style-field"><label>Tablecloth</label>
                <ColorSwatches label="Tablecloth colour" value={state.tableDraft.color} noneLabel="Linen" onChange={c => actions.updateTableDraftField("color", c)} />
                <button type="button" className="btn-link apply-all" disabled={state.loading}
                  onClick={() => actions.styleAllTables({ color: state.tableDraft.color || null })}>Use this tablecloth on every table</button>
              </div>
              <div className="field style-field"><label>Chairs at this table</label>
                <ColorSwatches label="Chair colour for this table" options={CHAIR_COLORS} value={state.tableDraft.chairColor} noneLabel="Venue" onChange={c => actions.updateTableDraftField("chairColor", c)} />
                <div className="helptext">"Venue" uses the chairs set for the whole room (above the plan).</div>
              </div>
              <div className="btn-row" style={{ marginTop: 0, marginBottom: 18 }}>
                <button className="btn btn-ghost" onClick={actions.deselectTable}>Close</button>
                <button className="btn btn-ghost" style={{ color: "var(--error)", borderColor: "var(--error)" }} onClick={actions.deleteTable}>Delete table</button>
                <button className="btn btn-ghost" onClick={actions.duplicateSelection} disabled={state.loading}>Duplicate</button>
                <button className="btn btn-primary" onClick={actions.saveTableDraft} disabled={state.loading}>Save details</button>
              </div>

              <h4>Seats</h4>
              <ul className="seated-list">
                {seats.map(s => (
                  <li key={s.index}
                    className={`seat-row ${s.guest ? "filled" : "empty"}`}
                    onDragOver={!s.guest ? (e => e.preventDefault()) : undefined}
                    onDrop={!s.guest ? (e => handleSeatDrop(e, s.index)) : undefined}
                    onClick={!s.guest && state.armedGuest ? () => actions.assignSeat(state.armedGuest.memberId, state.armedGuest.inviteCode, selectedTable.id, s.index) : undefined}>
                    <span>Seat {s.index + 1}</span>
                    {s.guest
                      ? <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          {s.guest.name}
                          <button className="unseat-btn" onClick={() => actions.assignSeat(s.guest.memberId, s.guest.inviteCode, null, null)}>Unseat</button>
                        </span>
                      : <span className="helptext" style={{ margin: 0 }}>Empty — drag or tap a guest</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedObject && state.objectDraft && (
            <div className="table-editor-panel">
              <h4>Edit {FLOOR_ITEM_NAMES[selectedObject.type] || selectedObject.type}</h4>
              <div className="table-editor-row">
                <div className="field" style={{ flex: 2 }}><label>Label</label>
                  <input type="text" placeholder="e.g. Bar, Entrance, Dance floor" value={state.objectDraft.label}
                    onChange={e => actions.updateObjectDraftField("label", e.target.value)} />
                </div>
                {selectedObject.type === "rect" && (
                  <>
                    <div className="field"><label htmlFor="obj-width">Width (m)</label>
                      <input id="obj-width" type="number" min="0.5" max="100" step="0.5" value={state.objectDraft.size / UNITS_PER_M}
                        onChange={e => actions.updateObjectDraftField("size", Math.max(0.5, Number(e.target.value) || 0.5) * UNITS_PER_M)} />
                    </div>
                    <div className="field"><label htmlFor="obj-depth">Depth (m)</label>
                      <input id="obj-depth" type="number" min="0.5" max="100" step="0.5" value={objectDepth(state.objectDraft) / UNITS_PER_M}
                        onChange={e => actions.updateObjectDraftField("depth", Math.max(0.5, Number(e.target.value) || 0.5) * UNITS_PER_M)} />
                    </div>
                  </>
                )}
                {!isLineObject(selectedObject) && selectedObject.type !== "rect" && (
                  <div className="field"><label>Size</label>
                    <input type="number" min="10" value={state.objectDraft.size}
                      onChange={e => actions.updateObjectDraftField("size", Number(e.target.value))} />
                  </div>
                )}
              </div>
              {(selectedObject.type === "fireplace" || selectedObject.type === "stairs") && (
                <div className="field style-field"><label>{selectedObject.type === "stairs" ? "Direction (climbs toward)" : "Facing"}</label>
                  <div className="rotate-row">
                    <button type="button" className="chip-btn" onClick={() => actions.updateObjectDraftField("rotation", Math.round(featureAngle(state.objectDraft, roomOf(state.seatingRoom)) * 180 / Math.PI + 90 + 360) % 360)}>↻ Rotate 90°</button>
                    {state.objectDraft.rotation != null && <button type="button" className="chip-btn" onClick={() => actions.updateObjectDraftField("rotation", null)}>Auto (nearest wall)</button>}
                  </div>
                </div>
              )}
              {selectedObject.type !== "fireplace" && selectedObject.type !== "stairs" && (
                <div className="field style-field"><label>Colour</label>
                  <ColorSwatches label="Colour" options={selectedObject.type === "post" ? CHAIR_COLORS : FLOOR_COLORS} value={state.objectDraft.color} noneLabel="Natural" onChange={c => actions.updateObjectDraftField("color", c)} />
                </div>
              )}
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button className="btn btn-ghost" onClick={actions.deselectObject}>Close</button>
                <button className="btn btn-ghost" style={{ color: "var(--error)", borderColor: "var(--error)" }} onClick={actions.deleteObject}>Delete</button>
                <button className="btn btn-ghost" onClick={actions.duplicateSelection} disabled={state.loading}>Duplicate</button>
                <button className="btn btn-primary" onClick={actions.saveObjectDraft} disabled={state.loading}>Save</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// The loft being edited: its name, size, how to move it, and Delete.
function LoftPanel({ loft, state, actions }) {
  const [name, setName] = useState(loft.name);
  const n = state.seatingTables.filter(t => t.level === loft.id).length;
  return (
    <div className="loft-panel">
      <div className="loft-panel-row">
        <div className="field" style={{ margin: 0, flex: "1 1 180px" }}>
          <label htmlFor="loft-name">Loft name</label>
          <div className="settings-input-row">
            <input id="loft-name" className="settings-input" type="text" maxLength={40} value={name} onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && name.trim() !== loft.name) actions.renameLevel(loft.id, name); }} />
            {name.trim() !== loft.name && <button type="button" className="settings-clear" onClick={() => actions.renameLevel(loft.id, name)}>Save</button>}
          </div>
        </div>
        <div className="loft-size"><span className="room-style-label">Size</span><strong>{metres(loft.w)} × {metres(loft.h)}</strong></div>
        <button type="button" className="btn btn-ghost loft-delete" onClick={() => actions.deleteLevel(loft.id)} disabled={state.loading}>Delete loft</button>
      </div>
      <p className="helptext" style={{ margin: "8px 0 0" }}>
        Drag <strong>✥</strong> at its top-left to move it (everything on it moves too), or its bottom-right corner to resize it.
        Tables and items you add now go on the {loft.name}{n ? ` (${n} table${n === 1 ? "" : "s"} so far)` : ""}. The faded plan underneath is the ground floor.
      </p>
    </div>
  );
}

// Full-screen, admin-only: a large-format "find your name, find your table"
// display meant for a lobby screen/tablet or a printed poster — distinct from
// the personal per-household "Find My Seat" guest page (GuestSeating above),
// which deliberately hides everyone else's assignment. This one shows every
// seated guest, which is expected for physical venue signage but is gated
// behind admin auth (reached only via a button in the Seating tab) rather
// than a public URL, since nothing here should be reachable without the
// admin password.
function VenueDisplay({ state, actions }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null); // { tableId, tableLabel, seatIndex, name } | null — name/seatIndex null when selected by clicking a table rather than a guest
  const [transform, setTransform] = useState(() => fitSeatTransform(state.seatingTables, state.seatingRoom));
  const [viewMode, setViewMode] = useState("2d"); // '2d' | '3d' — see issue #4
  const [venueLevel, setVenueLevel] = useState(null); // 2D: which level is shown (a loft's id, or null = ground floor)
  const floorPlan3DRef = useRef(null);
  const animGenRef = useRef(0);

  const roster = [];
  Object.entries(state.guestList).forEach(([code, rec]) => {
    rec.members.forEach(m => {
      const a = state.seatingAssignments[m.id];
      if (!a) return;
      const table = state.seatingTables.find(t => t.id === a.tableId);
      const loftName = table && state.seatingLevels.find(l => l.id === table.level)?.name;
      roster.push({ memberId: m.id, name: m.name, tableId: a.tableId, seatIndex: a.seatIndex, tableLabel: table ? `${table.label}${loftName ? ` (${loftName})` : ""}` : "Table" });
    });
  });
  roster.sort((a, b) => a.name.localeCompare(b.name));

  const q = query.trim().toLowerCase();
  const filtered = q ? roster.filter(g => g.name.toLowerCase().includes(q)) : roster;
  const groups = {};
  const letters = [];
  filtered.forEach(g => {
    const letter = g.name[0].toUpperCase();
    if (!groups[letter]) { groups[letter] = []; letters.push(letter); }
    groups[letter].push(g);
  });

  function animateTo(target) {
    const myGen = ++animGenRef.current;
    const from = transform;
    const start = performance.now();
    function step(now) {
      if (animGenRef.current !== myGen) return; // superseded by a newer selection — drop this animation
      const t = Math.min(1, (now - start) / 450);
      const eased = 1 - Math.pow(1 - t, 3);
      setTransform({
        panX: from.panX + (target.panX - from.panX) * eased,
        panY: from.panY + (target.panY - from.panY) * eased,
        zoom: from.zoom + (target.zoom - from.zoom) * eased
      });
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function selectGuest(g) {
    setSelected({ tableId: g.tableId, tableLabel: g.tableLabel, seatIndex: g.seatIndex, name: g.name });
    const table = state.seatingTables.find(t => t.id === g.tableId);
    if (table) setVenueLevel(state.seatingLevels.some(l => l.id === table.level) ? table.level : null);
    if (table) animateTo(fitSeatTransform([table], state.seatingRoom));
  }
  // Reverse lookup for the 3D view: clicking a table (rather than searching a
  // name) selects it and shows everyone seated there.
  function selectTable(tableId) {
    if (!tableId) { setSelected(null); return; }
    const table = state.seatingTables.find(t => t.id === tableId);
    if (!table) { setSelected(null); return; }
    setSelected({ tableId, tableLabel: table.label, seatIndex: null, name: null });
  }
  function showWholeRoom() {
    setSelected(null);
    animateTo(fitSeatTransform(state.seatingTables, state.seatingRoom));
  }

  const venueLoft = state.seatingLevels.find(l => l.id === venueLevel) || null;
  const onVenueLevel = it => (state.seatingLevels.some(l => l.id === it.level) ? it.level : null) === (venueLoft?.id || null);
  const highlightColors = selected ? { [selected.tableId]: "#A9814C" } : {};
  const highlightSeatIndices = selected && selected.seatIndex != null ? { [selected.tableId]: new Set([selected.seatIndex]) } : {};
  const tableOccupants = selected && selected.name == null ? roster.filter(g => g.tableId === selected.tableId) : null;

  return (
    <div className="venue-display">
      <div className="venue-header">
        <div className="eyebrow">Reception Seating</div>
        <h1>{CONFIG.coupleNames}</h1>
        <div className="sub">Find your name below, then your table on the floor plan</div>
        <button className="venue-exit" onClick={() => actions.patch({ view: "admin" })}>&larr; Exit venue display</button>
      </div>
      <div className="venue-main">
        <div className="venue-panel">
          <div className="panel-head">
            <h2>Guest List</h2>
            <span className="count">{q ? `${filtered.length} of ${roster.length}` : `${roster.length} guests`}</span>
          </div>
          <div className="venue-search">
            <input type="text" value={query} placeholder="Search a name…" autoComplete="off"
              onChange={e => setQuery(e.target.value)} />
          </div>
          <div className="venue-columns">
            {letters.map(letter => (
              <div className="letter-group" key={letter}>
                <h3>{letter}</h3>
                {groups[letter].map(g => (
                  <button key={g.memberId}
                    className={`venue-guest-row ${selected?.memberId === g.memberId ? "active" : ""}`}
                    onClick={() => selectGuest(g)}>
                    <span className="guest-name">{g.name}</span>
                    <span className="leader"></span>
                    <span className="badge">{g.tableLabel}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
          {filtered.length === 0 && <p className="no-match">No names match that search.</p>}
        </div>
        <div className="venue-panel">
          <div className="panel-head">
            <h2>Floor Plan</h2>
            <div className="venue-controls">
              <span className="count">{state.seatingTables.length} tables</span>
              {viewMode === "2d" && state.seatingLevels.length > 0 && (
                <div className="view-toggle">
                  <button className={!venueLoft ? "active" : ""} onClick={() => setVenueLevel(null)}>Ground</button>
                  {state.seatingLevels.map(l => <button key={l.id} className={venueLoft?.id === l.id ? "active" : ""} onClick={() => setVenueLevel(l.id)}>{l.name}</button>)}
                </div>
              )}
              <div className="view-toggle">
                <button className={viewMode === "2d" ? "active" : ""} onClick={() => setViewMode("2d")}>2D</button>
                <button className={viewMode === "3d" ? "active" : ""} onClick={() => setViewMode("3d")}>3D</button>
              </div>
            </div>
          </div>
          <div className={`seating-canvas-wrap ${viewMode === "3d" ? "mode-3d" : ""}`} style={viewMode === "3d" ? { aspectRatio: `${roomOf(state.seatingRoom).w} / ${roomOf(state.seatingRoom).h}` } : undefined}>
            {viewMode === "2d" ? (
              <>
                <SeatingCanvas
                  tables={state.seatingTables.filter(onVenueLevel)}
                  objects={state.seatingObjects.filter(onVenueLevel)}
                  levels={state.seatingLevels}
                  currentLevel={venueLoft}
                  ghostTables={venueLoft ? state.seatingTables.filter(t => !t.level) : []}
                  ghostObjects={venueLoft ? state.seatingObjects.filter(o => !o.level) : []}
                  chairColor={state.seatingChairColor}
                  room={state.seatingRoom}
                  highlightColors={highlightColors}
                  highlightSeatIndices={highlightSeatIndices}
                  viewTransform={transform}
                  onViewTransformChange={setTransform}
                />
                <div className="zoom-controls">
                  <button onClick={() => setTransform(t => zoomSeatTransform(t, 1.25, state.seatingRoom))} aria-label="Zoom in">+</button>
                  <button onClick={() => setTransform(t => zoomSeatTransform(t, 1 / 1.25, state.seatingRoom))} aria-label="Zoom out">−</button>
                  <button onClick={showWholeRoom} aria-label="Show whole room">⦿</button>
                </div>
              </>
            ) : (
              <>
                <Suspense fallback={<div className="fp3d-loading" role="status">Loading 3D view…</div>}>
                  <FloorPlan3D
                    ref={floorPlan3DRef}
                    tables={state.seatingTables}
                    objects={state.seatingObjects}
                    levels={state.seatingLevels}
                    chairColor={state.seatingChairColor}
                    room={state.seatingRoom}
                    key={state.seatingRoom ? `${state.seatingRoom.w}x${state.seatingRoom.h}` : "room"}
                    focusTableId={selected?.tableId || null}
                    onSelectTable={selectTable}
                  />
                </Suspense>
                <div className="zoom-controls">
                  <button onClick={() => floorPlan3DRef.current?.zoomIn()} aria-label="Zoom in">+</button>
                  <button onClick={() => floorPlan3DRef.current?.zoomOut()} aria-label="Zoom out">−</button>
                  <button onClick={() => { setSelected(null); floorPlan3DRef.current?.recenter(); }} aria-label="Show whole room">⦿</button>
                </div>
              </>
            )}
          </div>
          {selected && (
            <p className="helptext" style={{ marginTop: 14, textAlign: "center" }}>
              {selected.name ? (
                <><strong>{selected.name}</strong> is seated at <strong>{selected.tableLabel}</strong>.</>
              ) : tableOccupants && tableOccupants.length ? (
                <><strong>{selected.tableLabel}</strong>: {tableOccupants.map(g => g.name).join(", ")}</>
              ) : (
                <><strong>{selected.tableLabel}</strong> has no seated guests yet.</>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* =========================================================
   ADMIN SETTINGS
   Per-event RSVP deadlines and headcount vs capacity. Capacity is
   informational only — RSVPs are never blocked when it's reached.
   The seated event's capacity is the seating tables' total, so it
   follows the floor plan instead of being typed in. See design.md §11.
   ========================================================= */
function eventHeadcount(guestList, eventId) {
  let invited = 0, attending = 0, households = 0, replied = 0;
  Object.values(guestList).forEach(rec => {
    if (!rec.invitedEvents.includes(eventId)) return;
    households++;
    invited += rec.members.length;
    if (rec.response) {
      replied++;
      // response.members includes any extra guests (plus-ones) the household added.
      attending += rec.response.members.filter(m => m.attending?.[eventId]).length;
    }
  });
  return { invited, attending, households, replied };
}

function savedCapacityStr(site, id) { return site.capacities?.[id] != null ? String(site.capacities[id]) : ""; }

/* Settings is an accordion of independent sections (one open at a time). Each
   section keeps its own unsaved draft and Save button; closed sections stay
   mounted (just hidden), so collapsing one never discards its edits. Each is
   keyed on its own saved values, so saving one section resets only that one. */
function AdminSettings({ state, actions }) {
  const [open, setOpen] = useState("events");
  const toggle = id => () => setOpen(o => (o === id ? null : id));
  const { deadlines, capacities, announcement, events, guestInfo, landingIntro, notifications } = state.siteSettings;
  return (
    <div className="settings-page">
      <div className="settings-intro">
        <h3>Settings</h3>
        <p>Changes show to guests the next time they open their invite — no redeploy needed.</p>
      </div>
      <EventSettings key={JSON.stringify(events)} state={state} actions={actions} open={open === "events"} onToggle={toggle("events")} />
      <DeadlineSettings key={JSON.stringify([deadlines, capacities])} state={state} actions={actions} open={open === "deadlines"} onToggle={toggle("deadlines")} />
      <AnnouncementSettings key={JSON.stringify(announcement)} state={state} actions={actions} open={open === "announcement"} onToggle={toggle("announcement")} />
      <GuestInfoSettings key={JSON.stringify(guestInfo)} state={state} actions={actions} open={open === "info"} onToggle={toggle("info")} />
      <IntroPhotoSettings key={JSON.stringify(landingIntro)} state={state} actions={actions} open={open === "photos"} onToggle={toggle("photos")} />
      <NotificationSettings key={JSON.stringify(notifications)} state={state} actions={actions} open={open === "email"} onToggle={toggle("email")} />
    </div>
  );
}

const SETTINGS_ICON_PROPS = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
const SETTINGS_ICONS = {
  events: <svg {...SETTINGS_ICON_PROPS}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></svg>,
  deadlines: <svg {...SETTINGS_ICON_PROPS}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>,
  announcement: <svg {...SETTINGS_ICON_PROPS}><path d="M3 11v2a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1z" /><path d="M16 9a4 4 0 0 1 0 6" /></svg>,
  info: <svg {...SETTINGS_ICON_PROPS}><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></svg>,
  email: <svg {...SETTINGS_ICON_PROPS}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>,
  photos: <svg {...SETTINGS_ICON_PROPS}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 16l-5-5-9 9" /></svg>,
};

function SettingsAccordion({ id, title, summary, open, onToggle, dirty, children }) {
  return (
    <section className={`acc ${open ? "open" : ""}`}>
      <h4 className="acc-h">
        <button type="button" className="acc-head" id={`acc-btn-${id}`} aria-expanded={open} aria-controls={`acc-${id}`} onClick={onToggle}>
          <span className="acc-ic">{SETTINGS_ICONS[id]}</span>
          <span className="acc-text">
            <span className="acc-title">{title}{dirty && <span className="acc-dirty">Unsaved</span>}</span>
            <span className="acc-sum">{summary}</span>
          </span>
          <svg className="acc-chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      </h4>
      <div className="acc-body" id={`acc-${id}`} role="region" aria-labelledby={`acc-btn-${id}`} hidden={!open}>{children}</div>
    </section>
  );
}

// Time zone picker: the likely ones first, then every zone the browser knows.
const COMMON_TIME_ZONES = [
  ["Australia/Adelaide", "Adelaide"], ["Australia/Darwin", "Darwin"], ["Australia/Brisbane", "Brisbane"],
  ["Australia/Sydney", "Sydney / Melbourne / Canberra"], ["Australia/Hobart", "Hobart"], ["Australia/Perth", "Perth"],
  ["Pacific/Auckland", "Auckland"],
];
function allTimeZones() { try { return Intl.supportedValuesOf("timeZone"); } catch { return []; } }

function eventDraftFrom(ev) {
  return { name: ev.name, date: ev.date, time: ev.time, timeZone: ev.timeZone || CONFIG.timeZone, venue: ev.venue, address: ev.address || "", dressCode: ev.dressCode || "", dressNote: ev.dressNote || "" };
}
function eventDraftErrors(d) {
  const e = {};
  if (!d.name.trim()) e.name = "Give the event a name.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) e.date = "Pick a date.";
  if (!/^\d{2}:\d{2}$/.test(d.time)) e.time = "Pick a start time.";
  if (!isValidTimeZone(d.timeZone)) e.timeZone = "Pick a time zone.";
  if (!d.venue.trim()) e.venue = "Add the venue.";
  return e;
}

function EventSettings({ state, actions, open, onToggle }) {
  const savedDraft = Object.fromEntries(eventsList().map(e => [e.id, eventDraftFrom(e)]));
  const [draft, setDraft] = useState(savedDraft);
  const set = (id, field, value) => setDraft(d => ({ ...d, [id]: { ...d[id], [field]: value } }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft);
  const errors = Object.fromEntries(eventsList().map(e => [e.id, eventDraftErrors(draft[e.id])]));
  const valid = Object.values(errors).every(e => Object.keys(e).length === 0);
  const extraZones = allTimeZones().filter(z => !COMMON_TIME_ZONES.some(([c]) => c === z));
  const summary = eventsList().map(e => `${e.name} · ${formatYmdShort(e.date, true)}`).join(" · ")
    + (eventsList().every(e => (e.timeZone || CONFIG.timeZone) === CONFIG.timeZone) ? ` · ${tzCity(CONFIG.timeZone)} time` : "");

  function save() {
    const events = Object.fromEntries(Object.entries(draft).map(([id, d]) => [id, { ...d, name: d.name.trim(), venue: d.venue.trim(), address: d.address.trim(), dressCode: d.dressCode.trim(), dressNote: d.dressCode.trim() ? d.dressNote.trim() : "" }]));
    actions.saveSettings({ events });
  }

  return (
    <SettingsAccordion id="events" title="Event details" summary={summary} open={open} onToggle={onToggle} dirty={dirty}>
      <p className="settings-help">
        What guests see on every page and in emails. Each event's time is in its own time zone — daylight saving is
        handled for you, and the countdown and reply-by cut-off use it wherever the guest is.
      </p>
      <div className="settings-events-grid">
        {eventsList().map(ev => {
          const d = draft[ev.id], err = errors[ev.id], idp = `event-${ev.id}`;
          const preview = { ...d, name: d.name || ev.name };
          return (
            <div className="settings-card" key={ev.id}>
              <div className="field">
                <div className="settings-label-row">
                  <label htmlFor={`${idp}-name`}>Event name</label>
                  {ev.seated && <span className="settings-badge">Has seating plan</span>}
                </div>
                <input id={`${idp}-name`} className="settings-input" type="text" maxLength={100} value={d.name} onChange={e => set(ev.id, "name", e.target.value)} />
                {err.name && <div className="settings-warn">{err.name}</div>}
              </div>
              <div className="settings-two">
                <div className="field">
                  <label htmlFor={`${idp}-date`}>Date</label>
                  <input id={`${idp}-date`} className="settings-input" type="date" value={d.date} onChange={e => set(ev.id, "date", e.target.value)} />
                  {err.date && <div className="settings-warn">{err.date}</div>}
                </div>
                <div className="field">
                  <label htmlFor={`${idp}-time`}>Start time</label>
                  <input id={`${idp}-time`} className="settings-input" type="time" value={d.time} onChange={e => set(ev.id, "time", e.target.value)} />
                  {err.time && <div className="settings-warn">{err.time}</div>}
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${idp}-tz`}>Time zone</label>
                <select id={`${idp}-tz`} className="settings-input" value={d.timeZone} onChange={e => set(ev.id, "timeZone", e.target.value)}>
                  <optgroup label="Common">
                    {COMMON_TIME_ZONES.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
                  </optgroup>
                  {extraZones.length > 0 && (
                    <optgroup label="All time zones">
                      {extraZones.map(z => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
                    </optgroup>
                  )}
                </select>
                {!err.date && !err.time && !err.timeZone && (
                  <div className="helptext">{tzOffsetLabel(d.date, d.time, d.timeZone)} on {formatYmdShort(d.date, true)}</div>
                )}
              </div>
              <div className="field">
                <label htmlFor={`${idp}-venue`}>Venue name</label>
                <input id={`${idp}-venue`} className="settings-input" type="text" maxLength={150} value={d.venue} onChange={e => set(ev.id, "venue", e.target.value)} />
                {err.venue && <div className="settings-warn">{err.venue}</div>}
              </div>
              <div className="field">
                <label htmlFor={`${idp}-address`}>Venue address (optional)</label>
                <input id={`${idp}-address`} className="settings-input" type="text" maxLength={300} value={d.address} placeholder="e.g. 12 Smith St, Adelaide"
                  onChange={e => set(ev.id, "address", e.target.value)} />
                <div className="helptext">Used for the map and “Get Directions”. Leave blank to search by venue name.</div>
              </div>
              <div className="field">
                <label htmlFor={`${idp}-dress`}>Dress code (optional)</label>
                <input id={`${idp}-dress`} className="settings-input" type="text" maxLength={80} value={d.dressCode} placeholder="e.g. Cocktail"
                  onChange={e => set(ev.id, "dressCode", e.target.value)} />
              </div>
              {d.dressCode.trim() && (
                <div className="field">
                  <label htmlFor={`${idp}-dress-note`}>Dress code note (optional)</label>
                  <textarea id={`${idp}-dress-note`} className="settings-input settings-input-short" maxLength={300} value={d.dressNote}
                    placeholder="e.g. The ceremony is on the lawn."
                    onChange={e => set(ev.id, "dressNote", e.target.value)} />
                  <div className="helptext">Shown under the dress code on the guest's Details page.</div>
                </div>
              )}
              {Object.keys(err).length === 0 && (
                <div className="settings-preview"><span>Guests see:</span> {eventDateText(preview)} · {eventTimeText(preview)} · {d.venue.trim()}{d.dressCode.trim() ? ` · Dress code: ${d.dressCode.trim()}` : ""}</div>
              )}
            </div>
          );
        })}
      </div>
      <p className="settings-help" style={{ margin: "4px 0 0" }}>Adding or removing an event is a code change, because every invitation and RSVP is linked to it.</p>
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty || !valid} onClick={save}>
          {state.loading ? <><span className="spinner" />Saving…</> : !dirty ? "Event details saved" : valid ? "Save event details" : "Fix the highlighted fields"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

const MAX_GUEST_INFO_ITEMS = 20;

function GuestInfoSettings({ state, actions, open, onToggle }) {
  const saved = guestInfoList();
  const [items, setItems] = useState(() => saved.map(i => ({ title: i.title, body: i.body, key: genId() })));
  const clean = items.map(i => ({ title: i.title.trim(), body: i.body.trim() }));
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved.map(i => ({ title: i.title, body: i.body })));
  const missingTitle = clean.some(i => !i.title);
  const update = (key, field, value) => setItems(list => list.map(i => (i.key === key ? { ...i, [field]: value } : i)));
  const move = (idx, delta) => setItems(list => {
    const next = [...list]; const [it] = next.splice(idx, 1); next.splice(idx + delta, 0, it); return next;
  });
  const summary = saved.length ? saved.map(i => i.title).join(" · ") : "Nothing extra on the Details page";

  return (
    <SettingsAccordion id="info" title="Guest information" summary={summary} open={open} onToggle={onToggle} dirty={dirty}>
      <p className="settings-help">Shown on every guest's Details page, below the events, in this order — dress code, gifts, parking, anything else.</p>
      {eventsList().some(e => e.dressCode) && saved.some(i => /dress/i.test(i.title)) && (
        <p className="settings-note">Each event now has its own dress code (Event details), so you may not need the “{saved.find(i => /dress/i.test(i.title)).title}” item here. Every guest sees it, whichever events they're invited to.</p>
      )}
      {items.length === 0 && <p className="helptext" style={{ marginTop: 0 }}>No items — the Details page will just show the events.</p>}
      {items.map((it, idx) => (
        <div className="settings-card guest-info-item" key={it.key}>
          <div className="field">
            <label htmlFor={`info-title-${it.key}`}>Title</label>
            <input id={`info-title-${it.key}`} className="settings-input" type="text" maxLength={80} value={it.title} placeholder="e.g. Parking"
              onChange={e => update(it.key, "title", e.target.value)} />
            {!it.title.trim() && <div className="settings-warn">Add a title (or remove this item).</div>}
          </div>
          <div className="field">
            <label htmlFor={`info-body-${it.key}`}>Text</label>
            <textarea id={`info-body-${it.key}`} className="settings-input" maxLength={1000} value={it.body}
              onChange={e => update(it.key, "body", e.target.value)} />
          </div>
          <div className="settings-item-actions">
            <button type="button" className="settings-clear" disabled={idx === 0} onClick={() => move(idx, -1)} aria-label={`Move "${it.title || "item"}" up`}>Move up</button>
            <button type="button" className="settings-clear" disabled={idx === items.length - 1} onClick={() => move(idx, 1)} aria-label={`Move "${it.title || "item"}" down`}>Move down</button>
            <button type="button" className="settings-clear danger" onClick={() => setItems(list => list.filter(i => i.key !== it.key))} aria-label={`Remove "${it.title || "item"}"`}>Remove</button>
          </div>
        </div>
      ))}
      {items.length < MAX_GUEST_INFO_ITEMS && (
        <button type="button" className="settings-add" onClick={() => setItems(list => [...list, { title: "", body: "", key: genId() }])}>+ Add an item</button>
      )}
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty || missingTitle} onClick={() => actions.saveSettings({ guestInfo: clean })}>
          {state.loading ? <><span className="spinner" />Saving…</> : !dirty ? "Guest information saved" : missingTitle ? "Every item needs a title" : "Save guest information"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

function IntroPhotoSettings({ state, actions, open, onToggle }) {
  const li = state.siteSettings.landingIntro;
  const saved = {
    photos: (li?.photos || []).map(p => ({ id: p.id, caption: p.caption || "" })),
    title: li?.title || "", subtitle: li?.subtitle || "",
    secondsPerPhoto: Number(li?.secondsPerPhoto) || 2.6,
  };
  const [photos, setPhotos] = useState(() => saved.photos.map(p => ({ ...p, key: genId() })));
  const [title, setTitle] = useState(saved.title);
  const [subtitle, setSubtitle] = useState(saved.subtitle);
  const [speed, setSpeed] = useState(saved.secondsPerPhoto);
  const [uploading, setUploading] = useState(null); // null | { done, total }
  const [uploadErr, setUploadErr] = useState("");
  const fileRef = useRef(null);
  const clean = { photos: photos.map(p => ({ id: p.id, caption: p.caption.trim() })), title: title.trim(), subtitle: subtitle.trim(), secondsPerPhoto: speed };
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved);
  const room = INTRO_MAX_PHOTOS - photos.length;
  const update = (key, caption) => setPhotos(list => list.map(p => (p.key === key ? { ...p, caption } : p)));
  const move = (idx, delta) => setPhotos(list => {
    const next = [...list]; const [it] = next.splice(idx, 1); next.splice(idx + delta, 0, it); return next;
  });
  async function addFiles(fileList) {
    const files = [...fileList].filter(f => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name)).slice(0, room);
    if (!files.length) return;
    setUploadErr("");
    let failed = 0;
    for (let i = 0; i < files.length; i++) {
      setUploading({ done: i, total: files.length });
      const id = await actions.uploadIntroPhoto(files[i]);
      if (id) setPhotos(list => [...list, { id, caption: "", key: genId() }]);
      else failed++;
    }
    setUploading(null);
    if (failed) setUploadErr(`${failed} photo${failed === 1 ? "" : "s"} couldn't be added. Try a JPEG or PNG, or a different photo.`);
  }
  const summary = saved.photos.length
    ? `${saved.photos.length} photo${saved.photos.length === 1 ? "" : "s"}${saved.title ? ` · “${saved.title}”` : ""}`
    : "Off — guests go straight to the seal";

  return (
    <SettingsAccordion id="photos" title="Landing photos" summary={summary} open={open} onToggle={onToggle} dirty={dirty || !!uploading}>
      <p className="settings-help">A short photo intro guests see the first time they open their invite, before the seal. Photos play in this order. Remove them all to turn the intro off. To watch it, use <strong>Preview as guest</strong> on any household.</p>
      {photos.length === 0 && <p className="helptext" style={{ marginTop: 0 }}>No photos yet. Guests go straight to the seal.</p>}
      {photos.map((p, idx) => (
        <div className="settings-card intro-admin-item" key={p.key}>
          <img className="intro-thumb" src={introPhotoUrl(p.id)} alt={`Photo ${idx + 1}`} />
          <div className="intro-admin-fields">
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor={`intro-cap-${p.key}`}>Photo {idx + 1} caption (optional)</label>
              <input id={`intro-cap-${p.key}`} className="settings-input" type="text" maxLength={80} value={p.caption}
                placeholder="e.g. Where it started"
                onChange={e => update(p.key, e.target.value)} />
            </div>
            <div className="settings-item-actions">
              <button type="button" className="settings-clear" disabled={idx === 0} onClick={() => move(idx, -1)} aria-label={`Move photo ${idx + 1} up`}>Move up</button>
              <button type="button" className="settings-clear" disabled={idx === photos.length - 1} onClick={() => move(idx, 1)} aria-label={`Move photo ${idx + 1} down`}>Move down</button>
              <button type="button" className="settings-clear danger" onClick={() => setPhotos(list => list.filter(x => x.key !== p.key))} aria-label={`Remove photo ${idx + 1}`}>Remove</button>
            </div>
          </div>
        </div>
      ))}
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = ""; }} />
      {room > 0 ? (
        <button type="button" className="settings-add" disabled={!!uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <><span className="spinner dark" />Adding photo {uploading.done + 1} of {uploading.total}…</> : photos.length ? "+ Add more photos" : "+ Add photos"}
        </button>
      ) : <p className="helptext">That's the maximum of {INTRO_MAX_PHOTOS} photos.</p>}
      {uploadErr && <div className="settings-warn" role="alert">{uploadErr}</div>}
      {photos.length > 0 && (
        <div className="settings-card">
          <div className="field">
            <label htmlFor="intro-title">Title over the last photo (optional)</label>
            <input id="intro-title" className="settings-input" type="text" maxLength={60} value={title} placeholder="e.g. Daniel & Faith" onChange={e => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="intro-subtitle">Line under the title (optional)</label>
            <input id="intro-subtitle" className="settings-input" type="text" maxLength={60} value={subtitle} placeholder="e.g. 06 · 08 · 2027" onChange={e => setSubtitle(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="intro-speed">Speed</label>
            <select id="intro-speed" className="settings-input" value={speed} onChange={e => setSpeed(Number(e.target.value))}>
              {INTRO_SPEEDS.map(([s, label]) => <option key={s} value={s}>{label} — about {s} s per photo</option>)}
            </select>
          </div>
        </div>
      )}
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty || !!uploading} onClick={() => actions.saveSettings({ landingIntro: clean })}>
          {state.loading ? <><span className="spinner" />Saving…</> : uploading ? "Adding photos…" : !dirty ? "Landing photos saved" : "Save landing photos"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

function NotificationSettings({ state, actions, open, onToggle }) {
  const saved = state.siteSettings.notifications?.rsvpAlerts !== false;
  const [alerts, setAlerts] = useState(saved);
  const dirty = alerts !== saved;
  // Ask the relay for today's count each time the section is opened.
  useEffect(() => { if (open) actions.loadEmailStatus(); }, [open]);
  const st = state.emailStatus;
  const left = st?.remaining;
  const quotaText = !st ? "Checking…"
    : Number.isFinite(left) ? `${left} of about ${GMAIL_DAILY_LIMIT}`
    : st.reason === "relay-outdated" ? "Not available yet — the Google Apps Script relay needs updating (see README)."
    : st.reason === "not-configured" ? "Not available — the email relay isn't set up."
    : "Couldn't check right now — try again later.";
  const summary = `New RSVP alerts: ${saved ? "On" : "Off"}${Number.isFinite(left) ? ` · ${left} email${left === 1 ? "" : "s"} left today` : ""}`;
  return (
    <SettingsAccordion id="email" title="Email notifications" summary={summary} open={open} onToggle={onToggle} dirty={dirty}>
      <p className="settings-help">
        Every email the site sends (RSVP confirmations, your alerts, updates and reminders) comes out of the same Gmail
        allowance of about {GMAIL_DAILY_LIMIT} a day, which resets daily.
      </p>
      <div className="settings-card">
        <div className="switch-row">
          <label className="switch-text" htmlFor="rsvp-alerts">
            <span className="switch-title">Email me when a guest RSVPs</span>
            <span className="helptext" style={{ marginTop: 3 }}>
              Sends a summary to {st?.notifyEmail ? <strong>{st.notifyEmail}</strong> : "your notification email"} each time a household replies or
              changes their answers. Guests always get their own confirmation either way.
            </span>
          </label>
          <input id="rsvp-alerts" type="checkbox" role="switch" className="switch" checked={alerts} onChange={e => setAlerts(e.target.checked)} />
        </div>
        {!alerts && <div className="helptext" style={{ marginTop: 10 }}>With alerts off, new replies still show in the Guest list straight away.</div>}
        {st && !st.notifyEmail && alerts && <div className="settings-warn">No notification email is set up (ADMIN_NOTIFY_EMAIL), so alerts aren't being sent.</div>}
        <div className={`email-quota-row ${Number.isFinite(left) || !st ? "" : "msg"}`}>
          <span>Emails left today</span>
          <strong className={Number.isFinite(left) && left < 10 ? "low" : ""}>{quotaText}</strong>
        </div>
      </div>
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty}
          onClick={() => actions.saveSettings({ notifications: { rsvpAlerts: alerts } })}>
          {state.loading ? <><span className="spinner" />Saving…</> : dirty ? (alerts ? "Turn alerts on" : "Turn alerts off") : "Saved"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

function AnnouncementSettings({ state, actions, open, onToggle }) {
  const saved = state.siteSettings.announcement || { message: "", until: "" };
  const [message, setMessage] = useState(saved.message);
  const [until, setUntil] = useState(saved.until);
  const dirty = message.trim() !== saved.message || (message.trim() ? until : "") !== saved.until;
  const live = activeAnnouncement(state.siteSettings);
  const summary = live ? `Showing: “${saved.message.length > 48 ? saved.message.slice(0, 48) + "…" : saved.message}”`
    : saved.message ? "Saved, but its end date has passed — not showing" : "Off — nothing showing to guests";
  return (
    <SettingsAccordion id="announcement" title="Announcement" summary={summary} open={open} onToggle={onToggle} dirty={dirty}>
      <p className="settings-help">
        A short note shown at the top of every guest's page when they open their invite — no email needed, so it reaches
        everyone, including people who haven't replied yet. Leave it blank to show nothing.
      </p>
      <div className="settings-card">
        <div className="field">
          <label htmlFor="announcement-message">Message</label>
          <textarea id="announcement-message" className="settings-input" maxLength={2000} value={message}
            placeholder="e.g. Parking at the vineyard is limited — we recommend carpooling!"
            onChange={e => setMessage(e.target.value)} />
          <div className="helptext">{message.length}/2000</div>
        </div>
        <div className="field">
          <label htmlFor="announcement-until">Show until (optional)</label>
          <div className="settings-input-row">
            <input id="announcement-until" className="settings-input" type="date" value={until} onChange={e => setUntil(e.target.value)} />
            {until && <button type="button" className="settings-clear" onClick={() => setUntil("")}>Clear</button>}
          </div>
          <div className="helptext">{until ? `Hidden from guests after ${formatYmd(until)}.` : "Shown until you remove it."}</div>
        </div>
        <div className="helptext" style={{ marginTop: 0 }}>
          Status: {live ? "showing to guests now." : saved.message ? "saved, but the end date has passed — not showing." : "nothing is showing."}
        </div>
        {message.trim() && (
          <div style={{ marginTop: 14 }}>
            <div className="helptext" style={{ marginBottom: 6 }}>Preview</div>
            <div className="announcement" style={{ marginBottom: 0 }}>
              <div className="announcement-eyebrow">A note from {CONFIG.coupleNames}</div>
              <div className="announcement-body">{message.trim()}</div>
            </div>
          </div>
        )}
      </div>
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty}
          onClick={() => actions.saveSettings({ announcement: { message: message.trim(), until } })}>
          {state.loading ? <><span className="spinner" />Saving…</> : dirty ? (message.trim() ? "Save announcement" : "Remove announcement") : "Announcement saved"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

function DeadlineSettings({ state, actions, open, onToggle }) {
  const hasSeated = eventsList().some(e => e.seated);
  useEffect(() => { if (hasSeated && !state.seatingLoaded && !state.seatingLoading) actions.loadSeating(); }, [state.seatingLoaded, state.seatingLoading]);

  const saved = state.siteSettings;
  const [deadlines, setDeadlines] = useState(() => Object.fromEntries(eventsList().map(e => [e.id, saved.deadlines?.[e.id] || ""])));
  const [capacities, setCapacities] = useState(() => Object.fromEntries(eventsList().filter(e => !e.seated).map(e => [e.id, savedCapacityStr(saved, e.id)])));
  const dirty = eventsList().some(e => deadlines[e.id] !== (saved.deadlines?.[e.id] || ""))
    || Object.entries(capacities).some(([id, v]) => v.trim() !== savedCapacityStr(saved, id));
  const seatCapacity = state.seatingTables.reduce((n, t) => n + (Number(t.capacity) || 0), 0);

  const summaryParts = [];
  const dlSet = eventsList().filter(e => saved.deadlines?.[e.id]);
  summaryParts.push(dlSet.length ? `Reply by ${dlSet.map(e => formatYmdShort(saved.deadlines[e.id])).join(" & ")}` : "No reply-by dates set");
  summaryParts.push(eventsList().map(e => {
    const att = eventHeadcount(state.guestList, e.id).attending;
    const cap = e.seated ? (state.seatingLoaded ? seatCapacity : null) : saved.capacities?.[e.id];
    return cap != null ? `${att} of ${cap}` : `${att}`;
  }).join(" · ") + " attending");
  return (
    <SettingsAccordion id="deadlines" title="RSVP deadlines & numbers" summary={summaryParts.join(" · ")} open={open} onToggle={onToggle} dirty={dirty}>
      <p className="settings-help">
        Each event has its own reply-by date, shown to guests on their Details page and RSVP form (only for the events
        they're invited to). Guests can still reply after it passes. Capacity is for your reference only — nothing is
        blocked when it's reached.
      </p>
      {eventsList().map(ev => {
        const hc = eventHeadcount(state.guestList, ev.id);
        const capStr = capacities[ev.id] ?? "";
        const cap = ev.seated ? (state.seatingLoaded ? seatCapacity : null) : (capStr.trim() === "" ? null : Number(capStr));
        const dl = deadlines[ev.id];
        const evDate = eventYmd(ev);
        const tooLate = dl && evDate && dl >= evDate;
        const over = cap != null && hc.attending > cap;
        return (
          <div className="settings-card" key={ev.id}>
            <div className="settings-card-head">
              <div className="settings-ev-name">{ev.name}</div>
              <div className="settings-ev-meta">{eventDateText(ev)} · {eventTimeText(ev)} · {ev.venue}</div>
            </div>
            <div className="settings-grid">
              <div className="field">
                <label htmlFor={`deadline-${ev.id}`}>Reply by</label>
                <div className="settings-input-row">
                  <input id={`deadline-${ev.id}`} className="settings-input" type="date" value={dl} max={evDate || undefined}
                    onChange={e => setDeadlines({ ...deadlines, [ev.id]: e.target.value })} />
                  {dl && <button type="button" className="settings-clear" onClick={() => setDeadlines({ ...deadlines, [ev.id]: "" })}>Clear</button>}
                </div>
                <div className="helptext">{dl ? `Guests see: "RSVP by ${formatYmd(dl)}"` : "Not set — guests won't see a reply-by date for this event."}</div>
                {tooLate && <div className="settings-warn">This is on or after the event itself ({formatYmd(evDate)}).</div>}
              </div>
              <div className="field">
                <label htmlFor={`capacity-${ev.id}`}>Capacity</label>
                {ev.seated ? (
                  <div className="settings-derived" id={`capacity-${ev.id}`}>
                    {state.seatingLoaded ? seatCapacity : "…"}
                    <span>from {state.seatingTables.length} seating table{state.seatingTables.length === 1 ? "" : "s"} — updates as you add tables</span>
                  </div>
                ) : (
                  <input id={`capacity-${ev.id}`} className="settings-input" type="number" inputMode="numeric" min="0" step="1" placeholder="e.g. 80"
                    value={capStr} onChange={e => setCapacities({ ...capacities, [ev.id]: e.target.value })} />
                )}
              </div>
            </div>
            <div className="headcount">
              <div className="headcount-row">
                <span><strong>{hc.attending}</strong> attending{cap != null ? ` of ${cap}` : ""}</span>
                <span className="sub">{hc.replied} of {hc.households} household{hc.households === 1 ? "" : "s"} replied · {hc.invited} guest{hc.invited === 1 ? "" : "s"} invited</span>
              </div>
              {cap > 0 && (
                <div className="headcount-bar" role="img" aria-label={`${hc.attending} attending of ${cap}`}>
                  <div className={over ? "over" : ""} style={{ width: `${Math.min(100, Math.round((hc.attending / cap) * 100))}%` }} />
                </div>
              )}
              {over && <div className="settings-warn">{hc.attending - cap} over capacity.</div>}
            </div>
          </div>
        );
      })}
      <div className={`settings-actions ${dirty ? "dirty" : ""}`}>
        <button className="btn btn-primary" disabled={state.loading || !dirty}
          onClick={() => actions.saveSettings({ deadlines, capacities: Object.fromEntries(Object.entries(capacities).map(([id, v]) => [id, v.trim()])) })}>
          {state.loading ? <><span className="spinner" />Saving…</> : dirty ? "Save changes" : "All changes saved"}
        </button>
      </div>
    </SettingsAccordion>
  );
}

// How many households can see the registry right now / will once they RSVP (Admin › Registry).
function registryReach(state) {
  const settings = state.registry?.settings;
  if (!settings) return null;
  const on = { ...settings, enabled: true };
  let visible = 0, waiting = 0;
  for (const rec of Object.values(state.guestList || {})) {
    const a = registryAccess(rec, on);
    if (a === "visible") visible++;
    else if (a === "needs-rsvp") waiting++;
  }
  return { visible, waiting };
}

function Admin({ state, actions }) {
  return (
    <div className="admin-shell">
      <div className="admin-topbar">
        <h2>RSVP Dashboard</h2>
        <div>
          <button className="btn-link" onClick={actions.refreshAdmin}>Refresh</button>
          &nbsp;|&nbsp;
          <button className="btn-link" onClick={actions.exitToPublic}>Sign out</button>
        </div>
      </div>
      <div className="admin-wrap">
        <div className="tabs">
          <button className={`tab-btn ${state.adminTab === "guestlist" ? "active" : ""}`} onClick={() => actions.patch({ adminTab: "guestlist" })}>Guest List</button>
          <button className={`tab-btn ${state.adminTab === "responses" ? "active" : ""}`} onClick={() => actions.patch({ adminTab: "responses" })}>Responses &amp; Stats</button>
          <button className={`tab-btn ${state.adminTab === "seating" ? "active" : ""}`} onClick={() => actions.patch({ adminTab: "seating" })}>Seating</button>
          <button className={`tab-btn ${state.adminTab === "registry" ? "active" : ""}`} onClick={() => actions.patch({ adminTab: "registry" })}>Registry</button>
          <button className={`tab-btn ${state.adminTab === "settings" ? "active" : ""}`} onClick={() => actions.patch({ adminTab: "settings" })}>Settings</button>
        </div>
        {state.adminTab === "guestlist" && <AdminGuestList state={state} actions={actions} />}
        {state.adminTab === "responses" && <AdminResponses state={state} actions={actions} />}
        {state.adminTab === "seating" && <AdminSeating state={state} actions={actions} />}
        {state.adminTab === "registry" && <AdminRegistry state={state} actions={actions} reach={registryReach(state)} />}
        {state.adminTab === "settings" && <AdminSettings state={state} actions={actions} />}
      </div>
    </div>
  );
}

/* =========================================================
   APP
   ========================================================= */
export default function App() {
  const [state, setState] = useState({
    ready: false,
    view: "no-invite", // no-invite | invalid-invite | guest-landing | guest-menu | guest-location | guest-details | guest-seating | guest-registry | guest-form | guest-confirm | admin-login | admin | venue-display
    inviteCode: null,
    currentRecord: null,
    previewMode: false,
    step: 1,
    draft: null,
    errors: {},
    loading: false,
    toast: null,
    guestList: {},
    // Admin-set site settings (per-event RSVP deadlines; capacities are admin-only).
    // Guests get theirs from /api/invite, the admin from "get-settings".
    siteSettings: { deadlines: {}, capacities: {}, announcement: { message: "", until: "" }, events: {}, guestInfo: null, landingIntro: null },
    // admin
    adminInput: "",
    adminPassword: "",
    adminError: "",
    adminAuthed: false,
    adminTab: "guestlist", // guestlist | responses | seating | registry | settings
    registry: null, // Admin › Registry: { settings, items } from "registry-list"
    adminSearch: "",
    openRows: {},
    qrModalCode: null,
    householdDraft: null,
    introPending: false,
    editingCode: null,
    // admin: email guests (see EmailGuestsPanel)
    emailKind: "update", // update | reminder
    emailStatus: null, // { notifyEmail, remaining, reason } from "email-status" (see loadEmailStatus)
    emailAudience: "all",
    reminderAudience: "not-replied",
    reminderSubject: "A friendly reminder to RSVP",
    reminderNote: "",
    emailSubject: "",
    emailMessage: "",
    emailSending: false,
    emailProgress: null, // { done, total } while a send is running
    emailResult: null,   // { sent, failed: [{ code, status, reason }] } after it finishes
    // admin: seating
    seatingTables: [],
    seatingAssignments: {},
    seatingObjects: [],
    seatingChairColor: null, // the venue's chair colour (each table may override it)
    seatingRoom: null, // { w, h } in plan units (50 = 1 m); null = the default 20 m × 14 m
    roomNotice: null, // { text, undo } after the room grew to fit a dropped item
    seatingRevealMode: "locked",
    seatingRevealAt: null,
    seatingLoaded: false,
    seatingLoading: false,
    selectedTableId: null,
    tableDraft: null,
    selectedObjectId: null,
    objectDraft: null,
    armedGuest: null,
    groupSelection: null, // several tables/items selected at once (desktop): { tables: [ids], objects: [ids] }
    seatingLevels: [], // lofts: [{ id, name, x, y, w, h }] (see getLevels in functions/_lib/db.js)
    seatingLevel: null // the level being edited: a loft's id, or null for the ground floor
  });

  const patch = p => setState(s => ({ ...s, ...p }));
  // The latest state, for timers that fire after a later render (see nudgeSelection).
  const stateRef = useRef(state);
  stateRef.current = state;

  // Seating requests (background polling + every add/move/delete/assign) can
  // resolve out of order — e.g. a 5s poll fired before a manual "add shape"
  // click can still land after it. Without a guard, that stale response
  // overwrites the newer state and the just-added shape silently vanishes,
  // which looks exactly like "adding a shape doesn't work." This ref tracks
  // the most recently *issued* seating request; a response only gets applied
  // if it's still the newest one by the time it comes back.
  const seatingSeqRef = useRef(0);
  async function seatingMutate(action, payload) {
    const mySeq = ++seatingSeqRef.current;
    const data = await apiAdmin(state.adminPassword, action, payload);
    if (seatingSeqRef.current !== mySeq) return null; // superseded by a newer request; drop it
    patch({ seatingTables: data.tables, seatingAssignments: data.assignments, seatingObjects: data.objects, seatingRevealMode: data.revealMode, seatingRevealAt: data.revealAt, seatingChairColor: data.chairColor || null, seatingRoom: data.room || null,
      seatingLevels: data.levels || [], ...(!(data.levels || []).some(l => l.id === stateRef.current.seatingLevel) && { seatingLevel: null }) });
    return data;
  }
  async function saveSeatingReveal(mode, revealAt) {
    patch({ loading: true });
    try {
      await seatingMutate("save-seating-reveal", { mode, revealAt });
      patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't save the seating reveal setting.");
    }
  }

  useEffect(() => { init(); }, []);

  async function init() {
    const params = new URLSearchParams(window.location.search);
    const invite = params.get("invite");
    if (!invite) { patch({ ready: true, view: "no-invite" }); return; }
    const data = await apiGetInvite(invite);
    if (data) {
      const { site, ...rec } = data;
      patch({ ready: true, view: "guest-landing", introPending: !introSeen(invite), inviteCode: invite, currentRecord: rec, siteSettings: { deadlines: {}, capacities: {}, announcement: { message: "", until: "" }, events: {}, guestInfo: null, landingIntro: null, ...site } });
    } else {
      patch({ ready: true, view: "invalid-invite" });
    }
  }

  function showToast(msg) {
    patch({ toast: msg });
    setTimeout(() => patch({ toast: null }), 3200);
  }

  /* ---------- guest flow ---------- */
  function startGuestForm() {
    const rec = state.currentRecord;
    const members = rec.response
      ? rec.response.members
      : rec.members.map(m => ({ ...m, attending: defaultAttending(rec.invitedEvents), dietaryTags: [], dietaryNote: "" }));
    patch({
      view: "guest-form",
      step: 1,
      draft: {
        members,
        contactEmail: rec.response ? rec.response.contactEmail : (rec.contactEmail || ""),
        contactPhone: rec.response ? rec.response.contactPhone : (rec.contactPhone || ""),
        notes: rec.response ? rec.response.notes : ""
      },
      errors: {}
    });
  }

  function updateDraft(field, value) { patch({ draft: { ...state.draft, [field]: value } }); }
  function updateMember(idx, field, value) {
    const members = state.draft.members.map((m, i) => (i === idx ? { ...m, [field]: value } : m));
    patch({ draft: { ...state.draft, members } });
  }
  function toggleAttend(idx, eventId) {
    const members = state.draft.members.map((m, i) =>
      i === idx ? { ...m, attending: { ...m.attending, [eventId]: !m.attending[eventId] } } : m
    );
    patch({ draft: { ...state.draft, members } });
  }
  function toggleDiet(idx, tag) {
    const members = state.draft.members.map((m, i) => {
      if (i !== idx) return m;
      const has = m.dietaryTags.includes(tag);
      return { ...m, dietaryTags: has ? m.dietaryTags.filter(t => t !== tag) : [...m.dietaryTags, tag] };
    });
    patch({ draft: { ...state.draft, members } });
  }
  function addExtraGuest() {
    const rec = state.currentRecord;
    const members = [...state.draft.members, { id: genId(), name: "", attending: defaultAttending(rec.invitedEvents), dietaryTags: [], dietaryNote: "" }];
    patch({ draft: { ...state.draft, members } });
  }
  function removeExtraGuest(idx) {
    const members = state.draft.members.filter((_, i) => i !== idx);
    patch({ draft: { ...state.draft, members } });
  }

  function validateGuestStep1() {
    const e = {};
    state.draft.members.forEach((m, i) => { if (!m.name.trim()) e["m" + i] = "Please add a name."; });
    if (!state.draft.contactEmail.trim()) e.email = "Please enter an email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(state.draft.contactEmail.trim())) e.email = "That email doesn't look right.";
    return e;
  }

  async function submitGuestRSVP() {
    if (state.previewMode) { showToast("This is preview mode — responses aren't saved."); return; }
    patch({ loading: true });
    try {
      const updated = await apiSubmitRsvp({
        inviteCode: state.inviteCode,
        members: state.draft.members,
        contactEmail: state.draft.contactEmail.trim(),
        contactPhone: state.draft.contactPhone,
        notes: state.draft.notes
      });
      patch({ loading: false, view: "guest-confirm", currentRecord: updated });
    } catch (e) {
      patch({ loading: false });
      showToast("Something went wrong saving your RSVP — please try again.");
    }
  }

  /* ---------- admin: auth ---------- */
  async function submitAdminLogin() {
    patch({ loading: true, adminError: "" });
    try {
      const [all, settings] = await Promise.all([apiAdmin(state.adminInput, "list"), apiAdmin(state.adminInput, "get-settings")]);
      patch({ loading: false, adminAuthed: true, adminPassword: state.adminInput, view: "admin", guestList: all, siteSettings: settings, adminTab: "guestlist" });
    } catch (e) {
      // 403 = signing in from a *.pages.dev address, which functions/api/admin.js refuses (see ADMIN_HOSTS)
      patch({ loading: false, adminError: e.status === 403 ? `Admin sign-in only works at ${CONFIG.siteBaseUrl.replace(/^https?:\/\//, "")}.` : "Incorrect password." });
    }
  }
  async function refreshAdmin() {
    patch({ loading: true });
    try {
      const [all, settings] = await Promise.all([apiAdmin(state.adminPassword, "list"), apiAdmin(state.adminPassword, "get-settings")]);
      patch({ loading: false, guestList: all, siteSettings: settings });
      if (state.adminTab === "registry") loadRegistry();
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't refresh — please sign in again.");
    }
  }
  function exitToPublic() {
    patch({ view: "no-invite", adminAuthed: false, adminPassword: "", previewMode: false, inviteCode: null, currentRecord: null });
  }

  /* ---------- admin: guest list management ---------- */
  function newHouseholdDraft() {
    return { householdName: "", members: [{ id: genId(), name: "" }], invitedEvents: eventsList().map(e => e.id), allowPlusOne: false, personalNote: "", contactEmail: "", contactPhone: "" };
  }
  function startAddHousehold() { patch({ householdDraft: newHouseholdDraft(), editingCode: null }); }
  function startEditHousehold(code) {
    const rec = state.guestList[code];
    patch({
      householdDraft: {
        householdName: rec.householdName,
        members: rec.members.map(m => ({ ...m })),
        invitedEvents: [...rec.invitedEvents],
        allowPlusOne: rec.allowPlusOne,
        personalNote: rec.personalNote || "",
        contactEmail: rec.contactEmail || "",
        contactPhone: rec.contactPhone || ""
      },
      editingCode: code
    });
  }
  function cancelHouseholdDraft() { patch({ householdDraft: null, editingCode: null }); }
  function updateHouseholdField(field, val) { patch({ householdDraft: { ...state.householdDraft, [field]: val } }); }
  function updateHMemberName(idx, val) {
    const members = state.householdDraft.members.map((m, i) => (i === idx ? { ...m, name: val } : m));
    patch({ householdDraft: { ...state.householdDraft, members } });
  }
  function addHMember() {
    const members = [...state.householdDraft.members, { id: genId(), name: "" }];
    patch({ householdDraft: { ...state.householdDraft, members } });
  }
  function removeHMember(idx) {
    if (state.householdDraft.members.length <= 1) return;
    const members = state.householdDraft.members.filter((_, i) => i !== idx);
    patch({ householdDraft: { ...state.householdDraft, members } });
  }
  function toggleHEvent(id) {
    const cur = state.householdDraft.invitedEvents;
    const invitedEvents = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id];
    patch({ householdDraft: { ...state.householdDraft, invitedEvents } });
  }

  async function saveHousehold() {
    const d = state.householdDraft;
    if (d.members.some(m => !m.name.trim())) { showToast("Every guest needs a name."); return; }
    if (d.invitedEvents.length === 0) { showToast("Select at least one event this household is invited to."); return; }
    if (d.contactEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.contactEmail.trim())) { showToast("That contact email doesn't look right."); return; }
    patch({ loading: true });
    try {
      const all = await apiAdmin(state.adminPassword, "save-household", {
        inviteCode: state.editingCode,
        householdName: d.householdName.trim() || d.members.map(m => m.name).join(" & "),
        members: d.members.map(m => ({ id: m.id, name: m.name.trim() })),
        invitedEvents: d.invitedEvents,
        allowPlusOne: d.allowPlusOne,
        personalNote: d.personalNote,
        contactEmail: d.contactEmail.trim(),
        contactPhone: d.contactPhone.trim()
      });
      patch({ loading: false, guestList: all, householdDraft: null, editingCode: null });
      showToast(state.editingCode ? "Household updated." : "Household added — QR code ready to share.");
    } catch (e) {
      patch({ loading: false });
      showToast("Something went wrong saving this household.");
    }
  }

  async function deleteHousehold(code) {
    patch({ loading: true });
    try {
      const all = await apiAdmin(state.adminPassword, "delete-household", { inviteCode: code });
      patch({ loading: false, guestList: all });
      if (state.seatingLoaded) loadSeating();
    } catch (e) {
      patch({ loading: false });
      showToast("Something went wrong deleting this household.");
    }
  }

  /* ---------- admin: seating chart ---------- */
  async function loadSeating(silent) {
    if (silent && nudgeRef.current.timer) return; // arrow-key moves still to save (see nudgeSelection)
    if (!silent) patch({ seatingLoading: true });
    try {
      const data = await seatingMutate("list-seating");
      if (data) patch({ seatingLoading: false, seatingLoaded: true });
      else if (!silent) patch({ seatingLoading: false });
    } catch (e) {
      if (!silent) {
        patch({ seatingLoading: false });
        showToast("Couldn't load the seating chart.");
      }
    }
  }
  function selectTable(id) {
    const t = state.seatingTables.find(t => t.id === id);
    patch({ selectedTableId: id, tableDraft: t ? { ...t } : null, groupSelection: null });
  }
  function deselectTable() { patch({ selectedTableId: null, tableDraft: null }); }
  function updateTableDraftField(field, value) { patch({ tableDraft: { ...state.tableDraft, [field]: value } }); }
  function setTableShape(shape) {
    const needsLength = shape === "oval" || shape === "banquet";
    patch({ tableDraft: { ...state.tableDraft, shape, size2: needsLength ? (state.tableDraft.size2 || 180) : state.tableDraft.size2 } });
  }

  async function addTable() {
    const n = state.seatingTables.length + 1;
    const loft = currentLoft();
    // On a loft, new tables go in its middle (nudged so repeats don't stack).
    const spot = loft ? { x: Math.round(loft.x + loft.w / 2 + ((n * 37) % 80) - 40), y: Math.round(loft.y + loft.h / 2 + ((n * 23) % 60) - 30) } : { x: 140 + ((n * 97) % 720), y: 110 + ((n * 61) % 460) };
    const table = { id: genId(), label: `Table ${n}`, shape: "round", ...spot, size: 90, rotation: 0, capacity: 8, level: loft ? loft.id : null };
    patch({ loading: true });
    try {
      const data = await seatingMutate("save-table", table);
      if (data) patch({ loading: false, selectedTableId: table.id, tableDraft: { ...table } });
      else patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't add a table.");
    }
  }
  async function saveTableDraft() {
    const d = state.tableDraft;
    if (!d.label.trim()) { showToast("Give the table a name."); return; }
    const payload = { ...d, label: d.label.trim(), capacity: Math.max(1, Number(d.capacity) || 1) };
    patch({ loading: true });
    try {
      await seatingMutate("save-table", payload);
      // Keep the panel open (rather than closing it) so seats can be assigned right after saving details.
      patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't save the table.");
    }
  }
  function deleteTable() {
    if (state.selectedTableId) deleteItems({ tables: [state.selectedTableId], objects: [] });
  }
  async function moveTable(id, x, y, growTo) {
    const t = state.seatingTables.find(t => t.id === id);
    if (!t) return;
    if (growTo) return growRoomAndMove(growTo, { kind: "table", id, before: { x: t.x, y: t.y }, after: { x, y } });
    // Keep the open edit panel's copy in step too: its unsaved values are drawn over the plan
    // (live preview), so a stale x/y there would pull the table back to where it was.
    patch({
      seatingTables: state.seatingTables.map(tt => (tt.id === id ? { ...tt, x, y } : tt)),
      ...(state.tableDraft?.id === id && { tableDraft: { ...state.tableDraft, x, y } })
    });
    try {
      await seatingMutate("save-table", { ...t, x, y });
    } catch (e) {
      showToast("Couldn't save the table's position.");
    }
  }
  function selectObject(id) {
    const o = id ? state.seatingObjects.find(o => o.id === id) : null;
    patch({ selectedObjectId: id, objectDraft: o ? { ...o } : null, groupSelection: null });
  }
  function deselectObject() { patch({ selectedObjectId: null, objectDraft: null }); }
  function updateObjectDraftField(field, value) { patch({ objectDraft: { ...state.objectDraft, [field]: value } }); }

  // `make(x, y)` comes from ROOM_ITEM_GROUPS; new items land near the middle, nudged so repeats don't stack.
  async function addObject(make) {
    const n = state.seatingObjects.length;
    const { w: RW, h: RH } = roomOf(state.seatingRoom);
    const loft = currentLoft();
    const baseX = (loft ? loft.x + loft.w / 2 : RW / 2) + ((n * 37) % 120) - 60, baseY = (loft ? loft.y + loft.h / 2 : RH / 2) + ((n * 23) % 80) - 40;
    const obj = { id: genId(), x2: null, y2: null, rotation: null, color: null, ...make(Math.round(baseX), Math.round(baseY)), level: loft ? loft.id : null };
    patch({ loading: true });
    try {
      const data = await seatingMutate("save-object", obj);
      if (data) patch({ loading: false, selectedObjectId: obj.id, objectDraft: { ...obj }, selectedTableId: null, tableDraft: null });
      else patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't add that.");
    }
  }
  async function saveObjectDraft() {
    const d = state.objectDraft;
    patch({ loading: true });
    try {
      await seatingMutate("save-object", { ...d, label: d.label.trim() });
      patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't save that.");
    }
  }
  function deleteObject() {
    if (state.selectedObjectId) deleteItems({ tables: [], objects: [state.selectedObjectId] });
  }
  async function moveObject(id, changes, growTo) {
    const o = state.seatingObjects.find(o => o.id === id);
    if (!o) return;
    if (growTo) return growRoomAndMove(growTo, { kind: "object", id, before: { x: o.x, y: o.y, x2: o.x2, y2: o.y2 }, after: changes });
    const updated = { ...o, ...changes };
    patch({
      seatingObjects: state.seatingObjects.map(oo => (oo.id === id ? updated : oo)),
      ...(state.objectDraft?.id === id && { objectDraft: { ...state.objectDraft, ...changes } }) // see moveTable
    });
    try {
      await seatingMutate("save-object", updated);
    } catch (e) {
      showToast("Couldn't save that shape's position.");
    }
  }
  // A fireplace/stairs left on "auto" faces the nearest wall, so resizing the room could turn it.
  // Before any resize, save each one's current direction so it stays put.
  async function pinAutoRotations() {
    const room = roomOf(state.seatingRoom);
    for (const o of state.seatingObjects.filter(o => (o.type === "fireplace" || o.type === "stairs") && o.rotation == null)) {
      await seatingMutate("save-object", { ...o, rotation: Math.round(featureAngle(o, room) * 180 / Math.PI + 360) % 360 });
    }
  }
  // Dropped past an edge: grow the room to fit, then move the item there. Growing on the left/top
  // shifts everything right/down by growTo.shiftX/shiftY (done on the server in the same save), so the
  // dropped spot is shifted too. A notice offers Undo (old room size, shift back, the item's old spot).
  async function growRoomAndMove(growTo, move) {
    const prevRoom = roomOf(state.seatingRoom);
    const sx = growTo.shiftX || 0, sy = growTo.shiftY || 0;
    const room = { w: growTo.w, h: growTo.h };
    const sh = it => ({ ...it, x: it.x + sx, y: it.y + sy, ...(it.x2 != null && { x2: it.x2 + sx, y2: it.y2 + sy }) });
    const after = { ...move.after, x: move.after.x != null ? move.after.x + sx : undefined, y: move.after.y != null ? move.after.y + sy : undefined,
      ...(move.after.x2 != null && { x2: move.after.x2 + sx, y2: move.after.y2 + sy }) };
    Object.keys(after).forEach(k => after[k] === undefined && delete after[k]);
    const isTable = move.kind === "table";
    const tables = state.seatingTables.map(t => (isTable && t.id === move.id ? { ...sh(t), ...after } : sh(t)));
    const objects = state.seatingObjects.map(o => (!isTable && o.id === move.id ? { ...sh(o), ...after } : sh(o)));
    const draftKey = isTable ? "tableDraft" : "objectDraft", otherKey = isTable ? "objectDraft" : "tableDraft";
    patch({
      seatingRoom: room, seatingTables: tables, seatingObjects: objects,
      ...(state[draftKey] && { [draftKey]: state[draftKey].id === move.id ? { ...sh(state[draftKey]), ...after } : sh(state[draftKey]) }),
      ...(state[otherKey] && { [otherKey]: sh(state[otherKey]) }),
      roomNotice: { text: `Room extended to ${metres(room.w)} × ${metres(room.h)}`, undo: { room: prevRoom, shiftX: sx, shiftY: sy, move } }
    });
    try {
      await pinAutoRotations();
      await seatingMutate("save-room", { ...room, shiftX: sx, shiftY: sy });
      const item = (isTable ? tables : objects).find(it => it.id === move.id);
      await seatingMutate(isTable ? "save-table" : "save-object", item);
    } catch (e) {
      showToast("Couldn't extend the room.");
    }
  }
  async function undoRoomGrow() {
    const u = state.roomNotice?.undo;
    if (!u) return;
    patch({ roomNotice: null, loading: true });
    try {
      const isTable = u.move.kind === "table";
      // Put the item back (in today's shifted coordinates), then shrink the room and shift everything back.
      const item = (isTable ? state.seatingTables : state.seatingObjects).find(it => it.id === u.move.id);
      const b = u.move.before;
      const back = { ...b, x: b.x + u.shiftX, y: b.y + u.shiftY, ...(b.x2 != null && { x2: b.x2 + u.shiftX, y2: b.y2 + u.shiftY }) };
      await seatingMutate(isTable ? "save-table" : "save-object", { ...item, ...back });
      await seatingMutate("save-room", { ...u.room, shiftX: -u.shiftX, shiftY: -u.shiftY });
      const unshift = d => d && { ...d, x: d.x - u.shiftX, y: d.y - u.shiftY, ...(d.x2 != null && { x2: d.x2 - u.shiftX, y2: d.y2 - u.shiftY }) };
      patch({
        loading: false,
        ...(state.tableDraft && { tableDraft: isTable && state.tableDraft.id === u.move.id ? { ...state.tableDraft, ...b } : unshift(state.tableDraft) }),
        ...(state.objectDraft && { objectDraft: !isTable && state.objectDraft.id === u.move.id ? { ...state.objectDraft, ...b } : unshift(state.objectDraft) })
      });
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't undo that.");
    }
  }
  // Set the room's size (and optionally shift everything right/down to add space on the left/top).
  async function saveRoom(room, { shiftX = 0, shiftY = 0, quiet = false } = {}) {
    patch({ loading: true, roomNotice: null });
    try {
      await pinAutoRotations();
      await seatingMutate("save-room", { ...room, shiftX, shiftY });
      // An open edit panel holds a position too; shift it along with everything else.
      const sh = d => d && (shiftX || shiftY) ? { ...d, x: d.x + shiftX, y: d.y + shiftY, ...(d.x2 != null && { x2: d.x2 + shiftX, y2: d.y2 + shiftY }) } : d;
      patch({ loading: false, tableDraft: sh(state.tableDraft), objectDraft: sh(state.objectDraft) });
      if (!quiet) showToast(`Room is now ${metres(room.w)} × ${metres(room.h)}.`);
      return true;
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't resize the room.");
      return false;
    }
  }
  async function saveChairColor(color) {
    patch({ seatingChairColor: color });
    try { await seatingMutate("save-chair-color", { color }); }
    catch (e) { showToast("Couldn't save the chair colour."); }
  }
  // One tablecloth for every table (the open table's other unsaved edits are kept).
  async function styleAllTables({ color }) {
    patch({ loading: true });
    try {
      const data = await seatingMutate("style-all-tables", { color });
      patch({ loading: false, ...(state.tableDraft && { tableDraft: { ...state.tableDraft, color } }) });
      if (data) showToast("Tablecloth applied to every table.");
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't update the tables.");
    }
  }
  /* ---------- admin: seating — lofts ---------- */
  // A loft is a raised area over part of the room; its tables/items carry its id in `level`.
  function currentLoft(s = state) { return s.seatingLevels.find(l => l.id === s.seatingLevel) || null; }
  function selectLevel(id) { patch({ seatingLevel: id || null, ...selectionPatch({ tables: [], objects: [] }) }); }
  async function addLevel() {
    if (state.seatingLevels.length >= 5) { showToast("You can have up to 5 lofts."); return; }
    const room = roomOf(state.seatingRoom);
    const used = new Set(state.seatingLevels.map(l => l.name));
    let name = "Loft", n = 1;
    while (used.has(name)) name = `Loft ${++n}`;
    // 8 m × 5 m in the bottom-right corner to start with; drag it into place.
    const w = Math.min(8 * UNITS_PER_M, room.w), h = Math.min(5 * UNITS_PER_M, room.h);
    const loft = { id: `loft-${genId()}`, name, x: room.w - w, y: room.h - h, w, h };
    // Shown and selected straight away: a background refresh landing first mustn't leave the
    // editor on another level (where "Delete loft" would then delete the wrong one).
    patch({ loading: true, seatingLevels: [...state.seatingLevels, loft], seatingLevel: loft.id, ...selectionPatch({ tables: [], objects: [] }) });
    try {
      await seatingMutate("save-items", { levels: [...state.seatingLevels, loft] });
      patch({ loading: false });
      showToast(`${name} added. Drag ✥ to move it, or its corner to resize it.`);
    } catch (e) { patch({ loading: false, seatingLevel: null }); showToast("Couldn't add a loft."); loadSeating(true); }
  }
  // Moved and/or resized: everything on it moves by dx/dy too. Saved in one request.
  async function editLevel(rect, dx, dy) {
    const loft = currentLoft();
    if (!loft) return;
    const levels = state.seatingLevels.map(l => (l.id === loft.id ? { ...l, ...rect } : l));
    const on = it => it.level === loft.id;
    const mv = it => ({ ...it, x: it.x + dx, y: it.y + dy, ...(it.x2 != null && { x2: it.x2 + dx, y2: it.y2 + dy }) });
    const tables = (dx || dy) ? state.seatingTables.filter(on).map(mv) : [], objects = (dx || dy) ? state.seatingObjects.filter(on).map(mv) : [];
    patch({
      seatingLevels: levels,
      seatingTables: state.seatingTables.map(t => tables.find(x => x.id === t.id) || t),
      seatingObjects: state.seatingObjects.map(o => objects.find(x => x.id === o.id) || o),
      tableDraft: state.tableDraft && (tables.find(x => x.id === state.tableDraft.id) ? mv(state.tableDraft) : state.tableDraft),
      objectDraft: state.objectDraft && (objects.find(x => x.id === state.objectDraft.id) ? mv(state.objectDraft) : state.objectDraft)
    });
    try { await seatingMutate("save-items", { tables, objects, levels }); }
    catch (e) { showToast("Couldn't save the loft."); loadSeating(true); }
  }
  async function renameLevel(id, name) {
    const clean = name.trim();
    if (!clean) { showToast("Give the loft a name."); return; }
    try {
      await seatingMutate("save-items", { levels: state.seatingLevels.map(l => (l.id === id ? { ...l, name: clean.slice(0, 40) } : l)) });
      showToast("Loft renamed.");
    } catch (e) { showToast("Couldn't rename the loft."); }
  }
  async function deleteLevel(id) {
    const loft = state.seatingLevels.find(l => l.id === id);
    if (!loft) return;
    const ts = state.seatingTables.filter(t => t.level === id), os = state.seatingObjects.filter(o => o.level === id);
    const seated = Object.values(state.seatingAssignments).filter(a => ts.some(t => t.id === a.tableId)).length;
    const what = [ts.length && `${ts.length} table${ts.length === 1 ? "" : "s"}`, os.length && `${os.length} item${os.length === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
    if (!window.confirm(`Delete ${loft.name}${what ? ` and the ${what} on it` : ""}?${seated ? ` ${seated} guest${seated === 1 ? "" : "s"} will be unseated.` : ""}`)) return;
    patch({ loading: true });
    try {
      await seatingMutate("delete-level", { id });
      patch({ loading: false, seatingLevel: null, seatingLevels: stateRef.current.seatingLevels.filter(l => l.id !== id), ...selectionPatch({ tables: [], objects: [] }) });
      showToast(`${loft.name} deleted.`);
    } catch (e) { patch({ loading: false }); showToast("Couldn't delete the loft."); }
  }

  /* ---------- admin: seating — several at once, copy/paste, keyboard ---------- */
  // A selection is { tables: [ids], objects: [ids] }. One thing selected opens its edit panel
  // (selectedTableId / selectedObjectId, as before); two or more is groupSelection (desktop only).
  function currentSelection(s = state) {
    if (s.groupSelection) return s.groupSelection;
    return { tables: s.selectedTableId ? [s.selectedTableId] : [], objects: s.selectedObjectId ? [s.selectedObjectId] : [] };
  }
  function selectionPatch(sel, tablesList = state.seatingTables, objectsList = state.seatingObjects) {
    const tables = [...new Set(sel.tables)].filter(id => tablesList.some(t => t.id === id));
    const objects = [...new Set(sel.objects)].filter(id => objectsList.some(o => o.id === id));
    const none = { selectedTableId: null, tableDraft: null, selectedObjectId: null, objectDraft: null, groupSelection: null };
    if (tables.length + objects.length === 0) return none;
    if (tables.length + objects.length > 1) return { ...none, groupSelection: { tables, objects } };
    if (tables.length) { const t = tablesList.find(t => t.id === tables[0]); return { ...none, selectedTableId: t.id, tableDraft: { ...t } }; }
    const o = objectsList.find(o => o.id === objects[0]);
    return { ...none, selectedObjectId: o.id, objectDraft: { ...o } };
  }
  function describeSelection(sel) {
    const nt = sel.tables.length, no = sel.objects.length;
    if (nt === 1 && no === 0) return state.seatingTables.find(t => t.id === sel.tables[0])?.label || "1 table";
    return [nt && `${nt} table${nt === 1 ? "" : "s"}`, no && `${no} item${no === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
  }
  function toggleSelect(kind, id) {
    const sel = currentSelection(), key = kind === "table" ? "tables" : "objects";
    const list = sel[key].includes(id) ? sel[key].filter(x => x !== id) : [...sel[key], id];
    patch(selectionPatch({ ...sel, [key]: list }));
  }
  function boxSelect(sel, additive) {
    const base = additive ? currentSelection() : { tables: [], objects: [] };
    patch(selectionPatch({ tables: [...base.tables, ...sel.tables], objects: [...base.objects, ...sel.objects] }));
  }
  function selectAll() {
    const here = it => (it.level || null) === (currentLoft()?.id || null);
    patch(selectionPatch({ tables: state.seatingTables.filter(here).map(t => t.id), objects: state.seatingObjects.filter(here).map(o => o.id) }));
  }
  function clearSelection() { patch(selectionPatch({ tables: [], objects: [] })); }

  // Moves the selected tables/items by dx/dy. growTo (from a drag past an edge) also resizes the
  // room, shifting everything by its shiftX/shiftY first. Saved in one request.
  async function moveItems(sel, dx, dy, growTo) {
    const sx = growTo?.shiftX || 0, sy = growTo?.shiftY || 0;
    const tSet = new Set(sel.tables), oSet = new Set(sel.objects);
    const mv = (it, on) => {
      const ddx = sx + (on ? dx : 0), ddy = sy + (on ? dy : 0);
      return ddx || ddy ? { ...it, x: it.x + ddx, y: it.y + ddy, ...(it.x2 != null && { x2: it.x2 + ddx, y2: it.y2 + ddy }) } : it;
    };
    const tables = state.seatingTables.map(t => mv(t, tSet.has(t.id)));
    const objects = state.seatingObjects.map(o => mv(o, oSet.has(o.id)));
    const room = growTo ? { w: growTo.w, h: growTo.h } : null;
    patch({
      seatingTables: tables, seatingObjects: objects, roomNotice: null, ...(room && { seatingRoom: room }),
      tableDraft: state.tableDraft && mv(state.tableDraft, tSet.has(state.tableDraft.id)),
      objectDraft: state.objectDraft && mv(state.objectDraft, oSet.has(state.objectDraft.id))
    });
    try {
      if (room) await pinAutoRotations();
      await seatingMutate("save-items", {
        tables: tables.filter(t => tSet.has(t.id)), objects: objects.filter(o => oSet.has(o.id)),
        ...(room && { room: { ...room, shiftX: sx, shiftY: sy } })
      });
      if (room) showToast(`Room extended to ${metres(room.w)} × ${metres(room.h)}.`);
    } catch (e) {
      showToast("Couldn't save the new positions.");
      loadSeating(true);
    }
  }
  function moveGroup(dx, dy, growTo) { moveItems(currentSelection(), dx, dy, growTo); }

  // Arrow keys: moves straight away on screen; saves once the keys go quiet, so holding an
  // arrow down doesn't send a request per step. Never pushes anything out of the room. The moved
  // positions are kept here until saved (key repeats can outrun re-renders, and a background
  // refresh mustn't put things back in the meantime; loadSeating skips refreshes while one waits).
  const nudgeRef = useRef({ timer: null, items: new Map() }); // "t:id" / "o:id" -> moved table/item
  function nudgeSelection(dx, dy) {
    const sel = currentSelection();
    if (!sel.tables.length && !sel.objects.length) return;
    const n = nudgeRef.current;
    const cur = (k, it) => n.items.get(k + it.id) || it;
    const selTables = state.seatingTables.filter(t => sel.tables.includes(t.id)).map(t => cur("t:", t));
    const selObjects = state.seatingObjects.filter(o => sel.objects.includes(o.id)).map(o => cur("o:", o));
    const loftBox = currentLoft();
    const room = loftBox ? { w: loftBox.x + loftBox.w, h: loftBox.y + loftBox.h } : roomOf(state.seatingRoom);
    const lo = loftBox ? { x: loftBox.x, y: loftBox.y } : { x: 0, y: 0 };
    // On a loft, things stop at its edge (by their centres); in the room, at the walls.
    const b = loftBox ? (pts => ({ minX: Math.min(...pts.map(p => p.x)), maxX: Math.max(...pts.map(p => p.x)), minY: Math.min(...pts.map(p => p.y)), maxY: Math.max(...pts.map(p => p.y)) }))([...selTables, ...selObjects])
      : layoutBounds(selTables, selObjects);
    // Stop at the walls, still in whole half-metre steps so things stay lined up.
    const half = UNITS_PER_M / 2, fit = (v, lo, hi) => { const c = Math.min(Math.max(v, lo), hi); return c === v ? v : Math.trunc(c / half) * half; };
    dx = fit(dx, Math.min(0, lo.x - b.minX), Math.max(0, room.w - b.maxX));
    dy = fit(dy, Math.min(0, lo.y - b.minY), Math.max(0, room.h - b.maxY));
    if (!dx && !dy) return;
    const mv = it => ({ ...it, x: it.x + dx, y: it.y + dy, ...(it.x2 != null && { x2: it.x2 + dx, y2: it.y2 + dy }) });
    selTables.forEach(t => n.items.set("t:" + t.id, mv(t)));
    selObjects.forEach(o => n.items.set("o:" + o.id, mv(o)));
    const pick = (d, k) => d && (n.items.has(k + d.id) ? { ...d, ...pos(n.items.get(k + d.id)) } : d);
    const pos = it => ({ x: it.x, y: it.y, ...(it.x2 != null && { x2: it.x2, y2: it.y2 }) });
    seatingSeqRef.current++; // a background refresh already on its way would put things back
    patch({
      seatingTables: state.seatingTables.map(t => n.items.get("t:" + t.id) || t),
      seatingObjects: state.seatingObjects.map(o => n.items.get("o:" + o.id) || o),
      tableDraft: pick(state.tableDraft, "t:"), objectDraft: pick(state.objectDraft, "o:")
    });
    clearTimeout(n.timer);
    n.timer = setTimeout(async () => {
      const items = [...n.items.entries()];
      n.items = new Map();
      try {
        await seatingMutate("save-items", { tables: items.filter(([k]) => k.startsWith("t:")).map(([, v]) => v), objects: items.filter(([k]) => k.startsWith("o:")).map(([, v]) => v) });
        if (!n.items.size) n.timer = null;
      } catch (e) { n.timer = null; showToast("Couldn't save the new positions."); loadSeating(true); }
    }, 450);
  }

  // Deletes tables/items in one request. Asks first when guests are seated at a table being deleted.
  async function deleteItems(sel) {
    if (!sel.tables.length && !sel.objects.length) return;
    const seated = Object.values(state.seatingAssignments).filter(a => sel.tables.includes(a.tableId)).length;
    const what = describeSelection(sel);
    if (seated && !window.confirm(`Delete ${what}? ${seated} guest${seated === 1 ? "" : "s"} will be unseated.`)) return;
    patch({ loading: true });
    try {
      const data = await seatingMutate("delete-items", { tableIds: sel.tables, objectIds: sel.objects });
      patch({ loading: false, ...(data && selectionPatch({ tables: [], objects: [] })) });
      if (data) showToast(`Deleted ${what}.`);
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't delete that.");
    }
  }
  function deleteSelection() { deleteItems(currentSelection()); }

  // Copy/paste. Copies keep shape, size, capacity, colours and rotation but never the guests
  // seated there. A table numbered like "Table 7" gets the next free number; each paste of the
  // same copy lands another 1 m down and right (or up/left near the far walls).
  const clipboardRef = useRef(null); // { tables, objects, pastes }
  function copySelection() {
    const sel = currentSelection();
    if (!sel.tables.length && !sel.objects.length) return;
    clipboardRef.current = {
      tables: state.seatingTables.filter(t => sel.tables.includes(t.id)).map(t => ({ ...t })),
      objects: state.seatingObjects.filter(o => sel.objects.includes(o.id)).map(o => ({ ...o })),
      pastes: 0
    };
    showToast(`Copied ${describeSelection(sel)}.`);
  }
  async function pasteItems(clip) {
    clip.pastes++;
    const room = roomOf(state.seatingRoom), off = UNITS_PER_M * clip.pastes;
    const b = layoutBounds(clip.tables, clip.objects);
    const dx = b.maxX + off <= room.w ? off : b.minX - off >= 0 ? -off : 0;
    const dy = b.maxY + off <= room.h ? off : b.minY - off >= 0 ? -off : 0;
    const used = new Set(state.seatingTables.map(t => t.label));
    const nextLabel = label => {
      const m = label.match(/^(.*?)(\d+)$/);
      const base = m ? m[1] : `${label} `;
      let n = 1;
      for (const l of used) { const mm = l.startsWith(base) && l.slice(base.length).match(/^\d+$/); if (mm) n = Math.max(n, Number(mm[0])); }
      let next = `${base}${n + 1}`;
      while (used.has(next)) next = `${base}${++n + 1}`;
      used.add(next);
      return next;
    };
    // Copies land on the level being viewed. Pasted onto a loft from elsewhere, they're centred on it.
    const loft = currentLoft();
    let lx = 0, ly = 0;
    if (loft) {
      const all = [...clip.tables, ...clip.objects].map(it => ({ x: it.x + dx, y: it.y + dy }));
      const inside = all.every(p => p.x >= loft.x && p.x <= loft.x + loft.w && p.y >= loft.y && p.y <= loft.y + loft.h);
      if (!inside) {
        const cx = all.reduce((a, p) => a + p.x, 0) / all.length, cy = all.reduce((a, p) => a + p.y, 0) / all.length;
        lx = Math.round((loft.x + loft.w / 2 - cx) / 25) * 25; ly = Math.round((loft.y + loft.h / 2 - cy) / 25) * 25;
      }
    }
    const level = loft ? loft.id : null;
    const tables = clip.tables.map(t => ({ ...t, id: genId(), label: nextLabel(t.label), x: t.x + dx + lx, y: t.y + dy + ly, level }));
    const objects = clip.objects.map(o => ({ ...o, id: genId(), x: o.x + dx + lx, y: o.y + dy + ly, ...(o.x2 != null && { x2: o.x2 + dx + lx, y2: o.y2 + dy + ly }), level }));
    patch({ loading: true });
    try {
      const data = await seatingMutate("save-items", { tables, objects });
      patch({ loading: false, ...(data && selectionPatch({ tables: tables.map(t => t.id), objects: objects.map(o => o.id) }, data.tables, data.objects)) });
      if (data) showToast(`Pasted ${[tables.length && `${tables.length} table${tables.length === 1 ? "" : "s"}`, objects.length && `${objects.length} item${objects.length === 1 ? "" : "s"}`].filter(Boolean).join(" and ")}.`);
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't paste that.");
    }
  }
  function pasteClipboard() {
    if (!clipboardRef.current) { showToast("Nothing copied yet. Select something and press ⌘C (Ctrl+C on Windows) first."); return; }
    pasteItems(clipboardRef.current);
  }
  function duplicateSelection() {
    const sel = currentSelection();
    if (!sel.tables.length && !sel.objects.length) return;
    pasteItems({
      tables: state.seatingTables.filter(t => sel.tables.includes(t.id)).map(t => ({ ...t })),
      objects: state.seatingObjects.filter(o => sel.objects.includes(o.id)).map(o => ({ ...o })),
      pastes: 0
    });
  }

  function downloadFloorPlan() {
    const occupancy = {};
    Object.values(state.seatingAssignments).forEach(a => { occupancy[a.tableId] = (occupancy[a.tableId] || 0) + 1; });
    const loft = currentLoft(), here = it => (it.level || null) === (loft?.id || null);
    exportFloorPlanPNG(state.seatingTables.filter(here), state.seatingObjects.filter(here), occupancy,
      `${CONFIG.coupleNames} — Reception Floor Plan${loft ? ` · ${loft.name}` : ""}`, state.seatingChairColor, roomOf(state.seatingRoom),
      { levels: state.seatingLevels, currentLevel: loft, ghostTables: loft ? state.seatingTables.filter(t => !t.level) : [], ghostObjects: loft ? state.seatingObjects.filter(o => !o.level) : [] });
  }
  function armGuest(memberId, inviteCode) {
    patch({ armedGuest: state.armedGuest?.memberId === memberId ? null : { memberId, inviteCode } });
  }
  async function assignSeat(memberId, inviteCode, tableId, seatIndex) {
    patch({ loading: true });
    try {
      const data = await seatingMutate("assign-seat", { memberId, inviteCode, tableId, seatIndex });
      if (data) patch({ loading: false, armedGuest: null });
      else patch({ loading: false });
    } catch (e) {
      patch({ loading: false });
      showToast(e.status === 409 ? "That seat is already taken — pick another." : "Couldn't update that seat assignment.");
    }
  }

  /* ---------- admin: site settings ---------- */
  async function saveSettings(payload) {
    patch({ loading: true });
    try {
      const settings = await apiAdmin(state.adminPassword, "save-settings", payload);
      patch({ loading: false, siteSettings: settings });
      showToast("Settings saved.");
      return true;
    } catch (e) {
      patch({ loading: false });
      showToast("Couldn't save settings — please check the values and try again.");
      return false;
    }
  }

  // Returns the new photo's id, or null if it couldn't be read or uploaded.
  async function uploadIntroPhoto(file) {
    try {
      const blob = await compressIntroPhoto(file);
      const { id } = await apiAdmin(state.adminPassword, "intro-upload-photo", { mime: "image/jpeg", data: await blobToBase64(blob) });
      return id;
    } catch (e) {
      return null;
    }
  }

  /* ---------- admin: email guests ---------- */
  // How many emails Gmail will still send today (asked of the Apps Script
  // relay) and where RSVP alerts go. Best-effort: a failure just hides the count.
  /* ---------- admin: gift registry ---------- */
  async function loadRegistry() {
    try { applyRegistry(await apiAdmin(state.adminPassword, "registry-list")); }
    catch (e) { showToast("Couldn't load the registry."); }
  }
  function applyRegistry(data) {
    // The registry switch/event/audience also live in siteSettings, which the guest preview reads.
    setState(s => ({ ...s, registry: data, siteSettings: { ...s.siteSettings, registry: data.settings } }));
  }
  async function registryAdmin(action, payload, okMsg) {
    patch({ loading: true });
    try {
      applyRegistry(await apiAdmin(state.adminPassword, action, payload));
      patch({ loading: false });
      if (okMsg) showToast(okMsg);
      return true;
    } catch (e) {
      patch({ loading: false });
      showToast(e.status === 400 && e.detail ? e.detail : "Couldn't save that. Please try again.");
      return false;
    }
  }
  async function fetchProductLink(url) {
    try { return await apiAdmin(state.adminPassword, "registry-fetch-link", { url }); }
    catch { return { ok: false }; }
  }

  async function loadEmailStatus() {
    try {
      patch({ emailStatus: await apiAdmin(state.adminPassword, "email-status") });
    } catch (e) {
      patch({ emailStatus: { notifyEmail: "", remaining: null, reason: "unavailable" } });
    }
  }

  // Sends in batches of EMAIL_BATCH_SIZE households per request (the server
  // caps it), updating a progress bar between batches. A failed batch marks
  // just its own households as failed, so the rest still go out.
  async function sendGuestEmails(codes, payload) {
    if (codes.length === 0) return;
    if (!window.confirm(`Send "${payload.subject}" to ${codes.length} household${codes.length === 1 ? "" : "s"}?`)) return;
    patch({ emailSending: true, emailProgress: { done: 0, total: codes.length }, emailResult: null });
    const action = payload.kind === "reminder" ? "send-reminders" : "send-emails";
    const results = [];
    for (let i = 0; i < codes.length; i += EMAIL_BATCH_SIZE) {
      const batch = codes.slice(i, i + EMAIL_BATCH_SIZE);
      try {
        const r = await apiAdmin(state.adminPassword, action, { codes: batch, subject: payload.subject, message: payload.message });
        results.push(...r.results);
      } catch (e) {
        results.push(...batch.map(code => ({ code, status: "failed", reason: "request failed" })));
      }
      patch({ emailProgress: { done: Math.min(i + batch.length, codes.length), total: codes.length } });
    }
    const sent = results.filter(r => r.status === "sent").length;
    const failed = results.filter(r => r.status !== "sent");
    patch({ emailSending: false, emailProgress: null, emailResult: { sent, failed }, ...(failed.length === 0 && payload.kind === "update" ? { emailSubject: "", emailMessage: "" } : {}) });
    showToast(`Sent to ${sent} household${sent === 1 ? "" : "s"}${failed.length ? `, ${failed.length} didn't go through` : ""}.`);
    loadEmailStatus();
  }

  function previewInvite(code) {
    const rec = state.guestList[code];
    // The admin preview always plays the intro, so you see what a first-time guest sees.
    patch({ view: "guest-landing", introPending: true, inviteCode: code, currentRecord: rec, previewMode: true, adminAuthed: false });
  }
  function exitPreview() { patch({ view: "admin", adminAuthed: true, previewMode: false }); }

  function toggleRow(code) { patch({ openRows: { ...state.openRows, [code]: !state.openRows[code] } }); }
  function copyLink(code) {
    navigator.clipboard?.writeText(inviteUrl(code));
    showToast("Invite link copied.");
  }

  function exportCSV() {
    const all = state.guestList;
    const rows = [["Household", "Guest name", "Invited events", ...eventsList().map(e => e.name + " - RSVP"), "Dietary tags", "Dietary notes", "Contact email", "Contact phone", "Household message", "Responded at"]];
    Object.values(all).forEach(rec => {
      const respMembers = rec.response ? rec.response.members : rec.members.map(m => ({ ...m, attending: {}, dietaryTags: [], dietaryNote: "" }));
      respMembers.forEach(m => {
        rows.push([
          rec.householdName,
          m.name,
          rec.invitedEvents.map(id => eventById(id)?.name).join("; "),
          ...eventsList().map(ev => (rec.invitedEvents.includes(ev.id) ? (rec.response ? (m.attending[ev.id] ? "Yes" : "No") : "Awaiting reply") : "Not invited")),
          (m.dietaryTags || []).join("; "),
          m.dietaryNote || "",
          rec.response?.contactEmail || rec.contactEmail || "",
          rec.response?.contactPhone || rec.contactPhone || "",
          rec.response ? rec.response.notes : "",
          rec.response ? rec.response.submittedAt : ""
        ]);
      });
    });
    const csv = rows.map(r => r.map(v => '"' + csvSafe(v).replace(/"/g, '""') + '"').join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "rsvp-export.csv"; a.click();
    URL.revokeObjectURL(url);
  }

  // Bag of handlers passed down to the module-level view components as one
  // `actions` prop, so those components don't need a long individual prop
  // list per handler they use.
  const actions = {
    patch, showToast,
    startGuestForm, updateDraft, updateMember, toggleAttend, toggleDiet, addExtraGuest, removeExtraGuest, validateGuestStep1, submitGuestRSVP,
    submitAdminLogin, refreshAdmin, exitToPublic,
    startAddHousehold, startEditHousehold, cancelHouseholdDraft, updateHouseholdField, updateHMemberName, addHMember, removeHMember, toggleHEvent, saveHousehold, deleteHousehold,
    sendGuestEmails, loadEmailStatus,
    previewInvite, exitPreview, toggleRow, copyLink, exportCSV,
    loadSeating, selectTable, deselectTable, updateTableDraftField, addTable, saveTableDraft, deleteTable, moveTable, armGuest, assignSeat,
    selectObject, deselectObject, updateObjectDraftField, addObject, saveObjectDraft, deleteObject, moveObject,
    setTableShape, downloadFloorPlan, saveSeatingReveal, saveChairColor, styleAllTables, saveRoom, undoRoomGrow,
    currentSelection, describeSelection, toggleSelect, boxSelect, selectAll, clearSelection, moveGroup, nudgeSelection,
    deleteSelection, copySelection, pasteClipboard, duplicateSelection,
    selectLevel, addLevel, editLevel, renameLevel, deleteLevel,
    saveSettings, uploadIntroPhoto, loadRegistry, registryAdmin, fetchProductLink
  };

  /* ========================= MASTER RENDER ========================= */
  applySiteSettings(state.siteSettings);
  if (!state.ready) return <div className="rsvp-root" />;

  let body;
  switch (state.view) {
    case "no-invite": body = <NoInvite />; break;
    case "invalid-invite": body = <InvalidInvite />; break;
    case "guest-landing": body = <GuestLanding state={state} actions={actions} />; break;
    case "guest-menu": body = <GuestMenu state={state} actions={actions} />; break;
    case "guest-location": body = <GuestLocation state={state} actions={actions} />; break;
    case "guest-details": body = <GuestDetails state={state} actions={actions} />; break;
    case "guest-seating": body = <GuestSeating state={state} actions={actions} />; break;
    case "guest-form":
      body = state.step === 1 ? <GuestFormStep1 state={state} actions={actions} />
        : state.step === 2 ? <GuestFormStep2 state={state} actions={actions} />
        : <GuestFormStep3 state={state} actions={actions} />;
      break;
    case "guest-confirm": body = <GuestConfirm state={state} actions={actions} />; break;
    case "guest-registry": body = <GuestRegistry state={state} actions={actions} eventName={id => eventById(id)?.name || ""} />; break;
    case "admin-login": body = <AdminLogin state={state} actions={actions} />; break;
    case "admin": body = <Admin state={state} actions={actions} />; break;
    case "venue-display": body = <VenueDisplay state={state} actions={actions} />; break;
    default: body = <NoInvite />;
  }

  return (
    <div className="rsvp-root">
      <style>{CSS + REGISTRY_CSS}</style>
      {body}
      {state.view === "guest-landing" && state.introPending && landingIntroFrom(state.siteSettings) && (
        <LandingIntro intro={landingIntroFrom(state.siteSettings)} onDone={() => { if (!state.previewMode) markIntroSeen(state.inviteCode); patch({ introPending: false }); }} />
      )}
      {state.toast && <div className="toast">{state.toast}</div>}
      {state.view !== "admin" && state.view !== "admin-login" && state.view !== "venue-display" && (
        <button className="footer-link" onClick={() => patch({ view: "admin-login", adminInput: "", adminError: "" })}>Admin</button>
      )}
    </div>
  );
}
