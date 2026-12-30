const MONTH_NAMES = [
  'Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec',
  'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'
];
const MONTH_SHORT_NAMES = [
  'Sty', 'Lut', 'Mar', 'Kwi', 'Maj', 'Cze',
  'Lip', 'Sie', 'Wrz', 'Paź', 'Lis', 'Gru'
];
const STORAGE_KEY = 'vertical_cal_state_v4';
const TOKEN_KEY = 'gcal_token_cache_v1';
const MONTHS_KEY = 'vertical_cal_months_v1';
const LAYOUT_KEY = 'vertical_cal_layout_v1';
const DURATION_KEY = 'vertical_cal_duration_v1';
const SYNC_CACHE_TTL_MS = 5 * 60 * 1000;
const HEADER_H = 30;
const LANE_W = 22;
const AXIS_W = 52;
const SPAN_MARGIN_X = 4;
const HEADER_DRAG_THRESHOLD = 6;
const TOUCH_PAN_THRESHOLD = 18;
const BIRTHDAY_TITLE_RE = /(?<!\p{L})(?:urodz\.|ur\.|(?:urodziny|birthday|b-?day)(?!\p{L}))/iu;

const now = new Date();
const savedLayout = localStorage.getItem(LAYOUT_KEY);
const savedDuration = localStorage.getItem(DURATION_KEY);
const savedMonths = localStorage.getItem(MONTHS_KEY);

const state = {
  year: now.getFullYear(),
  startMonth: now.getMonth(),
  yearWindowStartMonth: 0,
  monthsCount: savedMonths || 'auto',
  layout: savedLayout === 'align' ? 'align' : 'calendar',
  durationFilter: savedDuration === 'all-day' ? 'all-day' : 'all',
  search: '',
  clientId: localStorage.getItem('gcal_client_id') || '',
  readonlyScope: localStorage.getItem('gcal_readonly') === '1',
  accessToken: null,
  rowHeight: 26,
  calendars: [
    { id: 'local-main', summary: 'Kalendarz lokalny', backgroundColor: '#52525b', accessRole: 'owner', isLocal: true }
  ],
  colorPalette: { event: {}, calendar: {} },
  hiddenCalendars: new Set(),
  events: [],
  editingEventId: null,
  pendingDeleteEvent: null,
  isSyncing: false,
  syncPending: false,
  syncPendingForce: false,
  syncFailed: false,
  syncRunId: 0,
  syncedMonthRanges: new Map()
};

const monthsCountSelectEl = document.getElementById('monthsCountSelect');
const searchInputEl = document.getElementById('searchInput');
const searchClearBtnEl = document.getElementById('searchClearBtn');
const moreDropdownEl = document.getElementById('moreDropdown');
const gridViewportEl = document.getElementById('gridViewport');
const yearGridEl = document.getElementById('yearGrid');
const rangeLabelTextEl = document.getElementById('rangeLabelText');
const disconnectGoogleBtnEl = document.getElementById('disconnectGoogleBtn');
const authButtons = [document.getElementById('authBtn')];

let renderMetricsCache = null;
let touchCandidate = null;

function resolveCalendarColor(cal) {
  if (cal?.backgroundColor) return cal.backgroundColor;
  if (cal?.colorId && state.colorPalette?.calendar?.[cal.colorId]?.background) {
    return state.colorPalette.calendar[cal.colorId].background;
  }
  return '#52525b';
}

function resolveEventColor(ev, cal) {
  if (ev?.colorId && state.colorPalette?.event?.[ev.colorId]?.background) {
    return state.colorPalette.event[ev.colorId].background;
  }
  return resolveCalendarColor(cal);
}

function getContrastTextColor(hexColor) {
  const hex = String(hexColor || '').trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '#ffffff';
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;

  const toLinear = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance > 0.12 ? '#09090b' : '#ffffff';
}

function formatMonthKey(year, month) {
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

function getSlotMonthKeys(slots) {
  return slots.map(({ year, month }) => formatMonthKey(year, month));
}

function invalidateSyncCache(calId = null) {
  if (!calId) {
    state.syncedMonthRanges.clear();
    return;
  }
  const prefix = `${calId}::`;
  for (const key of state.syncedMonthRanges.keys()) {
    if (key.startsWith(prefix)) state.syncedMonthRanges.delete(key);
  }
}

function parseEventMs(dateStr) {
  if (!dateStr) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  return Date.parse(dateStr);
}

// Google zwraca wszystkie wydarzenia nakładające się na zakres, więc brak
// takiego wydarzenia w odpowiedzi oznacza, że zostało usunięte lub przeniesione.
function overlapsWindow(ev, reqTimeMinMs, reqTimeMaxMs) {
  const startMs = parseEventMs(ev.start);
  if (Number.isNaN(startMs)) return false;
  const endMs = ev.end ? parseEventMs(ev.end) : startMs;
  const effectiveEndMs = Number.isNaN(endMs) ? startMs : endMs;
  return startMs < reqTimeMaxMs && effectiveEndMs > reqTimeMinMs;
}

function syncSearchClearButton() {
  searchClearBtnEl.classList.toggle('search__clear--visible', searchInputEl.value.length > 0);
}

function setGoogleSyncingState(isSyncing) {
  state.isSyncing = isSyncing;
  document.getElementById('syncIndicator').className =
    isSyncing ? 'sync-spinner' : (state.accessToken && !state.syncFailed ? 'btn__dot' : '');
  const connected = Boolean(state.accessToken);
  authButtons.forEach(btn => {
    btn.disabled = isSyncing;
    btn.classList.toggle('btn--syncing', isSyncing);
    btn.setAttribute('aria-busy', isSyncing ? 'true' : 'false');
    btn.innerHTML = '';
    if (isSyncing) {
      btn.textContent = 'Synchronizuję...';
    } else if (connected) {
      btn.textContent = 'Synchronizuj';
    } else {
      btn.textContent = 'Połącz Google';
    }
  });
  disconnectGoogleBtnEl.disabled = isSyncing || !connected;
}

function disconnectGoogle() {
  const tokenToRevoke = state.accessToken;
  state.accessToken = null;
  state.syncFailed = false;
  state.syncPending = false;
  state.syncPendingForce = false;
  state.syncRunId++;
  invalidateSyncCache();
  localStorage.removeItem(TOKEN_KEY);
  if (tokenToRevoke && window.google?.accounts?.oauth2?.revoke) {
    try { google.accounts.oauth2.revoke(tokenToRevoke, () => {}); } catch {}
  }
  state.calendars = state.calendars.filter(c => c.isLocal);
  state.events = state.events.filter(e => e.isLocal);
  state.hiddenCalendars = new Set([...state.hiddenCalendars].filter(id => id.startsWith('local-')));
  saveLocalState();
  setGoogleSyncingState(false);
  renderFilters();
  renderGrid();
  setBanner('Rozłączono konto Google.');
}

moreDropdownEl.addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn || btn.closest('.seg-group') || btn.closest('.dropdown__actions') || btn.id === 'searchClearBtn') return;
  requestAnimationFrame(() => {
    moreDropdownEl.open = false;
  });
});

function syncSegmentedUI() {
  document.querySelectorAll('[data-layout]').forEach(b => b.classList.toggle('seg-group__btn--active', b.dataset.layout === state.layout));
  document.querySelectorAll('[data-duration]').forEach(b => b.classList.toggle('seg-group__btn--active', b.dataset.duration === state.durationFilter));
}

function getEffectiveMonthCount() {
  if (state.monthsCount === 'year' || state.monthsCount === '12') return 12;
  if (state.monthsCount !== 'auto') return Math.max(1, Math.min(12, Number(state.monthsCount) || 12));
  const w = window.innerWidth || 1280;
  if (w < 540) return 1;
  if (w < 820) return 2;
  if (w < 1120) return 3;
  if (w < 1500) return 4;
  if (w < 1950) return 6;
  return 12;
}

function getVisibleMonthSlots() {
  const count = getEffectiveMonthCount();
  const baseMonth = state.monthsCount === 'year' ? state.yearWindowStartMonth : state.startMonth;
  const slots = [];
  for (let i = 0; i < count; i++) {
    const total = state.year * 12 + baseMonth + i;
    slots.push({ year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 });
  }
  return slots;
}

