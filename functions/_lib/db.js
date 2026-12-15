import { EVENTS } from "./config.js";
import { getRegistrySettings } from "./registry.js";

export function rowToRecord(row) {
  return {
    inviteCode: row.invite_code,
    householdName: row.household_name,
    members: JSON.parse(row.members),
    invitedEvents: JSON.parse(row.invited_events),
    allowPlusOne: !!row.allow_plus_one,
    personalNote: row.personal_note || "",
    // Optional contact details the admin enters when creating the household, so
    // they can be emailed before replying (the RSVP form collects its own).
    contactEmail: row.contact_email || "",
    contactPhone: row.contact_phone || "",
    createdAt: row.created_at,
    response: row.response ? JSON.parse(row.response) : null
  };
}

export function genId() {
  return Math.random().toString(36).slice(2, 9);
}

export async function genInviteCode(db) {
  for (let i = 0; i < 20; i++) {
    const code = Math.random().toString(36).slice(2, 8).toUpperCase();
    const existing = await db.prepare("SELECT 1 FROM households WHERE invite_code = ?").bind(code).first();
    if (!existing) return code;
  }
  throw new Error("Could not generate a unique invite code");
}

export async function listAllRecords(db) {
  const { results } = await db.prepare("SELECT * FROM households ORDER BY created_at DESC").all();
  const out = {};
  for (const row of results) out[row.invite_code] = rowToRecord(row);
  return out;
}

export function rowToTable(row) {
  return {
    id: row.id,
    label: row.label,
    shape: row.shape,
    x: row.x,
    y: row.y,
    size: row.size,
    size2: row.size2,
    rotation: row.rotation,
    capacity: row.capacity,
    color: row.color || null,
    chairColor: row.chair_color || null,
    level: row.level || null // a loft's id (see getLevels); NULL = the ground floor
  };
}

export function rowToFloorObject(row) {
  return {
    id: row.id,
    type: row.type,
    label: row.label || "",
    x: row.x,
    y: row.y,
    size: row.size,
    x2: row.x2,
    y2: row.y2,
    rotation: row.rotation ?? null,
    color: row.color || null,
    depth: row.depth ?? null, // rectangles only: front-to-back size (NULL = as deep as `size` is wide)
    level: row.level || null  // a loft's id; NULL = the ground floor
  };
}

export async function listSeating(db) {
  const { results: tableRows } = await db.prepare("SELECT * FROM seating_tables ORDER BY created_at ASC").all();
  const { results: assignmentRows } = await db.prepare("SELECT member_id, table_id, seat_index FROM seat_assignments").all();
  const { results: objectRows } = await db.prepare("SELECT * FROM floor_objects ORDER BY created_at ASC").all();
  const assignments = {};
  for (const r of assignmentRows) assignments[r.member_id] = { tableId: r.table_id, seatIndex: r.seat_index };
  const reveal = await getSeatingRevealSetting(db);
  return {
    tables: tableRows.map(rowToTable), assignments, objects: objectRows.map(rowToFloorObject),
    revealMode: reveal.mode, revealAt: reveal.revealAt, chairColor: await getChairColor(db), room: await getRoom(db),
    levels: await getLevels(db)
  };
}

// Lofts: raised areas over part of the room (app_settings `levels`, JSON). Each is
// { id, name, x, y, w, h } in floor-plan units (x/y = its top-left corner). Tables and items on a
// loft carry its id in their `level` column; everything else is on the ground floor.
export const MAX_LEVELS = 5;
export async function getLevels(db) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = 'levels'").first();
  try { return cleanLevels(JSON.parse(row?.value || "[]")) || []; } catch { return []; }
}
// A valid list of lofts, or null if anything in it is wrong.
export function cleanLevels(list) {
  if (!Array.isArray(list) || list.length > MAX_LEVELS) return null;
  const out = [], ids = new Set();
  for (const l of list) {
    const id = String(l?.id || ""), name = String(l?.name || "").trim();
    const [x, y, w, h] = [l?.x, l?.y, l?.w, l?.h].map(Number);
    if (!/^[a-z0-9-]{1,24}$/.test(id) || ids.has(id) || !name || name.length > 40) return null;
    if (![x, y, w, h].every(Number.isFinite) || w < 100 || h < 100 || w > 5000 || h > 5000 || Math.abs(x) > 5000 || Math.abs(y) > 5000) return null;
    ids.add(id); out.push({ id, name, x, y, w, h });
  }
  return out;
}
export function isLevelId(v) { return typeof v === "string" && /^[a-z0-9-]{1,24}$/.test(v); }

