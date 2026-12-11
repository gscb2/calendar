// Builds the GSB2 hub calendar site from the hub Google Calendar's secret iCal address.
//
// Inputs (environment):
//   HUB_ICS_URL   the calendar's "Secret address in iCal format" (a secret: never log it)
//   HUB_ICS_FILE  a local .ics file instead of the URL (for testing)
//   FEED_TOKEN    random string; the members' subscribe feed is served at /feed/<FEED_TOKEN>.ics
//   SITE_URL      no longer used: the subscribe link now lives in the hub script (FEED_URL)
//   ADD_URL       the hub script's web app address; the page's own Add an event form posts here (optional)
//   GOOGLE_CLIENT_ID  the hub's Google sign-in key (the same one the hub feed uses); members sign in with it to see, add or edit events
//
// Output: dist/ with index.html, feed/<FEED_TOKEN>.ics, feed/<FEED_TOKEN>.json, robots.txt and the icons from public/.
//
// The page itself holds no events and no feed link: it is only for signed-in hub members. After a member signs in,
// the hub script checks them against the member sheet and hands back the feed link; the page then reads the events
// from feed/<FEED_TOKEN>.json, which sits beside the subscribe feed at the same unguessable address.

import fs from "node:fs";
import path from "node:path";
import ical from "node-ical";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIST = path.join(ROOT, "dist");
const TZ = "Asia/Kolkata";
const CAL_NAME = "GSB2 Hub Calendar";

const env = (k) => (process.env[k] || "").trim();
const fail = (msg) => { console.error("Build failed: " + msg); process.exit(1); };

// 1. Read the calendar ---------------------------------------------------------
async function loadIcs() {
  if (env("HUB_ICS_FILE")) return fs.readFileSync(path.resolve(ROOT, env("HUB_ICS_FILE")), "utf8");
  const url = env("HUB_ICS_URL");
  if (!url) fail("HUB_ICS_URL is not set. Add it as a repository secret (see HANDOVER.md).");
  let res;
  try { res = await fetch(url, { redirect: "follow" }); }
  catch { fail("could not reach the calendar address (network error)."); }
  if (!res.ok) fail(`the calendar address returned HTTP ${res.status}. If it was reset, update the HUB_ICS_URL secret.`);
  const text = await res.text();
  if (!text.includes("BEGIN:VCALENDAR")) fail("the calendar address did not return a calendar.");
  return text;
}

// 2. Helpers -------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, "0");
const partsIn = (date, timeZone) => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, t: `${p.hour}:${p.minute}` };
};
// All-day dates: node-ical gives midnight in the date's own zone, or in the build machine's local zone when the
// date has none (Google's DTSTART;VALUE=DATE), so read those back with local getters.
const dayOf = (date) => (date.tz && date.tz !== "Etc/Unknown")
  ? partsIn(date, date.tz).d
  : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const addDays = (d, n) => { const [y, m, dd] = d.split("-").map(Number); const x = new Date(Date.UTC(y, m - 1, dd + n)); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`; };
const str = (v) => (v == null ? "" : typeof v === "object" ? String(v.val ?? "") : String(v));

// Strip HTML that Google puts in descriptions. Meeting links come out of the notes and are shown as the join link instead.
const MEETING = /(https?:\/\/)?([\w-]+\.)*(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com)\S*/gi;
const plain = (s) => str(s)
  .replace(/<a\s[^>]*href="([^"]+)"[^>]*>[^<]*<\/a>/gi, "$1")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const clean = (s) => plain(s)
  .replace(MEETING, "")
  .replace(/(^|[ \t])(join( here| link| the call)?|meeting link|link)[ \t]*:[ \t]*$/gim, "")
  .replace(/^.*(join with google meet|join zoom meeting|meeting id|passcode|dial-in|learn more about meet).*$/gim, "")
  .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

// The joining link for an event, shown on the page and in the feed (Ritesh, Dec 9: show links to everyone).
// Order: a "Meeting link:" line, the calendar's own Meet link, then the first meeting link in the notes or place.
const SAFE_URL = /^https:\/\/[^\s<>"'`]+$/i;
function joinLink(...sources) {
  for (const s of sources) {
    const v = String(s || "").trim();
    if (!v) continue;
    if (SAFE_URL.test(v) && !/\s/.test(v)) return v.slice(0, 300);
    const m = v.match(/https:\/\/([\w-]+\.)*(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com)[^\s<>"'`)]*/i);
    if (m) return m[0].replace(/[.,;]+$/, "").slice(0, 300);
  }
  return "";
}

// Description convention (see HANDOVER.md): optional "Key: value" lines at the top, then a blank line, then notes.
const KIND = { "hub meeting": "hub", hub: "hub", project: "project", "global shapers": "gsc", gsc: "gsc", member: "member", "added by a member": "member" };
function readMeta(desc) {
  const meta = { k: "", o: "", who: "", by: "", link: "" };
  const lines = desc.split("\n");
  let i = 0;
  for (; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(type|organiser|organizer|audience|added by|edited by|meeting link)\s*:\s*(.*)$/i);
    if (!m) break;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "type") meta.k = KIND[val.toLowerCase()] || "";
    else if (key === "audience") meta.who = val;
    else if (key === "added by") meta.by = val;
    else if (key === "meeting link") meta.link = val;
    else if (key === "edited by") meta.eb = val;
    else meta.o = val;
  }
  meta.n = clean(lines.slice(i).join("\n"));
  return meta;
}