function getSyncWindow(slots) {
  if (!slots.length) {
    return {
      timeMin: new Date(Date.UTC(state.year, 0, 1)).toISOString(),
      timeMax: new Date(Date.UTC(state.year, 11, 31, 23, 59, 59)).toISOString(),
      label: `${state.year}`
    };
  }
  const first = slots[0];
  const last = slots[slots.length - 1];
  const minDate = new Date(Date.UTC(first.year, first.month - 1, 1, 0, 0, 0));
  const maxDate = new Date(Date.UTC(last.year, last.month + 2, 0, 23, 59, 59));
  const label = first.year === last.year ? `${first.year}` : `${first.year}–${last.year}`;
  return { timeMin: minDate.toISOString(), timeMax: maxDate.toISOString(), label };
}

function saveTokenCache(token, expiresInSec) {
  const expiresAt = Date.now() + Math.max(60, (expiresInSec || 3600) - 60) * 1000;
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
}

function loadTokenCache() {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data.token || !data.expiresAt || Date.now() >= data.expiresAt) {
      localStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return data.token;
  } catch {
    return null;
  }
}

function setBanner(msg, isError = false) {
  const bar = document.getElementById('statusBanner');
  document.getElementById('statusText').textContent = msg || 'Gotowe.';
  bar.classList.toggle('statusbar--error', Boolean(isError));
}

function parseLocalDate(str) {
  if (!str) return new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function formatDateInput(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getStartMinutes(ev) {
  if (ev.isAllDay) return -1;
  const d = new Date(ev.start);
  if (Number.isNaN(d.getTime())) return 0;
  return d.getHours() * 60 + d.getMinutes();
}

function formatTimeLabel(ev) {
  if (ev.isAllDay) return '';
  const d = new Date(ev.start);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function compareDayEvents(a, b) {
  const aAllDay = a.isAllDay ? 0 : 1;
  const bAllDay = b.isAllDay ? 0 : 1;
  if (aAllDay !== bAllDay) return aAllDay - bAllDay;
  if (!a.isAllDay && !b.isAllDay) {
    const minDiff = getStartMinutes(a) - getStartMinutes(b);
    if (minDiff !== 0) return minDiff;
  }
  return (a.title || '').localeCompare(b.title || '', 'pl');
}

function seedDemoEvents() {
  const y = state.year;
  state.events = [
    { id: 'demo-1', calendarId: 'local-main', title: 'Spotkanie robocze', start: `${y}-02-10T10:00:00`, end: `${y}-02-10T11:30:00`, isAllDay: false, isLocal: true },
    { id: 'demo-2', calendarId: 'local-main', title: 'Urlop w górach', start: `${y}-05-01`, end: `${y}-05-07`, isAllDay: true, isLocal: true },
    { id: 'demo-3', calendarId: 'local-main', title: 'Konferencja', start: `${y}-09-14T09:00:00`, end: `${y}-09-17T17:00:00`, isAllDay: false, isLocal: true }
  ];
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedDemoEvents();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.events)) {
      state.events = parsed.events
        .filter(Boolean)
        .map(ev => ev.calendarId === 'local-trips' ? { ...ev, calendarId: 'local-main' } : ev);
    }
    if (Array.isArray(parsed.hiddenCalendars)) {
      state.hiddenCalendars = new Set(parsed.hiddenCalendars.filter(id => id !== 'local-trips'));
    }
  } catch {
    seedDemoEvents();
  }
}

function saveLocalState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      events: state.events.filter(e => e.isLocal),
      hiddenCalendars: [...state.hiddenCalendars]
    }));
  } catch {}
}

function getEventDayRange(ev) {
  const startObj = parseLocalDate(ev.start);
  const startDay = new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate());
  let endObj = ev.end ? parseLocalDate(ev.end) : new Date(startObj);
  if (ev.isAllDay && /^\d{4}-\d{2}-\d{2}$/.test(ev.end || '')) {
    endObj = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate() - 1);
  } else if (!ev.isAllDay && endObj > startObj) {
    endObj = new Date(endObj.getTime() - 1);
  }
  const endDay = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate());
  if (endDay < startDay) return { startDay, endDay: startDay, spanDays: 1 };
  return { startDay, endDay, spanDays: Math.round((endDay - startDay) / 86_400_000) + 1 };
}

function getSpanDays(ev) { return getEventDayRange(ev).spanDays; }

function matchesDurationFilter(ev) {
  if (state.durationFilter === 'all') return true;
  if (state.durationFilter === 'all-day') return Boolean(ev.isAllDay) || getSpanDays(ev) >= 2;
  return true;
}

function getEasterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function getPolishHolidays(year) {
  const map = new Map([
    [`${year}-01-01`, 'Nowy Rok'],
    [`${year}-01-06`, 'Święto Trzech Króli'],
    [`${year}-05-01`, 'Święto Pracy'],
    [`${year}-05-03`, 'Święto Konstytucji 3 Maja'],
    [`${year}-08-15`, 'Wniebowzięcie NMP'],
    [`${year}-11-01`, 'Wszystkich Świętych'],
    [`${year}-11-11`, 'Narodowe Święto Niepodległości'],
    [`${year}-12-24`, 'Wigilia Bożego Narodzenia'],
    [`${year}-12-25`, 'Boże Narodzenie (pierwszy dzień)'],
    [`${year}-12-26`, 'Boże Narodzenie (drugi dzień)']
  ]);
  const easter = getEasterSunday(year);
  const addDays = (d, n) => formatDateInput(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  map.set(addDays(easter, 0), 'Wielkanoc (Niedziela Wielkanocna)');
  map.set(addDays(easter, 1), 'Poniedziałek Wielkanocny');
  map.set(addDays(easter, 49), 'Zielone Świątki');
  map.set(addDays(easter, 60), 'Boże Ciało');
  return map;
}

function isCalendarReadonly(calId) {
  const cal = state.calendars.find(c => c.id === calId);
  if (!cal) return false;
  if (state.readonlyScope && !cal.isLocal) return true;
  return cal.accessRole === 'reader' || cal.accessRole === 'freeBusyReader';
}

function isHiddenBirthdayInGeneral(ev) {
  const cal = state.calendars.find(c => c.id === ev.calendarId);
  if (!cal) return false;
  const calName = (cal.summary || '').trim().toLowerCase();
  if (calName !== 'ogólne') return false;
  return ev.eventType === 'birthday' || BIRTHDAY_TITLE_RE.test(ev.title || '');
}

function getFilteredEvents() {
  const q = state.search.trim().toLowerCase();
  return state.events.filter(ev => {
    if (state.hiddenCalendars.has(ev.calendarId)) return false;
    if (isHiddenBirthdayInGeneral(ev)) return false;
    if (!matchesDurationFilter(ev)) return false;
    if (q && !(ev.title || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderFilters() {
  const listEl = document.getElementById('calendarListItems');
  listEl.innerHTML = '';

  state.calendars.forEach(cal => {
    const checked = !state.hiddenCalendars.has(cal.id);
    const label = document.createElement('label');
    label.className = 'cal-chip';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'cal-chip__checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => {
      if (cb.checked) state.hiddenCalendars.delete(cal.id);
      else state.hiddenCalendars.add(cal.id);
      saveLocalState();
      renderFilters();
      renderGrid();
    });
    const dot = document.createElement('span');
    dot.className = 'cal-chip__dot';
    dot.style.background = resolveCalendarColor(cal);
    const roBadge = isCalendarReadonly(cal.id) ? ' (tylko odczyt)' : '';
    label.append(cb, dot, document.createTextNode((cal.summary || cal.id) + roBadge));
    listEl.appendChild(label);
  });

  const remote = state.calendars.filter(c => !c.isLocal);
  const activeRemote = remote.filter(c => !state.hiddenCalendars.has(c.id)).length;
  document.getElementById('calendarSummary').textContent =
    remote.length ? `Kalendarze (${activeRemote}/${remote.length})` : 'Kalendarze';

  const select = document.getElementById('evCalendar');
  const selected = select.value;
  select.innerHTML = '';
  state.calendars.forEach(cal => {
    const opt = document.createElement('option');
    opt.value = cal.id;
    opt.textContent = cal.summary || cal.id;
    select.appendChild(opt);
  });
  if (state.calendars.some(c => c.id === selected)) select.value = selected;
}

function computeDynamicRowHeight(maxRows) {
  const colChrome = HEADER_H + 2;
  const available = Math.max(120, gridViewportEl.clientHeight - 16 - colChrome);
  return available / Math.max(1, maxRows);
}

function getSpanPadY() {
  return window.innerWidth <= 760 ? 2 : 3;
}

function alignSpanLayers(grid) {
  grid.querySelectorAll('.month-col__body').forEach(body => {
    const layer = body.querySelector('.span-layer');
    if (!layer) return;
    const bars = layer.querySelectorAll('.ev-span[data-r-start][data-r-end]');
    if (!bars.length) return;
    const bodyRect = body.getBoundingClientRect();
    const rows = body.children;
    const padY = getSpanPadY();

    bars.forEach(bar => {
      const rStart = Number(bar.dataset.rStart);
      const rEnd = Number(bar.dataset.rEnd);
      const firstRow = rows[rStart];
      const lastRow = rows[rEnd];
      if (!firstRow || !lastRow) return;

      const r1 = firstRow.getBoundingClientRect();
      const r2 = lastRow.getBoundingClientRect();
      const topPx = (r1.top - bodyRect.top) + firstRow.clientTop + padY;
      const borderBottom = parseFloat(getComputedStyle(lastRow).borderBottomWidth) || 0;
      const bottomPx = (r2.bottom - bodyRect.top) - borderBottom - padY;
      bar.style.top = `${topPx}px`;
      bar.style.height = `${Math.max(12, bottomPx - topPx)}px`;
    });
  });
}

function fitMonthHeaders(grid) {
  grid.querySelectorAll('.month-col__header[data-month]').forEach(header => {
    const month = Number(header.dataset.month);
    const year = Number(header.dataset.year);
    const isYearFit = grid.classList.contains('year-grid--fit');
    const fullLabel = isYearFit ? MONTH_NAMES[month] : `${MONTH_NAMES[month]} ${year}`;
    const shortLabel = isYearFit ? MONTH_SHORT_NAMES[month] : `${MONTH_SHORT_NAMES[month]} ${year}`;

    header.textContent = fullLabel;
    if (header.scrollWidth > header.clientWidth + 1) {
      header.textContent = shortLabel;
    }
  });
}

let selectDrag = null;
let monthPanDrag = null;
let panSettle = null;      // kończy trwającą animację przesunięcia
let renderPending = false; // odświeżenie odłożone do końca gestu

function getColWidthPx() {
  const firstCol = yearGridEl.querySelector('.month-col:not(.month-col--peek)');
  return firstCol ? firstCol.getBoundingClientRect().width : 120;
}

function getGapPx(isYearFit) {
  return window.innerWidth <= 760 ? 4 : (isYearFit ? 4 : 5);
}

function beginMonthPan(startX, immediate = false) {
  if (panSettle) panSettle();
  const colWidth = getColWidthPx();
  const isYearFit = getEffectiveMonthCount() === 12;
  const gapPx = getGapPx(isYearFit);
  monthPanDrag = {
    startX,
    colWidth,
    gapPx,
    stepPx: colWidth + gapPx,
    moved: immediate,
    peekSide: null,
    peekCount: 0
  };
  if (immediate) {
    gridViewportEl.classList.add('grid-viewport--panning');
  }
}

function updateMonthPan(clientX) {
  if (!monthPanDrag) return;
  const dx = clientX - monthPanDrag.startX;
  if (!monthPanDrag.moved && Math.abs(dx) >= HEADER_DRAG_THRESHOLD) {
    monthPanDrag.moved = true;
    gridViewportEl.classList.add('grid-viewport--panning');
  }
  if (!monthPanDrag.moved) return;

  const side = dx < 0 ? 'next' : 'prev';
  const neededPeeks = Math.min(12, Math.max(1, Math.ceil(Math.abs(dx) / monthPanDrag.stepPx)));

  if (monthPanDrag.peekSide !== side || monthPanDrag.peekCount !== neededPeeks) {
    monthPanDrag.peekSide = side;
    monthPanDrag.peekCount = neededPeeks;
    syncPeekColumns(side, neededPeeks);
  }

  yearGridEl.style.transform = `translate3d(${dx}px, 0, 0)`;
}

function finishMonthPan(clientX) {
  if (!monthPanDrag) return;
  const drag = monthPanDrag;
  monthPanDrag = null;
  const dx = clientX - drag.startX;
  const minThreshold = Math.max(24, drag.colWidth * 0.22);

  let deltaMonths = 0;
  if (drag.moved && Math.abs(dx) >= minThreshold) {
    const rawCount = Math.round(Math.abs(dx) / drag.stepPx);
    const count = Math.max(1, rawCount);
    deltaMonths = dx < 0 ? count : -count;
  }

  yearGridEl.classList.add('year-grid--animating');
  yearGridEl.style.transform = `translate3d(${deltaMonths ? -deltaMonths * drag.stepPx : 0}px, 0, 0)`;

  let timer = null;
  const settle = () => {
    clearTimeout(timer);
    panSettle = null;
    yearGridEl.classList.remove('year-grid--animating');
    yearGridEl.style.transform = 'translate3d(0, 0, 0)';
    yearGridEl.style.marginLeft = '0px';
    gridViewportEl.classList.remove('grid-viewport--panning');
    clearPeekColumns();
    if (deltaMonths) stepMonths(deltaMonths);
    else if (renderPending) renderGrid();
  };
  panSettle = settle;
  timer = setTimeout(settle, deltaMonths ? 160 : 190);
}

function buildMonthColumn({ year, month, daysInMonth, offset }, maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, holidays, todayStr, isPeek = false, peekSide = '') {
  const isMobile = window.innerWidth <= 760;
  const laneW = isYearFit ? 22 : LANE_W;
  const axisW = isMobile ? (getEffectiveMonthCount() === 1 ? AXIS_W : 28) : (isYearFit ? 30 : AXIS_W);
  const todayDate = parseLocalDate(todayStr);
  const isCurrentMonth = year === todayDate.getFullYear() && month === todayDate.getMonth();

  const col = document.createElement('section');
  col.className = 'month-col';
  if (isCurrentMonth) {
    col.classList.add('month-col--current');
  }
  if (isPeek) {
    col.classList.add('month-col--peek', peekSide === 'prev' ? 'month-col--peek-prev' : 'month-col--peek-next');
  }

  const header = document.createElement('div');
  header.className = 'month-col__header';
  header.dataset.month = String(month);
  header.dataset.year = String(year);
  header.textContent = isYearFit ? MONTH_NAMES[month] : `${MONTH_NAMES[month]} ${year}`;
  header.title = `${MONTH_NAMES[month]} ${year} — przeciągnij, aby przesunąć o miesiące`;
  if (!isPeek) {
    header.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      beginMonthPan(e.clientX, false);
    });
  }
  col.appendChild(header);

  const body = document.createElement('div');
  body.className = 'month-col__body';

  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month, daysInMonth);
  const singleEventsByDay = new Map();
  const spanSegments = [];

  filteredEvents.forEach(ev => {
    const { startDay, endDay, spanDays } = getEventDayRange(ev);
    if (endDay < monthStart || startDay > monthEnd) return;
    const segStart = startDay < monthStart ? monthStart : startDay;
    const segEnd = endDay > monthEnd ? monthEnd : endDay;
    const rStart = offset + segStart.getDate() - 1;
    const rEnd = offset + segEnd.getDate() - 1;

    if (spanDays >= 2) spanSegments.push({ ev, rStart, rEnd, span: rEnd - rStart + 1 });
    else {
      const dKey = segStart.getDate();
      if (!singleEventsByDay.has(dKey)) singleEventsByDay.set(dKey, []);
      singleEventsByDay.get(dKey).push(ev);
    }
  });

  spanSegments.sort((a, b) => a.rStart - b.rStart || b.span - a.span);
  const laneEnds = [];
  spanSegments.forEach(seg => {
    let lane = laneEnds.findIndex(endRow => endRow < seg.rStart);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(seg.rEnd); }
    else laneEnds[lane] = seg.rEnd;
    seg.lane = lane;
  });

  const rowLaneCounts = new Array(maxRows).fill(0);
  spanSegments.forEach(seg => {
    for (let r = seg.rStart; r <= seg.rEnd; r++) {
      rowLaneCounts[r] = Math.max(rowLaneCounts[r], seg.lane + 1);
    }
  });

  for (let r = 0; r < maxRows; r++) {
    const dayNum = r - offset + 1;
    const row = document.createElement('div');
    row.className = 'day-row';
    if (r === maxRows - 1) row.classList.add('day-row--last');

    if (dayNum < 1 || dayNum > daysInMonth) {
      row.classList.add('day-row--empty');
      body.appendChild(row);
      continue;
    }

    if (dayNum === 1) {
      row.classList.add('day-row--first');
      if (offset > 0) row.classList.add('day-row--shifted');
    }

    const dateObj = new Date(year, month, dayNum);
    const dateStr = formatDateInput(dateObj);
    row.dataset.date = dateStr;
    const dow = dateObj.getDay();
    if (dow === 0 || dow === 6) row.classList.add('day-row--weekend');
    const holidayName = holidays.get(dateStr);
    if (holidayName) {
      row.classList.add('day-row--holiday');
      row.title = holidayName;
    }
    if (dateStr === todayStr) row.classList.add('day-row--today');

    const axis = document.createElement('div');
    axis.className = 'day-axis';
    const wd = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb'][dow];
    axis.innerHTML = `<span class="day-axis__num">${dayNum}</span><span class="day-axis__wd">${wd}</span>`;

    const slot = document.createElement('div');
    slot.className = 'day-events';
    const activeLanes = rowLaneCounts[r] || 0;
    if (activeLanes > 0) slot.style.paddingLeft = `${activeLanes * laneW + SPAN_MARGIN_X + 2}px`;

    if (!isPeek) {
      row.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        if (e.target.closest('.ev-pill, .ev-span')) return;
        e.preventDefault();
        selectDrag = { bodyEl: body, startDate: dateStr, endDate: dateStr };
        updateSelectionHighlight();
      });
      row.addEventListener('mouseenter', () => {
        if (!selectDrag || selectDrag.bodyEl !== body) return;
        selectDrag.endDate = dateStr;
        updateSelectionHighlight();
      });

      row.addEventListener('dragover', e => e.preventDefault());
      row.addEventListener('drop', async e => {
        e.preventDefault();
        const evId = e.dataTransfer.getData('text/plain');
        await moveEventToDate(evId, dateStr);
      });
    }

    const dayEvents = [...(singleEventsByDay.get(dayNum) || [])].sort(compareDayEvents);
    dayEvents.forEach(ev => {
      const pill = document.createElement('div');
      const isAllDay = Boolean(ev.isAllDay);
      pill.className = `ev-pill ${isAllDay ? 'ev-pill--all-day' : 'ev-pill--timed'}`;
      const cal = calMap.get(ev.calendarId);
      const bgColor = resolveEventColor(ev, cal);
      const fgColor = getContrastTextColor(bgColor);
      pill.style.background = bgColor;
      pill.style.setProperty('--ev-fg', fgColor);
      const timeLabel = formatTimeLabel(ev);
      const pillText = timeLabel ? `${timeLabel} ${ev.title}` : ev.title;
      const lbl = document.createElement('span');
      lbl.className = 'ev-pill__label';
      lbl.textContent = pillText;
      pill.appendChild(lbl);
      pill.title = timeLabel ? `${timeLabel} ${ev.title} — ${ev.start}` : `${ev.title} — ${ev.start}`;
      if (!isPeek) {
        const ro = isCalendarReadonly(ev.calendarId);
        pill.draggable = !ro;
        pill.addEventListener('dragstart', e => { pill.classList.add('ev-pill--dragging'); e.dataTransfer.setData('text/plain', ev.id); });
        pill.addEventListener('dragend', () => pill.classList.remove('ev-pill--dragging'));
        pill.addEventListener('click', e => { e.stopPropagation(); openEventModal(ev); });
      }
      slot.appendChild(pill);
    });

    row.append(axis, slot);
    body.appendChild(row);
  }

  if (spanSegments.length > 0) {
    const layer = document.createElement('div');
    layer.className = 'span-layer';
    layer.style.left = `${axisW}px`;
    spanSegments.forEach(seg => {
      const bar = document.createElement('div');
      bar.className = 'ev-span';
      bar.dataset.rStart = String(seg.rStart);
      bar.dataset.rEnd = String(seg.rEnd);
      const cal = calMap.get(seg.ev.calendarId);
      const bgColor = resolveEventColor(seg.ev, cal);
      const fgColor = getContrastTextColor(bgColor);
      bar.style.background = bgColor;
      bar.style.setProperty('--ev-fg', fgColor);
      bar.style.top = `${seg.rStart * rowH + spanPadY}px`;
      bar.style.height = `${Math.max(12, seg.span * rowH - spanPadY * 2)}px`;
      bar.style.left = `${seg.lane * laneW + SPAN_MARGIN_X}px`;
      bar.style.width = `${laneW - SPAN_MARGIN_X + 1}px`;
      bar.title = `${seg.ev.title} (${seg.ev.start} → ${seg.ev.end || seg.ev.start})`;

      const lbl = document.createElement('span');
      lbl.className = 'ev-span__label';
      lbl.textContent = seg.ev.title;
      bar.appendChild(lbl);

      if (!isPeek) {
        const ro = isCalendarReadonly(seg.ev.calendarId);
        bar.draggable = !ro;
        bar.addEventListener('dragstart', e => { bar.classList.add('ev-span--dragging'); e.dataTransfer.setData('text/plain', seg.ev.id); });
        bar.addEventListener('dragend', () => bar.classList.remove('ev-span--dragging'));
        bar.addEventListener('click', e => { e.stopPropagation(); openEventModal(seg.ev); });
      }
      layer.appendChild(bar);
    });
    body.appendChild(layer);
  }

  col.appendChild(body);
  return col;
}

