# Changelog

Notable changes to the RSVP app, newest first. See `plan.md`/`design.md` for the
broader feature history (v1 → v3); this file tracks discrete fixes and changes
made along the way.

## 2026-12-15 — Landing photos chosen in admin

**Feature:** **Settings → Landing photos** sets up the guests' photo intro:
- **Photos:** add up to 12 from a phone or computer, then reorder them (Move up / Move down) or remove them.
- **Text (all optional):** a caption on each photo, plus a title and a line under it over the last photo. A caption on the last photo now shows just above the title.
- **Speed:** Slow, Normal or Quick.
- **Turning it off:** with no photos saved there is no intro, and guests go straight to the seal. The placeholder photos are gone.
- **Uploads:** photos are shrunk in the browser first (long edge 1600 px, JPEG, usually 100–400 KB). Re-saving the image also strips EXIF data, so no GPS location is uploaded.
- **Storage:** photos are kept in D1 (new `intro_photos` table) and served from `/photos/intro/<id>` with long-lived caching. R2 isn't enabled on the account.
- **When guests see changes:** uploads stay hidden from guests until **Save**. Saving also deletes stored photos the intro no longer uses.

**Deploy note:** run the new `CREATE TABLE intro_photos` statement from `schema.sql` on the remote database before deploying.

## 2026-12-15 — Landing photo intro (experimental, placeholder photos)

**Feature:** the first time a guest opens their invite, a full-screen photo intro plays before the seal page:
- **Photos:** each one fades into the next with a slow zoom, about 2.6 s apiece.
- **Text (all optional):** a caption on any photo, plus a title and subtitle on the last one.
- **Ending:** the intro fades away to reveal the seal.
- **Skipping:** tapping anywhere skips it.
- **Return visits:** it plays only once per invite on each device. The admin's **Preview as guest** always plays it.
- **Reduce motion:** with that phone setting on, the photos fade without zooming.

Photos and text live in `LANDING_INTRO` in `src/App.jsx`, and the photo files are in `public/intro/`. They are placeholders for now, and the config is shaped so it can move to admin Settings later.

## 2026-12-15 — Guest list: edit a household where it is

**Fix:** tapping **Edit** on a household further down the guest list opened the form at the very top of the list, so you had to scroll all the way back up to make changes. The form now opens in place of that household's row. If the form's heading would end up under the sticky dashboard bar or below the screen, the page scrolls just enough to show it. **+ Add household** still opens its form at the top.

## 2026-11-13 — 3D: nothing pokes through a loft; stairs open onto it

**Fix:** in 3D, ground-floor items that ran up to the 3.4 m ceiling poked through a loft (2.5 m) when it was above them. That covered fireplace chimneys, pillars, timber posts, windows and curtains, plus the stairs' handrail posts. Under any part of a loft they now stop just below its floor, so pillars and posts look like they hold the loft up.

**Feature: stairs that lead up to a loft.** In 2D, these are stairs whose top end is at, or inside, a loft's edge (within 75 cm). In 3D they now:
- **Climb exactly** to the loft floor.
- **From outside the loft:** arrive at a gap in the loft's railing.
- **From under the loft:** come up through a stairwell cut in the loft floor. A guard rail runs round the stairwell on every side except the one you step off.

Other stairs stay 2.2 m high and keep clear of any loft above.

**Files:** `src/FloorPlan3D.jsx`

## 2026-11-13 — Lofts (upper levels) on the seating plan

**Feature:** lofts. A loft is a raised area over part of the room, reached by stairs. You can have up to 5.

**Admin › Seating:**
- **Level switcher:** a **Level** row above the plan (**Ground floor**, then each loft) with **+ Add loft**.
- **New lofts** start at 8 m × 5 m in the bottom-right corner.
- **On a loft:** the plan shows that loft's tables and items. The ground floor appears faintly underneath for reference, and the rest of the room is washed out.
- **Moving and resizing:** drag **✥** at the loft's top-left to move it (everything on it moves too), or its bottom-right corner to resize it in 0.5 m steps. It can't shrink past what's on it.
- **Staying on the loft:** tables and items dragged, nudged or group-moved on a loft stay inside it.
- **Adding:** new tables and items, pasted copies and duplicates go on the level being viewed. Copies pasted from the ground floor are centred on the loft.
- **⌘A:** selects only that level.
- **Loft panel:** shows its name (editable), size and **Delete loft**. Deleting asks first and says how many guests will be unseated.
- **Ground floor:** each loft shows as a dashed outline marked "<name> above". Things under a loft stay fully editable.
- **Room size:** growing the room on the left or top shifts lofts with everything else, and the room can't shrink past a loft.
- **Download floor plan:** exports the level being viewed.

**Guests (Find My Seat):**
- The map opens on the level their table is on, with "Upstairs, in the <loft>. Follow the stairs up."
- If the household is split across levels, a switch lets them view each one.
- The seat list names the loft.

**Venue display:**
- A level switch appears when lofts exist.
- Finding a guest switches to their level, and table labels include the loft's name.

**3D:** each loft is a raised floor 2.5 m up, with a railing and corner posts, and its tables, chairs and items sit on it. Walking stays on the ground floor, and the loft's posts block it like pillars.

**Database:**
- New columns `seating_tables.level` and `floor_objects.level`.
- Lofts are stored in `app_settings` under `levels`.
- New admin action `delete-level`. `save-items` also takes `levels`.

**DEPLOY NOTE:** run these one at a time on the remote database before deploying:

```
ALTER TABLE seating_tables ADD COLUMN level TEXT;
ALTER TABLE floor_objects ADD COLUMN level TEXT;
```

**Files:**
- `src/App.jsx`
- `src/FloorPlan3D.jsx`
- `functions/api/admin.js`
- `functions/api/seating.js`
- `functions/_lib/db.js`
- `schema.sql`

