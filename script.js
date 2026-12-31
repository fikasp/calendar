// @p Calendar
//========================
//#region @r CONFIG
//========================
const CONFIG = {
	storage: {
		settings: 'CAL_settings',
		client: 'CAL_client',
		token: 'CAL_token',
		version: 1,
	},
	monthNames: [
		'Styczeń',
		'Luty',
		'Marzec',
		'Kwiecień',
		'Maj',
		'Czerwiec',
		'Lipiec',
		'Sierpień',
		'Wrzesień',
		'Październik',
		'Listopad',
		'Grudzień',
	],
	monthShortNames: ['Sty', 'Lut', 'Mar', 'Kwi', 'Maj', 'Cze', 'Lip', 'Sie', 'Wrz', 'Paź', 'Lis', 'Gru'],
	syncCacheTtlMs: 5 * 60 * 1000,
	headerH: 30,
	laneW: 22,
	axisW: 52,
	spanMarginX: 4,
	headerDragThreshold: 6,
	touchPanThreshold: 18,
	birthdayTitleRe: /(?<!\p{L})(?:urodz\.|ur\.|(?:urodziny|birthday|b-?day)(?!\p{L}))/iu,
}
//#endregion
//========================
//#region @r UTILITIES
//========================
// @g Storage
//------------------------
const Storage = {
	get: (key, defaultValue = null) => {
		try {
			const item = localStorage.getItem(key)
			return item ? (JSON.parse(item) ?? defaultValue) : defaultValue
		} catch (e) {
			console.error('❌ Storage read error:', e)
			return defaultValue
		}
	},
	set: (key, value) => {
		try {
			localStorage.setItem(key, JSON.stringify(value))
			return true
		} catch (e) {
			console.error('❌ Storage write error:', e)
			return false
		}
	},
	remove: (key) => {
		try {
			localStorage.removeItem(key)
		} catch (e) {
			console.error('❌ Storage remove error:', e)
		}
	},
}
//#endregion
//========================
//#region @r STATE
//========================
const savedSettings = Storage.get(CONFIG.storage.settings, {})
const savedClient = Storage.get(CONFIG.storage.client, {})
const now = new Date()
const STATE = {
	year: now.getFullYear(),
	startMonth: now.getMonth(),
	yearWindowStartMonth: 0,
	monthsCount: savedSettings.months || 'auto',
	layout: savedSettings.layout === 'align' ? 'align' : 'calendar',
	filter: savedSettings.filter === 'all-day' ? 'all-day' : 'all',
	search: '',
	clientId: savedClient.id || '',
	readonly: Boolean(savedClient.readonly),
	accessToken: null,
	rowHeight: 26,
	calendars: [
		{ id: 'local-main', summary: 'Kalendarz lokalny', backgroundColor: '#52525b', accessRole: 'owner', isLocal: true },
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
	syncedMonthRanges: new Map(),
	// @g Interfejs
	renderMetricsCache: null,
	touchCandidate: null,
	selectDrag: null,
	monthPanDrag: null,
	panSettle: null, // kończy trwającą animację przesunięcia
	renderPending: false, // odświeżenie odłożone do końca gestu
	menuSwipe: null,
}
//#endregion
//========================
//#region @r SELECTORS
//========================
const $ = {
	monthsCountSelect: document.getElementById('monthsCountSelect'),
	searchInput: document.getElementById('searchInput'),
	searchClearBtn: document.getElementById('searchClearBtn'),
	moreDropdown: document.getElementById('moreDropdown'),
	gridViewport: document.getElementById('gridViewport'),
	yearGrid: document.getElementById('yearGrid'),
	rangeLabelText: document.getElementById('rangeLabelText'),
	disconnectGoogleBtn: document.getElementById('disconnectGoogleBtn'),
	authButtons: [document.getElementById('authBtn')],
	moreMenu: document.querySelector('#moreDropdown .dropdown__menu--more'),
}
//#endregion
//========================
//#region @r PURE
//========================
const Pure = {
	// @b Resolve calendar color
	//------------------------
	resolveCalendarColor(cal) {
		if (cal?.backgroundColor) return cal.backgroundColor
		if (cal?.colorId && STATE.colorPalette?.calendar?.[cal.colorId]?.background) {
			return STATE.colorPalette.calendar[cal.colorId].background
		}
		return '#52525b'
	},

	// @b Resolve event color
	//------------------------
	resolveEventColor(ev, cal) {
		if (ev?.colorId && STATE.colorPalette?.event?.[ev.colorId]?.background) {
			return STATE.colorPalette.event[ev.colorId].background
		}
		return Pure.resolveCalendarColor(cal)
	},

	// @b Get contrast text color
	//------------------------
	getContrastTextColor(hexColor) {
		const hex = String(hexColor || '')
			.trim()
			.replace('#', '')
		if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '#ffffff'
		const r = parseInt(hex.slice(0, 2), 16) / 255
		const g = parseInt(hex.slice(2, 4), 16) / 255
		const b = parseInt(hex.slice(4, 6), 16) / 255

		const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
		const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
		return luminance > 0.12 ? '#09090b' : '#ffffff'
	},

	// @b Format month key
	//------------------------
	formatMonthKey(year, month) {
		return `${year}-${String(month + 1).padStart(2, '0')}`
	},

	// @b Get slot month keys
	//------------------------
	getSlotMonthKeys(slots) {
		return slots.map(({ year, month }) => Pure.formatMonthKey(year, month))
	},

	// @b Parse event ms
	//------------------------
	parseEventMs(dateStr) {
		if (!dateStr) return NaN
		if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
			const [y, m, d] = dateStr.split('-').map(Number)
			return new Date(y, m - 1, d).getTime()
		}
		return Date.parse(dateStr)
	},

	// @b Overlaps window
	//------------------------
	// Google zwraca wszystkie wydarzenia nakładające się na zakres, więc brak
	// takiego wydarzenia w odpowiedzi oznacza, że zostało usunięte lub przeniesione.
	overlapsWindow(ev, reqTimeMinMs, reqTimeMaxMs) {
		const startMs = Pure.parseEventMs(ev.start)
		if (Number.isNaN(startMs)) return false
		const endMs = ev.end ? Pure.parseEventMs(ev.end) : startMs
		const effectiveEndMs = Number.isNaN(endMs) ? startMs : endMs
		return startMs < reqTimeMaxMs && effectiveEndMs > reqTimeMinMs
	},

	// @b Parse local date
	//------------------------
	parseLocalDate(str) {
		if (!str) return new Date()
		if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
			const [y, m, d] = str.split('-').map(Number)
			return new Date(y, m - 1, d)
		}
		const d = new Date(str)
		return Number.isNaN(d.getTime()) ? new Date() : d
	},

	// @b Format date input
	//------------------------
	formatDateInput(d) {
		const y = d.getFullYear()
		const m = String(d.getMonth() + 1).padStart(2, '0')
		const day = String(d.getDate()).padStart(2, '0')
		return `${y}-${m}-${day}`
	},

	// @b Get start minutes
	//------------------------
	getStartMinutes(ev) {
		if (ev.isAllDay) return -1
		const d = new Date(ev.start)
		if (Number.isNaN(d.getTime())) return 0
		return d.getHours() * 60 + d.getMinutes()
	},

	// @b Format time label
	//------------------------
	formatTimeLabel(ev) {
		if (ev.isAllDay) return ''
		const d = new Date(ev.start)
		if (Number.isNaN(d.getTime())) return ''
		return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
	},

	// @b Compare day events
	//------------------------
	compareDayEvents(a, b) {
		const aAllDay = a.isAllDay ? 0 : 1
		const bAllDay = b.isAllDay ? 0 : 1
		if (aAllDay !== bAllDay) return aAllDay - bAllDay
		if (!a.isAllDay && !b.isAllDay) {
			const minDiff = Pure.getStartMinutes(a) - Pure.getStartMinutes(b)
			if (minDiff !== 0) return minDiff
		}
		return (a.title || '').localeCompare(b.title || '', 'pl')
	},

	// @b Get event day range
	//------------------------
	getEventDayRange(ev) {
		const startObj = Pure.parseLocalDate(ev.start)
		const startDay = new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate())
		let endObj = ev.end ? Pure.parseLocalDate(ev.end) : new Date(startObj)
		if (ev.isAllDay && /^\d{4}-\d{2}-\d{2}$/.test(ev.end || '')) {
			endObj = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate() - 1)
		} else if (!ev.isAllDay && endObj > startObj) {
			endObj = new Date(endObj.getTime() - 1)
		}
		const endDay = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate())
		if (endDay < startDay) return { startDay, endDay: startDay, spanDays: 1 }
		return { startDay, endDay, spanDays: Math.round((endDay - startDay) / 86_400_000) + 1 }
	},

	// @b Get span days
	//------------------------
	getSpanDays(ev) {
		return Pure.getEventDayRange(ev).spanDays
	},

	// @b Get easter sunday
	//------------------------
	getEasterSunday(year) {
		const a = year % 19,
			b = Math.floor(year / 100),
			c = year % 100
		const d = Math.floor(b / 4),
			e = b % 4,
			f = Math.floor((b + 8) / 25)
		const g = Math.floor((b - f + 1) / 3),
			h = (19 * a + b - d - g + 15) % 30
		const i = Math.floor(c / 4),
			k = c % 4,
			l = (32 + 2 * e + 2 * i - h - k) % 7
		const m = Math.floor((a + 11 * h + 22 * l) / 451)
		const month = Math.floor((h + l - 7 * m + 114) / 31)
		const day = ((h + l - 7 * m + 114) % 31) + 1
		return new Date(year, month - 1, day)
	},

	// @b Get polish holidays
	//------------------------
	getPolishHolidays(year) {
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
			[`${year}-12-26`, 'Boże Narodzenie (drugi dzień)'],
		])
		const easter = Pure.getEasterSunday(year)
		const addDays = (d, n) => Pure.formatDateInput(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n))
		map.set(addDays(easter, 0), 'Wielkanoc (Niedziela Wielkanocna)')
		map.set(addDays(easter, 1), 'Poniedziałek Wielkanocny')
		map.set(addDays(easter, 49), 'Zielone Świątki')
		map.set(addDays(easter, 60), 'Boże Ciało')
		return map
	},

	// @b Get gap px
	//------------------------
	getGapPx(isYearFit) {
		return window.innerWidth <= 760 ? 4 : isYearFit ? 4 : 5
	},

	// @b Events url
	//------------------------
	eventsUrl(calId) {
		return `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`
	},
}
//#endregion
//========================
//#region @r EFFECTS
//========================
const Effects = {
	// @b Sync search clear button
	//------------------------
	syncSearchClearButton() {
		$.searchClearBtn.classList.toggle('search__clear--visible', $.searchInput.value.length > 0)
	},

	// @b Set google syncing state
	//------------------------
	setGoogleSyncingState(isSyncing) {
		STATE.isSyncing = isSyncing
		document.getElementById('syncIndicator').className = isSyncing
			? 'sync-spinner'
			: STATE.accessToken && !STATE.syncFailed
				? 'btn__dot'
				: ''
		const connected = Boolean(STATE.accessToken)
		$.authButtons.forEach((btn) => {
			btn.disabled = isSyncing
			btn.classList.toggle('btn--syncing', isSyncing)
			btn.setAttribute('aria-busy', isSyncing ? 'true' : 'false')
			btn.innerHTML = ''
			if (isSyncing) {
				btn.textContent = 'Synchronizuję...'
			} else if (connected) {
				btn.textContent = 'Synchronizuj'
			} else {
				btn.textContent = 'Połącz Google'
			}
		})
		$.disconnectGoogleBtn.disabled = isSyncing || !connected
	},

	// @b Sync segmented u i
	//------------------------
	syncSegmentedUI() {
		document
			.querySelectorAll('[data-layout]')
			.forEach((b) => b.classList.toggle('seg-group__btn--active', b.dataset.layout === STATE.layout))
		document
			.querySelectorAll('[data-duration]')
			.forEach((b) => b.classList.toggle('seg-group__btn--active', b.dataset.duration === STATE.filter))
	},

	// @b Set banner
	//------------------------
	setBanner(msg, isError = false) {
		const bar = document.getElementById('statusBanner')
		document.getElementById('statusText').textContent = msg || 'Gotowe.'
		bar.classList.toggle('statusbar--error', Boolean(isError))
	},

	// @b Seed demo events
	//------------------------
	seedDemoEvents() {
		const y = STATE.year
		STATE.events = [
			{
				id: 'demo-1',
				calendarId: 'local-main',
				title: 'Spotkanie robocze',
				start: `${y}-02-10T10:00:00`,
				end: `${y}-02-10T11:30:00`,
				isAllDay: false,
				isLocal: true,
			},
			{
				id: 'demo-2',
				calendarId: 'local-main',
				title: 'Urlop w górach',
				start: `${y}-05-01`,
				end: `${y}-05-07`,
				isAllDay: true,
				isLocal: true,
			},
			{
				id: 'demo-3',
				calendarId: 'local-main',
				title: 'Konferencja',
				start: `${y}-09-14T09:00:00`,
				end: `${y}-09-17T17:00:00`,
				isAllDay: false,
				isLocal: true,
			},
		]
	},

	// @b Load settings
	//------------------------
	loadSettings() {
		const saved = Storage.get(CONFIG.storage.settings, {})
		if (Array.isArray(saved.hiddenCalendars)) STATE.hiddenCalendars = new Set(saved.hiddenCalendars)
		if (Array.isArray(saved.events)) STATE.events = saved.events.filter(Boolean)
		else Effects.seedDemoEvents()
	},

	// @b Save settings
	//------------------------
	saveSettings() {
		Storage.set(CONFIG.storage.settings, {
			version: CONFIG.storage.version,
			months: STATE.monthsCount,
			layout: STATE.layout,
			filter: STATE.filter,
			hiddenCalendars: [...STATE.hiddenCalendars],
			events: STATE.events.filter((e) => e.isLocal),
		})
	},
}
//#endregion
//========================
//#region @r COMPONENTS
//========================
// @g Grid
//------------------------
const Grid = {
	// @b Get effective month count
	//------------------------
	getEffectiveMonthCount() {
		if (STATE.monthsCount === 'year' || STATE.monthsCount === '12') return 12
		if (STATE.monthsCount !== 'auto') return Math.max(1, Math.min(12, Number(STATE.monthsCount) || 12))
		const w = window.innerWidth || 1280
		if (w < 540) return 1
		if (w < 820) return 2
		if (w < 1120) return 3
		if (w < 1500) return 4
		if (w < 1950) return 6
		return 12
	},

	// @b Get visible month slots
	//------------------------
	getVisibleMonthSlots() {
		const count = Grid.getEffectiveMonthCount()
		const baseMonth = STATE.monthsCount === 'year' ? STATE.yearWindowStartMonth : STATE.startMonth
		const slots = []
		for (let i = 0; i < count; i++) {
			const total = STATE.year * 12 + baseMonth + i
			slots.push({ year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 })
		}
		return slots
	},

	// @b Render filters
	//------------------------
	renderFilters() {
		const listEl = document.getElementById('calendarListItems')
		listEl.innerHTML = ''

		STATE.calendars.forEach((cal) => {
			const checked = !STATE.hiddenCalendars.has(cal.id)
			const label = document.createElement('label')
			label.className = 'cal-chip'
			const cb = document.createElement('input')
			cb.type = 'checkbox'
			cb.className = 'cal-chip__checkbox'
			cb.checked = checked
			cb.addEventListener('change', () => {
				if (cb.checked) STATE.hiddenCalendars.delete(cal.id)
				else STATE.hiddenCalendars.add(cal.id)
				Effects.saveSettings()
				Grid.renderFilters()
				Grid.renderGrid()
			})
			const dot = document.createElement('span')
			dot.className = 'cal-chip__dot'
			dot.style.background = Pure.resolveCalendarColor(cal)
			const roBadge = Logic.isCalendarReadonly(cal.id) ? ' (tylko odczyt)' : ''
			label.append(cb, dot, document.createTextNode((cal.summary || cal.id) + roBadge))
			listEl.appendChild(label)
		})

		const remote = STATE.calendars.filter((c) => !c.isLocal)
		const activeRemote = remote.filter((c) => !STATE.hiddenCalendars.has(c.id)).length
		document.getElementById('calendarSummary').textContent = remote.length
			? `Kalendarze (${activeRemote}/${remote.length})`
			: 'Kalendarze'

		const select = document.getElementById('evCalendar')
		const selected = select.value
		select.innerHTML = ''
		STATE.calendars.forEach((cal) => {
			const opt = document.createElement('option')
			opt.value = cal.id
			opt.textContent = cal.summary || cal.id
			select.appendChild(opt)
		})
		if (STATE.calendars.some((c) => c.id === selected)) select.value = selected
	},

	// @b Compute dynamic row height
	//------------------------
	computeDynamicRowHeight(maxRows) {
		const colChrome = CONFIG.headerH + 2
		const available = Math.max(120, $.gridViewport.clientHeight - 16 - colChrome)
		return available / Math.max(1, maxRows)
	},

	// @b Get span pad y
	//------------------------
	getSpanPadY() {
		return window.innerWidth <= 760 ? 2 : 3
	},

	// @b Align span layers
	//------------------------
	alignSpanLayers(grid) {
		grid.querySelectorAll('.month-col__body').forEach((body) => {
			const layer = body.querySelector('.span-layer')
			if (!layer) return
			const bars = layer.querySelectorAll('.ev-span[data-r-start][data-r-end]')
			if (!bars.length) return
			const bodyRect = body.getBoundingClientRect()
			const rows = body.children
			const padY = Grid.getSpanPadY()

			bars.forEach((bar) => {
				const rStart = Number(bar.dataset.rStart)
				const rEnd = Number(bar.dataset.rEnd)
				const firstRow = rows[rStart]
				const lastRow = rows[rEnd]
				if (!firstRow || !lastRow) return

				const r1 = firstRow.getBoundingClientRect()
				const r2 = lastRow.getBoundingClientRect()
				const topPx = r1.top - bodyRect.top + firstRow.clientTop + padY
				const borderBottom = parseFloat(getComputedStyle(lastRow).borderBottomWidth) || 0
				const bottomPx = r2.bottom - bodyRect.top - borderBottom - padY
				bar.style.top = `${topPx}px`
				bar.style.height = `${Math.max(12, bottomPx - topPx)}px`
			})
		})
	},

	// @b Fit month headers
	//------------------------
	fitMonthHeaders(grid) {
		grid.querySelectorAll('.month-col__header[data-month]').forEach((header) => {
			const month = Number(header.dataset.month)
			const year = Number(header.dataset.year)
			const isYearFit = grid.classList.contains('year-grid--fit')
			const fullLabel = isYearFit ? CONFIG.monthNames[month] : `${CONFIG.monthNames[month]} ${year}`
			const shortLabel = isYearFit ? CONFIG.monthShortNames[month] : `${CONFIG.monthShortNames[month]} ${year}`

			header.textContent = fullLabel
			if (header.scrollWidth > header.clientWidth + 1) {
				header.textContent = shortLabel
			}
		})
	},

	// @b Get col width px
	//------------------------
	// odświeżenie odłożone do końca gestu
	getColWidthPx() {
		const firstCol = $.yearGrid.querySelector('.month-col:not(.month-col--peek)')
		return firstCol ? firstCol.getBoundingClientRect().width : 120
	},

	// @b Begin month pan
	//------------------------
	beginMonthPan(startX, immediate = false) {
		if (STATE.panSettle) STATE.panSettle()
		const colWidth = Grid.getColWidthPx()
		const isYearFit = Grid.getEffectiveMonthCount() === 12
		const gapPx = Pure.getGapPx(isYearFit)
		STATE.monthPanDrag = {
			startX,
			colWidth,
			gapPx,
			stepPx: colWidth + gapPx,
			moved: immediate,
			peekSide: null,
			peekCount: 0,
		}
		if (immediate) {
			$.gridViewport.classList.add('grid-viewport--panning')
		}
	},

	// @b Update month pan
	//------------------------
	updateMonthPan(clientX) {
		if (!STATE.monthPanDrag) return
		const dx = clientX - STATE.monthPanDrag.startX
		if (!STATE.monthPanDrag.moved && Math.abs(dx) >= CONFIG.headerDragThreshold) {
			STATE.monthPanDrag.moved = true
			$.gridViewport.classList.add('grid-viewport--panning')
		}
		if (!STATE.monthPanDrag.moved) return

		const side = dx < 0 ? 'next' : 'prev'
		const neededPeeks = Math.min(12, Math.max(1, Math.ceil(Math.abs(dx) / STATE.monthPanDrag.stepPx)))

		if (STATE.monthPanDrag.peekSide !== side || STATE.monthPanDrag.peekCount !== neededPeeks) {
			STATE.monthPanDrag.peekSide = side
			STATE.monthPanDrag.peekCount = neededPeeks
			Grid.syncPeekColumns(side, neededPeeks)
		}

		$.yearGrid.style.transform = `translate3d(${dx}px, 0, 0)`
	},

	// @b Finish month pan
	//------------------------
	finishMonthPan(clientX) {
		if (!STATE.monthPanDrag) return
		const drag = STATE.monthPanDrag
		STATE.monthPanDrag = null
		const dx = clientX - drag.startX
		const minThreshold = Math.max(24, drag.colWidth * 0.22)

		let deltaMonths = 0
		if (drag.moved && Math.abs(dx) >= minThreshold) {
			const rawCount = Math.round(Math.abs(dx) / drag.stepPx)
			const count = Math.max(1, rawCount)
			deltaMonths = dx < 0 ? count : -count
		}

		$.yearGrid.classList.add('year-grid--animating')
		$.yearGrid.style.transform = `translate3d(${deltaMonths ? -deltaMonths * drag.stepPx : 0}px, 0, 0)`

		let timer = null
		const settle = () => {
			clearTimeout(timer)
			STATE.panSettle = null
			$.yearGrid.classList.remove('year-grid--animating')
			$.yearGrid.style.transform = 'translate3d(0, 0, 0)'
			$.yearGrid.style.marginLeft = '0px'
			$.gridViewport.classList.remove('grid-viewport--panning')
			Grid.clearPeekColumns()
			if (deltaMonths) Logic.stepMonths(deltaMonths)
			else if (STATE.renderPending) Grid.renderGrid()
		}
		STATE.panSettle = settle
		timer = setTimeout(settle, deltaMonths ? 160 : 190)
	},

	// @b Build month column
	//------------------------
	buildMonthColumn(
		{ year, month, daysInMonth, offset },
		maxRows,
		rowH,
		spanPadY,
		isYearFit,
		filteredEvents,
		calMap,
		holidays,
		todayStr,
		isPeek = false,
		peekSide = '',
	) {
		const isMobile = window.innerWidth <= 760
		const laneW = isYearFit ? 22 : CONFIG.laneW
		const axisW = isMobile ? (Grid.getEffectiveMonthCount() === 1 ? CONFIG.axisW : 28) : isYearFit ? 30 : CONFIG.axisW
		const todayDate = Pure.parseLocalDate(todayStr)
		const isCurrentMonth = year === todayDate.getFullYear() && month === todayDate.getMonth()

		const col = document.createElement('section')
		col.className = 'month-col'
		if (isCurrentMonth) {
			col.classList.add('month-col--current')
		}
		if (isPeek) {
			col.classList.add('month-col--peek', peekSide === 'prev' ? 'month-col--peek-prev' : 'month-col--peek-next')
		}

		const header = document.createElement('div')
		header.className = 'month-col__header'
		header.dataset.month = String(month)
		header.dataset.year = String(year)
		header.textContent = isYearFit ? CONFIG.monthNames[month] : `${CONFIG.monthNames[month]} ${year}`
		header.title = `${CONFIG.monthNames[month]} ${year} — przeciągnij, aby przesunąć o miesiące`
		if (!isPeek) {
			header.addEventListener('mousedown', (e) => {
				if (e.button !== 0) return
				e.preventDefault()
				Grid.beginMonthPan(e.clientX, false)
			})
		}
		col.appendChild(header)

		const body = document.createElement('div')
		body.className = 'month-col__body'

		const monthStart = new Date(year, month, 1)
		const monthEnd = new Date(year, month, daysInMonth)
		const singleEventsByDay = new Map()
		const spanSegments = []

		filteredEvents.forEach((ev) => {
			const { startDay, endDay, spanDays } = Pure.getEventDayRange(ev)
			if (endDay < monthStart || startDay > monthEnd) return
			const segStart = startDay < monthStart ? monthStart : startDay
			const segEnd = endDay > monthEnd ? monthEnd : endDay
			const rStart = offset + segStart.getDate() - 1
			const rEnd = offset + segEnd.getDate() - 1

			if (spanDays >= 2) spanSegments.push({ ev, rStart, rEnd, span: rEnd - rStart + 1 })
			else {
				const dKey = segStart.getDate()
				if (!singleEventsByDay.has(dKey)) singleEventsByDay.set(dKey, [])
				singleEventsByDay.get(dKey).push(ev)
			}
		})

		spanSegments.sort((a, b) => a.rStart - b.rStart || b.span - a.span)
		const laneEnds = []
		spanSegments.forEach((seg) => {
			let lane = laneEnds.findIndex((endRow) => endRow < seg.rStart)
			if (lane === -1) {
				lane = laneEnds.length
				laneEnds.push(seg.rEnd)
			} else laneEnds[lane] = seg.rEnd
			seg.lane = lane
		})

		const rowLaneCounts = new Array(maxRows).fill(0)
		spanSegments.forEach((seg) => {
			for (let r = seg.rStart; r <= seg.rEnd; r++) {
				rowLaneCounts[r] = Math.max(rowLaneCounts[r], seg.lane + 1)
			}
		})

		for (let r = 0; r < maxRows; r++) {
			const dayNum = r - offset + 1
			const row = document.createElement('div')
			row.className = 'day-row'
			if (r === maxRows - 1) row.classList.add('day-row--last')

			if (dayNum < 1 || dayNum > daysInMonth) {
				row.classList.add('day-row--empty')
				body.appendChild(row)
				continue
			}

			if (dayNum === 1) {
				row.classList.add('day-row--first')
				if (offset > 0) row.classList.add('day-row--shifted')
			}

			const dateObj = new Date(year, month, dayNum)
			const dateStr = Pure.formatDateInput(dateObj)
			row.dataset.date = dateStr
			const dow = dateObj.getDay()
			if (dow === 0 || dow === 6) row.classList.add('day-row--weekend')
			const holidayName = holidays.get(dateStr)
			if (holidayName) {
				row.classList.add('day-row--holiday')
				row.title = holidayName
			}
			if (dateStr === todayStr) row.classList.add('day-row--today')

			const axis = document.createElement('div')
			axis.className = 'day-axis'
			const wd = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb'][dow]
			axis.innerHTML = `<span class="day-axis__num">${dayNum}</span><span class="day-axis__wd">${wd}</span>`

			const slot = document.createElement('div')
			slot.className = 'day-events'
			const activeLanes = rowLaneCounts[r] || 0
			if (activeLanes > 0) slot.style.paddingLeft = `${activeLanes * laneW + CONFIG.spanMarginX + 2}px`

			if (!isPeek) {
				row.addEventListener('mousedown', (e) => {
					if (e.button !== 0) return
					if (e.target.closest('.ev-pill, .ev-span')) return
					e.preventDefault()
					STATE.selectDrag = { bodyEl: body, startDate: dateStr, endDate: dateStr }
					Grid.updateSelectionHighlight()
				})
				row.addEventListener('mouseenter', () => {
					if (!STATE.selectDrag || STATE.selectDrag.bodyEl !== body) return
					STATE.selectDrag.endDate = dateStr
					Grid.updateSelectionHighlight()
				})

				row.addEventListener('dragover', (e) => e.preventDefault())
				row.addEventListener('drop', async (e) => {
					e.preventDefault()
					const evId = e.dataTransfer.getData('text/plain')
					await Logic.moveEventToDate(evId, dateStr)
				})
			}

			const dayEvents = [...(singleEventsByDay.get(dayNum) || [])].sort(Pure.compareDayEvents)
			dayEvents.forEach((ev) => {
				const pill = document.createElement('div')
				const isAllDay = Boolean(ev.isAllDay)
				pill.className = `ev-pill ${isAllDay ? 'ev-pill--all-day' : 'ev-pill--timed'}`
				const cal = calMap.get(ev.calendarId)
				const bgColor = Pure.resolveEventColor(ev, cal)
				const fgColor = Pure.getContrastTextColor(bgColor)
				pill.style.background = bgColor
				pill.style.setProperty('--ev-fg', fgColor)
				const timeLabel = Pure.formatTimeLabel(ev)
				const pillText = timeLabel ? `${timeLabel} ${ev.title}` : ev.title
				const lbl = document.createElement('span')
				lbl.className = 'ev-pill__label'
				lbl.textContent = pillText
				pill.appendChild(lbl)
				pill.title = timeLabel ? `${timeLabel} ${ev.title} — ${ev.start}` : `${ev.title} — ${ev.start}`
				if (!isPeek) {
					const ro = Logic.isCalendarReadonly(ev.calendarId)
					pill.draggable = !ro
					pill.addEventListener('dragstart', (e) => {
						pill.classList.add('ev-pill--dragging')
						e.dataTransfer.setData('text/plain', ev.id)
					})
					pill.addEventListener('dragend', () => pill.classList.remove('ev-pill--dragging'))
					pill.addEventListener('click', (e) => {
						e.stopPropagation()
						Modal.openEventModal(ev)
					})
				}
				slot.appendChild(pill)
			})

			row.append(axis, slot)
			body.appendChild(row)
		}

		if (spanSegments.length > 0) {
			const layer = document.createElement('div')
			layer.className = 'span-layer'
			layer.style.left = `${axisW}px`
			spanSegments.forEach((seg) => {
				const bar = document.createElement('div')
				bar.className = 'ev-span'
				bar.dataset.rStart = String(seg.rStart)
				bar.dataset.rEnd = String(seg.rEnd)
				const cal = calMap.get(seg.ev.calendarId)
				const bgColor = Pure.resolveEventColor(seg.ev, cal)
				const fgColor = Pure.getContrastTextColor(bgColor)
				bar.style.background = bgColor
				bar.style.setProperty('--ev-fg', fgColor)
				bar.style.top = `${seg.rStart * rowH + spanPadY}px`
				bar.style.height = `${Math.max(12, seg.span * rowH - spanPadY * 2)}px`
				bar.style.left = `${seg.lane * laneW + CONFIG.spanMarginX}px`
				bar.style.width = `${laneW - CONFIG.spanMarginX + 1}px`
				bar.title = `${seg.ev.title} (${seg.ev.start} → ${seg.ev.end || seg.ev.start})`

				const lbl = document.createElement('span')
				lbl.className = 'ev-span__label'
				lbl.textContent = seg.ev.title
				bar.appendChild(lbl)

				if (!isPeek) {
					const ro = Logic.isCalendarReadonly(seg.ev.calendarId)
					bar.draggable = !ro
					bar.addEventListener('dragstart', (e) => {
						bar.classList.add('ev-span--dragging')
						e.dataTransfer.setData('text/plain', seg.ev.id)
					})
					bar.addEventListener('dragend', () => bar.classList.remove('ev-span--dragging'))
					bar.addEventListener('click', (e) => {
						e.stopPropagation()
						Modal.openEventModal(seg.ev)
					})
				}
				layer.appendChild(bar)
			})
			body.appendChild(layer)
		}

		col.appendChild(body)
		return col
	},

	// @b Clear peek columns
	//------------------------
	clearPeekColumns() {
		$.yearGrid.querySelectorAll('.month-col--peek').forEach((el) => el.remove())
		$.yearGrid.style.gridAutoFlow = ''
		if (STATE.renderMetricsCache) {
			$.yearGrid.style.gridTemplateColumns = ''
		}
	},

	// @b Sync peek columns
	//------------------------
	syncPeekColumns(side, count) {
		if (!STATE.renderMetricsCache || !STATE.monthPanDrag) return
		Grid.clearPeekColumns()

		const { slots, maxRows, rowH, spanPadY, isYearFit, filteredEvents, calMap, getHolidays, todayStr } =
			STATE.renderMetricsCache
		const colWidthPx = STATE.monthPanDrag.colWidth
		const stepPx = STATE.monthPanDrag.stepPx
		const baseCount = slots.length
		const colW = `${colWidthPx}px`

		$.yearGrid.style.gridAutoFlow = 'column'

		if (side === 'prev') {
			const ref = slots[0]
			$.yearGrid.style.gridTemplateColumns = `repeat(${count}, ${colW}) repeat(${baseCount}, ${colW})`
			for (let i = 1; i <= count; i++) {
				const total = ref.year * 12 + ref.month - i
				const peekYear = Math.floor(total / 12)
				const peekMonth = ((total % 12) + 12) % 12
				const daysInMonth = new Date(peekYear, peekMonth + 1, 0).getDate()
				const offset = STATE.layout === 'align' ? (new Date(peekYear, peekMonth, 1).getDay() + 6) % 7 : 0

				const peekCol = Grid.buildMonthColumn(
					{ year: peekYear, month: peekMonth, daysInMonth, offset },
					maxRows,
					rowH,
					spanPadY,
					isYearFit,
					filteredEvents,
					calMap,
					getHolidays(peekYear),
					todayStr,
					true,
					side,
				)
				peekCol.style.width = colW
				peekCol.style.flexShrink = '0'
				$.yearGrid.prepend(peekCol)
			}
			$.yearGrid.style.marginLeft = `-${count * stepPx}px`
		} else {
			const ref = slots[slots.length - 1]
			$.yearGrid.style.gridTemplateColumns = `repeat(${baseCount}, ${colW}) repeat(${count}, ${colW})`
			for (let i = 1; i <= count; i++) {
				const total = ref.year * 12 + ref.month + i
				const peekYear = Math.floor(total / 12)
				const peekMonth = ((total % 12) + 12) % 12
				const daysInMonth = new Date(peekYear, peekMonth + 1, 0).getDate()
				const offset = STATE.layout === 'align' ? (new Date(peekYear, peekMonth, 1).getDay() + 6) % 7 : 0

				const peekCol = Grid.buildMonthColumn(
					{ year: peekYear, month: peekMonth, daysInMonth, offset },
					maxRows,
					rowH,
					spanPadY,
					isYearFit,
					filteredEvents,
					calMap,
					getHolidays(peekYear),
					todayStr,
					true,
					side,
				)
				peekCol.style.width = colW
				peekCol.style.flexShrink = '0'
				$.yearGrid.append(peekCol)
			}
			$.yearGrid.style.marginLeft = '0px'
		}

		requestAnimationFrame(() => {
			Grid.fitMonthHeaders($.yearGrid)
			Grid.alignSpanLayers($.yearGrid)
		})
	},

	// @b Clear selection highlight
	//------------------------
	clearSelectionHighlight() {
		document.querySelectorAll('.day-row--selecting').forEach((el) => el.classList.remove('day-row--selecting'))
	},

	// @b Cancel selection drag
	//------------------------
	cancelSelectionDrag() {
		if (!STATE.selectDrag) return false
		STATE.selectDrag = null
		Grid.clearSelectionHighlight()
		Effects.setBanner('Anulowano zaznaczanie zakresu.')
		return true
	},

	// @b Update selection highlight
	//------------------------
	updateSelectionHighlight() {
		Grid.clearSelectionHighlight()
		if (!STATE.selectDrag) return
		const minD =
			STATE.selectDrag.startDate <= STATE.selectDrag.endDate ? STATE.selectDrag.startDate : STATE.selectDrag.endDate
		const maxD =
			STATE.selectDrag.startDate <= STATE.selectDrag.endDate ? STATE.selectDrag.endDate : STATE.selectDrag.startDate
		STATE.selectDrag.bodyEl.querySelectorAll('.day-row[data-date]').forEach((row) => {
			const d = row.dataset.date
			if (d >= minD && d <= maxD) row.classList.add('day-row--selecting')
		})
	},

	// @b Render grid
	//------------------------
	renderGrid() {
		// nie przebudowujemy siatki pod palcem (np. po zakończeniu synchronizacji)
		if (STATE.monthPanDrag || STATE.panSettle) {
			STATE.renderPending = true
			return
		}
		STATE.renderPending = false
		const slots = Grid.getVisibleMonthSlots()
		const isYearFit = Grid.getEffectiveMonthCount() === 12
		$.yearGrid.classList.toggle('year-grid--fit', isYearFit)
		$.yearGrid.classList.toggle('year-grid--single', slots.length === 1)
		$.yearGrid.style.setProperty('--cols', String(slots.length))
		$.yearGrid.style.gridTemplateColumns = ''
		$.yearGrid.style.gridAutoFlow = ''
		$.yearGrid.style.marginLeft = '0px'
		$.yearGrid.style.transform = 'translate3d(0, 0, 0)'
		$.yearGrid.innerHTML = ''

		if (STATE.monthsCount === 'year' && STATE.yearWindowStartMonth === 0) {
			$.rangeLabelText.textContent = `${STATE.year}`
		} else {
			const first = slots[0]
			const last = slots[slots.length - 1]
			$.rangeLabelText.textContent =
				slots.length === 1
					? `${CONFIG.monthNames[first.month]} ${first.year}`
					: `${CONFIG.monthNames[first.month].slice(0, 3)} ${first.year} – ${CONFIG.monthNames[last.month].slice(0, 3)} ${last.year}`
		}

		const todayStr = Pure.formatDateInput(new Date())
		const filteredEvents = Logic.getFilteredEvents()
		const calMap = new Map(STATE.calendars.map((c) => [c.id, c]))
		const holidaysCache = new Map()
		const getHolidays = (y) => {
			if (!holidaysCache.has(y)) holidaysCache.set(y, Pure.getPolishHolidays(y))
			return holidaysCache.get(y)
		}

		const monthMetrics = slots.map(({ year, month }) => {
			const daysInMonth = new Date(year, month + 1, 0).getDate()
			let offset = 0
			if (STATE.layout === 'align') {
				const dow = new Date(year, month, 1).getDay()
				offset = (dow + 6) % 7
			}
			return { year, month, daysInMonth, offset }
		})
		// stała liczba wierszy = stała wysokość dnia (Pn–Nd: do 6 pustych + 31 dni)
		const maxRows = STATE.layout === 'align' ? 37 : 31
		$.yearGrid.classList.toggle('year-grid--compact', STATE.layout === 'align')

		const rowH = Grid.computeDynamicRowHeight(maxRows)
		const spanPadY = Grid.getSpanPadY()
		STATE.rowHeight = rowH
		document.body.style.setProperty('--row-h', `${rowH.toFixed(2)}px`)

		STATE.renderMetricsCache = {
			slots,
			maxRows,
			rowH,
			spanPadY,
			isYearFit,
			filteredEvents,
			calMap,
			getHolidays,
			todayStr,
		}

		monthMetrics.forEach((metric) => {
			const col = Grid.buildMonthColumn(
				metric,
				maxRows,
				rowH,
				spanPadY,
				isYearFit,
				filteredEvents,
				calMap,
				getHolidays(metric.year),
				todayStr,
				false,
			)
			$.yearGrid.appendChild(col)
		})

		requestAnimationFrame(() => {
			Grid.fitMonthHeaders($.yearGrid)
			Grid.alignSpanLayers($.yearGrid)
		})
	},
}
//#endregion
//========================
//#region @r MODALS
//========================
const Modal = {
	// @b Open event modal
	//------------------------
	openEventModal(ev = null, presetStart = null, presetEnd = null) {
		STATE.editingEventId = ev ? ev.id : null
		const modal = document.getElementById('eventModal')
		const titleEl = document.getElementById('evTitle')
		const calEl = document.getElementById('evCalendar')
		const startEl = document.getElementById('evStart')
		const endEl = document.getElementById('evEnd')
		const allDayEl = document.getElementById('evAllDay')
		const delBtn = document.getElementById('deleteEventBtn')
		const saveBtn = document.getElementById('saveEventBtn')
		const roNote = document.getElementById('evReadonlyNote')

		const startTimeEl = document.getElementById('evStartTime')
		const endTimeEl = document.getElementById('evEndTime')
		startTimeEl.value = '09:00'
		endTimeEl.value = '10:00'

		if (ev) {
			document.getElementById('eventModalTitle').textContent = 'Edytuj wydarzenie'
			titleEl.value = ev.title || ''
			calEl.value = ev.calendarId
			const { startDay, spanDays } = Pure.getEventDayRange(ev)
			startEl.value = Pure.formatDateInput(startDay)
			endEl.value = Pure.formatDateInput(
				new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + spanDays - 1),
			)
			allDayEl.checked = Boolean(ev.isAllDay)
			if (!ev.isAllDay) {
				const from = new Date(ev.start)
				const to = ev.end ? new Date(ev.end) : new Date(from.getTime() + 3600000)
				startEl.value = Pure.formatDateInput(from)
				endEl.value = Pure.formatDateInput(to)
				startTimeEl.value = Pure.formatTimeLabel(ev)
				endTimeEl.value = Pure.formatTimeLabel({ start: to })
			}
			delBtn.style.display = 'inline-block'
		} else {
			document.getElementById('eventModalTitle').textContent =
				presetStart && presetEnd && presetStart !== presetEnd ? 'Nowe wydarzenie wielodniowe' : 'Nowe wydarzenie'
			titleEl.value = ''
			calEl.value = STATE.calendars[0]?.id || 'local-main'
			const today = Pure.formatDateInput(new Date())
			startEl.value = presetStart || today
			endEl.value = presetEnd || presetStart || today
			allDayEl.checked = true
			delBtn.style.display = 'none'
		}
		const ro = Logic.isCalendarReadonly(calEl.value)
		roNote.classList.toggle('modal__note--visible', ro)
		saveBtn.disabled = ro
		delBtn.disabled = ro
		Modal.syncTimeFields()
		modal.classList.add('modal-backdrop--open')
		if (!ev) setTimeout(() => titleEl.focus(), 60)
	},

	// @b Open confirm delete modal
	//------------------------
	openConfirmDeleteModal(ev) {
		STATE.pendingDeleteEvent = ev
		const cal = STATE.calendars.find((c) => c.id === ev.calendarId)
		const sourceLabel = ev.isLocal
			? `kalendarza lokalnego (${cal?.summary || ev.calendarId})`
			: `Google Calendar (${cal?.summary || ev.calendarId})`
		document.getElementById('confirmDeleteText').textContent =
			`Czy na pewno chcesz usunąć „${ev.title}” (${ev.start}${ev.end ? ' → ' + ev.end : ''}) z ${sourceLabel}?`
		document.getElementById('confirmDeleteModal').classList.add('modal-backdrop--open')
	},

	// @b Sync time fields
	//------------------------
	syncTimeFields() {
		const allDay = document.getElementById('evAllDay').checked
		document.querySelectorAll('.evTimeField').forEach((el) => {
			el.style.display = allDay ? 'none' : ''
		})
	},

	// @b Open settings modal
	//------------------------
	openSettingsModal() {
		document.getElementById('clientIdInput').value = STATE.clientId
		document.getElementById('readonlyScopeCheckbox').checked = STATE.readonly
		$.disconnectGoogleBtn.disabled = STATE.isSyncing || !STATE.accessToken
		document.getElementById('settingsModal').classList.add('modal-backdrop--open')
	},
}
//#endregion
//========================
//#region @r GOOGLE
//========================
const Google = {
	// @b Invalidate sync cache
	//------------------------
	invalidateSyncCache(calId = null) {
		if (!calId) {
			STATE.syncedMonthRanges.clear()
			return
		}
		const prefix = `${calId}::`
		for (const key of STATE.syncedMonthRanges.keys()) {
			if (key.startsWith(prefix)) STATE.syncedMonthRanges.delete(key)
		}
	},

	// @b Disconnect google
	//------------------------
	disconnectGoogle() {
		const tokenToRevoke = STATE.accessToken
		STATE.accessToken = null
		STATE.syncFailed = false
		STATE.syncPending = false
		STATE.syncPendingForce = false
		STATE.syncRunId++
		Google.invalidateSyncCache()
		Storage.remove(CONFIG.storage.token)
		if (tokenToRevoke && window.google?.accounts?.oauth2?.revoke) {
			try {
				google.accounts.oauth2.revoke(tokenToRevoke, () => {})
			} catch {}
		}
		STATE.calendars = STATE.calendars.filter((c) => c.isLocal)
		STATE.events = STATE.events.filter((e) => e.isLocal)
		STATE.hiddenCalendars = new Set([...STATE.hiddenCalendars].filter((id) => id.startsWith('local-')))
		Effects.saveSettings()
		Effects.setGoogleSyncingState(false)
		Grid.renderFilters()
		Grid.renderGrid()
		Effects.setBanner('Rozłączono konto Google.')
	},

	// @b Get sync window
	//------------------------
	getSyncWindow(slots, wide = false) {
		// Pierwszy przebieg: widoczne miesiące z marginesem po jednym z każdej strony
		if (!wide && slots.length) {
			const first = slots[0]
			const last = slots[slots.length - 1]
			return {
				timeMin: new Date(first.year, first.month - 1, 1).toISOString(),
				timeMax: new Date(last.year, last.month + 2, 1).toISOString(),
				monthKeys: Pure.getSlotMonthKeys(slots),
			}
		}
		// W tle pełne lata: poprzedni, bieżący i następny względem widoku
		const fromYear = (slots[0]?.year ?? STATE.year) - 1
		const toYear = Math.max(fromYear + 2, slots[slots.length - 1]?.year ?? STATE.year)
		const monthKeys = []
		for (let year = fromYear; year <= toYear; year++) {
			for (let month = 0; month < 12; month++) monthKeys.push(Pure.formatMonthKey(year, month))
		}
		return {
			timeMin: new Date(fromYear, 0, 1).toISOString(),
			timeMax: new Date(toYear + 1, 0, 1).toISOString(),
			monthKeys,
		}
	},

	// @b Save token cache
	//------------------------
	saveTokenCache(token, expiresInSec) {
		const expiresAt = Date.now() + Math.max(60, (expiresInSec || 3600) - 60) * 1000
		Storage.set(CONFIG.storage.token, { value: token, expiresAt })
	},

	// @b Load token cache
	//------------------------
	loadTokenCache() {
		const data = Storage.get(CONFIG.storage.token)
		if (!data) return null
		if (!data.value || !data.expiresAt || Date.now() >= data.expiresAt) {
			Storage.remove(CONFIG.storage.token)
			return null
		}
		return data.value
	},

	// @b Push event to google
	//------------------------
	async pushEventToGoogle(ev, method) {
		// null czyści drugie pole przy zmianie całodniowe <-> z godziną
		const point = (v) =>
			ev.isAllDay ? { date: v.slice(0, 10), dateTime: null } : { dateTime: new Date(v).toISOString(), date: null }
		const base = Pure.eventsUrl(ev.calendarId)
		const url = method === 'POST' ? base : `${base}/${encodeURIComponent(ev.id)}`
		const res = await fetch(url, {
			method,
			headers: { Authorization: `Bearer ${STATE.accessToken}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ summary: ev.title, start: point(ev.start), end: point(ev.end) }),
		})
		if (!res.ok) {
			Effects.setBanner(`Błąd zapisu do Google Calendar (HTTP ${res.status}).`, true)
			return false
		}
		const data = await res.json()
		ev.id = data.id || ev.id
		Google.invalidateSyncCache(ev.calendarId)
		return true
	},

	// @b Connect google
	//------------------------
	connectGoogle() {
		if (!STATE.clientId) {
			Modal.openSettingsModal()
			Effects.setBanner('Wpisz OAuth Client ID w Konfiguracji Google, aby połączyć Google.', true)
			return
		}
		if (!window.google?.accounts?.oauth2) {
			Effects.setBanner('Skrypt Google jeszcze się ładuje — odczekaj chwilę i spróbuj ponownie.', true)
			return
		}
		const scope = STATE.readonly
			? 'https://www.googleapis.com/auth/calendar.readonly'
			: 'https://www.googleapis.com/auth/calendar'
		const tokenClient = google.accounts.oauth2.initTokenClient({
			client_id: STATE.clientId,
			scope,
			callback: async (resp) => {
				if (resp.error) {
					Effects.setBanner(`Błąd logowania Google: ${resp.error}`, true)
					return
				}
				STATE.accessToken = resp.access_token
				Google.saveTokenCache(resp.access_token, resp.expires_in)
				Effects.setGoogleSyncingState(false)
				Effects.setBanner('Połączono z Google Calendar. Pobieram kalendarze...')
				await Google.syncGoogleCalendars({ force: true })
			},
		})
		tokenClient.requestAccessToken({ prompt: STATE.accessToken ? '' : 'consent' })
	},

	// @b Sync google calendars
	//------------------------
	async syncGoogleCalendars({ force = false, background = false } = {}) {
		if (!STATE.accessToken) return Google.connectGoogle()

		if (STATE.isSyncing) {
			STATE.syncPending = true
			STATE.syncPendingForce = STATE.syncPendingForce || force
			return
		}

		const runId = ++STATE.syncRunId
		// Zamrażamy okno w momencie startu zapytania
		const reqSlots = Grid.getVisibleMonthSlots()
		const visibleMonthKeys = Pure.getSlotMonthKeys(reqSlots)
		const { timeMin: reqTimeMin, timeMax: reqTimeMax, monthKeys: windowMonthKeys } = Google.getSyncWindow(reqSlots, background)
		const reqMonthKeys = background ? windowMonthKeys : visibleMonthKeys
		const reqTimeMinMs = Date.parse(reqTimeMin)
		const reqTimeMaxMs = Date.parse(reqTimeMax)

		STATE.syncFailed = false
		Effects.setGoogleSyncingState(true)
		Effects.setBanner(background ? 'Doczytuję pozostałe miesiące...' : 'Synchronizacja...')

		try {
			const authHeaders = { Authorization: `Bearer ${STATE.accessToken}` }
			const [res, colorsRes] = await Promise.all([
				fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', { headers: authHeaders }),
				fetch('https://www.googleapis.com/calendar/v3/colors', { headers: authHeaders }).catch(() => null),
			])

			if (res.status === 401) {
				Storage.remove(CONFIG.storage.token)
				STATE.accessToken = null
				Google.invalidateSyncCache()
				Effects.setBanner('Sesja Google wygasła — kliknij „Połącz Google”, aby odświeżyć token.', true)
				return
			}
			if (!res.ok) throw new Error(`calendarList HTTP ${res.status}`)

			if (colorsRes && colorsRes.ok) {
				const colorsData = await colorsRes.json()
				STATE.colorPalette = {
					event: colorsData.event || {},
					calendar: colorsData.calendar || {},
				}
			}

			const listData = await res.json()
			const remoteCals = (listData.items || []).map((c) => ({
				id: c.id,
				summary: c.summary,
				colorId: c.colorId || null,
				backgroundColor: c.backgroundColor || STATE.colorPalette?.calendar?.[c.colorId]?.background || '#52525b',
				accessRole: c.accessRole,
				isLocal: false,
			}))
			STATE.calendars = [...STATE.calendars.filter((c) => c.isLocal), ...remoteCals]

			const nowMs = Date.now()
			const fetchedByCal = new Map() // calId -> Map(evId -> ev)
			const failedCals = new Set()
			const syncedCals = new Set()

			for (const cal of remoteCals) {
				const needsSync =
					force ||
					reqMonthKeys.some((mk) => {
						const last = STATE.syncedMonthRanges.get(`${cal.id}::${mk}`)
						return !last || nowMs - last > CONFIG.syncCacheTtlMs
					})
				if (!needsSync) continue

				const calMap = new Map()
				let pageToken = ''
				let calFailed = false

				do {
					const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events`)
					url.searchParams.set('singleEvents', 'true')
					url.searchParams.set('timeMin', reqTimeMin)
					url.searchParams.set('timeMax', reqTimeMax)
					url.searchParams.set('maxResults', '2500')
					if (pageToken) url.searchParams.set('pageToken', pageToken)

					const evRes = await fetch(url.toString(), {
						headers: authHeaders,
					})
					if (!evRes.ok) {
						failedCals.add(cal.id)
						calFailed = true
						break
					}

					const evData = await evRes.json()
					for (const item of evData.items || []) {
						if (item.status === 'cancelled') continue
						const start = item.start?.date || item.start?.dateTime
						if (!start) continue
						calMap.set(item.id, {
							id: item.id,
							calendarId: cal.id,
							colorId: item.colorId || null,
							eventType: item.eventType || 'default',
							title: item.summary || '(Bez tytułu)',
							start,
							end: item.end?.date || item.end?.dateTime || start,
							isAllDay: Boolean(item.start?.date),
							isLocal: false,
						})
					}
					pageToken = evData.nextPageToken || ''
				} while (pageToken)

				if (!calFailed) {
					syncedCals.add(cal.id)
					fetchedByCal.set(cal.id, calMap)
					for (const mk of windowMonthKeys) {
						STATE.syncedMonthRanges.set(`${cal.id}::${mk}`, nowMs)
					}
				}
			}

			// Jeśli w międzyczasie uruchomiono nowszą synchronizację, nie nadpisujemy stanu
			if (runId !== STATE.syncRunId) return

			const mergedRemote = new Map()

			// 1. Zachowaj istniejące wydarzenia zdalne
			for (const ev of STATE.events) {
				if (ev.isLocal) continue
				if (!remoteCals.some((c) => c.id === ev.calendarId)) continue // kalendarz usunięty w Google
				const key = `${ev.calendarId}::${ev.id}`

				if (syncedCals.has(ev.calendarId)) {
					const freshCalMap = fetchedByCal.get(ev.calendarId)
					// Jeśli wydarzenie nadal jest w odpowiedzi Google — nadpiszemy je w kroku 2.
					// Jeśli go nie ma, usuwamy, gdy nakładało się na pobrane okno.
					if (!freshCalMap.has(ev.id) && Pure.overlapsWindow(ev, reqTimeMinMs, reqTimeMaxMs)) {
						continue // rzeczywiście usunięte lub przeniesione w Google
					}
				}
				mergedRemote.set(key, ev)
			}

			// 2. Dodaj / zaktualizuj wszystko, co przyszło z Google w tym przebiegu
			for (const [calId, calMap] of fetchedByCal.entries()) {
				for (const [evId, ev] of calMap.entries()) {
					mergedRemote.set(`${calId}::${evId}`, ev)
				}
			}

			const remoteEvents = [...mergedRemote.values()]
			STATE.events = [...STATE.events.filter((e) => e.isLocal), ...remoteEvents]
			STATE.syncFailed = failedCals.size > 0
			Grid.renderFilters()
			Grid.renderGrid()
			Effects.setBanner(
				`Zsynchronizowano ${remoteCals.length} kalendarzy Google (${remoteEvents.length} wydarzeń${failedCals.size ? `, błędy: ${failedCals.size}` : ''}).`,
				failedCals.size > 0,
			)
		} catch (err) {
			STATE.syncFailed = true
			Effects.setBanner(`Błąd synchronizacji: ${err.message}`, true)
		} finally {
			Effects.setGoogleSyncingState(false)
			if (STATE.syncPending) {
				const nextForce = STATE.syncPendingForce
				STATE.syncPending = false
				STATE.syncPendingForce = false
				if (STATE.accessToken) Google.syncGoogleCalendars({ force: nextForce })
			} else if (!background && !STATE.syncFailed && STATE.accessToken && runId === STATE.syncRunId) {
				// doczytanie reszty trzech lat, jeśli czegoś brakuje w pamięci
				const { monthKeys } = Google.getSyncWindow(Grid.getVisibleMonthSlots(), true)
				const isStale = (key) => Date.now() - (STATE.syncedMonthRanges.get(key) || 0) > CONFIG.syncCacheTtlMs
				const missing = STATE.calendars.some((c) => !c.isLocal && monthKeys.some((mk) => isStale(`${c.id}::${mk}`)))
				if (force || missing) Google.syncGoogleCalendars({ force, background: true })
			}
		}
	},
}
//#endregion
//========================
//#region @r LOGIC
//========================
const Logic = {
	// @b Matches duration filter
	//------------------------
	matchesDurationFilter(ev) {
		if (STATE.filter === 'all') return true
		if (STATE.filter === 'all-day') return Boolean(ev.isAllDay) || Pure.getSpanDays(ev) >= 2
		return true
	},

	// @b Is calendar readonly
	//------------------------
	isCalendarReadonly(calId) {
		const cal = STATE.calendars.find((c) => c.id === calId)
		if (!cal) return false
		if (STATE.readonly && !cal.isLocal) return true
		return cal.accessRole === 'reader' || cal.accessRole === 'freeBusyReader'
	},

	// @b Is hidden birthday in general
	//------------------------
	isHiddenBirthdayInGeneral(ev) {
		const cal = STATE.calendars.find((c) => c.id === ev.calendarId)
		if (!cal) return false
		const calName = (cal.summary || '').trim().toLowerCase()
		if (calName !== 'ogólne') return false
		return ev.eventType === 'birthday' || CONFIG.birthdayTitleRe.test(ev.title || '')
	},

	// @b Get filtered events
	//------------------------
	getFilteredEvents() {
		const q = STATE.search.trim().toLowerCase()
		return STATE.events.filter((ev) => {
			if (STATE.hiddenCalendars.has(ev.calendarId)) return false
			if (Logic.isHiddenBirthdayInGeneral(ev)) return false
			if (!Logic.matchesDurationFilter(ev)) return false
			if (q && !(ev.title || '').toLowerCase().includes(q)) return false
			return true
		})
	},

	// @b Step months
	//------------------------
	stepMonths(deltaMonths) {
		if (!deltaMonths) return
		if (STATE.monthsCount === 'year') {
			const total = STATE.year * 12 + STATE.yearWindowStartMonth + deltaMonths
			STATE.year = Math.floor(total / 12)
			STATE.yearWindowStartMonth = ((total % 12) + 12) % 12
		} else {
			const total = STATE.year * 12 + STATE.startMonth + deltaMonths
			STATE.year = Math.floor(total / 12)
			STATE.startMonth = ((total % 12) + 12) % 12
		}
		Grid.renderGrid()
		$.gridViewport.scrollLeft = 0
		if (STATE.accessToken) Google.syncGoogleCalendars()
	},

	// @b Step range
	//------------------------
	stepRange(dir) {
		const count = Grid.getEffectiveMonthCount()
		if (STATE.monthsCount === 'year') {
			STATE.year += dir
			STATE.yearWindowStartMonth = 0
		} else {
			const total = STATE.year * 12 + STATE.startMonth + dir * count
			STATE.year = Math.floor(total / 12)
			STATE.startMonth = ((total % 12) + 12) % 12
		}
		Grid.renderGrid()
		$.gridViewport.scrollLeft = 0
		if (STATE.accessToken) Google.syncGoogleCalendars()
	},

	// @b Move event to date
	//------------------------
	async moveEventToDate(evId, newDateStr) {
		const ev = STATE.events.find((e) => e.id === evId)
		if (!ev || Logic.isCalendarReadonly(ev.calendarId)) return
		const span = Pure.getSpanDays(ev)
		const startObj = Pure.parseLocalDate(newDateStr)
		if (ev.isAllDay) {
			ev.start = newDateStr
			ev.end = Pure.formatDateInput(new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate() + span))
		} else {
			const oldStart = new Date(ev.start)
			const oldEnd = ev.end ? new Date(ev.end) : new Date(oldStart.getTime() + 3600000)
			const durationMs = oldEnd > oldStart ? oldEnd - oldStart : 3600000
			const newStart = new Date(
				startObj.getFullYear(),
				startObj.getMonth(),
				startObj.getDate(),
				oldStart.getHours(),
				oldStart.getMinutes(),
			)
			ev.start = newStart.toISOString()
			ev.end = new Date(newStart.getTime() + durationMs).toISOString()
		}
		Effects.saveSettings()
		Grid.renderGrid()
		if (!ev.isLocal && STATE.accessToken) await Google.pushEventToGoogle(ev, 'PATCH')
	},

	// @b Execute delete
	//------------------------
	async executeDelete(ev) {
		if (!ev || Logic.isCalendarReadonly(ev.calendarId)) return
		if (!ev.isLocal && STATE.accessToken) {
			const res = await fetch(
				`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(ev.calendarId)}/events/${encodeURIComponent(ev.id)}`,
				{ method: 'DELETE', headers: { Authorization: `Bearer ${STATE.accessToken}` } },
			)
			if (!res.ok && res.status !== 404) {
				Effects.setBanner(`Błąd usuwania w Google Calendar (HTTP ${res.status}).`, true)
				return
			}
			Google.invalidateSyncCache(ev.calendarId)
		}
		STATE.events = STATE.events.filter((e) => e.id !== ev.id)
		Effects.saveSettings()
		Grid.renderGrid()
		Effects.setBanner(`Usunięto: ${ev.title}`)
	},

	// @b Save event from modal
	//------------------------
	async saveEventFromModal() {
		const value = (id) => document.getElementById(id).value
		const calId = value('evCalendar')
		const cal = STATE.calendars.find((c) => c.id === calId)
		if (!cal || Logic.isCalendarReadonly(calId)) return
		const title = value('evTitle').trim()
		const startDate = value('evStart')
		const endDate = value('evEnd') || startDate
		if (!title || !startDate) return Effects.setBanner('Podaj tytuł i datę rozpoczęcia.', true)
		const isAllDay = document.getElementById('evAllDay').checked
		let start = startDate
		let end = endDate
		if (!isAllDay) {
			start = `${startDate}T${value('evStartTime') || '09:00'}:00`
			end = `${endDate}T${value('evEndTime') || '10:00'}:00`
		}
		if (isAllDay ? end < start : end <= start) return Effects.setBanner('Koniec musi być po początku.', true)
		if (isAllDay) {
			const d = Pure.parseLocalDate(endDate)
			end = Pure.formatDateInput(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1))
		}

		const existing = STATE.editingEventId ? STATE.events.find((e) => e.id === STATE.editingEventId) : null
		if (existing && Logic.isCalendarReadonly(existing.calendarId)) return
		const source = existing ? { ...existing } : null
		const isLocal = Boolean(cal.isLocal)
		if ((!isLocal || (source && !source.isLocal)) && !STATE.accessToken) {
			return Effects.setBanner('Połącz Google, aby zapisać to wydarzenie.', true)
		}
		const ev = { ...(source || { id: 'local-' + Date.now() }), calendarId: calId, isLocal, title, isAllDay, start, end }
		document.getElementById('eventModal').classList.remove('modal-backdrop--open')

		const changed = source && source.calendarId !== calId
		if (!isLocal) {
			if (changed && !source.isLocal) {
				const res = await fetch(
					`${Pure.eventsUrl(source.calendarId)}/${encodeURIComponent(source.id)}/move?destination=${encodeURIComponent(calId)}`,
					{ method: 'POST', headers: { Authorization: `Bearer ${STATE.accessToken}` } },
				)
				if (!res.ok) return Effects.setBanner(`Nie udało się przenieść wydarzenia (HTTP ${res.status}).`, true)
				existing.calendarId = calId
				Google.invalidateSyncCache(source.calendarId)
			}
			const method = source && !source.isLocal ? 'PATCH' : 'POST'
			if (!(await Google.pushEventToGoogle(ev, method))) return
		} else if (source && !source.isLocal) {
			// Google -> lokalny: najpierw kopia, potem usunięcie z Google
			ev.id = 'local-' + Date.now()
			const res = await fetch(`${Pure.eventsUrl(source.calendarId)}/${encodeURIComponent(source.id)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${STATE.accessToken}` },
			})
			if (!res.ok && res.status !== 404)
				return Effects.setBanner(`Nie udało się przenieść wydarzenia (HTTP ${res.status}).`, true)
			Google.invalidateSyncCache(source.calendarId)
		}

		const index = STATE.events.indexOf(existing)
		if (index >= 0) STATE.events[index] = ev
		else STATE.events.push(ev)
		Effects.saveSettings()
		Grid.renderGrid()
		Effects.setBanner(`Zapisano: ${title}`)
	},
}
//#endregion
//========================
//#region @r HANDLERS
//========================
const Handlers = {
	// @b Finish touch month pan
	//------------------------
	finishTouchMonthPan(e) {
		if (!STATE.touchCandidate) return
		const wasActive = STATE.touchCandidate.active
		const lastX = e.changedTouches?.[0]?.clientX ?? STATE.touchCandidate.startX
		STATE.touchCandidate = null
		if (wasActive) {
			Grid.finishMonthPan(lastX)
		}
	},

	// @b Handle google button click
	//------------------------
	async handleGoogleButtonClick() {
		if (STATE.isSyncing) return
		if (STATE.accessToken) {
			await Google.syncGoogleCalendars({ force: true })
		} else {
			Google.connectGoogle()
		}
	},
}
//#endregion
//========================
//#region @r LISTENERS
//========================
const Listeners = {
	init: () => {
		$.moreDropdown.addEventListener('click', (e) => {
			const btn = e.target.closest('button')
			if (!btn || btn.closest('.seg-group') || btn.closest('.dropdown__actions') || btn.id === 'searchClearBtn') return
			requestAnimationFrame(() => {
				$.moreDropdown.open = false
			})
		})

		$.gridViewport.addEventListener(
			'touchstart',
			(e) => {
				if (window.innerWidth > 760) return
				if (e.touches.length !== 1) return
				if (document.querySelector('.modal-backdrop--open') || document.querySelector('details.dropdown[open]')) return
				const t = e.touches[0]
				STATE.touchCandidate = { startX: t.clientX, startY: t.clientY, active: false }
			},
			{ passive: true },
		)

		$.gridViewport.addEventListener(
			'touchmove',
			(e) => {
				if (!STATE.touchCandidate || e.touches.length !== 1) return
				const t = e.touches[0]
				const dx = t.clientX - STATE.touchCandidate.startX
				const dy = t.clientY - STATE.touchCandidate.startY

				if (!STATE.touchCandidate.active) {
					if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx)) {
						STATE.touchCandidate = null
						return
					}
					if (Math.abs(dx) >= CONFIG.touchPanThreshold && Math.abs(dx) > Math.abs(dy) * 1.35) {
						STATE.touchCandidate.active = true
						Grid.beginMonthPan(STATE.touchCandidate.startX, true)
					}
				}

				if (STATE.touchCandidate && STATE.touchCandidate.active) {
					Grid.updateMonthPan(t.clientX)
				}
			},
			{ passive: true },
		)

		$.gridViewport.addEventListener('touchend', Handlers.finishTouchMonthPan, { passive: true })

		$.gridViewport.addEventListener('touchcancel', Handlers.finishTouchMonthPan, { passive: true })

		window.addEventListener('mousemove', (e) => {
			if (STATE.monthPanDrag) {
				Grid.updateMonthPan(e.clientX)
			}
		})

		window.addEventListener('mouseup', (e) => {
			if (STATE.monthPanDrag) {
				Grid.finishMonthPan(e.clientX)
				return
			}

			if (!STATE.selectDrag) return
			const s =
				STATE.selectDrag.startDate <= STATE.selectDrag.endDate ? STATE.selectDrag.startDate : STATE.selectDrag.endDate
			const eDate =
				STATE.selectDrag.startDate <= STATE.selectDrag.endDate ? STATE.selectDrag.endDate : STATE.selectDrag.startDate
			STATE.selectDrag = null
			Grid.clearSelectionHighlight()
			Modal.openEventModal(null, s, eDate)
		})

		document.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				if (Grid.cancelSelectionDrag()) {
					e.preventDefault()
					return
				}
				const confirmModal = document.getElementById('confirmDeleteModal')
				if (confirmModal.classList.contains('modal-backdrop--open')) {
					STATE.pendingDeleteEvent = null
					confirmModal.classList.remove('modal-backdrop--open')
					e.preventDefault()
					return
				}
				const openModal = document.querySelector('.modal-backdrop--open')
				if (openModal) {
					openModal.classList.remove('modal-backdrop--open')
					e.preventDefault()
					return
				}
			}
			if (document.querySelector('.modal-backdrop--open')) return
			const active = document.activeElement
			if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return
			if (e.key === 'ArrowLeft') {
				e.preventDefault()
				Logic.stepRange(-1)
			} else if (e.key === 'ArrowRight') {
				e.preventDefault()
				Logic.stepRange(1)
			}
		})

		document.getElementById('prevRangeBtn').addEventListener('click', () => Logic.stepRange(-1))

		document.getElementById('nextRangeBtn').addEventListener('click', () => Logic.stepRange(1))

		document.getElementById('todayBtn').addEventListener('click', () => {
			const d = new Date()
			STATE.year = d.getFullYear()
			STATE.startMonth = d.getMonth()
			STATE.yearWindowStartMonth = 0
			Grid.renderGrid()
			if (STATE.accessToken) Google.syncGoogleCalendars()
		})

		$.monthsCountSelect.addEventListener('change', (e) => {
			STATE.monthsCount = e.target.value
			Effects.saveSettings()
			if (STATE.monthsCount === 'year') STATE.yearWindowStartMonth = 0
			Effects.syncSegmentedUI()
			Grid.renderGrid()
			if (STATE.accessToken) Google.syncGoogleCalendars()
		})

		$.monthsCountSelect.addEventListener(
			'wheel',
			(e) => {
				e.preventDefault()
				const dir = e.deltaY > 0 ? 1 : -1
				const nextIdx = Math.max(
					0,
					Math.min($.monthsCountSelect.options.length - 1, $.monthsCountSelect.selectedIndex + dir),
				)
				if (nextIdx !== $.monthsCountSelect.selectedIndex) {
					$.monthsCountSelect.selectedIndex = nextIdx
					$.monthsCountSelect.dispatchEvent(new Event('change'))
				}
			},
			{ passive: false },
		)

		document.getElementById('selectAllCalsBtn').addEventListener('click', () => {
			STATE.hiddenCalendars.clear()
			Effects.saveSettings()
			Grid.renderFilters()
			Grid.renderGrid()
		})

		document.getElementById('clearAllCalsBtn').addEventListener('click', () => {
			STATE.calendars.forEach((c) => STATE.hiddenCalendars.add(c.id))
			Effects.saveSettings()
			Grid.renderFilters()
			Grid.renderGrid()
		})

		document.addEventListener('click', (e) => {
			document.querySelectorAll('details.dropdown[open]').forEach((dd) => {
				if (!dd.contains(e.target)) dd.open = false
			})
		})

		document.querySelectorAll('[data-layout]').forEach((btn) => {
			btn.addEventListener('click', () => {
				STATE.layout = btn.dataset.layout
				Effects.saveSettings()
				Effects.syncSegmentedUI()
				Grid.renderGrid()
			})
		})

		document.querySelectorAll('[data-duration]').forEach((btn) => {
			btn.addEventListener('click', () => {
				STATE.filter = btn.dataset.duration
				Effects.saveSettings()
				Effects.syncSegmentedUI()
				Grid.renderGrid()
			})
		})

		$.searchInput.addEventListener('input', (e) => {
			STATE.search = e.target.value
			Effects.syncSearchClearButton()
			Grid.renderGrid()
		})

		$.searchClearBtn.addEventListener('click', () => {
			$.searchInput.value = ''
			STATE.search = ''
			Effects.syncSearchClearButton()
			Grid.renderGrid()
			$.searchInput.focus()
		})

		document
			.getElementById('cancelEventBtn')
			.addEventListener('click', () => document.getElementById('eventModal').classList.remove('modal-backdrop--open'))

		document.getElementById('saveEventBtn').addEventListener('click', Logic.saveEventFromModal)

		document.getElementById('evAllDay').addEventListener('change', Modal.syncTimeFields)

		document.getElementById('deleteEventBtn').addEventListener('click', () => {
			const ev = STATE.events.find((e) => e.id === STATE.editingEventId)
			if (ev) Modal.openConfirmDeleteModal(ev)
		})

		document.getElementById('cancelDeleteBtn').addEventListener('click', () => {
			STATE.pendingDeleteEvent = null
			document.getElementById('confirmDeleteModal').classList.remove('modal-backdrop--open')
		})

		document.getElementById('confirmDeleteBtn').addEventListener('click', async () => {
			const ev = STATE.pendingDeleteEvent
			STATE.pendingDeleteEvent = null
			document.getElementById('confirmDeleteModal').classList.remove('modal-backdrop--open')
			document.getElementById('eventModal').classList.remove('modal-backdrop--open')
			await Logic.executeDelete(ev)
		})

		$.authButtons.forEach((btn) => btn.addEventListener('click', Handlers.handleGoogleButtonClick))

		$.disconnectGoogleBtn.addEventListener('click', () => {
			Google.disconnectGoogle()
			document.getElementById('settingsModal').classList.remove('modal-backdrop--open')
		})

		document.getElementById('settingsBtn').addEventListener('click', Modal.openSettingsModal)

		document
			.getElementById('closeSettingsBtn')
			.addEventListener('click', () =>
				document.getElementById('settingsModal').classList.remove('modal-backdrop--open'),
			)

		document.getElementById('saveSettingsBtn').addEventListener('click', () => {
			STATE.clientId = document.getElementById('clientIdInput').value.trim()
			STATE.readonly = document.getElementById('readonlyScopeCheckbox').checked
			Storage.set(CONFIG.storage.client, { id: STATE.clientId, readonly: STATE.readonly })
			document.getElementById('settingsModal').classList.remove('modal-backdrop--open')
			Grid.renderFilters()
			Grid.renderGrid()
			Effects.setBanner('Zapisano konfigurację Google.')
			if (STATE.clientId && !STATE.accessToken) Google.connectGoogle()
		})

		const gridResizeObserver = new ResizeObserver(() => Grid.renderGrid())

		gridResizeObserver.observe($.gridViewport)

		$.moreMenu.addEventListener(
			'touchstart',
			(e) => {
				STATE.menuSwipe = null
				if (window.innerWidth > 760 || e.touches.length !== 1) return
				// jeśli coś pod palcem można jeszcze przewinąć w dół, gest służy do przewijania
				for (let el = e.target; el && el !== $.moreDropdown; el = el.parentElement) {
					const scrollable = /auto|scroll/.test(getComputedStyle(el).overflowY)
					if (scrollable && el.scrollHeight - el.clientHeight - el.scrollTop > 1) return
				}
				STATE.menuSwipe = { x: e.touches[0].clientX, y: e.touches[0].clientY }
			},
			{ passive: true },
		)

		$.moreMenu.addEventListener(
			'touchend',
			(e) => {
				if (!STATE.menuSwipe) return
				const dx = e.changedTouches[0].clientX - STATE.menuSwipe.x
				const dy = e.changedTouches[0].clientY - STATE.menuSwipe.y
				STATE.menuSwipe = null
				if (dy < -50 && Math.abs(dy) > Math.abs(dx) * 1.3) {
					document.activeElement?.blur()
					$.moreDropdown.open = false
				}
			},
			{ passive: true },
		)
	},
}
//#endregion
//========================
//#region @r APP
//========================
const App = {
	init: () => {
		Listeners.init()

		$.monthsCountSelect.value = STATE.monthsCount

		Effects.syncSearchClearButton()
		Effects.syncSegmentedUI()
		Effects.loadSettings()
		Grid.renderFilters()
		Grid.renderGrid()
		const cachedToken = Google.loadTokenCache()

		if (cachedToken) {
			STATE.accessToken = cachedToken
			Effects.setGoogleSyncingState(false)
			Google.syncGoogleCalendars({ force: true })
		} else {
			Effects.setGoogleSyncingState(false)
			if (STATE.clientId) {
				Effects.setBanner('Kliknij „Połącz Google”, aby odświeżyć token.')
			}
		}
	},
}

App.init()
//#endregion