// 3. Turn the calendar into a list of event instances ---------------------------
function toEvents(data) {
  const now = new Date();
  const from = new Date(now.getTime() - 120 * 864e5);   // keep ~4 months of past events
  const to = new Date(now.getTime() + 400 * 864e5);     // and ~13 months ahead
  const out = [];
  for (const item of Object.values(data)) {
    if (!item || item.type !== "VEVENT" || item.recurrenceid) continue; // overrides are applied by expandRecurringEvent
    if (str(item.status).toUpperCase() === "CANCELLED") continue;
    let instances;
    try { instances = ical.expandRecurringEvent(item, { from, to }); }
    catch (e) { console.warn(`Skipped one event that could not be expanded (${e.message}).`); continue; }
    for (const inst of instances) {
      const src = inst.event || item;
      const title = str(inst.summary ?? src.summary).trim();
      if (!title) continue;
      if (str(src.status).toUpperCase() === "CANCELLED") continue;
      const desc = plain(inst.description ?? src.description), loc = plain(inst.location ?? src.location);
      const meta = readMeta(desc.trim());
      const where = clean(loc).replace(/\n/g, ", ").replace(/^[,\s]+|[,\s]+$/g, "");
      const link = joinLink(meta.link, str(src["GOOGLE-CONFERENCE"]), desc, loc);
      const online = !where || /\bonline\b|google meet|zoom|teams/i.test(where);
      let d, d2 = "", s = "", e = "";
      if (inst.isFullDay) {
        d = dayOf(inst.start);
        const last = addDays(dayOf(inst.end || inst.start), -1);
        if (last > d) d2 = last;
      } else {
        const a = partsIn(inst.start, TZ), b = partsIn(inst.end || inst.start, TZ);
        d = a.d; s = a.t; e = b.t;
        if (b.d > a.d) { d2 = b.d; if (e === "00:00") { d2 = ""; e = "23:59"; } }
      }
      out.push({
        id: `${str(src.uid).replace(/[^\w-]/g, "").slice(0, 40)}-${d.replace(/-/g, "")}${s.replace(":", "")}`,
        uid: str(src.uid), start: inst.start, end: inst.end || inst.start, allDay: !!inst.isFullDay,
        u: str(src.uid), r: item.rrule ? 1 : 0, // calendar event id (for the Edit button) and whether it repeats
        t: title, d, d2, s, e,
        k: meta.k || "hub", f: online ? "online" : "inperson",
        w: where || "Online", o: meta.o || (meta.k === "member" ? "" : "GSB2 hub"), who: meta.who, by: meta.by, n: meta.n, L: link,
      });
    }
  }
  out.sort((x, y) => (x.d + (x.s || "")).localeCompare(y.d + (y.s || "")));
  return out;
}

