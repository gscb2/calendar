/**
 * GSB2 hub calendar: "Add an event" and "Edit this event" for members.
 *
 * Runs inside the hub's own Google account (the account that owns GSB2 Hub Calendar),
 * so it keeps working whoever is on the hub team. Every add or edit goes onto the hub calendar
 * straight away. The website and the members' subscribe link pick it up at their next refresh
 * (about every 5 minutes; subscribed calendars refresh on their own schedule).
 *
 * Who can add and edit: hub members only. The website signs them in with Google (the same sign-in
 * as the hub feed), and this script checks that sign-in with Google and then looks the email up in
 * the "GSB2 Hub Members" sheet. Only active members get in; their name in that sheet goes on the
 * event as "Added by" or "Edited by". Viewing the calendar stays open to everyone.
 *
 * One-time setup (see HANDOVER.md for the full steps):
 *   1. Signed in as the hub account, open script.google.com and create a new project.
 *   2. Paste this file in as Code.gs and save.
 *   3. Project Settings (gear icon) > Script Properties. Add:
 *        GOOGLE_CLIENT_ID = the hub's Google sign-in key (the clientId in the hub feed's updates/config.js)
 *        MEMBERS_SHEET_ID = the ID of the "GSB2 Hub Members" sheet (the long part of its link)
 *   4. Choose the function "setup" and press Run. Google asks the hub account to allow the script to
 *      manage its calendars, read the member sheet and check Google sign-ins; that approval is the
 *      hub owner's to give.
 *   5. Deploy > New deployment > type "Web app". Execute as: Me. Who has access: Anyone.
 *      Press Deploy, copy the Web app URL and put it in the website settings as ADD_URL
 *      (a repository variable). After any later change to this file, use Deploy > Manage deployments >
 *      pencil > Version: New version, so the address stays the same.
 */

// The hub calendar. Find it in Google Calendar > Settings > GSB2 Hub Calendar > Integrate calendar > Calendar ID.
const CALENDAR_ID = 'fba5dadb814ffa4b9293fe60ef103969f2ce56f3ad78c27cefd25f372b676294@group.calendar.google.com';
const TIME_ZONE = 'Asia/Kolkata';

/** Checks everything is in place, then retires the old passcode setup. Safe to run again. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!CalendarApp.getCalendarById(CALENDAR_ID)) {
    throw new Error('This account cannot open the hub calendar. Run setup while signed in as the hub account.');
  }
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true });   // asks for the sign-in check permission now
  if (!props.getProperty('GOOGLE_CLIENT_ID')) Logger.log('GOOGLE_CLIENT_ID is not set yet, so nobody can add or edit until it is. See step 3 at the top.');
  if (!props.getProperty('MEMBERS_SHEET_ID')) Logger.log('MEMBERS_SHEET_ID is not set yet, so nobody can add or edit until it is. See step 3 at the top.');
  else Logger.log('Member sheet: ' + Object.keys(members_(true)).length + ' active members can add and edit.');

  // The passcode and the old Google Form are no longer used.
  props.deleteProperty('HUB_PASSCODE');
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'onFormSubmit')
    .forEach(t => ScriptApp.deleteTrigger(t));
  const formId = props.getProperty('FORM_ID');
  if (formId) {
    try { FormApp.openById(formId).setAcceptingResponses(false); Logger.log('The old Google Form is closed.'); }
    catch (err) { Logger.log('Could not close the old Google Form: ' + err); }
  }
  Logger.log('Ready. Members sign in with Google on the calendar page to add and edit events.');
}

/** The old Google Form is retired: any answer that still arrives is discarded. */
function onFormSubmit(e) {
  try { e.source.deleteResponse(e.response.getId()); } catch (err) { /* nothing to keep */ }
}

/** The website's "Add an event" and "Edit this event" forms post here (deployed as a web app). */
function doPost(e) {
  let result;
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.website) result = { ok: true };   // hidden field only bots fill in: pretend it worked
    else {
      const me = auth_(d.token);
      if (!me.ok) result = me;
      else if (d.action === 'edit') result = editEvent_(d, me);
      else result = addEvent_({
        title: d.title, date: d.date, start: d.start, end: d.end,
        online: d.format === 'Online', where: d.where, link: d.link, details: d.details,
      }, me);
    }
  } catch (err) {
    console.error(err && err.stack || err);
    result = { ok: false, error: 'bad_request' };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'GSB2 hub add-an-event' }))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------- sign-in and members
