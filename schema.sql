CREATE TABLE IF NOT EXISTS households (
  invite_code TEXT PRIMARY KEY,
  household_name TEXT NOT NULL,
  members TEXT NOT NULL,        -- JSON array: [{ id, name }]
  invited_events TEXT NOT NULL, -- JSON array of event ids
  allow_plus_one INTEGER NOT NULL DEFAULT 0,
  personal_note TEXT,
  contact_email TEXT,           -- optional, admin-entered when creating the household (for pre-RSVP reminders)
  contact_phone TEXT,           -- optional, admin-entered
  created_at TEXT NOT NULL,
  response TEXT                 -- JSON object, or NULL until the guest submits
);
-- DEPLOY NOTE: contact_email/contact_phone are new (added for admin-entered
-- contact details). CREATE TABLE IF NOT EXISTS won't add them to an existing
-- households table — run these once (remote and local) BEFORE deploying the
-- code that writes them, or saving a household will fail:
--   ALTER TABLE households ADD COLUMN contact_email TEXT;
--   ALTER TABLE households ADD COLUMN contact_phone TEXT;
-- Existing rows just get NULL, which the app treats as "no contact details".

-- Reception floor plan: one row per table the admin places on the seat-map canvas.
-- NOTE ON DEPLOYING THIS FILE TO AN ALREADY-MIGRATED DATABASE: `size2` is new
-- (added for oval/banquet shapes). CREATE TABLE IF NOT EXISTS won't retrofit
-- it onto a seating_tables that already exists from an earlier deploy — run
-- `ALTER TABLE seating_tables ADD COLUMN size2 REAL;` once by hand first (see
-- CHANGELOG). Safe either way: existing round/rect rows just leave it NULL,
-- which the app already treats as "use the default for this shape".
CREATE TABLE IF NOT EXISTS seating_tables (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  shape TEXT NOT NULL DEFAULT 'round', -- 'round' | 'rect' | 'oval' | 'banquet'
  x REAL NOT NULL DEFAULT 100,         -- position in floor-plan units (0-1000 x, 0-700 y)
  y REAL NOT NULL DEFAULT 100,
  size REAL NOT NULL DEFAULT 90,       -- diameter/width (round, rect) or short axis (oval, banquet)
  size2 REAL,                          -- long axis (oval, banquet only) — see getSeatPositions()/tableDims() in src/App.jsx
  rotation REAL NOT NULL DEFAULT 0,    -- degrees, unused by the current UI (kept for future use)
  capacity INTEGER NOT NULL DEFAULT 8,
  created_at TEXT NOT NULL,
  color TEXT,                          -- tablecloth '#rrggbb' (NULL = white linen)
  chair_color TEXT,                    -- this table's chairs (NULL = the venue's chair colour, app_settings chair_color)
  level TEXT                           -- a loft's id (app_settings `levels`); NULL = the ground floor
);
-- DEPLOY NOTE (floor-plan features): an existing database needs, run one at a time:
--   ALTER TABLE seating_tables ADD COLUMN color TEXT;
--   ALTER TABLE seating_tables ADD COLUMN chair_color TEXT;
--   ALTER TABLE floor_objects ADD COLUMN rotation REAL;
--   ALTER TABLE floor_objects ADD COLUMN color TEXT;