## 2026-11-13 — Rectangles can be any width and depth

**Feature:**
- **New look:** "Square" in Add to room is now **Rectangle**, and starts at 2 m × 1 m.
- **Edit panel:** has **Width** and **Depth** fields in metres (0.5 m steps).
- **Corner handle:** when a rectangle is selected on its own, the green handle on its bottom-right corner resizes it in 0.5 m steps. This works with a mouse or a finger. The top-left corner stays put.
- **Everywhere:** the true shape shows on the plan, in Find My Seat, on the venue display, in the downloaded image and in 3D, where it also blocks walking.
- **Clicking:** only selects inside the real shape.
- **Older items:** existing square items are unchanged. They have no depth yet, so they stay square until resized.

**Also:**
- **Number fields:** number inputs (width, depth, size, capacity) now get the same styling as other fields.
- **Labels:** the width and depth labels are linked to their inputs.

**Database:** new column `floor_objects.depth`.

**DEPLOY NOTE:** run `ALTER TABLE floor_objects ADD COLUMN depth REAL;` on the remote database before deploying.

**Files:**
- `src/App.jsx`
- `src/FloorPlan3D.jsx`
- `src/seatingGeometry.js`
- `functions/api/admin.js`
- `functions/_lib/db.js`
- `schema.sql`

## 2026-11-13 — Seating plan: select several, move together, keyboard shortcuts

**Feature (desktop, with a mouse):**
- **Shift-click or ⌘/Ctrl-click** adds a table or item to the selection, or removes it.
- **Drag a box** on the empty floor to select everything it touches, including any part of a wall, curtain or window. Shift-drag adds to the selection.
- **Drag any selected table or item** to move the whole group in whole grid steps. A group dragged past an edge grows the room to fit, like a single item does.
- **Walls, curtains and windows** move as a whole in a group. Their end handles only show when one is selected on its own.
- **Group panel:** with several things selected, a panel shows what's selected, with Clear selection, Delete and Duplicate.
- **Tips:** a line of shortcut tips above the plan, shown only on devices with a mouse.

**Keyboard (on the Seating tab, never while typing in a field):**

| Key | Action |
|---|---|
| ⌫ / Delete | Delete the selection |
| ⌘C then ⌘V | Copy and paste. Each paste of the same copy lands another 1 m away. |
| ⌘D | Duplicate |
| Arrow keys | Nudge 0.5 m. Shift makes it 2 m. Nudges stop at the walls. |
| ⌘A | Select everything |
| Esc | Clear the selection |

Ctrl replaces ⌘ on Windows.

**Copies:** they keep shape, size, capacity, colours and rotation, but never the seated guests. A table numbered like "Table 7" gets the next free number.

**Deleting:** deleting tables that have guests seated now asks first, e.g. "Delete 2 tables? 5 guests will be unseated." This applies to the Delete table button too. Empty tables and plain items delete without asking.

**Phones:** a tap still selects one thing, as before. The table and item panels gain a Duplicate button.

**Saving:**
- New admin actions `save-items` and `delete-items` save or delete many tables and items in one D1 batch, so it all happens or none of it does. `save-items` can also resize and shift the room.
- Arrow-key nudges save once the keys go quiet, and background refreshes wait until they've saved.

**Files:**
- `src/App.jsx`
- `functions/api/admin.js`

## 2026-11-13 — Dress code for each event

**Feature: a dress code per event.** Each event card in Settings → Event details has a new optional **Dress code** field, e.g. *Cocktail*. Once that's filled in, an optional **note** appears below it, e.g. *"The ceremony is on the lawn."* Both are saved with the event's other details (`event_details_<id>`), so no database change is needed. A note without a dress code is dropped. The limits are 80 characters for the dress code and 300 for the note.

**Where it shows:**
- **Guest Details page:** under each event the household is invited to, so engagement-only guests never see the wedding's dress code.
- **"Guests see" preview:** under each event card in admin.
- **RSVP confirmation email:** under each event someone in the household is attending.

**Change: the registry stays a surprise.** The RSVP card no longer says "Our gift registry opens once you've replied". The registry card simply appears once you show it and the guest qualifies. A guest who opens the registry page directly before then sees "The gift registry isn't open right now."

**Also:** Settings → Guest information shows a reminder while a separate "Dress Code" item is still there. Every guest sees that item, whichever events they're invited to.

**Files:**
- `src/App.jsx`
- `functions/api/admin.js`
- `functions/_lib/templates.js`
- `functions/_lib/db.js`

## 2026-11-05 — Gift registry

**Feature: gift registry.** Guests reserve gifts from a list the couple keeps in admin, then buy them from the shop. There's no money handling and no chip-in: each guest picks a gift.

