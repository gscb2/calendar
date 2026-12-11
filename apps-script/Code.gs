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
 * event as "Added by" or "Edited by". Seeing the calendar needs the same sign-in: the page holds no events, and
 * this script hands a signed-in member the feed link (Script Property FEED_URL) that the page reads them from.
 *
 * It also copies events from the hub account's main calendar onto the hub calendar as soon as they change
 * (see "auto-copy" below and HANDOVER.md).
 *
 * One-time setup (see HANDOVER.md for the full steps):
 *   1. Signed in as the hub account, open script.google.com and create a new project.
 *   2. Paste this file in as Code.gs and save.
 *   3. Project Settings (gear icon) > Script Properties. Add:
 *        GOOGLE_CLIENT_ID = the hub's Google sign-in key (the clientId in the hub feed's updates/config.js)
 *        MEMBERS_SHEET_ID = the ID of the "GSB2 Hub Members" sheet (the long part of its link)
 *        FEED_URL         = the members' subscribe link, https://<site>/feed/<FEED_TOKEN>.ics (the same
 *                           FEED_TOKEN as the website's secret); members only see events once this is set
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
      else if (d.action === 'events') result = events_(me);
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

/**
 * For a signed-in member: the members' feed link. The page reads the events from the file beside it
 * (the same address ending .json instead of .ics) and shows the link under Add To Calendar.
 * FEED_URL is a Script Property: the subscribe link exactly as members use it, .../feed/<FEED_TOKEN>.ics
 */
function events_(me) {
  const feed = String(PropertiesService.getScriptProperties().getProperty('FEED_URL') || '').trim();
  if (!/^https:\/\/[^\s"'<>]+\/feed\/[A-Za-z0-9_-]{16,}\.ics$/.test(feed)) return { ok: false, error: 'not_set_up' };
  return { ok: true, name: me.name, feed: feed };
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

/** Members allowed into the hub's internal portal, from the "GSB2 Hub Members" sheet, keyed by email.
 *  The column is the first header containing "portal" (now "Hub internal portal", Yes/No), else one called "Status".
 *  Yes or Y lets someone in (Active still does, from the old Status column); anything else, blank included, doesn't.
 *  The "Hub Status" column is not used. The hub updates script uses the same rule. */
function members_(fresh) {
  const cache = CacheService.getScriptCache();
  const hit = !fresh && cache.get('portal_members');
  if (hit) return JSON.parse(hit);
  const id = PropertiesService.getScriptProperties().getProperty('MEMBERS_SHEET_ID');
  const out = {};
  if (id) {
    const book = SpreadsheetApp.openById(id);
    const data = (book.getSheetByName('Members') || book.getSheets()[0]).getDataRange().getValues();
    const head = (data[0] || []).map(c => String(c).trim().toLowerCase());
    const ce = head.indexOf('email'), cn = head.indexOf('name');
    let cs = head.findIndex(h => h.includes('portal'));
    if (cs < 0) cs = head.indexOf('status');
    data.slice(1).forEach(r => {
      const email = normEmail_(r[ce]);
      const status = cs >= 0 ? String(r[cs] || '').trim() : '';
      if (!email.includes('@') || !/^(yes|y|active)$/i.test(status)) return; // only Yes gets in; blank counts as No
      out[email] = { name: cn >= 0 ? String(r[cn] || '').trim() : '' };
    });
  }
  cache.put('portal_members', JSON.stringify(out), 600);   // a new member gets in at once; a removed one within 10 minutes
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

// ---------------------------------------------------------------- rebuild the website when the hub calendar changes
/*
 * GitHub's 5-minute schedule often runs late, so the script starts the website's rebuild itself
 * whenever anything on GSB2 Hub Calendar changes (a member's add or edit, an auto-copy, or a lead
 * editing in Google Calendar), and once more a few minutes later. The 5-minute schedule stays as a backup.
 *
 * Needs a GitHub key saved in Project Settings > Script Properties as GITHUB_TOKEN: a fine-grained
 * token from the hub GitHub account, for the gscb2/calendar repository only, with Actions set to
 * "Read and write". Without it nothing breaks; the site just waits for GitHub's own schedule.
 * Turn on: choose setupRebuild and press Run (it also starts one rebuild as a test).
 * When the key expires, make a new one and replace the value; nothing else changes.
 */
const GITHUB_REPO = 'gscb2/calendar';
const GITHUB_WORKFLOW = 'deploy.yml';

function setupRebuild() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'hubCalendarChanged')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('hubCalendarChanged').forUserCalendar(CALENDAR_ID).onEventUpdated().create();
  const r = requestRebuild_();
  Logger.log(r === 'started'
    ? 'Done. The website now rebuilds whenever the hub calendar changes. A test rebuild has started.'
    : 'The trigger is on, but the test rebuild did not start: ' + r);
}

function stopRebuild() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'hubCalendarChanged')
    .forEach(t => ScriptApp.deleteTrigger(t));
  clearFollowUp_();
  Logger.log('The script no longer starts rebuilds; GitHub\'s own schedule still runs.');
}

