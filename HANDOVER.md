# GSB2 hub calendar: how it works and how to hand it over

One page where Global Shapers Bengaluru II members see every hub event, add their own,
and subscribe so events land in their own calendar app. Layout based on blr.today.
Members sign in with Google to see it, the same sign-in as the hub's home page (gscb2.github.io). The page loads the hub's shared `/updates/guard.js` first (from the gscb2/updates repo): without a live sign-in in that browser tab it sends the visitor to the shared sign-in page, `gscb2.github.io/signin/`, which brings them back to the calendar once they're in. The calendar has no sign-in screen of its own; if its script says the sign-in ran out or the account isn't on the member list, the page calls the guard's `hubSignIn()`, and Sign out calls `hubSignOut()`. If the guard or sign-in page changes, check the calendar still works.

Everything belongs to the hub's own Google account (`globalshapersblr2@gmail.com`) and a
hub-owned GitHub account, not to any one person. Whoever runs the hub next takes over
those two accounts and gets the whole thing.

## The pieces

| Piece | Where it lives | Who owns it |
|---|---|---|
| **GSB2 Hub Calendar**: the one source of truth | Google Calendar | Hub Google account |
| **Auto-copy from the main calendar**: events on the hub account's own calendar are copied onto GSB2 Hub Calendar within a minute or so of any change | The same script (`apps-script/Code.gs`), run by a calendar-change trigger plus a 15-minute backup timer | Hub Google account |
| **Add an event form**: members add events here, on the site itself | The page's own form, which sends entries to a small script (`apps-script/Code.gs`) running as a web app | Hub Google account |
| **The website and the subscribe feed** | GitHub Pages, built by `.github/workflows/deploy.yml` | Hub GitHub account |
| **Members-only viewing**: the page holds no events; after sign-in the script checks the member list and hands back the feed link, and the page reads the events from the file beside the feed | The page (`src/template.html`), the script's `events` action, and `FEED_URL` in its Script Properties | Hub Google account |
| **Instant rebuild**: the script starts the website's build whenever GSB2 Hub Calendar changes | The same script, using a GitHub key saved as `GITHUB_TOKEN` in its Script Properties | Hub Google account (key from the hub GitHub account) |
| **Site icon**: a white calendar page with "GS" on Global Shapers blue, for browser tabs and phone home screens | `public/` (icon PNGs and `manifest.webmanifest`, copied into the site as they are by the build); redraw with `scripts/make-icon.py` | Hub GitHub account |

How an event flows:

1. A lead adds it in Google Calendar (on GSB2 Hub Calendar, or on the hub account's main calendar, from which it is copied within a minute or so), or a member signs in with Google on the site and fills in its Add an event form. The script checks the sign-in against the hub member list and puts the event straight onto the calendar.
2. Within seconds the script asks GitHub to rebuild (and once more about four minutes later, in case Google's calendar address or GitHub's publishing lagged), and GitHub reads the calendar through its **secret iCal address** and rebuilds the page and the members' feed. GitHub's own 5-minute schedule is a backup only: it often runs late or skips.
3. The page shows the event once that rebuild finishes, usually within two or three minutes of the change (Actions > Run workflow rebuilds at once by hand). Subscribed calendars show it when the app next checks: the feed asks for every 15 minutes, which Apple Calendar follows, while Google Calendar checks on its own schedule, often every few hours.

The calendar itself is **private**. The page's source holds no events and no feed link. Members see the events only after signing in with a Google account marked Yes in the "Hub internal portal" column of the "GSB2 Hub Members" sheet; the script checks that on every visit. Once signed in, the sign-in carries across the hub's pages in the same browser tab (they share it), and a new tab usually signs in again by itself.

The one exception is the subscribe feed: calendar apps can't sign in with Google, so the feed (`feed/<FEED_TOKEN>.ics`, and the page's data beside it, `feed/<FEED_TOKEN>.json`) is protected only by being an unguessable address. Anyone who has that link can read the events, including meeting links. The page shows it only to signed-in members. Search engines are told not to list the site.

## Writing events so the page shows them well

Put these lines at the top of an event's description, then a blank line, then any notes:

```
Type: Hub meeting        (or Project, Global Shapers, Member)
Organiser: GSB2 hub
Audience: Leads          (optional, e.g. All members)

Anything else people should know.
```

