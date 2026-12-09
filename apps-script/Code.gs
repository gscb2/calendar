/**
 * GSB2 hub calendar: "Add an event" form for members.
 *
 * Runs inside the hub's own Google account (the account that owns GSB2 Hub Calendar),
 * so it keeps working whoever is on the hub team. Every form answer becomes an event on
 * the hub calendar straight away. The website and the members' subscribe link pick it up
 * at their next refresh (about every 30 minutes).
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
const CONFIRMATION = 'Thanks. If the hub passcode was right, your event will show on the hub calendar page within about 30 minutes.';

/** Creates the form and connects it to the calendar. Safe to run again: it reuses the form it made. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let form;
  const existing = props.getProperty('FORM_ID');
  if (existing) {
    form = FormApp.openById(existing);
  } else {
    form = FormApp.create('GSB2 hub: add an event');
    form.setDescription('Add an event to the Global Shapers Bengaluru II hub calendar. It shows up on the hub calendar page and in members\' subscribed calendars within about 30 minutes. Times are India time. Please leave out meeting links; share those in your own invite.');
    form.setCollectEmail(false);
    form.setLimitOneResponsePerUser(false);
    form.addTextItem().setTitle(Q.title).setHelpText('e.g. Hub social at Cubbon Park').setRequired(true);
    form.addDateItem().setTitle(Q.date).setRequired(true);
    form.addTimeItem().setTitle(Q.start).setRequired(true);
    form.addTimeItem().setTitle(Q.end).setRequired(true);
    form.addMultipleChoiceItem().setTitle(Q.format).setChoiceValues(['In person', 'Online']).setRequired(true);
    form.addTextItem().setTitle(Q.where).setHelpText('Venue, or Online');
    form.addParagraphTextItem().setTitle(Q.details).setHelpText('Who it\'s for, what to bring, how to RSVP');
    form.addTextItem().setTitle(Q.name).setHelpText('So people know who to ask').setRequired(true);
    props.setProperty('FORM_ID', form.getId());
  }
  form.setConfirmationMessage(CONFIRMATION);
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
    else result = addEvent_({
      passcode: d.passcode, title: d.title, date: d.date, start: d.start, end: d.end,
      online: d.format === 'Online', where: d.where, details: d.details, name: d.name,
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

/** Checks the passcode and the fields, then adds the event. Returns { ok } or { ok: false, error }. */
function addEvent_(a) {
  const cache = CacheService.getScriptCache();
  if (cache.get('locked')) return { ok: false, error: 'busy' };
  const expected = PropertiesService.getScriptProperties().getProperty('HUB_PASSCODE');
  if (!expected) return { ok: false, error: 'not_set_up' };
  if (String(a.passcode || '').trim() !== expected.trim()) {
    const fails = Number(cache.get('fails') || 0) + 1;
    cache.put('fails', String(fails), 600);
    if (fails >= 20) cache.put('locked', '1', 600);
    return { ok: false, error: 'passcode' };
  }

  const title = String(a.title || '').trim().slice(0, 120);
  const date = String(a.date || '');      // yyyy-MM-dd
  const start = String(a.start || '');    // HH:mm
  const end = String(a.end || '');
  const online = !!a.online;
  const where = String(a.where || '').trim().slice(0, 200) || (online ? 'Online' : 'To be confirmed');
  const details = stripLinks_(String(a.details || '').trim()).slice(0, 1500);
  const name = String(a.name || '').trim().slice(0, 80) || 'A hub member';
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(start) || !/^\d{1,2}:\d{2}$/.test(end)) {
    return { ok: false, error: 'fields' };
  }

  const startAt = Utilities.parseDate(date + ' ' + start, TIME_ZONE, 'yyyy-MM-dd H:mm');
  let endAt = Utilities.parseDate(date + ' ' + end, TIME_ZONE, 'yyyy-MM-dd H:mm');
  if (endAt <= startAt) endAt = new Date(startAt.getTime() + 60 * 60 * 1000); // end before start: assume one hour

  const description = ['Type: Member', 'Added by: ' + name, '', details].join('\n').trim();
  CalendarApp.getCalendarById(CALENDAR_ID).createEvent(title, startAt, endAt, {
    location: online && !/online/i.test(where) ? 'Online, ' + where : where,
    description: description,
  });
  return { ok: true };
}

// Meeting links stay out of the shared calendar: the page and the feed can be read by anyone with their links.
function stripLinks_(text) {
  return text.replace(/(https?:\/\/)?([\w-]+\.)*(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com)\S*/gi, '').trim();
}