/**
 * Runs when anything on GSB2 Hub Calendar is added, changed or removed. Rebuilds now, and once
 * more a few minutes later: Google's private calendar address can lag a minute or two behind, and
 * GitHub sometimes skips publishing a build that lands right after another, so a quick change
 * (an add then a delete) could otherwise stay wrong until the next scheduled run.
 */
function hubCalendarChanged() {
  const r = requestRebuild_();
  if (r !== 'started' && r !== 'no key') console.warn('Rebuild not started: ' + r);
  if (r === 'no key') return;
  // One change can fire this several times at once; the lock keeps it to a single follow-up.
  const lock = LockService.getUserLock();
  if (!lock.tryLock(20000)) return;
  try {
    clearFollowUp_();
    ScriptApp.newTrigger('followUpRebuild').timeBased().after(FOLLOW_UP_MINUTES * 60 * 1000).create();
  } finally {
    lock.releaseLock();
  }
}

const FOLLOW_UP_MINUTES = 4;

/** The second rebuild after a change (see hubCalendarChanged). A later change replaces it. */
function followUpRebuild() {
  clearFollowUp_();
  const r = requestRebuild_();
  if (r !== 'started' && r !== 'no key') console.warn('Follow-up rebuild not started: ' + r);
}

function clearFollowUp_() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'followUpRebuild')
    .forEach(t => ScriptApp.deleteTrigger(t));
}

/** Asks GitHub to run the website's build now. GitHub drops an older run still in progress. */
function requestRebuild_() {
  const key = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!key) return 'no key';
  const res = UrlFetchApp.fetch(
    'https://api.github.com/repos/' + GITHUB_REPO + '/actions/workflows/' + GITHUB_WORKFLOW + '/dispatches', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ ref: 'main' }),
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      muteHttpExceptions: true,
    });
  const code = res.getResponseCode();
  if (code === 204) return 'started';
  if (code === 401) return 'GitHub did not accept the key (expired or mistyped?)';
  if (code === 403 || code === 404) return 'the key cannot run this repository\'s workflow (check it covers gscb2/calendar with Actions: Read and write)';
  return 'GitHub answered ' + code;
}

// ---------------------------------------------------------------- auto-copy from the hub's main calendar
/*
 * Whenever the main calendar changes (and every 15 minutes as a backup), its events are copied onto GSB2 Hub Calendar,
 * without guests, so members see them on the website and in their subscription.
 *
 * What copies: events the hub account creates, and (if COPY_ACCEPTED_INVITES is true) invites it
 * has said Yes to. Private events, declined or unanswered invites, and Google's automatic events
 * (out of office, focus time, birthdays, events from Gmail) never copy.
 *
 * How changes follow: when an event changes on the main calendar, the parts that changed there
 * (title, time, place, meeting link, notes) are written onto its copy; everything else on the copy
 * stays as it is, so the "Type:" line and any wording the team added survive. A cancelled or
 * declined event's copy is removed. Copies are marked privately (extended properties), so only
 * copies are ever changed or removed; events added by members or by hand are never touched.
 *
 * Events copied by hand before this was switched on are adopted, not duplicated: the first time,
 * an event on GSB2 Hub Calendar at exactly the same time (and repeating if the original repeats)
 * is taken to be its copy, even if the title differs.
 *
 * Needs the Google Calendar API service: Services (+) > Google Calendar API > Add.
 * Turn on: choose setupAutoCopy and press Run. Turn off: choose stopAutoCopy and press Run.
 */