function clearPeekColumns() {
  yearGridEl.querySelectorAll('.month-col--peek').forEach(el => el.remove());
  yearGridEl.style.gridAutoFlow = '';
  if (renderMetricsCache) {
    yearGridEl.style.gridTemplateColumns = '';
  }
}

function syncPeekColumns(side, count) {
  if (!renderMetricsCache || !monthPanDrag) return;
  clearPeekColumns();

  const { slots, maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays, todayStr } = renderMetricsCache;
  const colWidthPx = monthPanDrag.colWidth;
  const stepPx = monthPanDrag.stepPx;
  const baseCount = slots.length;
  const colW = `${colWidthPx}px`;

  yearGridEl.style.gridAutoFlow = 'column';

  if (side === 'prev') {
    const ref = slots[0];
    yearGridEl.style.gridTemplateColumns = `repeat(${count}, ${colW}) repeat(${baseCount}, ${colW})`;
    for (let i = 1; i <= count; i++) {
      const total = ref.year * 12 + ref.month - i;
      const peekYear = Math.floor(total / 12);
      const peekMonth = ((total % 12) + 12) % 12;
      const daysInMonth = new Date(peekYear, peekMonth + 1, 0).getDate();
      const offset = state.layout === 'align' ? (new Date(peekYear, peekMonth, 1).getDay() + 6) % 7 : 0;

      const peekCol = buildMonthColumn(
        { year: peekYear, month: peekMonth, daysInMonth, offset },
        maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays(peekYear), todayStr,
        true, side
      );
      peekCol.style.width = colW;
      peekCol.style.flexShrink = '0';
      yearGridEl.prepend(peekCol);
    }
    yearGridEl.style.marginLeft = `-${count * stepPx}px`;
  } else {
    const ref = slots[slots.length - 1];
    yearGridEl.style.gridTemplateColumns = `repeat(${baseCount}, ${colW}) repeat(${count}, ${colW})`;
    for (let i = 1; i <= count; i++) {
      const total = ref.year * 12 + ref.month + i;
      const peekYear = Math.floor(total / 12);
      const peekMonth = ((total % 12) + 12) % 12;
      const daysInMonth = new Date(peekYear, peekMonth + 1, 0).getDate();
      const offset = state.layout === 'align' ? (new Date(peekYear, peekMonth, 1).getDay() + 6) % 7 : 0;

      const peekCol = buildMonthColumn(
        { year: peekYear, month: peekMonth, daysInMonth, offset },
        maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays(peekYear), todayStr,
        true, side
      );
      peekCol.style.width = colW;
      peekCol.style.flexShrink = '0';
      yearGridEl.append(peekCol);
    }
    yearGridEl.style.marginLeft = '0px';
  }

  requestAnimationFrame(() => {
    fitMonthHeaders(yearGridEl);
    alignSpanLayers(yearGridEl);
  });
}

