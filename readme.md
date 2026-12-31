# Kalendarz roczny
Kalendarz roczny is a year-at-a-glance calendar with vertical month columns and optional Google Calendar sync. It is written in vanilla JavaScript, with no bundlers or `node_modules`. The interface is in Polish.

## 🔗 Key Features

* **Two layouts**: by day of month (1–31) or aligned by weekday (Mon–Sun).
* **Flexible range**: automatic, 1, 2, 3, 4, 6 or 12 months, or a year view.
* **Events**: click a day or drag across days to add one, drag an event to move it.
* **Multi-day events** shown as vertical bars.
* **Polish public holidays**, weekends, today and the current month highlighted.
* **Search and filters** by title, calendar and all-day or multi-day events.
* **Google Calendar sync**, with an optional read-only mode.
* **Local calendar** stored in the browser, no account needed.
* **Responsive** dark interface with swipe navigation on mobile.

## 🏛️ Project Structure

- `index.html` - markup
- `styles.css` - styles
- `script.js` - application logic
- `README.md` - documentation

## 📄 Usage Instructions

* **Open `index.html`** in your browser. The local calendar works right away.
* **Drag a month header** (or swipe on mobile) to move through months.
* **Keyboard**: `←` / `→` change the period, `Esc` closes dialogs or cancels a selection.

## 📅 Google Calendar Setup

1. Create a project in Google Cloud Console and enable the **Google Calendar API**.
2. Configure the OAuth consent screen. While the app is in testing, add your account as a test user.
3. Create an **OAuth Client ID** of type *Web application*.
4. Add your page's address to **Authorized JavaScript origins**.
5. In the app, open **Opcje → Konfiguracja Google**, paste the Client ID and save.

## 🔒 Data and Privacy

* Local events, settings and the temporary Google access token are kept in `localStorage`.
* Moving an event from Google to the local calendar deletes it from Google. Only the title and dates are kept.

## ⚙️ Technologies

* **HTML5**
* **CSS3**
* **JavaScript (ES2020+)**
* **Google Identity Services** and **Google Calendar API**
* **Google Fonts** (Play)

## ⏱️ Version History

* **`v1.4.0 (2026-12-31)`**
  * Fixed swiping being interrupted by a sync or a running animation.
  * Two-step sync: visible months first, then three years in the background.
  * Storage reduced to `CAL_settings`, `CAL_client` and `CAL_token`. 
  * Refactored `script.js` into regions and sections.
* **`v1.3.0 (2026-12-30)`**
  * Events use their Google Calendar colors, including per-event colors.
  * Sync cache: months fetched in the last 5 minutes are not requested again.
  * Events spanning the edge of the synced range are preserved.
  * Birthdays from the **Ogólne** calendar are hidden.
* **`v1.2.0 (2026-12-30)`**
  * Constant row height when moving between months.
  * Renamed the menu to **Opcje** and aligned it with the calendar.
  * Calendar list expands fully, menu never extends below the calendar.
  * Mobile: swipe up to close the menu, tighter event margins.
* **`v1.1.0 (2026-12-30)`**
  * Split the app into `index.html`, `styles.css` and `script.js`.
  * Added start and end time fields. Editing an event keeps its time.
  * Fixed moving events between calendars, Google sync and daylight saving time handling.
  * Mobile: weekday names in the 1-month view and swiping in the year view.
  * Visual polish: new favicon, wider multi-day bars, better alignment.
* **`v1.0.0 (2026-12-30)`**
  * Initial release: year calendar with a local calendar and Google Calendar sync.

## ✉️ Contact
If you have any questions, suggestions or would like to contribute feel free to contact me: [fikasp@gmail.com](mailto:fikasp@gmail.com).

Thank you for using the application!