const COPY_ACCEPTED_INVITES = true;
const SOURCE_CALENDAR = 'primary';
const COPY_TYPE = 'Hub meeting';   // the "Type:" line a brand new copy gets
const SYNC_TOKEN_KEY = 'COPY_SYNC_TOKEN';
const SIG_FIELDS = ['title', 'when', 'place', 'link', 'notes'];

/** Checks the Calendar service, copies everything once, then copies changes as they happen (15-minute backup). */
function setupAutoCopy() {
  if (typeof Calendar === 'undefined') {
    throw new Error('Add the Google Calendar API first: Services (+) > Google Calendar API > Add. Then run setupAutoCopy again.');
  }
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'copyFromMainCalendar')
    .forEach(t => ScriptApp.deleteTrigger(t));
  PropertiesService.getScriptProperties().deleteProperty(SYNC_TOKEN_KEY);
  const n = copyFromMainCalendar();
  // Runs the moment an event on the main calendar is added, changed or removed...
  const mainId = Calendar.Calendars.get(SOURCE_CALENDAR).id;
  ScriptApp.newTrigger('copyFromMainCalendar').forUserCalendar(mainId).onEventUpdated().create();
  // ...and every 15 minutes as a backup, in case Google skips a change notice.
  ScriptApp.newTrigger('copyFromMainCalendar').timeBased().everyMinutes(15).create();
  Logger.log('Auto-copy is on. First pass: ' + JSON.stringify(n) + '. It now runs whenever the main calendar changes, and every 15 minutes as a backup.');
}

/** Stops auto-copy (both the on-change and the 15-minute runs). Copies already made stay on the hub calendar. */
function stopAutoCopy() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'copyFromMainCalendar')
    .forEach(t => ScriptApp.deleteTrigger(t));
  PropertiesService.getScriptProperties().deleteProperty(SYNC_TOKEN_KEY);
  Logger.log('Auto-copy is off. Existing copies were left as they are.');
}

/** One pass: reads what changed on the main calendar since last time and updates the copies. */
function copyFromMainCalendar() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { skipped: 'already running' };
  try {
    const props = PropertiesService.getScriptProperties();
    let token = props.getProperty(SYNC_TOKEN_KEY);
    let items, nextToken;
    try {
      ({ items, nextToken } = listSource_(token));
    } catch (err) {
      if (!token || !/410|sync token|fullSyncRequired/i.test(String(err))) throw err;
      token = null;                                     // Google asked for a fresh start
      ({ items, nextToken } = listSource_(null));
    }
    const full = !token;
    const n = { added: 0, adopted: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0 };
    const seen = {};
    let failed = 0;
    const masters = items.filter(s => !s.recurringEventId);   // whole events first, then one-date changes
    const overrides = items.filter(s => s.recurringEventId);
    masters.concat(overrides).forEach(s => {
      if (!s.recurringEventId && wanted_(s)) seen[s.id] = true;   // keeps its copy even if this pass trips on it
      try {
        const r = s.recurringEventId ? copyOverride_(s) : copyOne_(s);
        n[r] = (n[r] || 0) + 1;
      } catch (err) {
        failed++;
        Logger.log('Could not copy one event (' + (s.summary || s.id) + '): ' + err);
      }
    });
    if (full) n.removed += pruneCopies_(seen);
    // Keep the old bookmark if anything failed, so the next run tries those events again instead of skipping them.
    if (nextToken && !failed) props.setProperty(SYNC_TOKEN_KEY, nextToken);
    if (failed) n.failed = failed;
    return n;
  } finally {
    lock.releaseLock();
  }
}

/** Main-calendar events: everything since the last pass, or (first time) everything not yet over. */
function listSource_(token) {
  const items = [];
  let pageToken, nextToken;
  do {
    const q = { maxResults: 250, showDeleted: true, singleEvents: false, pageToken: pageToken };
    if (token) q.syncToken = token;
    else q.timeMin = new Date(Date.now() - 864e5).toISOString();
    const res = Calendar.Events.list(SOURCE_CALENDAR, q);
    (res.items || []).forEach(i => items.push(i));
    pageToken = res.nextPageToken;
    nextToken = res.nextSyncToken || nextToken;
  } while (pageToken);
  return { items: items, nextToken: nextToken };
}