function clearSelectionHighlight() {
  document.querySelectorAll('.day-row--selecting').forEach(el => el.classList.remove('day-row--selecting'));
}

function cancelSelectionDrag() {
  if (!selectDrag) return false;
  selectDrag = null;
  clearSelectionHighlight();
  setBanner('Anulowano zaznaczanie zakresu.');
  return true;
}

function updateSelectionHighlight() {
  clearSelectionHighlight();
  if (!selectDrag) return;
  const minD = selectDrag.startDate <= selectDrag.endDate ? selectDrag.startDate : selectDrag.endDate;
  const maxD = selectDrag.startDate <= selectDrag.endDate ? selectDrag.endDate : selectDrag.startDate;
  selectDrag.bodyEl.querySelectorAll('.day-row[data-date]').forEach(row => {
    const d = row.dataset.date;
    if (d >= minD && d <= maxD) row.classList.add('day-row--selecting');
  });
}

gridViewportEl.addEventListener('touchstart', e => {
  if (window.innerWidth > 760) return;
  if (e.touches.length !== 1) return;
  if (document.querySelector('.modal-backdrop--open') || document.querySelector('details.dropdown[open]')) return;
  const t = e.touches[0];
  touchCandidate = { startX: t.clientX, startY: t.clientY, active: false };
}, { passive: true });

gridViewportEl.addEventListener('touchmove', e => {
  if (!touchCandidate || e.touches.length !== 1) return;
  const t = e.touches[0];
  const dx = t.clientX - touchCandidate.startX;
  const dy = t.clientY - touchCandidate.startY;

  if (!touchCandidate.active) {
    if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx)) {
      touchCandidate = null;
      return;
    }
    if (Math.abs(dx) >= TOUCH_PAN_THRESHOLD && Math.abs(dx) > Math.abs(dy) * 1.35) {
      touchCandidate.active = true;
      beginMonthPan(touchCandidate.startX, true);
    }
  }

  if (touchCandidate && touchCandidate.active) {
    updateMonthPan(t.clientX);
  }
}, { passive: true });

function finishTouchMonthPan(e) {
  if (!touchCandidate) return;
  const wasActive = touchCandidate.active;
  const lastX = e.changedTouches?.[0]?.clientX ?? touchCandidate.startX;
  touchCandidate = null;
  if (wasActive) {
    finishMonthPan(lastX);
  }
}

gridViewportEl.addEventListener('touchend', finishTouchMonthPan, { passive: true });
gridViewportEl.addEventListener('touchcancel', finishTouchMonthPan, { passive: true });

window.addEventListener('mousemove', e => {
  if (monthPanDrag) {
    updateMonthPan(e.clientX);
  }
});

window.addEventListener('mouseup', e => {
  if (monthPanDrag) {
    finishMonthPan(e.clientX);
    return;
  }

  if (!selectDrag) return;
  const s = selectDrag.startDate <= selectDrag.endDate ? selectDrag.startDate : selectDrag.endDate;
  const eDate = selectDrag.startDate <= selectDrag.endDate ? selectDrag.endDate : selectDrag.startDate;
  selectDrag = null;
  clearSelectionHighlight();
  openEventModal(null, s, eDate);
});

function renderGrid() {
  // nie przebudowujemy siatki pod palcem (np. po zakończeniu synchronizacji)
  if (monthPanDrag || panSettle) {
    renderPending = true;
    return;
  }
  renderPending = false;
  const slots = getVisibleMonthSlots();
  const isYearFit = getEffectiveMonthCount() === 12;
  yearGridEl.classList.toggle('year-grid--fit', isYearFit);
  yearGridEl.classList.toggle('year-grid--single', slots.length === 1);
  yearGridEl.style.setProperty('--cols', String(slots.length));
  yearGridEl.style.gridTemplateColumns = '';
  yearGridEl.style.gridAutoFlow = '';
  yearGridEl.style.marginLeft = '0px';
  yearGridEl.style.transform = 'translate3d(0, 0, 0)';
  yearGridEl.innerHTML = '';

  if (state.monthsCount === 'year' && state.yearWindowStartMonth === 0) {
    rangeLabelTextEl.textContent = `${state.year}`;
  } else {
    const first = slots[0];
    const last = slots[slots.length - 1];
    rangeLabelTextEl.textContent = slots.length === 1
      ? `${MONTH_NAMES[first.month]} ${first.year}`
      : `${MONTH_NAMES[first.month].slice(0, 3)} ${first.year} – ${MONTH_NAMES[last.month].slice(0, 3)} ${last.year}`;
  }

  const todayStr = formatDateInput(new Date());
  const filteredEvents = getFilteredEvents();
  const calMap = new Map(state.calendars.map(c => [c.id, c]));
  const holidaysCache = new Map();
  const getHolidays = y => {
    if (!holidaysCache.has(y)) holidaysCache.set(y, getPolishHolidays(y));
    return holidaysCache.get(y);
  };

  const monthMetrics = slots.map(({ year, month }) => {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    let offset = 0;
    if (state.layout === 'align') {
      const dow = new Date(year, month, 1).getDay();
      offset = (dow + 6) % 7;
    }
    return { year, month, daysInMonth, offset };
  });
  // stała liczba wierszy = stała wysokość dnia (Pn–Nd: do 6 pustych + 31 dni)
  const maxRows = state.layout === 'align' ? 37 : 31;
  yearGridEl.classList.toggle('year-grid--compact', state.layout === 'align');

  const rowH = computeDynamicRowHeight(maxRows);
  const spanPadY = getSpanPadY();
  state.rowHeight = rowH;
  document.body.style.setProperty('--row-h', `${rowH.toFixed(2)}px`);

  renderMetricsCache = { slots, maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays, todayStr };

  monthMetrics.forEach(metric => {
    const col = buildMonthColumn(
      metric, maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays(metric.year), todayStr, false
    );
    yearGridEl.appendChild(col);
  });

  requestAnimationFrame(() => {
    fitMonthHeaders(yearGridEl);
    alignSpanLayers(yearGridEl);
  });
}

function stepMonths(deltaMonths) {
  if (!deltaMonths) return;
  if (state.monthsCount === 'year') {
    const total = state.year * 12 + state.yearWindowStartMonth + deltaMonths;
    state.year = Math.floor(total / 12);
    state.yearWindowStartMonth = ((total % 12) + 12) % 12;
  } else {
    const total = state.year * 12 + state.startMonth + deltaMonths;
    state.year = Math.floor(total / 12);
    state.startMonth = ((total % 12) + 12) % 12;
  }
  renderGrid();
  gridViewportEl.scrollLeft = 0;
  if (state.accessToken) syncGoogleCalendars();
}

function stepRange(dir) {
  const count = getEffectiveMonthCount();
  if (state.monthsCount === 'year') {
    state.year += dir;
    state.yearWindowStartMonth = 0;
  } else {
    const total = state.year * 12 + state.startMonth + dir * count;
    state.year = Math.floor(total / 12);
    state.startMonth = ((total % 12) + 12) % 12;
  }
  renderGrid();
  gridViewportEl.scrollLeft = 0;
  if (state.accessToken) syncGoogleCalendars();
}

