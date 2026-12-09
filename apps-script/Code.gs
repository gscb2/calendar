/**
 * GSB2 hub calendar: "Add an event" and "Edit this event" for members.
 *
 * Runs inside the hub's own Google account (the account that owns GSB2 Hub Calendar),
 * so it keeps working whoever is on the hub team. Every form answer becomes an event on
 * the hub calendar straight away. The website and the members' subscribe link pick it up
 * at their next refresh (about every 5 minutes; subscribed calendars refresh on their own schedule).
 *
 * One-time setup (see HANDOVER.md for the full steps):
 *   1. Signed in as the hub account, open script.google.com and create a new project.
 *   2. Paste this file in as Code.gs and save.
 *   3. Choose the function "setup" and press Run. Google asks the hub account to allow
 *      the script to manage its forms and calendars; that approval is the hub owner's to give.
 *   4. The log shows the form's link. Put it in the website settings as FORM_URL.
 *   5. Set the hub passcode: Project Settings (gear icon) > Script Properties > Add script property.
 *      Property: HUB_PASSCODE, Value: the passcode you share with members. Change it there any time.
 *      Until it is set, the form adds nothing.
 *
 *   6. Turn on the website's own form: Deploy > New deployment > type "Web app".
 *      Execute as: Me. Who has access: Anyone. Press Deploy and copy the Web app URL.
 *      Put it in the website settings as ADD_URL (a repository variable). After any later change
 *      to this file, use Deploy > Manage deployments > edit > Version: New version, so the
 *      address stays the same.
 *
 * Passcode: both the website's form and the Google Form ask for it, and this script checks it here,
 * inside the hub account. It is never in the website or the public code. Google Form answers are
 * deleted once checked, so the form keeps no copy of the passcode or of failed tries. After 20 wrong
 * passcodes in 10 minutes, the script stops accepting events for 10 minutes.
 */

// The hub calendar. Find it in Google Calendar > Settings > GSB2 Hub Calendar > Integrate calendar > Calendar ID.
const CALENDAR_ID = 'fba5dadb814ffa4b9293fe60ef103969f2ce56f3ad78c27cefd25f372b676294@group.calendar.google.com';
const TIME_ZONE = 'Asia/Kolkata';

const Q = {
  title: 'What is the event?',
  date: 'Date',
  start: 'Start time',
  end: 'End time',
  format: 'Format',
  where: 'Where',
  details: 'Details',
  name: 'Your name',
  passcode: 'Hub passcode',
};
const CONFIRMATION = 'Thanks. If the hub passcode was right, your event will show on the hub calendar page in a few minutes (up to about 10).';

/** Creates the form and connects it to the calendar. Safe to run again: it reuses the form it made. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let form;
  const existing = props.getProperty('FORM_ID');
  if (existing) {
    form = FormApp.openById(existing);
  } else {
    form = FormApp.create('GSB2 hub: add an event');
    form.setDescription('Add an event to the Global Shapers Bengaluru II hub calendar. It shows up on the hub calendar page in a few minutes, and in members\' subscribed calendars when they next refresh. Times are India time.');
    form.setCollectEmail(false);
    form.setLimitOneResponsePerUser(false);
    form.addTextItem().setTitle(Q.title).setHelpText('e.g. Hub social at Cubbon Park').setRequired(true);
    form.addDateItem().setTitle(Q.date).setRequired(true);
    form.addTimeItem().setTitle(Q.start).setRequired(true);
    form.addTimeItem().setTitle(Q.end);
    form.addMultipleChoiceItem().setTitle(Q.format).setChoiceValues(['In person', 'Online']).setRequired(true);
    form.addTextItem().setTitle(Q.where).setHelpText('Venue, or Online');
    form.addParagraphTextItem().setTitle(Q.details).setHelpText('Who it\'s for, what to bring, how to RSVP');
    form.addTextItem().setTitle(Q.name).setHelpText('So people know who to ask').setRequired(true);
    props.setProperty('FORM_ID', form.getId());
  }
  form.setConfirmationMessage(CONFIRMATION);
  form.getItems().filter(i => i.getTitle() === Q.end).forEach(i => i.asTimeItem().setRequired(false)); // end time is optional
  if (!form.getItems().some(i => i.getTitle() === Q.passcode)) {
    const item = form.addTextItem().setTitle(Q.passcode)
      .setHelpText('Ask a hub lead for it. Events without the right passcode are not added.').setRequired(true);
    form.moveItem(item.getIndex(), 0);
  }
  // Exactly one submit trigger.
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'onFormSubmit')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onFormSubmit').forForm(form).onFormSubmit().create();

  // Check the calendar is reachable now rather than on the first submission.
  if (!CalendarApp.getCalendarById(CALENDAR_ID)) {
    throw new Error('This account cannot open the hub calendar. Run setup while signed in as the hub account.');
  }
  Logger.log('Form for members (use this as FORM_URL): ' + form.getPublishedUrl());
  Logger.log('Form editor: ' + form.getEditUrl());
  if (!props.getProperty('HUB_PASSCODE')) Logger.log('HUB_PASSCODE is not set yet, so the form adds nothing until it is. See step 5 at the top.');
}

/** Runs on every Google Form answer. */
function onFormSubmit(e) {
  const answers = {};
  e.response.getItemResponses().forEach(r => { answers[r.getItem().getTitle()] = r.getResponse(); });
  // Don't keep answers (and so the passcode) in the form once they are checked.
  try { e.source.deleteResponse(e.response.getId()); } catch (err) { /* the event is still checked below */ }
  addEvent_({
    passcode: answers[Q.passcode], title: answers[Q.title], date: answers[Q.date], start: answers[Q.start],
    end: answers[Q.end], online: answers[Q.format] === 'Online', where: answers[Q.where],
    details: answers[Q.details], name: answers[Q.name],
  });
}