/** Should this main-calendar event be on the hub calendar? */
function wanted_(s) {
  if (!s || s.status === 'cancelled') return false;
  if (s.eventType && s.eventType !== 'default') return false;          // out of office, focus time, birthdays, from Gmail
  if (s.visibility === 'private' || s.visibility === 'confidential') return false;
  if (!s.summary || !String(s.summary).trim()) return false;
  const me = (s.attendees || []).filter(a => a.self)[0];
  const mine = (s.organizer && s.organizer.self) || (s.creator && s.creator.self && !me);
  if (mine) return !(me && me.responseStatus === 'declined');
  return COPY_ACCEPTED_INVITES && !!me && me.responseStatus === 'accepted';
}

/** A finished event is left alone (no new copies of the past): a one-off that has ended, or a series whose last date has passed. */
function over_(s) {
  if (s.recurrence) {
    const u = s.recurrence.join('\n').match(/UNTIL=(\d{4})(\d{2})(\d{2})/);
    return !!u && new Date(u[1] + '-' + u[2] + '-' + u[3] + 'T23:59:59Z').getTime() < Date.now() - 864e5;
  }
  const end = s.end && (s.end.dateTime || s.end.date);
  return !!end && new Date(end).getTime() < Date.now() - 864e5;
}

/** Repeating copies always repeat like the original, even where the rest of the copy keeps its own wording. */
// Google may store the same rule with its parts in another order, or an end date (UNTIL) as a date on one
// event and a date-and-time on another, so compare the parts and only the day of UNTIL.
const ruleKey_ = (e) => (e.recurrence || []).map(r => {
  const i = r.indexOf(':');
  return r.slice(0, i + 1) + r.slice(i + 1).split(';').map(p => /^UNTIL=/.test(p) ? p.slice(0, 14) : p).sort().join(';');
}).sort().join('|');
const sameRule_ = (c, s) => ruleKey_(c) === ruleKey_(s);

/** The meeting link on a main-calendar event: Google Meet or any other video link. */
function linkOf_(s) {
  const v = s.conferenceData && (s.conferenceData.entryPoints || []).filter(p => p.entryPointType === 'video')[0];
  const link = (v && v.uri) || s.hangoutLink || '';
  return /^https:\/\/[^\s<>"]+$/i.test(link) ? link : '';
}

/** Notes without Google's automatic "Join with Google Meet" block. */
function notesOf_(s) {
  return String(s.description || '')
    .replace(/-::~:~::~[\s\S]*?::~:~::-/g, '')
    .replace(/^\s+|\s+$/g, '');
}

/** The parts of a main-calendar event that are copied, each as a short fingerprint. */
function sigOf_(s) {
  const h = v => Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(v))).slice(0, 10);
  return {
    title: h(s.summary || ''),
    // Google returns the time fields in no fixed order, so take them out one by one rather than hashing the raw object.
    when: h([[s.start, s.end].map(t => t ? [t.dateTime || '', t.date || '', t.timeZone || ''] : null), ruleKey_(s)]),
    place: h(s.location || ''),
    link: h(linkOf_(s)),
    notes: h(notesOf_(s)),
  };
}

/** Puts the meeting link and notes into a copy's description, keeping its own header lines. */
function describe_(old, link, notes, setLink, setNotes) {
  const lines = String(old || '').split('\n');
  let i = 0;
  while (i < lines.length && META_LINE.test(lines[i])) i++;
  let header = lines.slice(0, i), body = lines.slice(i);
  if (body.length && !body[0].trim()) body = body.slice(1);
  if (!header.some(l => /^\s*type\s*:/i.test(l)) && !old) header.unshift('Type: ' + COPY_TYPE);
  if (setLink) {
    header = header.filter(l => !/^\s*meeting link\s*:/i.test(l));
    if (link) header.push('Meeting link: ' + link);
  }
  if (setNotes) body = notes ? notes.split('\n') : (old ? body : []);
  return header.concat(body.length ? [''].concat(body) : []).join('\n').trim();
}