- **Location:** "Online" marks an event as online. Anything else counts as in person.
- **Meeting links:** a `Meeting link:` line, the event's own Google Meet link, or a Meet, Zoom or Teams link in the place or notes becomes a Join button on the site. Dial-in numbers and passcodes are stripped.
- **Who can add and edit:** only active hub members. The site uses the same Google sign-in as the hub feed (gscb2.github.io). The script checks the sign-in with Google, then looks the email up in the "GSB2 Hub Members" sheet; only rows with Yes in the "Hub internal portal" column get in (No or blank keeps them out; the "Hub Status" column is not used). The script takes the first column whose header contains "portal", else one called "Status", and the hub updates script uses the same rule. Someone added to the sheet can see and add events at once; someone removed or set to Inactive loses access to the page within 10 minutes. A calendar they already subscribed to keeps working until the feed link is changed (see Everyday jobs).
- **Form events:** events from the form get `Type: Member` and `Added by: <name>` automatically, using the member's name from the member sheet.
- **Edits from the site:** each upcoming event has an Edit this event link. A signed-in member can change its title, date, times, place, meeting link or details. Only the fields they change are written, and the event gets an `Edited by: <name>` line (their name from the member sheet). For a repeating event, the form asks whether to change only that date (the default) or all dates. All dates changes the whole series, past and future dates included, and keeps its days. Changing the time of day for all dates needs the Google Calendar API added to the script (Services, +, Google Calendar API, Add); without it the site says that part isn't switched on, and everything else still works. Events that have ended can't be edited from the site.
- **Removing an event:** delete it in Google Calendar, and it disappears at the next refresh. For an event copied from the main calendar, delete or cancel the original there; deleting only the copy lasts until the original next changes.

## Auto-copy from the hub's main calendar

Leads often create hub events on the hub account's main calendar, where invites and RSVPs live. The script copies those onto GSB2 Hub Calendar, without guests, so members see them on the site.