// 4. Members' subscribe feed --------------------------------------------------
const icsEsc = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const fold = (line) => { // RFC 5545: lines over 75 octets are folded
  const bytes = Buffer.from(line, "utf8"); if (bytes.length <= 75) return line;
  const parts = []; let cur = "";
  for (const ch of line) { if (Buffer.byteLength(cur + ch) > (parts.length ? 74 : 75)) { parts.push(cur); cur = ch; } else cur += ch; }
  parts.push(cur); return parts.join("\r\n ");
};
const utc = (x) => `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}${pad(x.getUTCSeconds())}Z`;
function feed(events) {
  const stamp = utc(new Date());
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//GSB2 Hub//Hub Calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${CAL_NAME}`, `X-WR-TIMEZONE:${TZ}`, "X-WR-CALDESC:Events for members of the Global Shapers Bengaluru II hub",
    "REFRESH-INTERVAL;VALUE=DURATION:PT15M", "X-PUBLISHED-TTL:PT15M"];
  for (const ev of events) {
    const notes = [ev.who && `For: ${ev.who}`, ev.o && `Organiser: ${ev.o}`, ev.by && `Added by: ${ev.by}`, ev.n, ev.L && `Join: ${ev.L}`].filter(Boolean).join("\n\n");
    L.push("BEGIN:VEVENT", `UID:${ev.id}@gsb2-hub-calendar`, `DTSTAMP:${stamp}`);
    if (ev.allDay) L.push(`DTSTART;VALUE=DATE:${ev.d.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(ev.d2 || ev.d, 1).replace(/-/g, "")}`);
    else L.push(`DTSTART:${utc(ev.start)}`, `DTEND:${utc(ev.end)}`);
    L.push(`SUMMARY:${icsEsc(ev.t)}`);
    if (ev.w) L.push(`LOCATION:${icsEsc(ev.w)}`);
    if (ev.L) L.push(`URL:${ev.L}`);
    if (notes) L.push(`DESCRIPTION:${icsEsc(notes)}`);
    L.push("TRANSP:" + (ev.allDay ? "TRANSPARENT" : "OPAQUE"), "END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

// 5. Page ----------------------------------------------------------------------
// The page carries only its settings: no events and no feed link, so nothing private is in its source.
const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
function page() {
  const tpl = fs.readFileSync(path.join(ROOT, "src", "template.html"), "utf8");
  const config = { add: env("ADD_URL"), client: env("GOOGLE_CLIENT_ID") };
  const html = tpl.replace("/*__CONFIG__*/{}", json(config));
  if (html.includes("__CONFIG__")) fail("template placeholder was not filled.");
  return html;
}
// What the page shows once a member has signed in.
function pageData(events) {
  const built = partsIn(new Date(), TZ);
  return JSON.stringify({ built: `${built.d} ${built.t}`, events: events.map(({ uid, start, end, allDay, ...rest }) => rest) });
}

// 6. Run -----------------------------------------------------------------------
const text = await loadIcs();
let data;
try { data = ical.sync.parseICS(text); } catch (e) { fail("could not read the calendar: " + e.message); }
const events = toEvents(data);

const token = env("FEED_TOKEN");
if (!token) fail("FEED_TOKEN is not set. Members see events only through it (see HANDOVER.md).");
if (!/^[A-Za-z0-9_-]{16,}$/.test(token)) fail("FEED_TOKEN must be at least 16 letters, digits, - or _.");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, "feed"), { recursive: true });
fs.writeFileSync(path.join(DIST, "index.html"), page());
fs.writeFileSync(path.join(DIST, "feed", `${token}.ics`), feed(events));
fs.writeFileSync(path.join(DIST, "feed", `${token}.json`), pageData(events));
fs.writeFileSync(path.join(DIST, "robots.txt"), "User-agent: *\nDisallow: /\n");
fs.writeFileSync(path.join(DIST, ".nojekyll"), "");
// Icons and the web manifest are plain files in public/; copy them as they are.
for (const f of fs.readdirSync(path.join(ROOT, "public"))) fs.copyFileSync(path.join(ROOT, "public", f), path.join(DIST, f));

const upcoming = events.filter((e) => (e.d2 || e.d) >= partsIn(new Date(), TZ).d).length;
console.log(`Built ${events.length} events (${upcoming} upcoming), the members' feed and the page's data.`);