**Admin › Registry (new tab):**
- **Show registry to guests:** an on/off switch (off by default).
- **Attach to:** Engagement, Wedding, or Both.
- **Who can see it:** "Everyone who replied" (including guests who can't come) or "Attending only" (at least one person in the household is coming to that event).
- **Reach:** a line showing how many households can see it now, and how many more will once they RSVP.
- **Add a gift:** paste a product link, and the name, photo, price and shop are filled in from the page (JSON-LD, then Open Graph tags, then the page title). If a shop blocks this, the details are entered by hand.
- **Gift details:** each gift has a quantity, category, a note for guests, and a "Most wanted" ribbon that also lists it first.
- **Reservations:** each gift lists who reserved it and whether it's bought. The admin can remove a reservation to put the gift back on the list.

**Who sees it:** the registry is attached to one event (or both). A household sees it only when:
- the registry is on,
- they're invited to that event (people invited to both events count), and
- they've RSVP'd. With "Attending only", someone in the household must also be coming to that event.

Before they reply, the RSVP card says the registry opens once they've replied. The rules live in `src/registryRules.js`, which both the guest pages and the server use. They're enforced in `functions/api/registry.js`, not only hidden in the page.

**Guest side:**
- **Registry page:** category filters and "Still available".
- **Reserve:** a bottom sheet with a "how many" stepper, then a link to the shop.
- **My gifts:** mark a gift as bought, or release it for someone else.
- **RSVP confirmation:** guests who can see the registry get a "View our gift registry" button.
- **Privacy:** guests only see how many of each gift are still needed, never who reserved what.
- **No double-booking:** a reservation is only saved if enough of the gift are still needed, checked in the same database statement. Two guests going for the last one can't both get it, and the second sees "Someone else has just reserved this gift".
- **Clean-up:** deleting a household or a gift removes its reservations.

**Database:** two new tables, `registry_items` and `registry_reservations`. Settings are stored in `app_settings`: `registry_enabled`, `registry_event` and `registry_audience`.

**DEPLOY NOTE:** before deploying, run the two `CREATE TABLE` statements at the end of `schema.sql` on the remote database. The rest of the site keeps working without them; only the registry needs them.

**Files:**
- `src/Registry.jsx` (new)
- `src/registryRules.js` (new)
- `functions/api/registry.js` (new)
- `functions/_lib/registry.js` (new)
- `functions/_lib/productLink.js` (new)
- `functions/api/admin.js`
- `functions/_lib/db.js`
- `src/App.jsx`
- `schema.sql`

## 2026-11-03 — Resizable room; fix dragged tables snapping back

**Fix:**
- **What happened:** after dragging a table or item on the admin plan, it stayed drawn in its old spot until it was deselected, and "Save details" would put it back.
- **Cause:** a stale copy of its position in the edit panel, introduced by PR #22's live preview.
- **Now:** dragging updates that copy too.

**Feature: room size.** The room was a fixed 20 m × 14 m (1000 × 700 plan units; 50 units = 1 m). It can now be resized three ways:
- **Exact size:** Room → Resize, then enter width × depth in metres, in 0.5 m steps from 6 m to 100 m. "Fit to layout" sets the smallest size that still holds everything. "+ 1 m on the left / at the top" adds space by shifting everything over.
- **Bottom-right handle:** drag the ◢ in the plan's bottom-right corner. The size shows as you drag, and it can't shrink past your tables.
- **Top-left handle:** drag the ◤ in the top-left corner to add or remove space on the left and top. Everything shifts over to match, and the room can't shrink to within 1 m of your nearest table.
- **On the go:** drag a table or item past any edge (left, top, right or bottom) and the room grows to fit it on release. Growing on the left or top shifts everything over. A notice offers Undo, which reverses the shift too. Only an item that actually goes past the edge grows the room; one that's merely near an edge doesn't.
- **Fireplaces and stairs on automatic facing** keep their direction when the room is resized.

**Also:**
- **Scale bar:** the editor and the downloaded image show a 5 m scale bar.
- **Everywhere follows the size:** the 2D plan, 3D view, walk-through, guest Find My Seat and the venue display.
- **Storage:** saved in `app_settings` as `room_width` and `room_depth`, so no database change is needed.

**Files:**
- `src/App.jsx`
- `src/FloorPlan3D.jsx`
- `src/seatingGeometry.js`
- `functions/_lib/db.js`
- `functions/api/admin.js`
- `functions/api/seating.js`

## 2026-11-02 — Floor plan: room features, colours, rotating tables, clearer 3D labels

**Feature:**

**"+ Add to room" menu:** replaces the four shape buttons. It's a grouped picker: a dropdown on desktop, a bottom sheet on phones.
- **Room features:** fireplace, curtains, stairs, window, pillar (round column), timber post, entrance.
- **Stations:** bar, dance floor, stage/DJ, cake, gift, photo booth, buffet. These are labelled shapes, so they pick up the 3D styles that already exist.
- **Basic shapes:** circle, square, triangle, wall.

**New items:** each has its own 2D drawing and 3D model.
- **Line items** (curtains, window, wall) are drawn between two end points and stretched by dragging either end.
- **Fireplace and stairs** face away from (or climb toward) the nearest wall. "Rotate 90°" overrides that.
- **Solid items:** the fireplace, stairs, pillars and posts block walking in the 3D walk-through.

**Colours:**
- **Tablecloths** are set per table, with a "Use this tablecloth on every table" shortcut.
- **Chairs** have one colour for the whole venue (above the plan), with an optional per-table override.
- **Floor items** have a main colour.
- **Picker:** a curated palette plus a custom colour.
- **Live preview:** unsaved edits (rotation, colours) show on the plan straight away.

**Rotating tables:** turn in 15° steps, with "Straighten" to reset. Chairs and seat numbers turn with the table in 2D and 3D, and the table name stays upright.

**3D labels:**
- **Position:** labels sit just above their table.
- **Crowded view:** if any table's full name won't fit (because of a neighbour, a button or the edge of the view), every table shows a compact number badge instead.
- **Own table:** the guest's own table (or the selected table) keeps its full name.
- **Busy rooms:** with more than 15 tables, the overview looks down more steeply.

**Deploy:** four `ALTER TABLE` commands, run one at a time (see the DEPLOY NOTE in `schema.sql`):
- `seating_tables.color`
- `seating_tables.chair_color`
- `floor_objects.rotation`
- `floor_objects.color`

The venue chair colour is stored in `app_settings` as `chair_color`.

**Files:**
- `src/App.jsx`
- `src/FloorPlan3D.jsx`
- `src/seatingGeometry.js`
- `functions/_lib/db.js`
- `functions/api/admin.js`
- `functions/api/seating.js`
- `schema.sql`

## 2026-10-28 — Redesigned emails, RSVP alert switch & emails-left-today

**Emails:** all four emails now match the site, built with tables and inline
styles so they display correctly in email apps.
- **Guest emails (confirmation, update, reminder):**
  - **Header:** a dark green "Daniel & Faith" band.
  - **Body:** a cream card, with a "To {household}" line instead of "Hi …,". That
    stops the double greeting when an update begins "Hi everyone!".
  - **Personal invitation:** each has a button to the household's own invitation,
    plus a backup link.
  - **Sign-off:** "With love".
- **The confirmation** groups answers by event (attending / can't make it) and
  includes dietary notes.
  - It no longer repeats the guest's own message back to them.
  - It has a gentler opening line when no one in the household is coming.
  - It reads "Thanks for updating your RSVP" on a change.
- **The admin alert** shows the headcount per event and a row per person with
  ticks and dietary needs, plus the message, tap-to-email and tap-to-call links,
  and the invite code. Its subject says "Updated RSVP" when a household changes
  their answers.
- **No QR codes in emails,** by choice: most guests read email on the phone
  they'd need to scan with.

**Settings → Email notifications:**
- **Alert switch:** turns the "New RSVP" email to `ADMIN_NOTIFY_EMAIL` on or off,
  to save the daily Gmail allowance. It's stored as `admin_rsvp_alerts` = `off`;
  on is the default. Guests always get their confirmation.
- **Emails left today:** the count comes from the relay through the new
  `email-status` admin action. It's also shown as a badge on the Email guests
  panel, and the "too many recipients" warning now uses the real number.

**Needs a relay redeploy:** `apps-script/Code.gs` gains an `action: "quota"`
request, answered with `MailApp.getRemainingDailyQuota()`. Until the Apps Script
is updated (Manage deployments → edit → New version, which keeps the same URL),
Settings shows "relay needs updating". Sending email keeps working either way.

**Files:**
- `functions/_lib/templates.js`
- `functions/_lib/email.js` (`getEmailQuota`)
- `functions/_lib/db.js`
- `functions/api/rsvp.js`
- `functions/api/admin.js`
- `apps-script/Code.gs`
- `src/App.jsx` (`NotificationSettings`, `EmailGuestsPanel`)
- `README.md`

## 2026-10-19 — Fix: 2D seat counter drawn over the bottom chair

**Issue:** found while reviewing issue #2. In the admin seat map (and the
downloaded floor-plan image), each table's "0/10" seat counter was drawn 16
units below the table edge, right on top of its bottom chair, since chairs sit
12 units out with a 4-unit radius.

**Fix:** the counter now sits inside the table, under the table name, which
moves up slightly to make room. It's clear of the chairs on every table shape.

**Files:** `src/App.jsx` (`drawFloorPlan`).

## 2026-10-19 — Realistic 3D venue, guest 3D seat finder & walk-through

**Feature:** plan.md §12 / design.md §13.
- **The 3D venue view is now a furnished barn:** oak floor, whitewashed board
  walls, linen tables with centrepieces, chairs per seat (matching the 2D seat
  numbers), landmarks styled by name, festoon lights and soft shadows. It's all
  generated in code, so nothing extra is downloaded.
- **Guests' Find My Seat** gets a Map / 3D switch: their table, named seat pins
  and a floor glow.
- **"Walk around":** an eye-level walk-through, starting at the entrance; drag
  to look, tap to walk.

**Performance:**
- **Guests download less:** the 3D view and three.js are lazy-loaded, so the
  bundle every guest downloads drops from 236 KB to 95 KB gzipped. The 3D chunk
  (~157 KB) loads only when 3D is opened.
- **Battery:** it renders on demand instead of every frame.
- **Weaker phones:** device tiers drop shadow maps and resolution on low-power
  phones.

**Deploy:** no database change.

**Verified:** `npm run build` passes, and all earlier suites still pass. New
checks:
- a guest visit downloads no 3D code unless 3D is tapped
- the view is idle when nothing moves
- 20 guest-3D checks (iPhone and simulated low-power Android)
- 17 walk-mode checks
- a clean 11-size layout scan

Not yet checked on a physical phone or the lobby screen.

**Files:** `src/FloorPlan3D.jsx` (new; 3D moved out of `App.jsx` and
rebuilt), `src/seatingGeometry.js` (new; shared floor-plan geometry),
`src/App.jsx`, `design.md`, `plan.md`.

## 2026-10-16 — Editable event details & time zones; Settings accordion

**Feature:** plan.md §11 / design.md §12. Event name, date, start time, time zone,
venue and an optional venue address are now edited in admin → Settings → Event
details, saved in `app_settings`, with no code change or redeploy. Guest
information items (dress code, gifts, …) can be added, edited, reordered and
removed. Settings is now an accordion of four sections with summaries and
"Unsaved" flags.

**Time zones:** display text and the countdown are derived from local date + time
+ IANA zone, with daylight saving handled automatically. Reply-by cut-offs follow
each event's own zone. Events outside the usual zone are labelled ("4:00 PM (Perth
time)"). Maps use the address when one is set.