/** The website's own "Add an event" form posts here (when deployed as a web app). */
function doPost(e) {
  let result;
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.website) result = { ok: true };   // hidden field only bots fill in: pretend it worked
    else if (d.action === 'edit') result = editEvent_(d);
    else result = addEvent_({
      passcode: d.passcode, title: d.title, date: d.date, start: d.start, end: d.end,
      online: d.format === 'Online', where: d.where, link: d.link, details: d.details, name: d.name,
    });
  } catch (err) {
    result = { ok: false, error: 'bad_request' };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'GSB2 hub add-an-event' }))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Returns null if the passcode is right, otherwise the error to send back. */
function checkPasscode_(passcode) {
  const cache = CacheService.getScriptCache();
  if (cache.get('locked')) return { ok: false, error: 'busy' };
  const expected = PropertiesService.getScriptProperties().getProperty('HUB_PASSCODE');
  if (!expected) return { ok: false, error: 'not_set_up' };
  if (String(passcode || '').trim() !== expected.trim()) {
    const fails = Number(cache.get('fails') || 0) + 1;
    cache.put('fails', String(fails), 600);
    if (fails >= 20) cache.put('locked', '1', 600);
    return { ok: false, error: 'passcode' };
  }
  return null;
}

/** Checks the passcode and the fields, then adds the event. Returns { ok } or { ok: false, error }. */
function addEvent_(a) {
  const denied = checkPasscode_(a.passcode);
  if (denied) return denied;

  const title = String(a.title || '').trim().slice(0, 120);
  const date = String(a.date || '');      // yyyy-MM-dd
  const start = String(a.start || '');    // HH:mm
  const end = String(a.end || '');
  const online = !!a.online;
  const where = String(a.where || '').trim().slice(0, 200) || (online ? 'Online' : 'To be confirmed');
  const details = String(a.details || '').trim().slice(0, 1500);
  const link = String(a.link || '').trim();
  if (link && (link.length > 300 || !/^https:\/\/[^\s<>"]+$/i.test(link))) return { ok: false, error: 'link' };
  const name = String(a.name || '').trim().slice(0, 80) || 'A hub member';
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
 * A repeating event is changed for that one date only. Events that have ended can't be edited.
 */
function editEvent_(a) {
  const denied = checkPasscode_(a.passcode);
  if (denied) return denied;
  const uid = String(a.uid || '');
  const on = String(a.on || '');   // the date the website shows the event on, yyyy-MM-dd
  const c = (a.changes && typeof a.changes === 'object') ? a.changes : {};
  const has = k => Object.prototype.hasOwnProperty.call(c, k);
  const name = String(a.name || '').trim().slice(0, 80) || 'A hub member';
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