/** Finds the copy of a main-calendar event: one already marked, or a hand copy at exactly the same time. */
function findCopy_(s) {
  const marked = Calendar.Events.list(CALENDAR_ID, { privateExtendedProperty: 'gsb2SrcId=' + s.id, showDeleted: false, maxResults: 5 }).items || [];
  const live = marked.filter(c => c.status !== 'cancelled');
  if (live.length) return { copy: live[0], adopted: false };
  if (!wanted_(s)) return { copy: null };

  // Hand copy: the next date of the original, at the same start and end on the hub calendar.
  let first = s;
  if (s.recurrence) {
    first = (Calendar.Events.instances(SOURCE_CALENDAR, s.id, { timeMin: new Date().toISOString(), maxResults: 1 }).items || [])[0];
    if (!first) return { copy: null, ended: true };
  }
  const at = first.start.dateTime || first.start.date, to = first.end.dateTime || first.end.date;
  const t0 = new Date(at).getTime();
  const same = (a, b) => !!a && !!b && new Date(a.dateTime || a.date).getTime() === new Date(b.dateTime || b.date).getTime() && !!a.date === !!b.date;
  const cands = (Calendar.Events.list(CALENDAR_ID, {
    singleEvents: true, showDeleted: false, maxResults: 50,
    timeMin: new Date(t0 - 60e3).toISOString(), timeMax: new Date(t0 + 60e3).toISOString(),
  }).items || []).filter(c => c.status !== 'cancelled' && same(c.start, first.start) && same(c.end, first.end) &&
    !!c.recurringEventId === !!s.recurrence &&
    !(c.extendedProperties && c.extendedProperties.private && c.extendedProperties.private.gsb2SrcId));
  if (!cands.length) return { copy: null };
  const words = t => String(t || '').toLowerCase().match(/[a-z0-9]+/g) || [];
  const sw = words(s.summary);
  const score = c => words(c.summary).filter(w => sw.indexOf(w) >= 0).length;
  cands.sort((a, b) => score(b) - score(a));
  if (cands.length > 1 && score(cands[0]) === score(cands[1])) return { copy: null, unclear: true };
  const pick = cands[0];
  return { copy: pick.recurringEventId ? Calendar.Events.get(CALENDAR_ID, pick.recurringEventId) : pick, adopted: true };
}

/** Adds, updates or removes the copy of one main-calendar event. Returns what it did. */
function copyOne_(s) {
  const found = findCopy_(s);
  const copy = found.copy;
  if (!wanted_(s) || over_(s) || found.ended) {
    if (copy && !found.adopted && wanted_(s) === false && !over_(s)) { Calendar.Events.remove(CALENDAR_ID, copy.id); return 'removed'; }
    return 'skipped';
  }
  if (found.unclear) Logger.log('Two hub events share the time of "' + s.summary + '"; adding a fresh copy instead of guessing.');
  const sig = sigOf_(s);
  const mark = { gsb2Copy: '1', gsb2SrcId: s.id, gsb2Sig: JSON.stringify(sig) };

  if (!copy) {
    const body = {
      summary: s.summary,
      start: s.start, end: s.end,
      location: s.location || (linkOf_(s) ? 'Online' : ''),
      description: describe_('', linkOf_(s), notesOf_(s), true, true),
      reminders: { useDefault: true },
      extendedProperties: { private: mark },
    };
    // Google rejects the whole event if a field is sent empty, so only send these when the original has them.
    if (s.recurrence) body.recurrence = s.recurrence;
    if (s.transparency) body.transparency = s.transparency;
    Calendar.Events.insert(body, CALENDAR_ID);
    return 'added';
  }

  // Adopted hand copy: keep its title, place and notes as the team wrote them; changes from now on follow.
  if (found.adopted) {
    const patch = { extendedProperties: { private: mark } };
    if (s.recurrence && !sameRule_(copy, s)) { patch.start = s.start; patch.end = s.end; patch.recurrence = s.recurrence; }
    Calendar.Events.patch(patch, CALENDAR_ID, copy.id);
    return 'adopted';
  }

  let old = {};
  try { old = JSON.parse((copy.extendedProperties.private || {}).gsb2Sig || '{}'); } catch (e) { old = {}; }
  const changed = SIG_FIELDS.filter(f => old[f] !== sig[f] || (f === 'when' && s.recurrence && !sameRule_(copy, s)));
  if (!changed.length) return 'unchanged';
  Logger.log('Updated the copy of "' + s.summary + '": ' + changed.join(', '));
  const has = f => changed.indexOf(f) >= 0;
  const patch = { extendedProperties: { private: mark } };
  if (has('title')) patch.summary = s.summary;
  if (has('when')) { patch.start = s.start; patch.end = s.end; patch.recurrence = s.recurrence || []; }
  if (has('place')) patch.location = s.location || (linkOf_(s) ? 'Online' : '');
  if (has('link') || has('notes')) patch.description = describe_(copy.description, linkOf_(s), notesOf_(s), has('link'), has('notes'));
  Calendar.Events.patch(patch, CALENDAR_ID, copy.id);
  return 'updated';
}