**Removed:** the hand-typed `date`/`time`/`datetime` strings in `CONFIG.events`
(now `date`/`time`/`timeZone` defaults), and `shortName`.

**Deploy:** no database change. Existing behaviour is unchanged until something
is edited in Settings: the defaults in `CONFIG` match what's live, except the
wedding date now reads "Friday 6 August 2027" (no leading zero, since it's derived).

**Verified:** `npm run build` passes. 62 new automated checks (25 API, 37
browser at phone, Android and desktop sizes, including countdown accuracy
across zones and daylight saving). All earlier suites and the 11-size layout scan
still pass. Not yet checked on a physical phone.

**Files:** `src/App.jsx`, `functions/api/admin.js`, `functions/api/rsvp.js`,
`functions/_lib/db.js`, `functions/_lib/templates.js`, `functions/_lib/config.js`,
`functions/_lib/time.js` (new), `design.md`, `plan.md`.

## 2026-10-16 — Per-event RSVP deadlines, Settings tab, reminders & guest emails

**Feature:** plan.md §10 / design.md §11. Each event now has its own reply-by
date set by the admin in a new **Settings** tab (stored in `app_settings`),
shown per event on the guest Details page and RSVP form. RSVPs are never locked.
Settings also shows attending vs capacity per event: typed in for the
engagement, and the seating tables' total for the wedding. Also added:
- An on-site "N days left to RSVP" banner for households that haven't replied.
- An admin-set announcement on every guest's menu page.
- Optional contact email/phone per household.
- "Email guests" by audience, sent in batches of 10 with progress and retry.
  This replaces the single-request broadcast, which would have broken past
  roughly 25–50 households.
- Personalised RSVP reminder emails with each household's own dates and invite
  link.
- "Find My Seat" is hidden from households not invited to the reception.

**Removed:** `CONFIG.rsvpDeadline` and the `broadcast` admin action.

**Deploy:** run `ALTER TABLE households ADD COLUMN contact_email TEXT;` and
`ALTER TABLE households ADD COLUMN contact_phone TEXT;` on the remote D1 database
**before** deploying (saving a household fails until then). Run them as two
separate commands; combined, the remote database rejected them. Both were applied
to production on 2026-10-16, ahead of this deploy. Afterwards, set each
event's reply-by date in admin → Settings.

**Verified:** `npm run build` passes. 182 automated checks against an isolated
copy of the app (own D1 state, test secrets, fake email relay, so no real emails
were sent): API validation and partial-save behaviour, the database upgrade path
from the old schema, and the real UI in headless Chromium at iPhone, Android and
desktop widths, with reviewed screenshots. Not yet checked on a physical phone.

**Files:** `src/App.jsx`, `functions/api/admin.js`, `functions/api/invite.js`,
`functions/_lib/db.js`, `functions/_lib/templates.js`, `functions/_lib/config.js`,
`schema.sql`, `design.md`, `plan.md`, `README.md`.
## 2026-10-10 — 3D venue display: declutter overlapping table labels

**Issue:** #6. The 3D venue display's table/landmark labels are real DOM
text (`CSS2DRenderer`) so they stay crisp, but that also means they keep a
fixed on-screen size regardless of camera distance. Zoomed all the way out,
tables shrink but their labels don't, so neighbouring labels collided into
unreadable text ("Table 1 ble 2").

**Fix:** added `fp3dDeclutterLabels()`, run every frame after the label
render. It projects each label to screen space and fades out (opacity, with
a short transition) any label whose box would overlap one already placed.
Placement order: the selected table (guest search or click) first, then the
hovered table, then other tables, then landmarks — ties prefer labels that
are already showing (so labels don't flicker while orbiting), then whichever
is nearer the camera. The selected and hovered labels are always shown.
This is the issue's option 2 (only the hovered/selected label survives when
crowded), but triggered by *actual* overlap rather than a fixed zoom
distance — whether labels collide depends on table spacing and viewport
size, not just zoom, so a fixed threshold would either hide labels
needlessly on a spacious plan or still let them collide on a tight one. At
normal zoom on a typical plan nothing overlaps, so nothing changes.

**Verified:** locally (local D1 + `wrangler pages dev`) with four tightly
clustered temporary tables added to the seeded plan (removed afterwards),
via Playwright on desktop (1280×800) and mobile (390×844): zero overlapping
visible labels at default zoom, fully zoomed out, and after "Show whole
room"; hovering a table whose label was hidden brings its label back;
clicking it keeps its label shown after the mouse leaves; no console
errors. `npm run build` passes. 2D view untouched.

**Files:** `src/App.jsx`.

---

## 2026-09-18 — Remove unused legacy prototype files

**Cleanup:** found while auditing the repo for redundant files. `RsvpApp.jsx`,
`rsvp.html`, and `rsvp_1.html` were leftovers from before the app was
restructured into `src/App.jsx` + the Cloudflare Pages Functions backend —
`RsvpApp.jsx` is literally the pre-backend prototype the CHANGELOG's
2026-08-29 entry describes moving away from. Confirmed zero references to
any of the three anywhere in the codebase: not vite's entry point (that's
`index.html` → `src/main.jsx`), not in `vite.config.js`'s build config
(no multi-page `rollupOptions.input`), not imported by any `.js`/`.jsx`
file, not mentioned in `package.json` or `wrangler.toml`.