-- Per-seat assignment, one row per invited guest (member_id from a
-- household's members JSON). seat_index (0-based) picks a specific chair
-- around the table, using the same layout formula the canvas draws with —
-- see getSeatPositions() in src/App.jsx. (member_id, table_id, seat_index)
-- isn't a compound key: member_id alone is the PK since a guest sits in
-- exactly one seat; seat uniqueness within a table is enforced in
-- functions/api/admin.js before insert.
-- SAME DEPLOY NOTE AS ABOVE: `seat_index` is also new since this table was
-- first created on production (table-level assignment, no seat_index) —
-- run `ALTER TABLE seat_assignments ADD COLUMN seat_index INTEGER NOT NULL DEFAULT 0;`
-- once by hand before re-running this file remotely, or the 2 existing rows
-- there will keep working under the old code but won't gain a seat_index
-- until that column exists.
CREATE TABLE IF NOT EXISTS seat_assignments (
  member_id TEXT PRIMARY KEY,
  invite_code TEXT NOT NULL,
  table_id TEXT NOT NULL,
  seat_index INTEGER NOT NULL DEFAULT 0,
  assigned_at TEXT NOT NULL
);

-- Non-seating floor plan landmarks (bar, doors, dance floor, barriers/walls)
-- so the seat map reads as an actual room instead of tables floating in
-- space. No capacity/assignment logic — just a shape, a free-text label, and
-- a position — so unlike seating_tables, these are safe to show to every
-- guest regardless of where they're sitting. 'line' uses (x,y)-(x2,y2) as
-- its two endpoints (for angled walls/barriers) and ignores `size`; the
-- other three shapes use (x,y) as center and `size` as diameter/side length.
CREATE TABLE IF NOT EXISTS floor_objects (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,   -- 'circle' | 'rect' | 'triangle' | 'line' | 'fireplace' | 'stairs' | 'curtain' | 'window' | 'pillar' | 'post'
  label TEXT,
  x REAL NOT NULL DEFAULT 100,
  y REAL NOT NULL DEFAULT 100,
  size REAL NOT NULL DEFAULT 60,
  x2 REAL,
  y2 REAL,
  created_at TEXT NOT NULL,
  rotation REAL,        -- degrees; fireplace/stairs facing (NULL = face away from / toward the nearest wall)
  color TEXT,           -- '#rrggbb' main colour (NULL = the item's natural finish)
  depth REAL,           -- rectangles: front-to-back size; `size` is the width (NULL = square)
  level TEXT            -- a loft's id (app_settings `levels`); NULL = the ground floor
);
-- DEPLOY NOTE (lofts): an existing database needs, one at a time:
--   ALTER TABLE seating_tables ADD COLUMN level TEXT;
--   ALTER TABLE floor_objects ADD COLUMN level TEXT;
-- DEPLOY NOTE (resizable rectangles): an existing database needs, once:
--   ALTER TABLE floor_objects ADD COLUMN depth REAL;

-- Generic global settings store — currently just the guest seating-reveal
-- gate, kept as a key/value table rather than a dedicated single-row table
-- so a future admin-configurable toggle doesn't need its own migration.
-- Keys used today: 'seating_reveal_mode' ('locked' | 'scheduled' | 'open',
-- absence = 'locked') and 'seating_reveal_at' (ISO 8601 UTC timestamp,
-- only meaningful when mode = 'scheduled'). See isSeatingRevealed() in
-- functions/_lib/db.js — this is enforced server-side in
-- functions/api/seating.js, not just hidden in the guest UI.
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Gift registry (see functions/_lib/registry.js). Gifts the couple adds in
-- admin, and the guests' reservations of them. One reservation per household
-- per gift (it can cover several of a gift with quantity > 1).
-- DEPLOY NOTE: both tables are new — run these two CREATE TABLE statements on
-- an existing database (remote and local) before deploying the registry code.
CREATE TABLE IF NOT EXISTS registry_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  shop TEXT,
  url TEXT,                      -- the shop's product page
  image_url TEXT,                -- photo, linked from the shop (not stored here)
  price_cents INTEGER,           -- NULL = no price shown
  category TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  most_wanted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS registry_reservations (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  bought INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (item_id, invite_code)
);

-- Landing photo intro (admin Settings → Landing photos). The photos
-- themselves, already resized/compressed in the browser before upload
-- (~200–400 KB JPEG each, EXIF/GPS stripped by the re-encode). Which photos
-- play, in what order, with what text, is the 'landing_intro' JSON row in
-- app_settings; saving it deletes any photo here it no longer lists.
-- Served by functions/photos/intro/[id].js.
-- DEPLOY NOTE: new table — run this statement on the remote database before
-- deploying the landing-photo code.
CREATE TABLE IF NOT EXISTS intro_photos (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