async function moveEventToDate(evId, newDateStr) {
  const ev = state.events.find(e => e.id === evId);
  if (!ev || isCalendarReadonly(ev.calendarId)) return;
  const span = getSpanDays(ev);
  const startObj = parseLocalDate(newDateStr);
  if (ev.isAllDay) {
    ev.start = newDateStr;
    ev.end = formatDateInput(new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate() + span));
  } else {
    const oldStart = new Date(ev.start);
    const oldEnd = ev.end ? new Date(ev.end) : new Date(oldStart.getTime() + 3600000);
    const durationMs = oldEnd > oldStart ? oldEnd - oldStart : 3600000;
    const newStart = new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate(), oldStart.getHours(), oldStart.getMinutes());
    ev.start = newStart.toISOString();
    ev.end = new Date(newStart.getTime() + durationMs).toISOString();
  }
  saveLocalState();
  renderGrid();
  if (!ev.isLocal && state.accessToken) await pushEventToGoogle(ev, 'PATCH');
}

function openEventModal(ev = null, presetStart = null, presetEnd = null) {
  state.editingEventId = ev ? ev.id : null;
  const modal = document.getElementById('eventModal');
  const titleEl = document.getElementById('evTitle');
  const calEl = document.getElementById('evCalendar');
  const startEl = document.getElementById('evStart');
  const endEl = document.getElementById('evEnd');
  const allDayEl = document.getElementById('evAllDay');
  const delBtn = document.getElementById('deleteEventBtn');
  const saveBtn = document.getElementById('saveEventBtn');
  const roNote = document.getElementById('evReadonlyNote');

  const startTimeEl = document.getElementById('evStartTime');
  const endTimeEl = document.getElementById('evEndTime');
  startTimeEl.value = '09:00';
  endTimeEl.value = '10:00';

  if (ev) {
    document.getElementById('eventModalTitle').textContent = 'Edytuj wydarzenie';
    titleEl.value = ev.title || '';
    calEl.value = ev.calendarId;
    const { startDay, spanDays } = getEventDayRange(ev);
    startEl.value = formatDateInput(startDay);
    endEl.value = formatDateInput(new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + spanDays - 1));
    allDayEl.checked = Boolean(ev.isAllDay);
    if (!ev.isAllDay) {
      const from = new Date(ev.start);
      const to = ev.end ? new Date(ev.end) : new Date(from.getTime() + 3600000);
      startEl.value = formatDateInput(from);
      endEl.value = formatDateInput(to);
      startTimeEl.value = formatTimeLabel(ev);
      endTimeEl.value = formatTimeLabel({ start: to });
    }
    delBtn.style.display = 'inline-block';
  } else {
    document.getElementById('eventModalTitle').textContent =
      presetStart && presetEnd && presetStart !== presetEnd ? 'Nowe wydarzenie wielodniowe' : 'Nowe wydarzenie';
    titleEl.value = '';
    calEl.value = state.calendars[0]?.id || 'local-main';
    const today = formatDateInput(new Date());
    startEl.value = presetStart || today;
    endEl.value = presetEnd || presetStart || today;
    allDayEl.checked = true;
    delBtn.style.display = 'none';
  }
  const ro = isCalendarReadonly(calEl.value);
  roNote.classList.toggle('modal__note--visible', ro);
  saveBtn.disabled = ro;
  delBtn.disabled = ro;
  syncTimeFields();
  modal.classList.add('modal-backdrop--open');
  if (!ev) setTimeout(() => titleEl.focus(), 60);
}

function openConfirmDeleteModal(ev) {
  state.pendingDeleteEvent = ev;
  const cal = state.calendars.find(c => c.id === ev.calendarId);
  const sourceLabel = ev.isLocal ? `kalendarza lokalnego (${cal?.summary || ev.calendarId})` : `Google Calendar (${cal?.summary || ev.calendarId})`;
  document.getElementById('confirmDeleteText').textContent =
    `Czy na pewno chcesz usunąć „${ev.title}” (${ev.start}${ev.end ? ' → ' + ev.end : ''}) z ${sourceLabel}?`;
  document.getElementById('confirmDeleteModal').classList.add('modal-backdrop--open');
}