**Verified:** `npm run build` produces the identical output bundle
(`index-C7eonRVs.js`, same hash as before removal) — confirms these files
contributed nothing to the build.

**Files removed:** `RsvpApp.jsx`, `rsvp.html`, `rsvp_1.html`.

---

## 2026-09-16 — Fix: CSV export vulnerable to formula injection

**Issue:** found during a security review. `exportCSV()` in `src/App.jsx`
correctly quoted/escaped values for CSV *syntax* but not for spreadsheet
*formula interpretation*. Guests can set their own name (and dietary
note, and household message) via the public RSVP form, and those values
flow directly into the admin's CSV export. A guest name like
`=HYPERLINK("http://evil.com","Click me")` would execute as a live
formula the instant the admin opened the exported file in Excel/Sheets —
CSV quoting doesn't prevent this, since formula interpretation happens on
the cell's leading character regardless of surrounding quotes.

**Fix:** added `csvSafe()`, which prefixes any exported value starting
with `=`, `+`, `-`, `@`, tab, or carriage return with a leading
apostrophe — the standard way to force a spreadsheet to treat a cell as
literal text. Applied to every cell in the export, before the existing
CSV-quote escaping.

**Verified:** end-to-end — submitted a real RSVP through `/api/rsvp` with
a `=HYPERLINK(...)` name, a `+1-800-EVIL-CMD` dietary note, and a
`@SUM(1+1)*cmd|calc` household message, then exported CSV through the
actual admin UI (Playwright) and confirmed all three came out prefixed
(`'=HYPERLINK(...)`, `'+1-800-...`, `'@SUM(...)`) in the downloaded file.
Also unit-tested `csvSafe()` against normal values (plain names, an
apostrophe-containing name, empty/null) to confirm no regressions to
existing export formatting.