// The same check as the hub feed's script, so one Google sign-in works on both.

const normEmail_ = e => {
  e = String(e || '').trim().toLowerCase();
  const [local, domain] = e.split('@');
  if (domain === 'gmail.com' || domain === 'googlemail.com') return local.split('+')[0].replace(/\./g, '') + '@gmail.com';
  return e;
};

/** Checks the Google sign-in with Google, then the hub member sheet. Returns { ok, email, name } or an error. */
function auth_(token) {
  token = String(token || '');
  if (!token || token.length > 4000) return { ok: false, error: 'signin' };
  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty('GOOGLE_CLIENT_ID');
  if (!clientId || !props.getProperty('MEMBERS_SHEET_ID')) return { ok: false, error: 'not_set_up' };

  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  let who = cache.get(key) && JSON.parse(cache.get(key));
  if (!who) {
    const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return { ok: false, error: 'signin' };
    const t = JSON.parse(res.getContentText());
    const now = Math.floor(Date.now() / 1000);
    if (t.aud !== clientId || String(t.email_verified) !== 'true' || !t.email ||
        !/^(https:\/\/)?accounts\.google\.com$/.test(t.iss) || Number(t.exp) <= now) {
      return { ok: false, error: 'signin' };
    }
    who = { email: String(t.email).toLowerCase(), gname: String(t.name || '') };
    cache.put(key, JSON.stringify(who), Math.max(1, Math.min(600, Number(t.exp) - now)));
  }
  // The member list is cached for 10 minutes; a miss reads the sheet again before turning someone away.
  let m = members_()[normEmail_(who.email)];
  if (!m) m = members_(true)[normEmail_(who.email)];
  if (!m) return { ok: false, error: 'not_member', email: who.email };
  return { ok: true, email: who.email, name: (m.name || who.gname || who.email).slice(0, 80) };
}

/** Active members from the "GSB2 Hub Members" sheet, keyed by email. */
function members_(fresh) {
  const cache = CacheService.getScriptCache();
  const hit = !fresh && cache.get('members');
  if (hit) return JSON.parse(hit);
  const id = PropertiesService.getScriptProperties().getProperty('MEMBERS_SHEET_ID');
  const out = {};
  if (id) {
    const book = SpreadsheetApp.openById(id);
    const data = (book.getSheetByName('Members') || book.getSheets()[0]).getDataRange().getValues();
    const head = (data[0] || []).map(c => String(c).trim().toLowerCase());
    const ce = head.indexOf('email'), cn = head.indexOf('name'), cs = head.indexOf('status');
    data.slice(1).forEach(r => {
      const email = normEmail_(r[ce]);
      const status = cs >= 0 ? String(r[cs] || '').trim() : '';
      if (!email.includes('@') || (status && !/^active$/i.test(status))) return;
      out[email] = { name: cn >= 0 ? String(r[cn] || '').trim() : '' };
    });
  }
  cache.put('members', JSON.stringify(out), 600);   // a new member gets in at once; a removed one within 10 minutes
  return out;
}