// The venue's chair colour (app_settings chair_color); a table's own chair_color overrides it.
export async function getChairColor(db) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = 'chair_color'").first();
  return isHexColor(row?.value) ? row.value : null;
}

// The room's size in floor-plan units (50 = 1 m); null = the default 1000 × 700 (20 m × 14 m).
export async function getRoom(db) {
  const { results } = await db.prepare("SELECT key, value FROM app_settings WHERE key IN ('room_width', 'room_depth')").all();
  const m = Object.fromEntries(results.map(r => [r.key, Number(r.value)]));
  return m.room_width > 0 && m.room_depth > 0 ? { w: m.room_width, h: m.room_depth } : null;
}

export function isHexColor(v) { return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v); }

export async function getSeatingRevealSetting(db) {
  const { results } = await db.prepare(
    "SELECT key, value FROM app_settings WHERE key IN ('seating_reveal_mode', 'seating_reveal_at')"
  ).all();
  const map = Object.fromEntries(results.map(r => [r.key, r.value]));
  return { mode: map.seating_reveal_mode || "locked", revealAt: map.seating_reveal_at || null };
}

export function isSeatingRevealed(setting) {
  if (setting.mode === "open") return true;
  if (setting.mode === "scheduled" && setting.revealAt) return Date.now() >= new Date(setting.revealAt).getTime();
  return false;
}

// Admin-editable site settings, stored as rows in the generic app_settings
// key/value table (same table as the seating-reveal gate above):
//   rsvp_deadline_<eventId>  — 'YYYY-MM-DD' (a plain date, no time/zone)
//   event_capacity_<eventId> — integer headcount, informational only (never enforced)
//   announcement_message     — free text shown to every guest on their menu page
//   announcement_until       — optional 'YYYY-MM-DD'; the announcement hides after this date
//   event_details_<eventId>  — JSON { name, date, time, timeZone, venue, address, dressCode, dressNote } overriding
//                              that event's defaults in CONFIG.events (absent = use the defaults)
//   guest_info_items         — JSON [{ title, body }], the Details page items (absent = CONFIG.details)
//   admin_rsvp_alerts        — 'off' stops the "New RSVP" email to ADMIN_NOTIFY_EMAIL (absent = on)
//   registry_*               — gift registry switch / event / audience (see functions/_lib/registry.js)
// An absent row means "not set". See design.md §11.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function getSiteSettings(db) {
  const { results } = await db.prepare(
    "SELECT key, value FROM app_settings WHERE key LIKE 'rsvp_deadline_%' OR key LIKE 'event_capacity_%' OR key LIKE 'announcement_%' OR key LIKE 'event_details_%' OR key = 'guest_info_items' OR key = 'admin_rsvp_alerts' OR key = 'landing_intro'"
  ).all();
  const deadlines = {}, capacities = {}, announcement = { message: "", until: "" }, events = {};
  let guestInfo = null, landingIntro = null;
  const notifications = { rsvpAlerts: true };
  for (const { key, value } of results) {
    if (key.startsWith("rsvp_deadline_") && DATE_RE.test(value || "")) deadlines[key.slice("rsvp_deadline_".length)] = value;
    if (key.startsWith("event_capacity_") && value != null && value !== "") capacities[key.slice("event_capacity_".length)] = Number(value);
    if (key === "announcement_message") announcement.message = value || "";
    if (key === "announcement_until" && DATE_RE.test(value || "")) announcement.until = value;
    if (key.startsWith("event_details_")) { try { events[key.slice("event_details_".length)] = JSON.parse(value); } catch { /* ignore a corrupt row */ } }
    if (key === "admin_rsvp_alerts") notifications.rsvpAlerts = value !== "off";
    if (key === "guest_info_items") { try { guestInfo = JSON.parse(value); } catch { /* ignore */ } }
    if (key === "landing_intro") { try { landingIntro = JSON.parse(value); } catch { /* ignore */ } }
  }
  return { deadlines, capacities, announcement, events, guestInfo, landingIntro, notifications, registry: await getRegistrySettings(db) };
}