async function executeDelete(ev) {
  if (!ev || isCalendarReadonly(ev.calendarId)) return;
  if (!ev.isLocal && state.accessToken) {
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(ev.calendarId)}/events/${encodeURIComponent(ev.id)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${state.accessToken}` } }
    );
    if (!res.ok && res.status !== 404) {
      setBanner(`Błąd usuwania w Google Calendar (HTTP ${res.status}).`, true);
      return;
    }
    invalidateSyncCache(ev.calendarId);
  }
  state.events = state.events.filter(e => e.id !== ev.id);
  saveLocalState();
  renderGrid();
  setBanner(`Usunięto: ${ev.title}`);
}

function syncTimeFields() {
  const allDay = document.getElementById('evAllDay').checked;
  document.querySelectorAll('.evTimeField').forEach(el => { el.style.display = allDay ? 'none' : ''; });
}

async function saveEventFromModal() {
  const value = id => document.getElementById(id).value;
  const calId = value('evCalendar');
  const cal = state.calendars.find(c => c.id === calId);
  if (!cal || isCalendarReadonly(calId)) return;
  const title = value('evTitle').trim();
  const startDate = value('evStart');
  const endDate = value('evEnd') || startDate;
  if (!title || !startDate) return setBanner('Podaj tytuł i datę rozpoczęcia.', true);
  const isAllDay = document.getElementById('evAllDay').checked;
  let start = startDate;
  let end = endDate;
  if (!isAllDay) {
    start = `${startDate}T${value('evStartTime') || '09:00'}:00`;
    end = `${endDate}T${value('evEndTime') || '10:00'}:00`;
  }
  if (isAllDay ? end < start : end <= start) return setBanner('Koniec musi być po początku.', true);
  if (isAllDay) {
    const d = parseLocalDate(endDate);
    end = formatDateInput(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
  }

  const existing = state.editingEventId ? state.events.find(e => e.id === state.editingEventId) : null;
  if (existing && isCalendarReadonly(existing.calendarId)) return;
  const source = existing ? { ...existing } : null;
  const isLocal = Boolean(cal.isLocal);
  if ((!isLocal || (source && !source.isLocal)) && !state.accessToken) {
    return setBanner('Połącz Google, aby zapisać to wydarzenie.', true);
  }
  const ev = { ...(source || { id: 'local-' + Date.now() }), calendarId: calId, isLocal, title, isAllDay, start, end };
  document.getElementById('eventModal').classList.remove('modal-backdrop--open');

  const changed = source && source.calendarId !== calId;
  if (!isLocal) {
    if (changed && !source.isLocal) {
      const res = await fetch(`${eventsUrl(source.calendarId)}/${encodeURIComponent(source.id)}/move?destination=${encodeURIComponent(calId)}`,
        { method: 'POST', headers: { Authorization: `Bearer ${state.accessToken}` } });
      if (!res.ok) return setBanner(`Nie udało się przenieść wydarzenia (HTTP ${res.status}).`, true);
      existing.calendarId = calId;
      invalidateSyncCache(source.calendarId);
    }
    const method = source && !source.isLocal ? 'PATCH' : 'POST';
    if (!await pushEventToGoogle(ev, method)) return;
  } else if (source && !source.isLocal) {
    // Google -> lokalny: najpierw kopia, potem usunięcie z Google
    ev.id = 'local-' + Date.now();
    const res = await fetch(`${eventsUrl(source.calendarId)}/${encodeURIComponent(source.id)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${state.accessToken}` } });
    if (!res.ok && res.status !== 404) return setBanner(`Nie udało się przenieść wydarzenia (HTTP ${res.status}).`, true);
    invalidateSyncCache(source.calendarId);
  }

  const index = state.events.indexOf(existing);
  if (index >= 0) state.events[index] = ev;
  else state.events.push(ev);
  saveLocalState();
  renderGrid();
  setBanner(`Zapisano: ${title}`);
}

function eventsUrl(calId) {
  return `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`;
}

async function pushEventToGoogle(ev, method) {
  // null czyści drugie pole przy zmianie całodniowe <-> z godziną
  const point = v => ev.isAllDay
    ? { date: v.slice(0, 10), dateTime: null }
    : { dateTime: new Date(v).toISOString(), date: null };
  const base = eventsUrl(ev.calendarId);
  const url = method === 'POST' ? base : `${base}/${encodeURIComponent(ev.id)}`;
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${state.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: ev.title, start: point(ev.start), end: point(ev.end) })
  });
  if (!res.ok) { setBanner(`Błąd zapisu do Google Calendar (HTTP ${res.status}).`, true); return false; }
  const data = await res.json();
  ev.id = data.id || ev.id;
  invalidateSyncCache(ev.calendarId);
  return true;
}

function connectGoogle() {
  if (!state.clientId) {
    openSettingsModal();
    setBanner('Wpisz OAuth Client ID w Konfiguracji Google, aby połączyć Google.', true);
    return;
  }
  if (!window.google?.accounts?.oauth2) {
    setBanner('Skrypt Google jeszcze się ładuje — odczekaj chwilę i spróbuj ponownie.', true);
    return;
  }
  const scope = state.readonlyScope ? 'https://www.googleapis.com/auth/calendar.readonly' : 'https://www.googleapis.com/auth/calendar';
  const tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: state.clientId,
    scope,
    callback: async resp => {
      if (resp.error) { setBanner(`Błąd logowania Google: ${resp.error}`, true); return; }
      state.accessToken = resp.access_token;
      saveTokenCache(resp.access_token, resp.expires_in);
      setGoogleSyncingState(false);
      setBanner('Połączono z Google Calendar. Pobieram kalendarze...');
      await syncGoogleCalendars({ force: true });
    }
  });
  tokenClient.requestAccessToken({ prompt: state.accessToken ? '' : 'consent' });
}

async function handleGoogleButtonClick() {
  if (state.isSyncing) return;
  if (state.accessToken) {
    await syncGoogleCalendars({ force: true });
  } else {
    connectGoogle();
  }
}

async function syncGoogleCalendars({ force = false } = {}) {
  if (!state.accessToken) return connectGoogle();

  if (state.isSyncing) {
    state.syncPending = true;
    state.syncPendingForce = state.syncPendingForce || force;
    return;
  }

  const runId = ++state.syncRunId;
  // Zamrażamy okno w momencie startu zapytania
  const reqSlots = getVisibleMonthSlots();
  const reqMonthKeys = getSlotMonthKeys(reqSlots);
  const { timeMin: reqTimeMin, timeMax: reqTimeMax } = getSyncWindow(reqSlots);
  const reqTimeMinMs = Date.parse(reqTimeMin);
  const reqTimeMaxMs = Date.parse(reqTimeMax);

  state.syncFailed = false;
  setGoogleSyncingState(true);
  setBanner('Synchronizacja...');

  try {
    const authHeaders = { Authorization: `Bearer ${state.accessToken}` };
    const [res, colorsRes] = await Promise.all([
      fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', { headers: authHeaders }),
      fetch('https://www.googleapis.com/calendar/v3/colors', { headers: authHeaders }).catch(() => null)
    ]);

    if (res.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      state.accessToken = null;
      invalidateSyncCache();
      setBanner('Sesja Google wygasła — kliknij „Połącz Google”, aby odświeżyć token.', true);
      return;
    }
    if (!res.ok) throw new Error(`calendarList HTTP ${res.status}`);

    if (colorsRes && colorsRes.ok) {
      const colorsData = await colorsRes.json();
      state.colorPalette = {
        event: colorsData.event || {},
        calendar: colorsData.calendar || {}
      };
    }

    const listData = await res.json();
    const remoteCals = (listData.items || []).map(c => ({
      id: c.id,
      summary: c.summary,
      colorId: c.colorId || null,
      backgroundColor: c.backgroundColor || state.colorPalette?.calendar?.[c.colorId]?.background || '#52525b',
      accessRole: c.accessRole,
      isLocal: false
    }));
    state.calendars = [...state.calendars.filter(c => c.isLocal), ...remoteCals];

    const nowMs = Date.now();
    const fetchedByCal = new Map(); // calId -> Map(evId -> ev)
    const failedCals = new Set();
    const syncedCals = new Set();

    for (const cal of remoteCals) {
      const needsSync = force || reqMonthKeys.some(mk => {
        const last = state.syncedMonthRanges.get(`${cal.id}::${mk}`);
        return !last || (nowMs - last) > SYNC_CACHE_TTL_MS;
      });
      if (!needsSync) continue;

      const calMap = new Map();
      let pageToken = '';
      let calFailed = false;

      do {
        const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events`);
        url.searchParams.set('singleEvents', 'true');
        url.searchParams.set('timeMin', reqTimeMin);
        url.searchParams.set('timeMax', reqTimeMax);
        url.searchParams.set('maxResults', '2500');
        if (pageToken) url.searchParams.set('pageToken', pageToken);

        const evRes = await fetch(url.toString(), {
          headers: authHeaders
        });
        if (!evRes.ok) {
          failedCals.add(cal.id);
          calFailed = true;
          break;
        }

        const evData = await evRes.json();
        for (const item of evData.items || []) {
          if (item.status === 'cancelled') continue;
          const start = item.start?.date || item.start?.dateTime;
          if (!start) continue;
          calMap.set(item.id, {
            id: item.id,
            calendarId: cal.id,
            colorId: item.colorId || null,
            eventType: item.eventType || 'default',
            title: item.summary || '(Bez tytułu)',
            start,
            end: item.end?.date || item.end?.dateTime || start,
            isAllDay: Boolean(item.start?.date),
            isLocal: false
          });
        }
        pageToken = evData.nextPageToken || '';
      } while (pageToken);

      if (!calFailed) {
        syncedCals.add(cal.id);
        fetchedByCal.set(cal.id, calMap);
        for (const mk of reqMonthKeys) {
          state.syncedMonthRanges.set(`${cal.id}::${mk}`, nowMs);
        }
      }
    }

    // Jeśli w międzyczasie uruchomiono nowszą synchronizację, nie nadpisujemy stanu
    if (runId !== state.syncRunId) return;

    const mergedRemote = new Map();

    // 1. Zachowaj istniejące wydarzenia zdalne
    for (const ev of state.events) {
      if (ev.isLocal) continue;
      if (!remoteCals.some(c => c.id === ev.calendarId)) continue; // kalendarz usunięty w Google
      const key = `${ev.calendarId}::${ev.id}`;

      if (syncedCals.has(ev.calendarId)) {
        const freshCalMap = fetchedByCal.get(ev.calendarId);
        // Jeśli wydarzenie nadal jest w odpowiedzi Google — nadpiszemy je w kroku 2.
        // Jeśli go nie ma, usuwamy, gdy nakładało się na pobrane okno.
        if (!freshCalMap.has(ev.id) && overlapsWindow(ev, reqTimeMinMs, reqTimeMaxMs)) {
          continue; // rzeczywiście usunięte lub przeniesione w Google
        }
      }
      mergedRemote.set(key, ev);
    }

    // 2. Dodaj / zaktualizuj wszystko, co przyszło z Google w tym przebiegu
    for (const [calId, calMap] of fetchedByCal.entries()) {
      for (const [evId, ev] of calMap.entries()) {
        mergedRemote.set(`${calId}::${evId}`, ev);
      }
    }

    const remoteEvents = [...mergedRemote.values()];
    state.events = [...state.events.filter(e => e.isLocal), ...remoteEvents];
    state.syncFailed = failedCals.size > 0;
    renderFilters();
    renderGrid();
    setBanner(
      `Zsynchronizowano ${remoteCals.length} kalendarzy Google (${remoteEvents.length} wydarzeń${failedCals.size ? `, błędy: ${failedCals.size}` : ''}).`,
      failedCals.size > 0
    );
  } catch (err) {
    state.syncFailed = true;
    setBanner(`Błąd synchronizacji: ${err.message}`, true);
  } finally {
    setGoogleSyncingState(false);
    if (state.syncPending) {
      const nextForce = state.syncPendingForce;
      state.syncPending = false;
      state.syncPendingForce = false;
      if (state.accessToken) syncGoogleCalendars({ force: nextForce });
    }
  }
}