/** One date of a repeating main-calendar event was moved, changed, cancelled or declined. */
function copyOverride_(s) {
  const marked = Calendar.Events.list(CALENDAR_ID, { privateExtendedProperty: 'gsb2SrcId=' + s.recurringEventId, showDeleted: false, maxResults: 5 }).items || [];
  const copy = marked.filter(c => c.status !== 'cancelled')[0];
  if (!copy || !s.originalStartTime) return 'skipped';
  const o = s.originalStartTime;
  const suffix = o.dateTime ? Utilities.formatDate(new Date(o.dateTime), 'UTC', "yyyyMMdd'T'HHmmss'Z'") : o.date.replace(/-/g, '');
  const id = copy.id + '_' + suffix;
  const me = (s.attendees || []).filter(a => a.self)[0];
  if (s.status === 'cancelled' || (me && me.responseStatus === 'declined')) {
    try { Calendar.Events.remove(CALENDAR_ID, id); } catch (err) { if (!/404|410|deleted|Not Found/i.test(String(err))) throw err; }
    return 'removed';
  }
  if (s.end && new Date(s.end.dateTime || s.end.date).getTime() < Date.now() - 864e5) return 'skipped';
  const master = Calendar.Events.get(SOURCE_CALENDAR, s.recurringEventId);
  const inst = Calendar.Events.get(CALENDAR_ID, id);
  // Only what differs from the copy's date as it stands, so a full pass leaves an unchanged date alone.
  const at = t => t ? new Date(t.dateTime || t.date).getTime() + (t.date ? 'd' : 't') : '';
  const patch = {};
  if (at(s.start) !== at(inst.start) || at(s.end) !== at(inst.end)) { patch.start = s.start; patch.end = s.end; }
  if ((s.summary || '') !== (master.summary || '') && (inst.summary || '') !== (s.summary || '')) patch.summary = s.summary;
  if ((s.location || '') !== (master.location || '') && (inst.location || '') !== (s.location || '')) patch.location = s.location || '';
  if (notesOf_(s) !== notesOf_(master) || linkOf_(s) !== linkOf_(master)) {
    const d = describe_(inst.description, linkOf_(s), notesOf_(s),
      linkOf_(s) !== linkOf_(master), notesOf_(s) !== notesOf_(master));
    if (d !== (inst.description || '')) patch.description = d;
  }
  if (!Object.keys(patch).length) return 'unchanged';
  Calendar.Events.patch(patch, CALENDAR_ID, id);
  Logger.log('Updated one date of "' + (s.summary || master.summary) + '": ' + Object.keys(patch).join(', '));
  return 'updated';
}

/** After a full pass: removes copies whose original is gone from the main calendar. */
function pruneCopies_(seen) {
  let removed = 0, pageToken;
  do {
    const res = Calendar.Events.list(CALENDAR_ID, {
      privateExtendedProperty: 'gsb2Copy=1', showDeleted: false, singleEvents: false, maxResults: 250,
      timeMin: new Date(Date.now() - 864e5).toISOString(), pageToken: pageToken,
    });
    (res.items || []).forEach(c => {
      const src = c.extendedProperties && c.extendedProperties.private && c.extendedProperties.private.gsb2SrcId;
      if (src && !seen[src] && c.status !== 'cancelled') { Calendar.Events.remove(CALENDAR_ID, c.id); removed++; }
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return removed;
}