**Files:** `src/App.jsx`.

---

## 2026-09-12 — Add admin-controlled seating reveal gate

**Feature:** Guests can no longer see "Find My Seat" until the admin allows
it — either by flipping it open manually or scheduling an exact reveal
time (e.g. the wedding day itself). Three modes, stored in a new generic
`app_settings` key-value table: **Locked** (hidden from every guest, the
default), **Scheduled** (auto-opens the moment a chosen date/time passes,
checked live on every request — no cron job needed), and **Open now**
(manual override). Controlled from a new "Guest seat access" panel at the
top of the admin Seating tab.

**Enforced server-side, not just hidden in the UI:** `functions/api/seating.js`
checks the reveal setting *before* touching any seat data and returns an
empty/locked response if it's not open yet — a guest can't bypass this by
inspecting network requests, since the API itself refuses to hand back
seating data until the gate opens. When locked, the guest page shows a
friendly "Seating opens [time] — check back then!" (or a generic message
if no schedule is set) instead of the seat map; the existing 20s polling
means a guest with the page already open sees it unlock automatically.

**Verified:** Backend — confirmed locked-by-default (no settings row),
open mode, and both sides of scheduled mode (future timestamp stays
locked, past timestamp auto-opens) via direct API calls. Full UI — admin
panel saves correctly and shows accurate status text, guest page reflects
the same state/time consistently, reset to `locked` after testing so
nothing was left in a revealed state.

**Files:** `schema.sql`, `functions/_lib/db.js`, `functions/api/admin.js`,
`functions/api/seating.js`, `src/App.jsx`.

---

## 2026-09-12 — Add admin-only "Venue Display" — full seating chart for a lobby screen/poster

**Feature:** A new full-screen view, reached only via a "🖥 Open venue display"
button in the admin Seating tab (never a public URL), showing every seated
guest's name alongside the floor plan — the large-format "find your name,
find your table" board a couple would display on a lobby screen/tablet or
print as a poster. Deliberately separate from the guest-facing "Find My Seat"
page, which stays scoped to a guest's own household — Venue Display is meant
to show everyone, which is normal for physical seating-chart signage but has
to stay behind the admin password rather than a link any guest could open.

Guests are listed alphabetically with a live search box; typing filters
instantly. Clicking a name (or a search result) highlights their exact seat
on the floor plan and smoothly pans/zooms the canvas to center on their
table, reusing the same `SeatingCanvas`/highlight mechanism the personal
"Find My Seat" page already uses — no new rendering code, no new backend
endpoint, since the Seating tab already has every household, table, and
assignment loaded by the time this view opens.

**Verified:** Local smoke test with two real seated households — search
filters correctly while preserving the current highlight, clicking a guest
animates to and highlights their table, "show whole room" resets cleanly,
and exiting returns to the admin dashboard. Also separately confirmed the
personal "Find My Seat" guest page is unaffected and has no link to this
view, preserving the existing per-household privacy scoping.

**Files:** `src/App.jsx`.

---

## 2026-09-07 — Guest seat map shows the full floor plan, not just your own table

**Change:** `/api/seating` previously returned only the table(s) a household's
own members were seated at. It now returns every table on the floor plan (so
a guest can see the whole room — where the head table is, how their table
relates to the dance floor, etc.) while `mySeats` still only ever contains
that invite code's own household. Tables carry no guest-identifying data
themselves (position/shape/label/capacity are host-authored, not personal),
so returning all of them is safe — no household can see *who* is sitting
anywhere but their own seat.

**Frontend fix that had to go with it:** the guest view's default/recenter
zoom used to fit to `seating.tables`, which was fine when that list was just
the guest's own table(s). Now that it's every table in the room, fitting to
the full list would zoom out to the whole floor plan instead of the guest's
seat — undoing the "find your exact seat, zoomed in" point of the page. Fixed
by deriving `myTables` (the subset of tables the guest is actually seated at)
and fitting/recentering to that, while the canvas still renders the full
`seating.tables` list for room context.

**Verified:** confirmed via two real test households seated at two different
tables — both now see both tables in the response, but each one's `mySeats`
array contains only their own two members, never the other household's.

**Files:** `functions/api/seating.js`, `src/App.jsx`.

---

## 2026-09-07 — Fix: seat map "adding a shape crashes localhost"

**Issue reported:** after adding a shape (or a wall/barrier) in the admin
Seating tab, `wrangler pages dev` would sometimes die entirely, and further
add-shape attempts would then silently fail.