/** Checks the fields, then adds the event for the signed-in member. Returns { ok } or { ok: false, error }. */
function addEvent_(a, me) {

  const title = String(a.title || '').trim().slice(0, 120);
  const date = String(a.date || '');      // yyyy-MM-dd
  const start = String(a.start || '');    // HH:mm
  const end = String(a.end || '');
  const online = !!a.online;
  const where = String(a.where || '').trim().slice(0, 200) || (online ? 'Online' : 'To be confirmed');
  const details = String(a.details || '').trim().slice(0, 1500);
  const link = String(a.link || '').trim();
  if (link && (link.length > 300 || !/^https:\/\/[^\s<>"]+$/i.test(link))) return { ok: false, error: 'link' };
  const name = me.name;
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(start) || (end && !/^\d{1,2}:\d{2}$/.test(end))) {
    return { ok: false, error: 'fields' };
  }

  const startAt = Utilities.parseDate(date + ' ' + start, TIME_ZONE, 'yyyy-MM-dd H:mm');
  let endAt = end ? Utilities.parseDate(date + ' ' + end, TIME_ZONE, 'yyyy-MM-dd H:mm') : startAt;
  if (endAt <= startAt) endAt = new Date(startAt.getTime() + 60 * 60 * 1000); // no end, or end before start: one hour

  const description = ['Type: Member', 'Added by: ' + name].concat(link ? ['Meeting link: ' + link] : [], ['', details]).join('\n').trim();
  CalendarApp.getCalendarById(CALENDAR_ID).createEvent(title, startAt, endAt, {
    location: online && !/online/i.test(where) ? 'Online, ' + where : where,
    description: description,
  });
  return { ok: true };
}

const META_LINE = /^\s*(type|organiser|organizer|audience|added by|edited by|meeting link)\s*:/i;

/**
 * The website's "Edit this event" button posts here. Only the fields the member changed are sent,
 * and only those are written; everything else on the event stays as it is.
 * A repeating event changes for that one date, or for all dates when the member picks "All dates".
 * Events that have ended can't be edited.
 */
function editEvent_(a, me) {
  const uid = String(a.uid || '');
  const on = String(a.on || '');   // the date the website shows the event on, yyyy-MM-dd
  const c = (a.changes && typeof a.changes === 'object') ? a.changes : {};
  const has = k => Object.prototype.hasOwnProperty.call(c, k);
  const name = me.name;
  if (!uid || uid.length > 300 || !/^\d{4}-\d{2}-\d{2}$/.test(on)) return { ok: false, error: 'bad_request' };

  // Find this event (this date's occurrence, for a repeating one).
  const cal = CalendarApp.getCalendarById(CALENDAR_ID);
  const dayStart = Utilities.parseDate(on + ' 00:00', TIME_ZONE, 'yyyy-MM-dd H:mm');
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
  const tzOf = e => e.isAllDayEvent() ? Session.getScriptTimeZone() : TIME_ZONE;
  const startDay = e => Utilities.formatDate(e.isAllDayEvent() ? e.getAllDayStartDate() : e.getStartTime(), tzOf(e), 'yyyy-MM-dd');
  const matches = cal.getEvents(dayStart, dayEnd).filter(e => e.getId() === uid);
  const ev = matches.filter(e => startDay(e) === on)[0] || (matches.length === 1 ? matches[0] : null);
  if (!ev) return { ok: false, error: 'gone' };
  if (ev.getEndTime() < new Date()) return { ok: false, error: 'past' };
  const wholeSeries = a.scope === 'all' && ev.isRecurringEvent();

  // Check everything first, so a bad field changes nothing.
  let title = null, times = null, location = null, link = null, details = null;
  if (has('title')) {
    title = String(c.title || '').trim().slice(0, 120);
    if (!title) return { ok: false, error: 'fields' };
  }
  if (has('date') || has('start') || has('end')) {
    const date = String(c.date || ''), start = String(c.start || ''), end = String(c.end || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (start && !/^\d{1,2}:\d{2}$/.test(start)) || (end && !/^\d{1,2}:\d{2}$/.test(end))) {
      return { ok: false, error: 'fields' };
    }
    if (wholeSeries) {
      // The whole series keeps its days; only the time of day can change.
      if (ev.isAllDayEvent() ? !!start : !start) return { ok: false, error: 'fields' };
      if (start) times = { series: true, start: start, end: end };
    } else if (!start) {
      if (!ev.isAllDayEvent()) return { ok: false, error: 'fields' };
      const days = Math.max(1, Math.round((ev.getAllDayEndDate() - ev.getAllDayStartDate()) / 864e5));
      const first = Utilities.parseDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      times = { allDay: true, first: first, days: days };
    } else {
      const startAt = Utilities.parseDate(date + ' ' + start, TIME_ZONE, 'yyyy-MM-dd H:mm');
      let endAt = end ? Utilities.parseDate(date + ' ' + end, TIME_ZONE, 'yyyy-MM-dd H:mm') : startAt;
      const crossedMidnight = !ev.isAllDayEvent() &&
        Utilities.formatDate(ev.getEndTime(), TIME_ZONE, 'yyyy-MM-dd') > Utilities.formatDate(ev.getStartTime(), TIME_ZONE, 'yyyy-MM-dd');
      if (end && endAt <= startAt && crossedMidnight) endAt = new Date(endAt.getTime() + 24 * 3600 * 1000); // runs past midnight
      if (endAt <= startAt) endAt = new Date(startAt.getTime() + 60 * 60 * 1000); // no end, or end before start: one hour
      times = { allDay: false, startAt: startAt, endAt: endAt };
    }
  }
  if (has('where') || has('format')) {
    const online = String(c.format || '') === 'Online';
    const where = String(c.where || '').trim().slice(0, 200) || (online ? 'Online' : 'To be confirmed');
    location = online && !/online/i.test(where) ? 'Online, ' + where : where;
  }
  if (has('link')) {
    link = String(c.link || '').trim();
    if (link && (link.length > 300 || !/^https:\/\/[^\s<>"]+$/i.test(link))) return { ok: false, error: 'link' };
  }
  if (has('details')) details = String(c.details || '').trim().slice(0, 1500);

  const description = rewriteDescription_(ev.getDescription() || '', link, details, name);

  if (wholeSeries) return editSeries_(ev, uid, title, times, location, link, details, name);

  // Now write.
  if (title !== null) ev.setTitle(title);
  if (times) {
    if (times.allDay) {
      if (times.days > 1) ev.setAllDayDates(times.first, new Date(times.first.getTime() + times.days * 864e5));
      else ev.setAllDayDate(times.first);
    } else {
      ev.setTime(times.startAt, times.endAt);
    }
  }
  if (location !== null) ev.setLocation(location);
  ev.setDescription(description);
  return { ok: true };
}

/** Keeps a description's own format (plain text or HTML), updates its header lines, and replaces the body only if details changed. */
function rewriteDescription_(old, link, details, name) {
  const html = /<br\s*\/?>/i.test(old) && !/\n/.test(old);
  const sep = html ? '<br>' : '\n';
  const lines = old ? old.split(html ? /<br\s*\/?>/i : /\n/) : [];
  let i = 0;
  while (i < lines.length && META_LINE.test(html ? lines[i].replace(/<[^>]*>/g, '') : lines[i])) i++;
  let header = lines.slice(0, i), body = lines.slice(i);
  if (body.length && !String(body[0]).replace(/<[^>]*>/g, '').trim()) body = body.slice(1);
  const enc = t => html ? String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : String(t);
  const dropKey = key => { header = header.filter(l => !new RegExp('^\\s*' + key + '\\s*:', 'i').test(html ? l.replace(/<[^>]*>/g, '') : l)); };
  if (link !== null) { dropKey('meeting link'); if (link) header.push(enc('Meeting link: ' + link)); }
  dropKey('edited by');
  header.push(enc('Edited by: ' + name));
  if (details !== null) body = details ? details.split('\n').map(enc) : [];
  return header.concat(body.length ? [''].concat(body) : []).join(sep);
}

/**
 * "All dates" on the website's edit form: changes every date of a repeating event, past and future.
 * The series keeps its days. Title, place, meeting link and details work as is. Changing the time of
 * day for all dates also needs the Google Calendar API added under Services (Services > + >
 * Google Calendar API > Add); until then the site says that part isn't switched on.
 */
function editSeries_(ev, uid, title, times, location, link, details, name) {
  if (typeof Calendar === 'undefined') {
    if (times && times.series) return { ok: false, error: 'series_off' };
    const series = ev.getEventSeries();
    const description = rewriteDescription_(series.getDescription() || '', link, details, name);
    if (title !== null) series.setTitle(title);
    if (location !== null) series.setLocation(location);
    series.setDescription(description);
    return { ok: true };
  }
  const id = uid.replace(/@google\.com$/, '');
  const master = Calendar.Events.get(CALENDAR_ID, id);
  if (!master || !master.recurrence) return { ok: false, error: 'gone' };
  const patch = { description: rewriteDescription_(master.description || '', link, details, name) };
  if (title !== null) patch.summary = title;
  if (location !== null) patch.location = location;
  if (times && times.series) {
    if (!master.start.dateTime) return { ok: false, error: 'fields' };
    const firstDay = Utilities.formatDate(new Date(master.start.dateTime), TIME_ZONE, 'yyyy-MM-dd');
    const startAt = Utilities.parseDate(firstDay + ' ' + times.start, TIME_ZONE, 'yyyy-MM-dd H:mm');
    let endAt = times.end ? Utilities.parseDate(firstDay + ' ' + times.end, TIME_ZONE, 'yyyy-MM-dd H:mm') : startAt;
    if (endAt <= startAt) endAt = new Date(startAt.getTime() + 60 * 60 * 1000);
    const iso = d => Utilities.formatDate(d, TIME_ZONE, "yyyy-MM-dd'T'HH:mm:ss");
    patch.start = { dateTime: iso(startAt), timeZone: TIME_ZONE };
    patch.end = { dateTime: iso(endAt), timeZone: TIME_ZONE };
  }
  Calendar.Events.patch(patch, CALENDAR_ID, id);
  return { ok: true };
}