function openSettingsModal() {
  document.getElementById('clientIdInput').value = state.clientId;
  document.getElementById('readonlyScopeCheckbox').checked = state.readonlyScope;
  disconnectGoogleBtnEl.disabled = state.isSyncing || !state.accessToken;
  document.getElementById('settingsModal').classList.add('modal-backdrop--open');
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (cancelSelectionDrag()) {
      e.preventDefault();
      return;
    }
    const confirmModal = document.getElementById('confirmDeleteModal');
    if (confirmModal.classList.contains('modal-backdrop--open')) {
      state.pendingDeleteEvent = null;
      confirmModal.classList.remove('modal-backdrop--open');
      e.preventDefault();
      return;
    }
    const openModal = document.querySelector('.modal-backdrop--open');
    if (openModal) {
      openModal.classList.remove('modal-backdrop--open');
      e.preventDefault();
      return;
    }
  }
  if (document.querySelector('.modal-backdrop--open')) return;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepRange(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepRange(1); }
});

document.getElementById('prevRangeBtn').addEventListener('click', () => stepRange(-1));
document.getElementById('nextRangeBtn').addEventListener('click', () => stepRange(1));
document.getElementById('todayBtn').addEventListener('click', () => {
  const d = new Date();
  state.year = d.getFullYear();
  state.startMonth = d.getMonth();
  state.yearWindowStartMonth = 0;
  renderGrid();
  if (state.accessToken) syncGoogleCalendars();
});

monthsCountSelectEl.addEventListener('change', e => {
  state.monthsCount = e.target.value;
  localStorage.setItem(MONTHS_KEY, state.monthsCount);
  if (state.monthsCount === 'year') state.yearWindowStartMonth = 0;
  syncSegmentedUI();
  renderGrid();
  if (state.accessToken) syncGoogleCalendars();
});
monthsCountSelectEl.addEventListener('wheel', e => {
  e.preventDefault();
  const dir = e.deltaY > 0 ? 1 : -1;
  const nextIdx = Math.max(0, Math.min(monthsCountSelectEl.options.length - 1, monthsCountSelectEl.selectedIndex + dir));
  if (nextIdx !== monthsCountSelectEl.selectedIndex) {
    monthsCountSelectEl.selectedIndex = nextIdx;
    monthsCountSelectEl.dispatchEvent(new Event('change'));
  }
}, { passive: false });

document.getElementById('selectAllCalsBtn').addEventListener('click', () => {
  state.hiddenCalendars.clear();
  saveLocalState(); renderFilters(); renderGrid();
});
document.getElementById('clearAllCalsBtn').addEventListener('click', () => {
  state.calendars.forEach(c => state.hiddenCalendars.add(c.id));
  saveLocalState(); renderFilters(); renderGrid();
});
document.addEventListener('click', e => {
  document.querySelectorAll('details.dropdown[open]').forEach(dd => {
    if (!dd.contains(e.target)) dd.open = false;
  });
});

document.querySelectorAll('[data-layout]').forEach(btn => {
  btn.addEventListener('click', () => {
    state.layout = btn.dataset.layout;
    localStorage.setItem(LAYOUT_KEY, state.layout);
    syncSegmentedUI();
    renderGrid();
  });
});
document.querySelectorAll('[data-duration]').forEach(btn => {
  btn.addEventListener('click', () => {
    state.durationFilter = btn.dataset.duration;
    localStorage.setItem(DURATION_KEY, state.durationFilter);
    syncSegmentedUI();
    renderGrid();
  });
});

searchInputEl.addEventListener('input', e => {
  state.search = e.target.value;
  syncSearchClearButton();
  renderGrid();
});
searchClearBtnEl.addEventListener('click', () => {
  searchInputEl.value = '';
  state.search = '';
  syncSearchClearButton();
  renderGrid();
  searchInputEl.focus();
});

document.getElementById('cancelEventBtn').addEventListener('click', () => document.getElementById('eventModal').classList.remove('modal-backdrop--open'));
document.getElementById('saveEventBtn').addEventListener('click', saveEventFromModal);
document.getElementById('evAllDay').addEventListener('change', syncTimeFields);

document.getElementById('deleteEventBtn').addEventListener('click', () => {
  const ev = state.events.find(e => e.id === state.editingEventId);
  if (ev) openConfirmDeleteModal(ev);
});
document.getElementById('cancelDeleteBtn').addEventListener('click', () => {
  state.pendingDeleteEvent = null;
  document.getElementById('confirmDeleteModal').classList.remove('modal-backdrop--open');
});
document.getElementById('confirmDeleteBtn').addEventListener('click', async () => {
  const ev = state.pendingDeleteEvent;
  state.pendingDeleteEvent = null;
  document.getElementById('confirmDeleteModal').classList.remove('modal-backdrop--open');
  document.getElementById('eventModal').classList.remove('modal-backdrop--open');
  await executeDelete(ev);
});

authButtons.forEach(btn => btn.addEventListener('click', handleGoogleButtonClick));
disconnectGoogleBtnEl.addEventListener('click', () => {
  disconnectGoogle();
  document.getElementById('settingsModal').classList.remove('modal-backdrop--open');
});
document.getElementById('settingsBtn').addEventListener('click', openSettingsModal);
document.getElementById('closeSettingsBtn').addEventListener('click', () => document.getElementById('settingsModal').classList.remove('modal-backdrop--open'));
document.getElementById('saveSettingsBtn').addEventListener('click', () => {
  state.clientId = document.getElementById('clientIdInput').value.trim();
  state.readonlyScope = document.getElementById('readonlyScopeCheckbox').checked;
  localStorage.setItem('gcal_client_id', state.clientId);
  localStorage.setItem('gcal_readonly', state.readonlyScope ? '1' : '0');
  document.getElementById('settingsModal').classList.remove('modal-backdrop--open');
  renderFilters();
  renderGrid();
  setBanner('Zapisano konfigurację Google.');
  if (state.clientId && !state.accessToken) connectGoogle();
});

const gridResizeObserver = new ResizeObserver(() => renderGrid());
gridResizeObserver.observe(gridViewportEl);

monthsCountSelectEl.value = state.monthsCount;
syncSearchClearButton();
syncSegmentedUI();
loadLocalState();
renderFilters();
renderGrid();

const cachedToken = loadTokenCache();
if (cachedToken) {
  state.accessToken = cachedToken;
  setGoogleSyncingState(false);
  syncGoogleCalendars({ force: true });
} else {
  setGoogleSyncingState(false);
  if (state.clientId) {
    setBanner('Kliknij „Połącz Google”, aby odświeżyć token.');
  }
}

// Mobile: przesunięcie palcem w górę chowa menu „Opcje”
const moreMenuEl = moreDropdownEl.querySelector('.dropdown__menu--more');
let menuSwipe = null;

moreMenuEl.addEventListener('touchstart', e => {
  menuSwipe = null;
  if (window.innerWidth > 760 || e.touches.length !== 1) return;
  // jeśli coś pod palcem można jeszcze przewinąć w dół, gest służy do przewijania
  for (let el = e.target; el && el !== moreDropdownEl; el = el.parentElement) {
    const scrollable = /auto|scroll/.test(getComputedStyle(el).overflowY);
    if (scrollable && el.scrollHeight - el.clientHeight - el.scrollTop > 1) return;
  }
  menuSwipe = { x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });

moreMenuEl.addEventListener('touchend', e => {
  if (!menuSwipe) return;
  const dx = e.changedTouches[0].clientX - menuSwipe.x;
  const dy = e.changedTouches[0].clientY - menuSwipe.y;
  menuSwipe = null;
  if (dy < -50 && Math.abs(dy) > Math.abs(dx) * 1.3) {
    document.activeElement?.blur();
    moreDropdownEl.open = false;
  }
}, { passive: true });