// Effective { id: { name, timeZone } } for emails: the admin's saved values over the code defaults.
export function resolveEvents(settings) {
  return Object.fromEntries(EVENTS.map(e => [e.id, { ...e, ...(settings.events?.[e.id] || {}) }]));
}

// The subset guests are allowed to see — capacities and notifications stay admin-only.
export async function getGuestSiteSettings(db) {
  const { deadlines, announcement, events, guestInfo, landingIntro, registry } = await getSiteSettings(db);
  return { deadlines, announcement, events, guestInfo, landingIntro, registry };
}

export async function putSetting(db, key, value) {
  if (value == null || value === "") {
    await db.prepare("DELETE FROM app_settings WHERE key = ?").bind(key).run();
  } else {
    await db.prepare(`
      INSERT INTO app_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).bind(key, String(value)).run();
  }
}

export function isValidDate(s) {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Landing photo intro (see intro_photos in schema.sql).
export const INTRO_MAX_PHOTOS = 12;
export const INTRO_MAX_BYTES = 1_500_000;          // per photo, after the browser's resize
const INTRO_MAX_STORED = INTRO_MAX_PHOTOS + 20;   // headroom for uploads not saved yet
const INTRO_SPEEDS = [2, 2.6, 3.4];

// Accepts base64 JPEG/WebP; checks the bytes really are that format.
export async function addIntroPhoto(db, p) {
  const mime = String(p?.mime || "");
  if (mime !== "image/jpeg" && mime !== "image/webp") return { error: "Photos must be JPEG or WebP" };
  let bytes;
  try { bytes = Uint8Array.from(atob(String(p?.data || "")), c => c.charCodeAt(0)); } catch { return { error: "Invalid photo data" }; }
  if (bytes.length < 100 || bytes.length > INTRO_MAX_BYTES) return { error: "Photo is empty or too large" };
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp = String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  if ((mime === "image/jpeg" && !isJpeg) || (mime === "image/webp" && !isWebp)) return { error: "File isn't a valid photo" };
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM intro_photos").first();
  if (n >= INTRO_MAX_STORED) return { error: "Too many photos uploaded — save or remove some first" };
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  await db.prepare("INSERT INTO intro_photos (id, mime, data, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, mime, bytes.buffer, new Date().toISOString()).run();
  return { id };
}

// Validates the admin's intro settings. Returns { clean } or { error }.
export async function cleanLandingIntro(db, li) {
  if (li === null) return { clean: null };
  const photos = Array.isArray(li?.photos) ? li.photos : null;
  if (!photos || photos.length > INTRO_MAX_PHOTOS) return { error: `Choose at most ${INTRO_MAX_PHOTOS} photos` };
  const clean = {
    photos: photos.map(ph => ({ id: String(ph?.id || ""), caption: String(ph?.caption || "").trim() })),
    title: String(li.title || "").trim(),
    subtitle: String(li.subtitle || "").trim(),
    secondsPerPhoto: Number(li.secondsPerPhoto),
  };
  if (!INTRO_SPEEDS.includes(clean.secondsPerPhoto)) return { error: "Invalid speed" };
  if (clean.title.length > 60 || clean.subtitle.length > 60) return { error: "Title and subtitle are limited to 60 characters" };
  if (clean.photos.some(ph => ph.caption.length > 80)) return { error: "Captions are limited to 80 characters" };
  const ids = clean.photos.map(ph => ph.id);
  if (new Set(ids).size !== ids.length) return { error: "A photo is listed twice" };
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id FROM intro_photos WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
    if (results.length !== ids.length) return { error: "A photo is missing — upload it again" };
  }
  return { clean };
}

// After saving: drop stored photos the saved intro no longer uses.
export async function pruneIntroPhotos(db, keepIds) {
  if (!keepIds.length) { await db.prepare("DELETE FROM intro_photos").run(); return; }
  await db.prepare(`DELETE FROM intro_photos WHERE id NOT IN (${keepIds.map(() => "?").join(",")})`).bind(...keepIds).run();
}