**Root cause (the crash):** NOT an application bug. `wrangler pages dev`'s
own DevTools-inspector connection (`InspectorProxyWorker`, a background
`Runtime.getIsolateId` heartbeat every 10s) intermittently loses its
WebSocket ("Network connection lost") and wrangler treats that as fatal,
killing the whole dev server. This is a known, still-open upstream bug —
see [cloudflare/workers-sdk#4562](https://github.com/cloudflare/workers-sdk/issues/4562)
and its more recent duplicates/regressions (#15317, #15421) — reproducible
independent of anything this app does; confirmed it also crashes with zero
shapes added, just sitting idle. Upgrading wrangler 4.125.0 → 4.129.0 did
not fix it (same crash, same stack, on the latest version). Mitigated with
a `pages:dev:resilient` npm script that auto-restarts wrangler when this
happens — local D1 state lives on disk, so a crash doesn't lose data, just
needs a page refresh.

**Root cause (the "can't add another shape after"):** a real bug, found
while investigating. The admin Seating tab polls in the background every
5s; that poll and a manual add/move/delete/assign call could resolve out of
order (e.g. a poll issued just before a click resolving just after it), and
since both just overwrote `seatingTables`/`seatingObjects`/`seatingAssignments`
unconditionally, the stale (older) response could silently revert a shape
that had just been added — which looks exactly like "I added it and it
didn't work." Fixed with a monotonic request-sequence guard
(`seatingMutate()` in `src/App.jsx`): a response is only applied if it's
still the most recently *issued* seating request by the time it comes back;
anything superseded by a newer request is dropped.

**Verified:** reproduced the actual wrangler crash directly (confirmed via
its own debug log, not just inferred), confirmed it's independent of the
app by hitting it during idle time with no shapes added, confirmed
upgrading wrangler doesn't fix it, and confirmed `pages:dev:resilient`
auto-recovers within ~1s of a kill -9 to the wrangler process, with D1 data
intact after. Also ran an extended 70+ second test adding six shapes across
multiple poll cycles with the sequence-guard fix in place — no data loss,
no reverted shapes.

**Files:** `src/App.jsx`, `package.json`, `README.md`.

---

## 2026-09-06 — Seat map polish: room texture, oval/banquet tables, grid-snap, PNG export

**Feature:** Four self-contained additions to the seat map, chosen because
they're all additive and don't change any existing behavior (unlike admin
pan/zoom or smart alignment guides, deliberately deferred — see the GitHub
issue filed alongside this).

- **Room background** — a soft radial gradient plus a faint dot grid instead
  of a flat fill, so the canvas reads as a floor rather than a blank canvas.
- **Oval and banquet table shapes** — alongside round/rect, for a head table
  or a long banquet-style table. Refactored the table-shape math (hit-testing,
  seat layout, drawing, badge placement) behind one `tableDims()` function
  first, so adding two more shapes was a small diff instead of four separate
  near-duplicate branches.
- **Grid-snap** — dragging a table, shape, or wall endpoint now snaps to a
  50-unit grid — the same spacing as the new background dots, so the grid
  visibly explains the snapping rather than it feeling arbitrary.
- **PNG export** — a "Download floor plan" button in the admin Seating tab
  renders the current floor plan (tables with capacity/occupancy, all
  landmarks, a title) to a downloadable PNG for handing to a venue or
  caterer. Extracted the shared drawing code into one `drawFloorPlan()`
  function used by both the live canvas and the export, so the two can't
  visually drift apart from each other over time.

**Deploy note:** while verifying this, found that production's
`seating_tables`/`seat_assignments` tables (created by an earlier deploy,
before per-seat assignment and now `size2` existed) are missing the
`seat_index` and `size2` columns added since — and already have a small
amount of real usage (1 table, 2 assignments), not just empty scaffolding.
`schema.sql`'s `CREATE TABLE IF NOT EXISTS` won't retrofit those columns onto
an existing table, so the two `ALTER TABLE ... ADD COLUMN` statements now
documented as comments in `schema.sql` need to run by hand once before the
next `db:migrate:remote`, rather than assuming the file is fully idempotent
against production's current state.

**Verified:** Local smoke test — created oval/banquet tables via the admin
API with valid geometry. Playwright (local-only): room texture and both new
shapes render correctly with capacity-appropriate seat layouts, dragging a
table snaps its position to exact grid multiples (confirmed via the API
response, not just visually), and the PNG export downloads a correctly
labeled, occupancy-annotated floor plan.

**Files:** `schema.sql`, `functions/_lib/db.js`, `functions/api/admin.js`, `src/App.jsx`.

---

## 2026-09-06 — Add floor plan landmarks (bar, doors, walls) to the seat map

**Feature:** The Seating tab now has a shape palette (+ Circle, + Square,
+ Triangle, + Wall/barrier) for placing non-seating landmarks on the floor
plan — a bar, DJ booth, entrance, dance floor, a wall segment — each with a
free-text label. These are a separate `floor_objects` table from
`seating_tables`, since they carry no capacity or guest assignment, just a
shape, position, and label. Walls/barriers are lines with two independently
draggable endpoints (drag either end to stretch or angle it; drag the middle
to move the whole segment) rather than a single draggable point, since a
wall's whole point is often *not* being axis-aligned.

**Guest-visible:** These landmarks now render on the guest's "Find My Seat"
map too, alongside their highlighted seat — "near the bar, away from the
door" is exactly the kind of context a static seat number can't give. Since
they carry no guest data, the `/api/seating` endpoint returns all of them
regardless of who's asking, unlike tables which stay scoped to the
requesting household.

**Verified:** Local smoke test — created one of each shape via the admin API,
confirmed the guest endpoint returns them alongside only the household's own
table. Playwright (local-only) confirmed the palette buttons render, dragging
a wall's endpoint reshapes it and persists the new coordinates to D1, and the
guest view renders all four landmark shapes correctly at their positions.

**Files:** `schema.sql`, `functions/_lib/db.js`, `functions/api/admin.js`,
`functions/api/seating.js`, `src/App.jsx`.

---

## 2026-09-06 — Upgrade seat map to per-seat assignment

**Feature:** The seat map from the previous entry assigned guests to a whole
table; this upgrades it to a specific chair. `seat_assignments` gains a
`seat_index` column (0-based, using the same layout formula the canvas draws
seats with — `getSeatPositions()` in `src/App.jsx` — so "seat 3" means the
same physical chair everywhere it's referenced). The admin table panel now
lists every seat individually ("Seat 1: empty", "Seat 2: Jane Smith · Unseat")
instead of one flat "seated here" list, and dragging/tapping a guest targets a
specific seat row rather than the table as a whole — deliberately kept off the
canvas itself, since tapping a 4px dot on a phone screen is a bad time; the
canvas now only handles table selection and dragging. The guest's own seat map
highlights the exact chair (enlarged, colored dot) rather than just ringing
the whole table.

**Real-time:** Both the admin Seating tab (every 5s) and the guest seat page
(every 20s) now poll in the background rather than only fetching once on
load — enough for a second admin editing from another device, or a
last-minute reassignment on the wedding day, to show up without a manual
refresh. Went with polling over a Durable Object + WebSocket push since
simultaneous multi-admin editing is rare at wedding scale and polling adds no
new infrastructure.

**Race safety:** `assign-seat` now checks for a same-table/same-seat clash
before writing and returns `409` if one exists, since two admins polling on a
5s cadence could otherwise both target an empty seat inside the same window.

**Verified:** Local smoke test confirmed the 409 on a deliberate seat clash,
and a real Chromium browser (Playwright, local-only) confirmed the tap-guest→
tap-seat flow assigns correctly, the admin per-seat list renders and updates
live, and the guest view highlights the exact assigned seat(s) with a
per-person "Table X, seat N" legend.

**Files:** `schema.sql`, `functions/_lib/db.js`, `functions/api/admin.js`,
`functions/api/seating.js`, `src/App.jsx`.

---

## 2026-09-05 — Add interactive Canvas seat map

**Feature:** Guests can now find their reception table from their invite link
("Find My Seat" on the guest menu), rendered as a hand-drawn Canvas floor plan
with their table highlighted, a legend, and pinch/wheel-free zoom via +/−
buttons and click-drag panning. The admin dashboard gets a new "Seating" tab:
a drag-and-drop floor-plan builder where tables (round or rectangular, with a
label/size/capacity) can be placed and repositioned by dragging on the canvas,
and unseated guests can be seated either by dragging their chip onto a table
or by tapping a guest then tapping a table (touch-friendly fallback).

**Data model:** Two new D1 tables — `seating_tables` (one row per table: id,
label, shape, x/y, size, capacity) and `seat_assignments` (one row per invited
guest: member_id → table_id). Assignment is table-level, not per-chair.
Deleting a household or a table cascades to remove the relevant assignments.

**Privacy:** The new guest-facing `/api/seating?code=` endpoint returns *only*
the table(s) that invite code's own household members are seated at — never
the full floor plan or other guests' names — since any invite code could
otherwise be used to see the whole room's seating.

**Verified:** Full local smoke test via `wrangler pages dev` — created tables
of both shapes via the admin API, assigned/unassigned/reassigned a guest,
confirmed the guest endpoint only exposes that household's own table(s), and
confirmed cascade deletes on both household and table removal. Also
click-tested in a real Chromium browser (Playwright, launched locally for this
session only): dragging a table on the admin canvas persists its new position
to D1, the tap-guest-then-tap-table assignment flow updates occupancy badges
live, and the guest seat-map page correctly highlights the assigned table with
a legend below it.

**Files:** `schema.sql`, `functions/_lib/db.js`, `functions/api/admin.js`,
`functions/api/seating.js` (new), `src/App.jsx`.

---

## 2026-08-29 — Fix: admin/guest text fields losing focus while typing

**Issue:** In the admin login screen (and, it turns out, every other text field
in the app — guest RSVP name/email/phone, household editor, admin search,
broadcast subject/message), typing a single character would drop focus out of
the field, requiring a re-click to keep typing.

**Root cause:** All ~20 view components (`AdminLogin`, `GuestFormStep1`,
`HouseholdEditor`, `AdminResponses`, etc.) were defined as `function`s *inside*
`App()`'s body, closing over `state`/`patch`/handlers. Every re-render of `App`
(triggered by `patch()` on each keystroke) redefined these functions, giving
React a brand-new component reference each time. React identifies components by
reference, so it tore down and remounted the entire DOM subtree on every
keystroke instead of updating it in place — destroying and recreating the
focused `<input>`.

This predates the backend work; it was already the structure of the original
`RsvpApp.jsx` artifact source, just not noticeable without typing quickly into
a field.

**Fix:** Moved all view components to module scope in `src/App.jsx` (stable
function references across renders), passing `state` and a bundled `actions`
object (all the handler functions from `App`) as props instead of relying on
closures.

**Verified:** `npm run build` compiles clean; confirmed via `grep` that no
component definitions remain nested inside `App()` (only plain event handlers,
which don't have this issue since they're never rendered as `<Component/>`
elements). Not click-tested in a live browser this session (no browser
extension connected) — the fix addresses a deterministic React reconciliation
mechanism, so structural verification is conclusive here.

**Files:** `src/App.jsx`

---

## 2026-08-24 — Add zero-cost backend for RSVP notifications (v3)

**Issue:** The app had no backend of its own — it read/wrote through
`window.storage`, a global only available inside a Claude-hosted artifact
preview. That meant it couldn't be deployed to a real URL, and there was no way
to notify the couple when a guest RSVP'd, auto-confirm to the guest, or let the
couple broadcast an update to guests.

**Fix:** Added a Cloudflare Pages + Pages Functions + D1 backend (zero
recurring cost, no custom domain required), with email sent through a Google
Apps Script Web App relaying via the couple's own Gmail (also zero cost, unlike
domain-gated providers like Resend/SendGrid on their free tiers). Three
endpoints (`/api/invite`, `/api/rsvp`, `/api/admin`) replace `window.storage`;
three notification flows added (guest confirmation, admin "new RSVP" alert,
admin broadcast). Also fixed two latent issues as a side effect: the admin
password moved from the client bundle to a server-side secret, and guests now
only receive their own household's data instead of the full guest list.

**Verified:** Full local smoke test via `wrangler pages dev` — wrong admin
password rejected (401), household create/edit/delete round-tripped correctly
through D1, guest invite lookup scoped to one household, RSVP submission saved
even when the email relay wasn't configured (best-effort, non-blocking), and
broadcast reported accurate sent/failed counts.

**Files:** `src/App.jsx` (formerly `RsvpApp.jsx`), `functions/`, `schema.sql`,
`wrangler.toml`, `apps-script/Code.gs`, `README.md`; `plan.md`/`design.md`
updated with the full v3 write-up.