- **What copies:** events the hub account creates, and invites it has said Yes to (set `COPY_ACCEPTED_INVITES` near the top of the auto-copy section to `false` to copy only its own). Private events, declined or unanswered invites, and Google's automatic events (out of office, focus time, birthdays, events from Gmail) never copy.
- **New copies** get `Type: Hub meeting`, the original's place, notes and meeting link. Change the Type line on the copy if it's something else; it stays as you set it.
- **Changes follow:** when something changes on the main calendar (title, time, place, meeting link or notes), that part is written onto the copy. Anything else on the copy, including edits made from the site, stays as it is. A cancelled or declined event's copy is removed, and so is one date of a repeating event.
- **Safe for everything else:** copies carry a hidden marker, and only marked copies are ever changed or removed. Events added on GSB2 Hub Calendar directly or by members are never touched.
- **Events copied by hand earlier** are adopted the first time, not duplicated: an event on GSB2 Hub Calendar at exactly the same time (and repeating if the original repeats) is taken as its copy. Its title, place and notes stay as written; its dates follow the original.
- **Timing:** a change on the main calendar is usually copied within a minute or so (a 15-minute timer catches anything Google's change notice misses), then shows at the site's next rebuild.
- **Turn on:** in the script project, Services (+) > Google Calendar API > Add. Then choose **setupAutoCopy**, press Run, and allow what Google asks. **Turn off:** choose **stopAutoCopy** and press Run; copies already made stay.
- **Check it's running:** the script's Executions page lists a `copyFromMainCalendar` run after each change and every 15 minutes, and Triggers shows three: two "From calendar" (`copyFromMainCalendar`, `hubCalendarChanged`) and one time-based. For a few minutes after a change there is a fourth, a one-off `followUpRebuild`; it removes itself.
- **If an event doesn't copy:** open that run on the Executions page. A "Could not copy one event" line says why. The script tries that event again on every run until it works, so fix the cause (or the event) and it catches up by itself.

## Secrets and settings (GitHub repository > Settings)

| Name | Kind | What it is |
|---|---|---|
| `HUB_ICS_URL` | Secret | The calendar's secret address. In Google Calendar, signed in as the hub account, go to Settings > GSB2 Hub Calendar > Integrate calendar > **Secret address in iCal format**. |
| `FEED_TOKEN` | Secret | Any random string of 16 or more letters and digits. The members' feed is served at `<site>/feed/<FEED_TOKEN>.ics`, and the page's data at `<site>/feed/<FEED_TOKEN>.json`. The build stops if it's missing. |
| `ADD_URL` | Variable | The script's Web app URL (ends in `/exec`), from Deploy > Manage deployments. The site's own form sends events here. |
| `GOOGLE_CLIENT_ID` | Variable | Optional: the hub's Google sign-in key. Leave it unset to use the one built into the workflow, the same key as the hub feed (`updates/config.js`). Set it only if that key changes. |

Never paste the secret address into code, a chat, an email or a document.

The script also keeps one key of its own, in script.google.com > the project > Project Settings > Script Properties:

| Name | What it is |
|---|---|
| `FEED_URL` | The members' subscribe link in full: `https://gscb2.github.io/calendar/feed/<FEED_TOKEN>.ics`, with the same `FEED_TOKEN` as the GitHub secret. The script hands it to signed-in members, and the page loads the events from the same address ending `.json`. Until it's set, signed-in members see "The calendar isn't switched on yet". Paste it straight into the property; never into a chat, email or document. |
| `GITHUB_TOKEN` | Lets the script start the website's rebuild. Make it signed in to the hub GitHub account: Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token. Repository access: **Only select repositories** > `gscb2/calendar`. Permissions: **Actions: Read and write** (nothing else). Pick the longest expiry offered. Paste the token straight into the property; never into a chat, email or document. When it expires, make a new one and replace the value. |

## First-time setup (once)

1. **Hub GitHub account:** create a GitHub account with the hub's Gmail address.
2. **Repository:** create a public repository, for example `calendar`, and upload this folder to it. Public is fine because no secrets live in the code. Free GitHub Pages needs a public repository.
3. **Pages:** in the repository, go to Settings > Pages and set Source to **GitHub Actions**.
4. **Secrets and variable:** in the repository, go to Settings > Secrets and variables > Actions. Add `HUB_ICS_URL` and `FEED_TOKEN` as secrets, and `ADD_URL` as a variable once you have it.
5. **Form:** signed in as the hub Google account, open script.google.com and create a new project. Paste `apps-script/Code.gs` in and save. In Project Settings (gear icon) > Script Properties, add `GOOGLE_CLIENT_ID` (the `clientId` in the hub feed's `updates/config.js`), `MEMBERS_SHEET_ID` (the long ID in the "GSB2 Hub Members" sheet's link) and `FEED_URL` (see the table above). Then choose **setup**, press **Run**, and allow what Google asks: managing the hub calendars, reading the member sheet and checking Google sign-ins. Last, choose Deploy > New deployment > Web app, with Execute as **Me** and Who has access **Anyone**, press Deploy, and copy the Web app URL into `ADD_URL`. "Anyone" only lets the site send an add or edit with a member's Google sign-in; it doesn't open the hub account, and anyone not on the member list is turned away.
6. **Instant rebuild:** add `GITHUB_TOKEN` to the script's Script Properties as above, then choose **setupRebuild** and press **Run**. The log says whether its test rebuild started.
7. **First build:** in the repository, open Actions > "Build and publish the hub calendar" > **Run workflow**. The site's address appears on the run page and under Settings > Pages.

## Everyday jobs

- **Refresh right now:** Actions > Run workflow.
- **Site stopped updating on its own:** the `GITHUB_TOKEN` key has probably expired. Make a new one (see Secrets and settings), replace the value, and run **setupRebuild** again.
- **Feed link leaked, or someone left who had it:** change `FEED_TOKEN` in GitHub and `FEED_URL` in the script's Script Properties to match (same new token in both), then run the workflow. The old feed link stops working, and members re-subscribe with the new link from the page's Add To Calendar button.
- **Secret address leaked:** in Google Calendar's Integrate calendar section, use **Reset** next to the secret address. Then update `HUB_ICS_URL`.
- **Let someone see and add events, or stop them:** add, remove or change their row in the "GSB2 Hub Members" sheet (the same list the hub feed uses). There is no passcode to share or change.
- **Changed `Code.gs`:** paste it into the script project and save, then Deploy > Manage deployments > pencil icon > Version: **New version** > Deploy. This keeps the same Web app URL, so `ADD_URL` doesn't change.
- **Unwanted events from a member:** delete them in Google Calendar (the `Added by` line shows who added them), and remove or set that member to Inactive in the member sheet if needed.
- **Build fails:** the Actions log says why in one line, for example when the secret address was reset and `HUB_ICS_URL` is out of date. The log never prints the address itself.

## Handing over

1. Change the hub Google account's password and recovery details to the new team's.
2. Do the same for the hub GitHub account.
3. Remove anyone who has left from the calendar's "Shared with" list, under Calendar settings > Shared with.

Nothing else is tied to a person.

## Running it on your own computer

```
npm ci
npm test          # builds from test/fixture.ics into dist/
```
