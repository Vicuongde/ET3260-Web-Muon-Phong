const form = document.getElementById('room-search');
const pageHeading = document.getElementById('search-page-heading') || document.querySelector('.search-content h1');
const pageSubtitle = document.getElementById('search-page-subtitle') || document.querySelector('.search-demo-note');
const dateInput = document.getElementById('date');
const buildingSelect = document.getElementById('building');
const floorSelect = document.getElementById('floor');
const roomSelect = document.getElementById('room-select');
const capacitySelect = document.getElementById('capacity-filter');
const slotSelect = document.getElementById('search-slot');
const codeInput = document.getElementById('room-code');
const codeDatalist = document.getElementById('room-code-list');
const roomCodeHint = document.getElementById('room-code-hint');
const resetButton = document.getElementById('reset-filters');
const searchButton = form.querySelector('button[type="submit"]');
const guideBox = document.getElementById('search-guide');
const statusMessage = document.getElementById('room-status');
const cardsContainer = document.getElementById('room-cards');
const bookingModePanel = document.getElementById('booking-mode-panel');
const bookingModeToggle = document.getElementById('booking-mode-toggle');
const bookingModeHint = document.getElementById('booking-mode-hint');
const quickDateSection = document.getElementById('quick-date-section');
const quickDatePills = document.getElementById('quick-date-pills');
const exceptionToggleRow = document.getElementById('exception-toggle-row');
const exceptionCheckbox = document.getElementById('exception-checkbox');
const exceptionCheckboxText = document.getElementById('exception-checkbox-text');
const exceptionWarningBanner = document.getElementById('exception-warning-banner');
const dateClampNote = document.getElementById('date-clamp-note');
const cartNoticeAlert = document.getElementById('cart-notice-alert');
const paginationBar = document.getElementById('room-pagination');
const paginationInfo = document.getElementById('room-pagination-info');
const loadMoreBtn = document.getElementById('room-load-more');
const showAllBtn = document.getElementById('room-show-all');

// Quick-booking modal elements
const qbModal = document.getElementById('quick-booking-modal');
const qbTitle = document.getElementById('quick-booking-title');
const qbPriorityBadge = document.getElementById('qb-priority-badge');
const qbPriorityWarning = document.getElementById('qb-priority-warning');
const qbForm = document.getElementById('quick-booking-form');
const qbSingleFields = document.getElementById('qb-single-fields');
const qbMultiFields = document.getElementById('qb-multi-fields');
const qbMultiList = document.getElementById('qb-multi-list');
const qbRoom = document.getElementById('qb-room');
const qbDateDisplay = document.getElementById('qb-date-display');
const qbDate = document.getElementById('qb-date');
const qbSlotDisplay = document.getElementById('qb-slot-display');
const qbSlot = document.getElementById('qb-slot');
const qbFullName = document.getElementById('qb-fullname');
const qbPhone = document.getElementById('qb-phone');
const qbEmail = document.getElementById('qb-email');
const qbUnit = document.getElementById('qb-unit');
const qbPurpose = document.getElementById('qb-purpose');
const qbCaptchaImage = document.getElementById('qb-captcha-image');
const qbCaptchaRefresh = document.getElementById('qb-captcha-refresh');
const qbCaptchaId = document.getElementById('qb-captcha-id');
const qbCaptchaCode = document.getElementById('qb-captcha-code');
const qbWarning = document.getElementById('qb-warning');
const qbUnverifiedBanner = document.getElementById('qb-unverified-banner');
const qbError = document.getElementById('qb-error');
const qbSubmit = document.getElementById('qb-submit');
const qbCancel = document.getElementById('qb-cancel');

// Floating multi-selection bar elements
const multiBar = document.getElementById('multi-selection-bar');
const multiCount = document.getElementById('multi-selection-count');
const multiSummary = document.getElementById('multi-selection-summary');
const multiClearBtn = document.getElementById('multi-selection-clear');
const multiSubmitBtn = document.getElementById('multi-selection-submit');

// Success modal elements
const successModal = document.getElementById('search-success-modal');
const successSubtitle = document.getElementById('search-success-subtitle');
const successSummary = document.getElementById('search-success-summary');
const successWarning = document.getElementById('search-success-warning');
const successViewBtn = document.getElementById('search-success-view');
const successCloseBtn = document.getElementById('search-success-close');

const vnTodayFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
});

let catalogRooms = [];
let currentUser = null;
let scheduleRequest;
let hasSearched = false;
const selectedSlots = new Map();
const expandedShiftKeys = new Set();
let activeModalItems = [];
let activeModalBookingMode = 'MOT_PHONG';
let bookingMode = 'MOT_PHONG'; // Mặc định 1 phòng ngay khi mở trang
let exceptionUnlocked = false;
let bookingPolicy = null;
const ROOM_PAGE_SIZE = 24;
let currentMatchedRooms = [];
let currentSearchDate = '';
let currentSlotFilter = '';
let renderedRoomCount = 0;
let cooldownTimerId = null;
let cooldownRemaining = 0;

const MSG_SINGLE_FAR_WARNING = 'Khung sau 1 tuần ưu tiên xếp cho đơn nhiều phòng/lịch thi; đơn lẻ sẽ được xét sau và có thể bị điều chuyển.';
const MSG_MULTI_ROOM_MIN = 'Chế độ nhiều phòng yêu cầu chọn ít nhất 2 phòng khác nhau. Vui lòng chọn thêm phòng khác hoặc chuyển sang chế độ 1 phòng.';

const TITLE_APPLICANT = 'Tra cứu phòng & Đăng ký - Hệ thống mượn phòng học';
const H1_APPLICANT = 'Tra cứu phòng & Đăng ký';
const SUBTITLE_APPLICANT = 'Chọn số lượng phòng cần mượn, chọn ngày và lọc theo Tòa, Tầng, Phòng, Sức chứa hoặc Ca sử dụng để tra cứu từng tiết.';
const TITLE_STAFF = 'Tra cứu phòng - Hệ thống mượn phòng học';
const H1_STAFF = 'Tra cứu phòng';
const SUBTITLE_STAFF = 'Chọn ngày và lọc theo Tòa, Tầng, Phòng, Sức chứa hoặc Ca sử dụng để tra cứu từng tiết.';

function readCachedRoleIsStaff() {
    try {
        const raw = sessionStorage.getItem('et3260_nav_session');
        if (!raw) return false;
        const cached = JSON.parse(raw);
        return Boolean(cached && (cached.role === 'staff' || cached.role === 'QUAN_LY'));
    } catch {
        return false;
    }
}

function applyRolePageHeader(isStaff) {
    document.title = isStaff ? TITLE_STAFF : TITLE_APPLICANT;
    if (pageHeading) pageHeading.textContent = isStaff ? H1_STAFF : H1_APPLICANT;
    if (pageSubtitle) pageSubtitle.textContent = isStaff ? SUBTITLE_STAFF : SUBTITLE_APPLICANT;
}

// Áp dụng sớm từ cache sessionStorage để tránh nhấp nháy tiêu đề/mô tả khi Cán bộ mở trang.
if (readCachedRoleIsStaff()) {
    applyRolePageHeader(true);
    if (bookingModePanel) bookingModePanel.hidden = true;
    if (quickDateSection) quickDateSection.hidden = true;
}

const formatDateVN = iso => iso ? iso.split('-').reverse().join('/') : '';
const formatShortDateVN = iso => {
    if (!iso) return '';
    const [, m, d] = iso.split('-');
    return `${d}/${m}`;
};
const WEEKDAY_VN = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
function weekdayLabelVN(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return WEEKDAY_VN[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
const getTodayVN = () => bookingPolicy?.today || vnTodayFormatter.format(new Date());
function addDaysIso(baseIso, offset) {
    const [y, m, d] = baseIso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + offset));
    const yy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}
function diffDaysFromToday(dateStr, todayStr = getTodayVN()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return NaN;
    const [y, m, d] = dateStr.split('-').map(Number);
    const [ty, tm, td] = todayStr.split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
}
function getMultiRushWarning() {
    const phone = bookingPolicy?.hotlinePhone || '02838295299';
    const email = bookingPolicy?.hotlineEmail || 'khdtkt@ueh.edu.vn';
    return `Đơn đặt nhiều phòng gấp trong vòng 7 ngày (0–6 ngày) sẽ được xếp mức Đặt gấp — Ưu tiên thấp. Nếu cần xử lý khẩn, vui lòng liên hệ trực tiếp Phòng KHĐT-KT (${phone} / ${email}).`;
}
function getSingleDefaultDate() {
    if (bookingPolicy?.singleNearDefaultDate) return bookingPolicy.singleNearDefaultDate;
    const today = getTodayVN();
    const lastStarted = Date.parse(`${today}T19:30:00+07:00`) <= Date.now();
    return lastStarted ? addDaysIso(today, 1) : today;
}
function isTodayAllEnded() {
    if (typeof bookingPolicy?.lastPeriodStartedToday === 'boolean') return bookingPolicy.lastPeriodStartedToday;
    const today = getTodayVN();
    return Date.parse(`${today}T19:30:00+07:00`) <= Date.now();
}

const shiftAccordionKey = (roomCode, date, slotCode) => `${roomCode}|${date}|${slotCode}`;
const periodSelectionKey = (roomCode, date, slotCode, periodCode) => `${roomCode}|${date}|${slotCode}|${periodCode}`;
const isStaffUser = () => Boolean(currentUser && (currentUser.role === 'staff' || currentUser.role === 'QUAN_LY'));
const isApplicantUser = () => Boolean(currentUser && !isStaffUser());

function showCartNotice(message) {
    if (!cartNoticeAlert) return;
    if (!message) {
        cartNoticeAlert.textContent = '';
        cartNoticeAlert.hidden = true;
        return;
    }
    cartNoticeAlert.textContent = message;
    cartNoticeAlert.hidden = false;
    cartNoticeAlert.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function getDateRangeError() {
    return '';
}

function showDateClampNote(text) {
    if (!dateClampNote) return;
    dateClampNote.textContent = text || '';
    dateClampNote.hidden = !text;
}

function getAllowedDateBounds() {
    const today = getTodayVN();
    const maxSched = bookingPolicy?.maxScheduleDate || addDaysIso(today, 28);
    if (isStaffUser() || !bookingMode) {
        return { min: '0001-01-01', max: '9999-12-31' };
    }
    if (bookingMode === 'MOT_PHONG') {
        return {
            min: today,
            max: exceptionUnlocked ? maxSched : (bookingPolicy?.singleNearMaxDate || addDaysIso(today, 6))
        };
    }
    return {
        min: exceptionUnlocked ? today : (bookingPolicy?.multiPlannedMinDate || addDaysIso(today, 7)),
        max: maxSched
    };
}

function renderQuickDatePills() {
    if (!quickDatePills || isStaffUser() || !bookingMode) return;
    const today = getTodayVN();
    const todayEnded = isTodayAllEnded();
    const startOffset = bookingMode === 'NHIEU_PHONG' ? (exceptionUnlocked ? 0 : 7) : 0;
    const count = bookingMode === 'NHIEU_PHONG' && exceptionUnlocked ? 14 : 7;

    quickDatePills.replaceChildren();
    for (let i = 0; i < count; i++) {
        const offset = startOffset + i;
        const iso = addDaysIso(today, offset);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-date-pill';
        btn.dataset.date = iso;
        btn.textContent = `${weekdayLabelVN(iso)} ${formatShortDateVN(iso)}`;

        if (iso === dateInput.value) btn.classList.add('is-active');
        if (offset === 0 && todayEnded) {
            btn.classList.add('is-muted');
            btn.title = 'Đã quá giờ mọi ca hôm nay';
        }
        btn.addEventListener('click', () => {
            dateInput.value = iso;
            showDateClampNote('');
            renderQuickDatePills();
            updateExceptionUI();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        quickDatePills.append(btn);
    }
}

function updateExceptionUI() {
    if (isStaffUser()) {
        if (quickDateSection) quickDateSection.hidden = true;
        return;
    }
    if (quickDateSection) quickDateSection.hidden = false;

    const today = getTodayVN();
    const singleMax = bookingPolicy?.singleNearMaxDate || addDaysIso(today, 6);
    const multiMin = bookingPolicy?.multiPlannedMinDate || addDaysIso(today, 7);

    if (bookingModeHint) {
        if (bookingMode === 'NHIEU_PHONG' && !exceptionUnlocked) {
            bookingModeHint.textContent = `✓ Khung kế hoạch lớn (từ ${formatDateVN(multiMin)} trở đi) — đơn nhiều phòng nhận mức Ưu tiên cao • Kế hoạch lớn.`;
            bookingModeHint.classList.add('is-planned');
        } else if (bookingMode === 'NHIEU_PHONG') {
            bookingModeHint.textContent = `Chế độ Nhiều phòng (≥ 2 phòng) • Đang mở khung đặt gấp trong vòng 7 ngày.`;
            bookingModeHint.classList.remove('is-planned');
        } else {
            bookingModeHint.textContent = `Khung chuẩn: ${formatDateVN(today)} – ${formatDateVN(singleMax)} (trong tuần) • Chọn các tiết/ca trong cùng 1 phòng.`;
            bookingModeHint.classList.remove('is-planned');
        }
    }

    if (exceptionToggleRow && exceptionCheckbox && exceptionCheckboxText) {
        exceptionToggleRow.hidden = false;
        exceptionCheckbox.checked = exceptionUnlocked;
        exceptionCheckboxText.textContent = bookingMode === 'MOT_PHONG'
            ? `Cần đặt xa hơn (từ ${formatDateVN(multiMin)} trở đi — đơn lẻ sẽ xét sau đơn nhiều phòng)`
            : `Cần mượn gấp trong vòng 7 ngày (${formatDateVN(today)} – ${formatDateVN(singleMax)} — xếp mức Đặt gấp, ưu tiên thấp)`;
    }

    if (exceptionWarningBanner) {
        if (exceptionUnlocked) {
            exceptionWarningBanner.textContent = bookingMode === 'MOT_PHONG'
                ? MSG_SINGLE_FAR_WARNING
                : getMultiRushWarning();
            exceptionWarningBanner.className = `exception-warning-banner ${bookingMode === 'NHIEU_PHONG' ? 'is-rush' : 'is-far'}`;
            exceptionWarningBanner.hidden = false;
        } else {
            exceptionWarningBanner.textContent = '';
            exceptionWarningBanner.hidden = true;
        }
    }
}

function applyDateBoundsAndClamp(resetToDefault = false) {
    const bounds = getAllowedDateBounds();
    dateInput.min = bounds.min;
    dateInput.max = bounds.max;
    if (isStaffUser() || !bookingMode) {
        showDateClampNote('');
        return;
    }
    const today = getTodayVN();
    if (resetToDefault || !dateInput.value) {
        dateInput.value = bookingMode === 'NHIEU_PHONG'
            ? (bookingPolicy?.multiPlannedMinDate || addDaysIso(today, 7))
            : getSingleDefaultDate();
        showDateClampNote('');
        return;
    }
    if (dateInput.value < bounds.min) {
        dateInput.value = bounds.min;
        showDateClampNote(`Ngày đã được điều chỉnh về mốc sớm nhất hợp lệ (${formatDateVN(bounds.min)}).`);
    } else if (dateInput.value > bounds.max) {
        dateInput.value = bounds.max;
        showDateClampNote(`Ngày đã được điều chỉnh về mốc xa nhất hợp lệ (${formatDateVN(bounds.max)}).`);
    } else {
        showDateClampNote('');
    }
}

function updateBookingModeUI() {
    if (isStaffUser()) {
        if (bookingModePanel) bookingModePanel.hidden = true;
        if (quickDateSection) quickDateSection.hidden = true;
        applyDateBoundsAndClamp(false);
        return;
    }

    if (bookingModePanel) bookingModePanel.hidden = false;
    if (bookingModeToggle) {
        for (const btn of bookingModeToggle.querySelectorAll('.mode-toggle-btn')) {
            const active = btn.dataset.mode === bookingMode;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        }
    }
    updateExceptionUI();
    renderQuickDatePills();
}

function clearAllSelections() {
    selectedSlots.clear();
    updateSelectionBar();
    cardsContainer.querySelectorAll('.slot-select-btn.is-selected').forEach(btn => {
        btn.classList.remove('is-selected');
        btn.textContent = '+ Chọn cả ca';
    });
    cardsContainer.querySelectorAll('.period-select-btn.is-selected').forEach(btn => {
        btn.classList.remove('is-selected');
        btn.textContent = '+ Chọn';
    });
}

async function selectStep1Mode(nextMode, optionsArg = {}) {
    if (isStaffUser()) return;
    if (!optionsArg.force && nextMode === bookingMode) return;

    const items = [...selectedSlots.values()];
    const today = getTodayVN();
    const singleMax = bookingPolicy?.singleNearMaxDate || addDaysIso(today, 6);
    const multiMin = bookingPolicy?.multiPlannedMinDate || addDaysIso(today, 7);

    if (items.length > 0 && nextMode !== bookingMode) {
        if (nextMode === 'NHIEU_PHONG') {
            const hasWithinWeek = items.some(item => diffDaysFromToday(item.date, today) < 7);
            if (hasWithinWeek) {
                const ok = window.confirm(`Đổi sang chế độ Nhiều phòng sẽ xóa các mục trong tuần đã chọn và chuyển sang khung ngày kế hoạch (từ ${formatDateVN(multiMin)} trở đi). Bạn có muốn tiếp tục?`);
                if (!ok) return;
                clearAllSelections();
            }
        } else {
            const distinctRooms = new Set(items.map(i => i.roomCode));
            const hasAfterWeek = items.some(item => diffDaysFromToday(item.date, today) >= 7);
            if (distinctRooms.size >= 2 || hasAfterWeek) {
                const ok = window.confirm(`Đổi sang chế độ 1 phòng sẽ xóa các mục không phù hợp trong danh sách đã chọn và đặt lại khung ngày trong tuần (${formatDateVN(today)} – ${formatDateVN(singleMax)}). Bạn có muốn tiếp tục?`);
                if (!ok) return;
                clearAllSelections();
            }
        }
    }

    bookingMode = nextMode;
    exceptionUnlocked = Boolean(optionsArg.unlockException);
    showCartNotice('');

    if (optionsArg.preserveDate && dateInput.value) {
        applyDateBoundsAndClamp(false);
    } else {
        applyDateBoundsAndClamp(true);
    }

    updateBookingModeUI();
    updateSelectionBar();
    if (hasSearched && hasAnyFilterSelected()) {
        await performSearch();
    }
}

function previewOrderPriority(items) {
    const distinctRooms = new Set(items.map(i => i.roomCode));
    const isMultiRoom = distinctRooms.size >= 2;
    const today = getTodayVN();
    const leads = items.map(i => diffDaysFromToday(i.date, today)).filter(n => !Number.isNaN(n));
    const minLead = leads.length ? Math.min(...leads) : 0;
    const maxLead = leads.length ? Math.max(...leads) : 0;

    if (isMultiRoom && minLead >= 7) {
        return { tier: 5, label: 'Ưu tiên cao • Kế hoạch lớn', badgeClass: 'tier-5', warning: null };
    }
    if (isMultiRoom && minLead < 7) {
        return { tier: 1, label: 'Đặt gấp • Ưu tiên thấp', badgeClass: 'tier-1', warning: getMultiRushWarning() };
    }
    if (!isMultiRoom && maxLead >= 7) {
        return { tier: 2, label: 'Ưu tiên thường • Đặt xa (xét sau)', badgeClass: 'tier-2', warning: MSG_SINGLE_FAR_WARNING };
    }
    return { tier: 3, label: 'Ưu tiên thường', badgeClass: 'tier-3', warning: null };
}

function summarizeSelectedPeriods(items) {
    const groups = new Map();
    for (const item of items) {
        const key = `${item.roomCode}|${item.date}|${item.slotCode}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                roomCode: item.roomCode,
                date: item.date,
                slotCode: item.slotCode,
                slotName: item.slotName,
                slotStartTime: item.slotStartTime || item.startTime,
                slotEndTime: item.slotEndTime || item.endTime,
                totalPeriods: item.totalPeriods || 0,
                periods: []
            };
            groups.set(key, group);
        }
        group.periods.push(item);
    }

    return [...groups.values()].map(group => {
        const sorted = [...group.periods].sort((a, b) => (a.periodNumber ?? 0) - (b.periodNumber ?? 0));
        const isWholeShift = group.totalPeriods > 0 && sorted.length === group.totalPeriods;
        if (isWholeShift) {
            const first = sorted[0];
            const last = sorted[sorted.length - 1];
            const timeRange = `${first.startTime}–${last.endTime}`;
            return {
                ...group,
                sortedPeriods: sorted,
                isWholeShift: true,
                periodLabel: `Cả ca (Tiết ${first.periodNumber}–${last.periodNumber} • ${timeRange})`,
                shortLabel: `Cả ca (Tiết ${first.periodNumber}–${last.periodNumber})`
            };
        }
        const runs = [];
        for (const p of sorted) {
            const prev = runs[runs.length - 1];
            if (prev && p.periodNumber === prev[prev.length - 1].periodNumber + 1) {
                prev.push(p);
            } else {
                runs.push([p]);
            }
        }
        const numText = runs.map(run =>
            run.length === 1 ? `${run[0].periodNumber}` : `${run[0].periodNumber}–${run[run.length - 1].periodNumber}`
        ).join(', ');
        const timeRange = runs.map(run => `${run[0].startTime}–${run[run.length - 1].endTime}`).join(', ');
        return {
            ...group,
            sortedPeriods: sorted,
            isWholeShift: false,
            periodLabel: `Tiết ${numText} (${timeRange})`,
            shortLabel: `Tiết ${numText}`
        };
    });
}

function updateSelectionBar() {
    if (!multiBar) return;
    const items = [...selectedSlots.values()];
    if (!items.length) {
        multiBar.hidden = true;
        document.body.classList.remove('has-selection-bar');
        return;
    }
    const grouped = summarizeSelectedPeriods(items);
    const distinctRooms = new Set(items.map(i => i.roomCode));
    const previewPrio = previewOrderPriority(items);
    if (bookingMode === 'NHIEU_PHONG') {
        const roomBadge = distinctRooms.size < 2
            ? `${distinctRooms.size}/2 phòng (cần thêm ${2 - distinctRooms.size} phòng)`
            : `${distinctRooms.size} phòng • ${previewPrio.tier === 5 ? 'Ưu tiên cao (Kế hoạch lớn)' : 'Đặt gấp (Ưu tiên thấp)'}`;
        multiCount.textContent = `Đã chọn: ${items.length} tiết • ${roomBadge}`;
    } else {
        multiCount.textContent = `Đã chọn: ${items.length} tiết • ${distinctRooms.size} phòng (${grouped.length} khung ca):`;
    }
    const preview = grouped.slice(0, 3)
        .map(g => `${g.roomCode} • ${formatDateVN(g.date)} • ${g.slotName} (${g.shortLabel})`)
        .join(', ');
    multiSummary.textContent = grouped.length > 3 ? `${preview} và +${grouped.length - 3} khung khác` : preview;
    multiBar.hidden = false;
    document.body.classList.add('has-selection-bar');
}

function syncShiftSelectionButtons(roomCode, date, slotCode, periodStatuses) {
    const bookablePeriods = (periodStatuses || []).filter(p => p.bookable);
    const allSelected = bookablePeriods.length > 0
        && bookablePeriods.every(p => selectedSlots.has(periodSelectionKey(roomCode, date, slotCode, p.code)));

    const shiftBtn = cardsContainer.querySelector(
        `.slot-select-btn[data-shift-key="${CSS.escape(shiftAccordionKey(roomCode, date, slotCode))}"]`
    );
    if (shiftBtn) {
        shiftBtn.classList.toggle('is-selected', allSelected);
        shiftBtn.textContent = allSelected ? '✓ Đã chọn cả ca' : '+ Chọn cả ca';
    }
    for (const p of bookablePeriods) {
        const key = periodSelectionKey(roomCode, date, slotCode, p.code);
        const pBtn = cardsContainer.querySelector(`.period-select-btn[data-period-key="${CSS.escape(key)}"]`);
        if (pBtn) {
            const isSel = selectedSlots.has(key);
            pBtn.classList.toggle('is-selected', isSel);
            pBtn.textContent = isSel ? '✓ Đã chọn' : '+ Chọn';
        }
    }
}

function checkSingleRoomCartRule(roomCode) {
    if (bookingMode !== 'MOT_PHONG' || selectedSlots.size === 0) return true;
    const existingRoom = [...selectedSlots.values()][0].roomCode;
    if (existingRoom !== roomCode) {
        showCartNotice(`Ở chế độ 1 phòng, bạn chỉ được chọn các tiết/ca trong cùng một phòng (${existingRoom}). Nếu cần mượn thêm phòng khác, vui lòng chuyển sang chế độ Nhiều phòng.`);
        return false;
    }
    return true;
}

function togglePeriodSelection(room, date, slot, period) {
    if (!isApplicantUser() || !period.bookable) return;
    const key = periodSelectionKey(room.code, date, slot.slotCode, period.code);
    if (selectedSlots.has(key)) {
        selectedSlots.delete(key);
        showCartNotice('');
    } else {
        if (!checkSingleRoomCartRule(room.code)) return;
        if (selectedSlots.size >= 120) {
            window.alert('Bạn chỉ có thể chọn tối đa 120 tiết trong một đơn.');
            return;
        }
        showCartNotice('');
        selectedSlots.set(key, {
            roomCode: room.code,
            date,
            slotCode: slot.slotCode,
            slotName: slot.slotName,
            slotStartTime: slot.startTime,
            slotEndTime: slot.endTime,
            totalPeriods: slot.totalPeriods || (slot.periodStatuses?.length ?? 0),
            periodCode: period.code,
            periodNumber: period.periodNumber,
            periodName: period.name,
            startTime: period.startTime,
            endTime: period.endTime,
            status: period.status
        });
    }
    syncShiftSelectionButtons(room.code, date, slot.slotCode, slot.periodStatuses);
    updateSelectionBar();
}

function toggleWholeShiftSelection(room, date, slot) {
    if (!isApplicantUser() || !slot.bookableWholeShift) return;
    const periods = (slot.periodStatuses || []).filter(p => p.bookable);
    if (!periods.length) return;
    const allSelected = periods.every(p => selectedSlots.has(periodSelectionKey(room.code, date, slot.slotCode, p.code)));
    if (allSelected) {
        for (const p of periods) {
            selectedSlots.delete(periodSelectionKey(room.code, date, slot.slotCode, p.code));
        }
        showCartNotice('');
    } else {
        if (!checkSingleRoomCartRule(room.code)) return;
        if (selectedSlots.size + periods.length > 120) {
            window.alert('Bạn chỉ có thể chọn tối đa 120 tiết trong một đơn.');
            return;
        }
        showCartNotice('');
        for (const p of periods) {
            selectedSlots.set(periodSelectionKey(room.code, date, slot.slotCode, p.code), {
                roomCode: room.code,
                date,
                slotCode: slot.slotCode,
                slotName: slot.slotName,
                slotStartTime: slot.startTime,
                slotEndTime: slot.endTime,
                totalPeriods: slot.totalPeriods || periods.length,
                periodCode: p.code,
                periodNumber: p.periodNumber,
                periodName: p.name,
                startTime: p.startTime,
                endTime: p.endTime,
                status: p.status
            });
        }
    }
    syncShiftSelectionButtons(room.code, date, slot.slotCode, slot.periodStatuses);
    updateSelectionBar();
}

function matchesCapacity(room, filter) {
    if (!filter) return true;
    if (room.capacity == null) return false;
    if (filter === 'small') return room.capacity < 45;
    if (filter === 'medium') return room.capacity >= 45 && room.capacity <= 55;
    if (filter === 'large') return room.capacity > 55;
    return true;
}

function updateFloorOptions() {
    const building = buildingSelect.value;
    const previousFloor = floorSelect.value;
    const floors = catalogRooms
        .filter(room => room.floor !== null && (!building || room.building === building))
        .map(room => room.floor);
    const uniqueFloors = [...new Set(floors)].sort((a, b) => a - b);

    floorSelect.replaceChildren(new Option('Tất cả tầng', ''));
    for (const floor of uniqueFloors) {
        floorSelect.add(new Option(`Tầng ${floor}`, String(floor)));
    }
    if (previousFloor !== '' && uniqueFloors.includes(Number(previousFloor))) {
        floorSelect.value = previousFloor;
    }
    updateRoomOptions();
}

function updateRoomOptions() {
    const building = buildingSelect.value;
    const floor = floorSelect.value;
    const previousRoom = roomSelect.value;

    if (!building && !floor) {
        roomSelect.replaceChildren(new Option('Chọn Tòa hoặc Tầng trước', ''));
        roomSelect.disabled = true;
        return;
    }

    const filtered = catalogRooms
        .filter(room => (!building || room.building === building) && (!floor || String(room.floor) === floor))
        .sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }));

    roomSelect.replaceChildren(new Option(`Tất cả phòng (${filtered.length})`, ''));
    for (const room of filtered) {
        const meta = [room.roomType, room.capacity != null ? `${room.capacity} chỗ` : null].filter(Boolean).join(' · ');
        const label = meta ? `${room.code} (${meta})` : room.code;
        roomSelect.add(new Option(label, room.code));
    }
    roomSelect.disabled = false;
    if (previousRoom && filtered.some(room => room.code === previousRoom)) {
        roomSelect.value = previousRoom;
    }
}

function slotStatusClass(status, expired) {
    if (expired) return 'slot-pill-closed';
    if (status === 'Trống' || (typeof status === 'string' && status.startsWith('Còn trống'))) {
        return 'slot-pill-available';
    }
    if (status === 'Có yêu cầu chờ duyệt') return 'slot-pill-pending';
    if (status === 'Đã có lịch' || status === 'Không khả dụng' || (typeof status === 'string' && status.startsWith('Có lịch'))) {
        return 'slot-pill-busy';
    }
    return 'slot-pill-closed';
}

function resetGroupFilters() {
    buildingSelect.value = '';
    floorSelect.value = '';
    capacitySelect.value = '';
    slotSelect.value = '';
    updateFloorOptions();
}

function clearQuickRoomCode() {
    if (codeInput.value) codeInput.value = '';
    if (roomCodeHint) roomCodeHint.hidden = true;
}

function hasAnyFilterSelected() {
    return Boolean(
        buildingSelect.value ||
        floorSelect.value ||
        roomSelect.value ||
        capacitySelect.value ||
        codeInput.value.trim()
    );
}

function hidePagination() {
    if (paginationBar) paginationBar.hidden = true;
    currentMatchedRooms = [];
    renderedRoomCount = 0;
}

function buildRoomCardElement(room, date, slotFilter, isStaff) {
    const card = document.createElement('article');
    card.className = 'room-card';

    const header = document.createElement('div');
    header.className = 'room-card-header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'room-card-code';
    title.textContent = room.code;

    const location = document.createElement('p');
    location.className = 'room-card-location';
    location.textContent = room.floor !== null
        ? `Tòa ${room.building} • Tầng ${room.floor}`
        : `Tòa ${room.building}`;
    titleWrap.append(title, location);

    const metaWrap = document.createElement('div');
    metaWrap.className = 'room-card-badges';

    const typeBadge = document.createElement('span');
    typeBadge.className = 'room-meta-badge';
    typeBadge.textContent = room.roomType ?? 'Chưa cập nhật loại phòng';

    const capBadge = document.createElement('span');
    capBadge.className = 'room-meta-badge room-meta-capacity';
    capBadge.textContent = room.capacity != null ? `${room.capacity} chỗ` : 'Chưa rõ sức chứa';

    metaWrap.append(typeBadge, capBadge);
    header.append(titleWrap, metaWrap);

    const slotsWrap = document.createElement('div');
    slotsWrap.className = 'room-slots-list';

    const visibleSlots = (room.slots || []).filter(slot => !slotFilter || slot.slotCode === slotFilter);
    for (const slot of visibleSlots) {
        const slotBlock = document.createElement('div');
        slotBlock.className = 'room-slot-block';

        const slotRow = document.createElement('div');
        slotRow.className = 'room-slot-item';

        const info = document.createElement('div');
        info.className = 'room-slot-info';

        const slotName = document.createElement('div');
        slotName.className = 'room-slot-title';
        slotName.textContent = `${slot.slotName} (${slot.startTime}–${slot.endTime})`;

        const pill = document.createElement('span');
        const isExpired = Boolean(slot.hasStarted ?? slot.expired);
        pill.className = `slot-status-pill ${slotStatusClass(slot.status, isExpired)}`;
        pill.textContent = isExpired && slot.status !== 'Chưa mở lịch'
            ? `${slot.status} (Đã quá giờ)`
            : slot.status;

        info.append(slotName, pill);

        let noteText = '';
        if (slot.note) {
            noteText = slot.note;
        } else if (slot.status === 'Có yêu cầu chờ duyệt' && !isExpired) {
            noteText = 'Đã có đơn chờ duyệt, vẫn có thể gửi đơn';
        }
        if (noteText) {
            const note = document.createElement('p');
            note.className = 'room-slot-note';
            note.textContent = noteText;
            info.append(note);
        }

        const actionWrap = document.createElement('div');
        actionWrap.className = 'room-slot-action';
        const periodList = Array.isArray(slot.periodStatuses) ? slot.periodStatuses : [];
        const canBookWhole = Boolean(slot.bookableWholeShift ?? slot.canBook);
        const dateRangeBlocked = Boolean(getDateRangeError(date));

        if (!isStaff) {
            if (canBookWhole) {
                if (bookingMode === 'MOT_PHONG') {
                    const bookBtn = document.createElement('button');
                    bookBtn.type = 'button';
                    bookBtn.className = 'slot-book-btn';
                    bookBtn.textContent = 'Đăng ký cả ca';
                    bookBtn.disabled = dateRangeBlocked;
                    if (!dateRangeBlocked) {
                        bookBtn.addEventListener('click', () => handleQuickBookShift(room, date, slot));
                    }
                    actionWrap.append(bookBtn);
                }

                if (isApplicantUser()) {
                    const sKey = shiftAccordionKey(room.code, date, slot.slotCode);
                    const allSelected = periodList.length > 0 && periodList.every(p =>
                        selectedSlots.has(periodSelectionKey(room.code, date, slot.slotCode, p.code))
                    );
                    const selectBtn = document.createElement('button');
                    selectBtn.type = 'button';
                    selectBtn.className = `slot-select-btn${allSelected ? ' is-selected' : ''}`;
                    selectBtn.dataset.shiftKey = sKey;
                    selectBtn.textContent = allSelected ? '✓ Đã chọn cả ca' : '+ Chọn cả ca';
                    selectBtn.disabled = dateRangeBlocked;
                    if (!dateRangeBlocked) {
                        selectBtn.addEventListener('click', () => toggleWholeShiftSelection(room, date, slot));
                    }
                    actionWrap.append(selectBtn);
                }
            } else if ((slot.availablePeriodsCount ?? 0) > 0) {
                const hintLabel = document.createElement('span');
                hintLabel.className = 'slot-partial-hint';
                hintLabel.textContent = dateRangeBlocked ? 'Ngoài hạn ngày của chế độ' : 'Chọn từng tiết bên dưới';
                actionWrap.append(hintLabel);
            } else {
                const lockedLabel = document.createElement('span');
                lockedLabel.className = 'slot-locked-label';
                lockedLabel.textContent = isExpired ? 'Đã quá giờ' : 'Không thể đặt';
                actionWrap.append(lockedLabel);
            }
        }

        slotRow.append(info, actionWrap);
        slotBlock.append(slotRow);

        // Nút mũi tên xổ xuống (Accordion Ca -> Tiết), mặc định thu gọn
        if (periodList.length > 0) {
            const accKey = shiftAccordionKey(room.code, date, slot.slotCode);
            const isExpanded = expandedShiftKeys.has(accKey);

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'slot-periods-toggle';
            toggleBtn.setAttribute('aria-expanded', String(isExpanded));
            toggleBtn.textContent = isExpanded
                ? '▾ Thu gọn danh sách tiết'
                : `▸ Xem chi tiết ${periodList.length} tiết`;

            const panel = document.createElement('div');
            panel.className = 'slot-periods-panel';
            panel.hidden = !isExpanded;

            for (const period of periodList) {
                const pRow = document.createElement('div');
                pRow.className = 'period-row';

                const pInfo = document.createElement('div');
                pInfo.className = 'period-info';

                const pLabel = document.createElement('span');
                pLabel.className = 'period-name';
                pLabel.textContent = `${period.name} • ${period.startTime}–${period.endTime}`;

                const pPill = document.createElement('span');
                pPill.className = `slot-status-pill period-status-pill ${slotStatusClass(period.status, period.hasStarted)}`;
                pPill.textContent = period.hasStarted && period.status !== 'Chưa mở lịch' && period.status !== 'Đã có lịch'
                    ? 'Đã quá giờ'
                    : period.status;

                pInfo.append(pLabel, pPill);

                const pActions = document.createElement('div');
                pActions.className = 'period-actions';

                if (!isStaff) {
                    if (period.bookable) {
                        if (bookingMode === 'MOT_PHONG') {
                            const pBookBtn = document.createElement('button');
                            pBookBtn.type = 'button';
                            pBookBtn.className = 'period-book-btn';
                            pBookBtn.textContent = 'Đăng ký ngay';
                            pBookBtn.disabled = dateRangeBlocked;
                            if (!dateRangeBlocked) {
                                pBookBtn.addEventListener('click', () => handleQuickBookPeriod(room, date, slot, period));
                            }
                            pActions.append(pBookBtn);
                        }

                        if (isApplicantUser()) {
                            const pKey = periodSelectionKey(room.code, date, slot.slotCode, period.code);
                            const pSelected = selectedSlots.has(pKey);
                            const pSelectBtn = document.createElement('button');
                            pSelectBtn.type = 'button';
                            pSelectBtn.className = `period-select-btn${pSelected ? ' is-selected' : ''}`;
                            pSelectBtn.dataset.periodKey = pKey;
                            pSelectBtn.textContent = pSelected ? '✓ Đã chọn' : '+ Chọn';
                            pSelectBtn.disabled = dateRangeBlocked;
                            if (!dateRangeBlocked) {
                                pSelectBtn.addEventListener('click', () => togglePeriodSelection(room, date, slot, period));
                            }
                            pActions.append(pSelectBtn);
                        }
                    } else {
                        const pLock = document.createElement('span');
                        pLock.className = 'period-locked-label';
                        pLock.textContent = period.hasStarted ? 'Đã quá giờ' : 'Không thể đặt';
                        pActions.append(pLock);
                    }
                }

                pRow.append(pInfo, pActions);
                panel.append(pRow);
            }

            toggleBtn.addEventListener('click', () => {
                const nextOpen = panel.hidden;
                panel.hidden = !nextOpen;
                toggleBtn.setAttribute('aria-expanded', String(nextOpen));
                toggleBtn.textContent = nextOpen
                    ? '▾ Thu gọn danh sách tiết'
                    : `▸ Xem chi tiết ${periodList.length} tiết`;
                if (nextOpen) expandedShiftKeys.add(accKey);
                else expandedShiftKeys.delete(accKey);
            });

            slotBlock.append(toggleBtn, panel);
        }

        slotsWrap.append(slotBlock);
    }

    card.append(header, slotsWrap);
    return card;
}

function updatePaginationControls() {
    const total = currentMatchedRooms.length;
    const remaining = Math.max(0, total - renderedRoomCount);
    const slotText = currentSlotFilter ? `, ${slotSelect.selectedOptions[0].textContent}` : ', cả 3 ca';

    if (total > ROOM_PAGE_SIZE) {
        statusMessage.textContent = `Đang hiển thị ${renderedRoomCount} / ${total} phòng phù hợp cho ngày ${formatDateVN(currentSearchDate)}${slotText}.`;
    } else {
        statusMessage.textContent = `Tìm thấy ${total} phòng cho ngày ${formatDateVN(currentSearchDate)}${slotText}.`;
    }

    if (!paginationBar) return;
    if (remaining > 0) {
        const nextBatch = Math.min(ROOM_PAGE_SIZE, remaining);
        paginationInfo.textContent = `Đang hiển thị ${renderedRoomCount} / ${total} phòng phù hợp`;
        loadMoreBtn.textContent = `Xem thêm ${nextBatch} phòng nữa (còn ${remaining} phòng)`;
        paginationBar.hidden = false;
    } else {
        paginationBar.hidden = true;
    }
}

function renderMoreRoomCards(batchSize = ROOM_PAGE_SIZE) {
    if (renderedRoomCount >= currentMatchedRooms.length) return;
    const isStaff = currentUser && (currentUser.role === 'staff' || currentUser.role === 'QUAN_LY');
    const endIndex = Math.min(currentMatchedRooms.length, renderedRoomCount + batchSize);
    const fragment = document.createDocumentFragment();
    for (let i = renderedRoomCount; i < endIndex; i++) {
        fragment.append(buildRoomCardElement(currentMatchedRooms[i], currentSearchDate, currentSlotFilter, isStaff));
    }
    cardsContainer.append(fragment);
    renderedRoomCount = endIndex;
    updatePaginationControls();
}

function renderRoomCards(rooms, date) {
    const building = buildingSelect.value;
    const floor = floorSelect.value;
    const selectedRoomCode = roomSelect.value;
    const capacityFilter = capacitySelect.value;
    const slotFilter = slotSelect.value;
    const typedCode = codeInput.value.trim().toUpperCase();

    const matches = rooms.filter(room => {
        if (building && room.building !== building) return false;
        if (floor && String(room.floor) !== floor) return false;
        if (selectedRoomCode && room.code !== selectedRoomCode) return false;
        if (!matchesCapacity(room, capacityFilter)) return false;
        if (typedCode && !room.code.toUpperCase().includes(typedCode)) return false;
        return true;
    }).sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return a.code.localeCompare(b.code, 'vi', { numeric: true });
    });

    cardsContainer.replaceChildren();
    if (!matches.length) {
        cardsContainer.hidden = true;
        hidePagination();
        statusMessage.textContent = `Không tìm thấy phòng phù hợp trong ngày ${formatDateVN(date)}.`;
        return;
    }

    currentMatchedRooms = matches;
    currentSearchDate = date;
    currentSlotFilter = slotFilter;
    renderedRoomCount = 0;

    guideBox.hidden = true;
    cardsContainer.hidden = false;
    renderMoreRoomCards(ROOM_PAGE_SIZE);
}

async function performSearch() {
    scheduleRequest?.abort();
    scheduleRequest = undefined;

    const date = dateInput.value;
    if (!date || !dateInput.validity.valid) {
        cardsContainer.hidden = true;
        hidePagination();
        statusMessage.textContent = 'Vui lòng chọn ngày sử dụng hợp lệ.';
        return;
    }

    if (!hasAnyFilterSelected()) {
        cardsContainer.hidden = true;
        hidePagination();
        guideBox.hidden = false;
        statusMessage.textContent = 'Vui lòng chọn ít nhất một tiêu chí (Tòa, Tầng, Sức chứa hoặc Mã phòng) để tra cứu.';
        return;
    }

    const controller = new AbortController();
    scheduleRequest = controller;
    hasSearched = true;
    guideBox.hidden = true;
    hidePagination();
    statusMessage.textContent = 'Đang tải lịch sử dụng 3 ca…';

    try {
        const query = new URLSearchParams({ date, includeSlots: '1' });
        const response = await fetch(`/api/rooms?${query}`, { signal: controller.signal, cache: 'no-store' });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
            cardsContainer.hidden = true;
            statusMessage.textContent = data.error || 'Không tải được lịch phòng.';
            return;
        }
        renderRoomCards(data, date);
    } catch {
        if (!controller.signal.aborted) {
            cardsContainer.hidden = true;
            statusMessage.textContent = 'Không tải được lịch phòng. Vui lòng thử lại.';
        }
    }
}

async function loadQuickCaptcha() {
    qbCaptchaId.value = '';
    qbCaptchaCode.value = '';
    qbCaptchaImage.replaceChildren();
    try {
        const res = await fetch('/api/captcha', { cache: 'no-store' });
        if (!res.ok) throw new Error();
        const { captchaId, svg } = await res.json();
        qbCaptchaId.value = captchaId;
        const img = document.createElement('img');
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        img.alt = 'Mã bảo vệ Captcha';
        img.width = 180;
        img.height = 54;
        qbCaptchaImage.append(img);
    } catch {
        qbCaptchaImage.textContent = 'Không tải được mã bảo vệ.';
    }
}

function stopCooldownCountdown() {
    if (cooldownTimerId) {
        clearInterval(cooldownTimerId);
        cooldownTimerId = null;
    }
    cooldownRemaining = 0;
}

function startCooldownCountdown(seconds) {
    stopCooldownCountdown();
    const initial = Math.max(0, Math.ceil(Number(seconds) || 0));
    if (initial <= 0) {
        qbSubmit.disabled = false;
        return;
    }
    cooldownRemaining = initial;
    const renderTick = () => {
        if (cooldownRemaining <= 0) {
            stopCooldownCountdown();
            qbError.textContent = '';
            qbSubmit.disabled = false;
            return;
        }
        qbSubmit.disabled = true;
        qbError.textContent = `Bạn vừa tự hủy một đơn đăng ký. Vui lòng đợi ${cooldownRemaining} giây nữa trước khi gửi yêu cầu đăng ký mới.`;
    };
    renderTick();
    cooldownTimerId = setInterval(() => {
        cooldownRemaining -= 1;
        renderTick();
    }, 1000);
}

const qbRequiredInputs = [qbFullName, qbPhone, qbEmail, qbUnit, qbPurpose, qbCaptchaCode];
const qbEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clearQuickValidationErrors() {
    for (const input of qbRequiredInputs) {
        if (input) input.classList.remove('field-invalid');
    }
}

for (const input of qbRequiredInputs) {
    if (!input) continue;
    input.addEventListener('input', () => {
        input.classList.remove('field-invalid');
        if (cooldownRemaining <= 0 && qbError.textContent) {
            qbError.textContent = '';
        }
    });
}

function validateQuickBookingForm() {
    clearQuickValidationErrors();
    const effectiveEmail = (currentUser?.email || qbEmail.value || '').trim();
    qbEmail.value = effectiveEmail;
    const checks = [
        [qbFullName, !qbFullName.value.trim(), 'Vui lòng nhập họ tên liên hệ.'],
        [qbPhone, !qbPhone.value.trim(), 'Vui lòng nhập số điện thoại liên hệ.'],
        [qbEmail, !effectiveEmail || !qbEmailPattern.test(effectiveEmail), 'Email gắn với tài khoản không hợp lệ.'],
        [qbUnit, !qbUnit.value.trim(), 'Vui lòng nhập đơn vị hoặc lớp.'],
        [qbPurpose, !qbPurpose.value.trim(), 'Vui lòng nhập mục đích sử dụng phòng.'],
        [qbCaptchaCode, !qbCaptchaCode.value.trim(), 'Vui lòng nhập mã bảo vệ (5 ký tự trong ảnh).']
    ];
    for (const [field, isInvalid, message] of checks) {
        if (isInvalid) {
            field.classList.add('field-invalid');
            qbError.textContent = message;
            field.focus();
            return false;
        }
    }
    return true;
}

function closeQuickModal() {
    stopCooldownCountdown();
    clearQuickValidationErrors();
    qbSubmit.disabled = false;
    qbModal.hidden = true;
    document.body.classList.remove('modal-open');
}

function closeSuccessModal() {
    successModal.hidden = true;
    document.body.classList.remove('modal-open');
}

function showSuccessModal(order, warning) {
    successSubtitle.textContent = `Email xác nhận đã được gửi tới ${order.email}. Yêu cầu đang chờ Phòng KHĐT-KT xét duyệt.`;
    successSummary.replaceChildren();
    const grouped = Array.isArray(order.groupedItems) && order.groupedItems.length
        ? order.groupedItems
        : [{
            roomCode: order.roomCode,
            date: order.date,
            slotName: order.slotName,
            periodLabel: order.periodLabel || `${order.startTime}–${order.endTime}`
        }];
    const rows = grouped.length > 1
        ? [
            ['Mã đơn', order.code],
            ['Loại đăng ký', order.registrationType === 'NHIEU_PHONG' ? `Nhiều phòng (${grouped.length} khung)` : `Một phòng (${grouped.length} khung ca)`],
            ['Khung đã chọn', grouped.map(g => `${g.roomCode} • ${formatDateVN(g.date)} • ${g.slotName} • ${g.periodLabel}`).join(' | ')],
            ['Trạng thái', 'Chờ duyệt']
        ]
        : [
            ['Mã đơn', order.code],
            ['Phòng', grouped[0].roomCode],
            ['Ngày sử dụng', formatDateVN(grouped[0].date)],
            ['Ca & Tiết sử dụng', `${grouped[0].slotName} • ${grouped[0].periodLabel}`],
            ['Trạng thái', 'Chờ duyệt']
        ];
    for (const [label, value] of rows) {
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        successSummary.append(dt, dd);
    }
    if (warning) {
        successWarning.textContent = warning;
        successWarning.hidden = false;
    } else {
        successWarning.textContent = '';
        successWarning.hidden = true;
    }
    successModal.hidden = false;
    document.body.classList.add('modal-open');
    successViewBtn.focus();
}

async function openBookingModal(items, modeOverride = null) {
    if (!currentUser) {
        const proceed = window.confirm('Bạn cần đăng nhập bằng tài khoản Người đăng ký để gửi yêu cầu mượn phòng. Chuyển đến trang Đăng nhập ngay?');
        if (proceed) location.assign('/login.html');
        return;
    }
    if (currentUser.role === 'staff' || currentUser.role === 'QUAN_LY') {
        return;
    }
    if (!items.length) return;

    activeModalItems = items;
    const distinctRooms = new Set(items.map(i => i.roomCode));
    activeModalBookingMode = modeOverride || (distinctRooms.size >= 2 ? 'NHIEU_PHONG' : bookingMode);
    const grouped = summarizeSelectedPeriods(items);
    const firstGroup = grouped[0];
    const isMultiGroup = grouped.length > 1;
    const isMultiRoom = distinctRooms.size >= 2;

    clearQuickValidationErrors();
    qbError.textContent = '';
    qbRoom.value = firstGroup.roomCode;
    qbDate.value = firstGroup.date;
    qbDateDisplay.value = formatDateVN(firstGroup.date);
    qbSlot.value = firstGroup.slotCode;
    qbSlotDisplay.value = `${firstGroup.slotName} • ${firstGroup.periodLabel}`;
    qbFullName.value = currentUser.fullName || '';
    qbPhone.value = currentUser.phone || '';
    qbEmail.value = currentUser.email || '';
    qbUnit.value = currentUser.unit || '';
    qbPurpose.value = '';

    if (qbTitle) {
        qbTitle.textContent = isMultiRoom
            ? `Đăng ký nhiều phòng (${distinctRooms.size} phòng • ${items.length} tiết)`
            : (isMultiGroup
                ? `Đăng ký nhiều khung ca (${items.length} tiết)`
                : 'Đăng ký sử dụng phòng nhanh');
    }
    const previewPrio = previewOrderPriority(items);
    if (qbPriorityBadge) {
        qbPriorityBadge.textContent = previewPrio.label;
        qbPriorityBadge.className = `qb-priority-badge ${previewPrio.badgeClass}`;
        qbPriorityBadge.hidden = false;
    }
    if (qbPriorityWarning) {
        if (previewPrio.warning) {
            qbPriorityWarning.textContent = previewPrio.warning;
            qbPriorityWarning.hidden = false;
        } else {
            qbPriorityWarning.textContent = '';
            qbPriorityWarning.hidden = true;
        }
    }
    if (qbSingleFields) qbSingleFields.hidden = isMultiGroup;
    if (qbMultiFields) qbMultiFields.hidden = !isMultiGroup;
    if (qbMultiList) {
        qbMultiList.replaceChildren(...grouped.map(g => {
            const li = document.createElement('li');
            li.textContent = `${g.roomCode} • ${formatDateVN(g.date)} • ${g.slotName} • ${g.periodLabel}`;
            return li;
        }));
    }

    const hasPendingConflict = items.some(item => item.status === 'Có yêu cầu chờ duyệt');
    if (hasPendingConflict) {
        qbWarning.textContent = isMultiGroup
            ? 'Lưu ý: Một hoặc nhiều tiết đã có đơn chờ duyệt của người khác, bạn vẫn có thể gửi đơn để Phòng KHĐT-KT xem xét.'
            : 'Lưu ý: Khung tiết này đã có đơn chờ duyệt của người khác, bạn vẫn có thể gửi đơn để Phòng KHĐT-KT xem xét.';
        qbWarning.hidden = false;
    } else {
        qbWarning.textContent = '';
        qbWarning.hidden = true;
    }

    qbModal.hidden = false;
    document.body.classList.add('modal-open');
    await loadQuickCaptcha();

    // Kiểm tra trạng thái emailVerified và cooldown 60 giây mới nhất từ server
    if (qbUnverifiedBanner) {
        qbUnverifiedBanner.textContent = '';
        qbUnverifiedBanner.hidden = true;
    }
    try {
        const sRes = await fetch('/api/session', { cache: 'no-store' });
        if (sRes.ok) {
            currentUser = await sRes.json();
            qbEmail.value = currentUser?.email || '';
            if (currentUser && currentUser.emailVerified === false) {
                if (qbUnverifiedBanner) {
                    qbUnverifiedBanner.textContent = 'Tài khoản của bạn chưa xác thực email. Vui lòng hoàn tất xác thực email trước khi đăng ký mượn phòng.';
                    qbUnverifiedBanner.hidden = false;
                }
                qbSubmit.disabled = true;
            } else if (currentUser?.cooldown_remaining_seconds > 0) {
                startCooldownCountdown(currentUser.cooldown_remaining_seconds);
            }
        }
    } catch {
        // Bỏ qua nếu không kiểm tra được, backend vẫn chặn khi submit
    }
    qbPurpose.focus();
}

async function handleQuickBookPeriod(room, date, slot, period) {
    return openBookingModal([{
        roomCode: room.code,
        date,
        slotCode: slot.slotCode,
        slotName: slot.slotName,
        slotStartTime: slot.startTime,
        slotEndTime: slot.endTime,
        totalPeriods: slot.totalPeriods || (slot.periodStatuses?.length ?? 0),
        periodCode: period.code,
        periodNumber: period.periodNumber,
        periodName: period.name,
        startTime: period.startTime,
        endTime: period.endTime,
        status: period.status
    }], 'MOT_PHONG');
}

async function handleQuickBookShift(room, date, slot) {
    const periods = (slot.periodStatuses || []).filter(p => p.bookable);
    if (!periods.length) return;
    return openBookingModal(periods.map(p => ({
        roomCode: room.code,
        date,
        slotCode: slot.slotCode,
        slotName: slot.slotName,
        slotStartTime: slot.startTime,
        slotEndTime: slot.endTime,
        totalPeriods: slot.totalPeriods || periods.length,
        periodCode: p.code,
        periodNumber: p.periodNumber,
        periodName: p.name,
        startTime: p.startTime,
        endTime: p.endTime,
        status: p.status
    })), 'MOT_PHONG');
}

qbForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (qbSubmit.disabled) return;
    if (!validateQuickBookingForm()) return;
    qbSubmit.disabled = true;
    qbError.textContent = '';

    try {
        const itemsPayload = activeModalItems.length
            ? activeModalItems.map(({ roomCode, date, slotCode, periodCode }) => ({
                roomCode,
                date,
                slotCode,
                ...(periodCode ? { periodCode } : {})
            }))
            : [{ roomCode: qbRoom.value, date: qbDate.value, slotCode: qbSlot.value }];
        const payload = {
            bookingMode: activeModalBookingMode,
            allowOutOfRange: exceptionUnlocked,
            roomCode: itemsPayload[0].roomCode,
            date: itemsPayload[0].date,
            slotCode: itemsPayload[0].slotCode,
            items: itemsPayload,
            fullName: qbFullName.value,
            phone: qbPhone.value,
            email: currentUser?.email || qbEmail.value,
            unit: qbUnit.value,
            purpose: qbPurpose.value,
            captchaId: qbCaptchaId.value,
            captchaCode: qbCaptchaCode.value
        };
        const response = await fetch('/api/bookings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (response.status === 401) {
            closeQuickModal();
            location.assign('/login.html');
            return;
        }
        if (!response.ok) {
            if (response.status === 429 && data.cooldown_remaining_seconds > 0) {
                startCooldownCountdown(data.cooldown_remaining_seconds);
            } else {
                qbError.textContent = data.error || 'Không thể gửi yêu cầu đăng ký.';
            }
            await loadQuickCaptcha();
            return;
        }

        for (const item of itemsPayload) {
            if (item.periodCode) {
                selectedSlots.delete(periodSelectionKey(item.roomCode, item.date, item.slotCode, item.periodCode));
            }
        }
        updateSelectionBar();
        qbPurpose.value = '';
        closeQuickModal();
        showSuccessModal(data.order, data.warning);
        if (hasSearched) {
            await performSearch();
        }
    } catch {
        qbError.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
        await loadQuickCaptcha();
    } finally {
        if (cooldownRemaining <= 0) {
            qbSubmit.disabled = false;
        }
    }
});

if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => renderMoreRoomCards(ROOM_PAGE_SIZE));
}
if (showAllBtn) {
    showAllBtn.addEventListener('click', () => renderMoreRoomCards(currentMatchedRooms.length));
}

if (multiClearBtn) {
    multiClearBtn.addEventListener('click', () => {
        clearAllSelections();
        showCartNotice('');
    });
}
if (multiSubmitBtn) {
    multiSubmitBtn.addEventListener('click', () => {
        const items = [...selectedSlots.values()];
        if (!items.length) return;
        const distinctRooms = new Set(items.map(i => i.roomCode));
        if (bookingMode === 'NHIEU_PHONG' && distinctRooms.size < 2) {
            showCartNotice(MSG_MULTI_ROOM_MIN);
            return;
        }
        showCartNotice('');
        openBookingModal(items, bookingMode);
    });
}

qbCaptchaRefresh.addEventListener('click', loadQuickCaptcha);
qbCancel.addEventListener('click', closeQuickModal);
qbModal.addEventListener('click', event => {
    if (event.target === qbModal) closeQuickModal();
});

successCloseBtn.addEventListener('click', closeSuccessModal);
successViewBtn.addEventListener('click', () => {
    location.assign('/booking.html#my-requests');
});
successModal.addEventListener('click', event => {
    if (event.target === successModal) closeSuccessModal();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        if (!qbModal.hidden) closeQuickModal();
        if (!successModal.hidden) closeSuccessModal();
    }
});

async function initialize() {
    dateInput.value = getTodayVN();

    try {
        const [catalogRes, slotsRes, sessionRes, policyRes] = await Promise.all([
            fetch('/api/rooms'),
            fetch('/api/room-slots'),
            fetch('/api/session', { cache: 'no-store' }),
            fetch('/api/booking-policy', { cache: 'no-store' })
        ]);
        if (!catalogRes.ok || !slotsRes.ok) {
            throw new Error('Không tải được dữ liệu tra cứu.');
        }
        const [rooms, slots] = await Promise.all([catalogRes.json(), slotsRes.json()]);
        if (sessionRes.ok) {
            currentUser = await sessionRes.json();
        } else {
            currentUser = null;
        }
        applyRolePageHeader(isStaffUser());
        if (policyRes.ok) {
            bookingPolicy = await policyRes.json();
            dateInput.value = bookingPolicy.singleNearDefaultDate || bookingPolicy.today || getTodayVN();
        }

        catalogRooms = rooms;

        for (const slot of slots) {
            slotSelect.add(new Option(`${slot.name} (${slot.startTime}–${slot.endTime})`, slot.code));
        }

        const buildings = [...new Set(rooms.map(room => room.building))]
            .sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
        for (const building of buildings) {
            buildingSelect.add(new Option(building, building));
        }

        codeDatalist.replaceChildren();
        const sortedRooms = [...rooms].sort((a, b) => {
            if (a.active !== b.active) return a.active ? -1 : 1;
            return a.code.localeCompare(b.code, 'vi', { numeric: true });
        });
        for (const room of sortedRooms) {
            const option = document.createElement('option');
            option.value = room.code;
            if (room.roomType || room.capacity != null) {
                option.label = [room.roomType, room.capacity != null ? `${room.capacity} chỗ` : null].filter(Boolean).join(' · ');
            }
            codeDatalist.append(option);
        }

        updateFloorOptions();
        applyDateBoundsAndClamp(true);
        updateBookingModeUI();

        if (bookingModeToggle) {
            bookingModeToggle.addEventListener('click', event => {
                const btn = event.target.closest('.mode-toggle-btn');
                if (!btn) return;
                selectStep1Mode(btn.dataset.mode);
            });
        }

        if (exceptionCheckbox) {
            exceptionCheckbox.addEventListener('change', () => {
                exceptionUnlocked = exceptionCheckbox.checked;
                applyDateBoundsAndClamp(false);
                updateExceptionUI();
                renderQuickDatePills();
                updateSelectionBar();
                if (hasSearched && hasAnyFilterSelected()) performSearch();
            });
        }

        dateInput.addEventListener('change', () => {
            applyDateBoundsAndClamp(false);
            renderQuickDatePills();
            updateExceptionUI();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });

        buildingSelect.addEventListener('change', () => {
            clearQuickRoomCode();
            updateFloorOptions();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        floorSelect.addEventListener('change', () => {
            clearQuickRoomCode();
            updateRoomOptions();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        roomSelect.addEventListener('change', () => {
            clearQuickRoomCode();
            if (roomSelect.value) {
                performSearch();
            } else if (hasSearched && hasAnyFilterSelected()) {
                performSearch();
            }
        });
        capacitySelect.addEventListener('change', () => {
            clearQuickRoomCode();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        slotSelect.addEventListener('change', () => {
            clearQuickRoomCode();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });

        codeInput.addEventListener('input', () => {
            const hasCode = Boolean(codeInput.value.trim());
            if (hasCode) {
                resetGroupFilters();
                if (roomCodeHint) roomCodeHint.hidden = false;
            } else if (roomCodeHint) {
                roomCodeHint.hidden = true;
            }
        });
        codeInput.addEventListener('change', () => {
            const trimmed = codeInput.value.trim();
            if (!trimmed) {
                if (roomCodeHint) roomCodeHint.hidden = true;
                return;
            }
            resetGroupFilters();
            if (roomCodeHint) roomCodeHint.hidden = false;
            const exact = catalogRooms.find(r => r.code.toUpperCase() === trimmed.toUpperCase());
            if (exact) {
                performSearch();
            }
        });

        form.addEventListener('submit', event => {
            event.preventDefault();
            applyDateBoundsAndClamp(false);
            renderQuickDatePills();
            if (codeInput.value.trim()) {
                resetGroupFilters();
                if (roomCodeHint) roomCodeHint.hidden = false;
            }
            performSearch();
        });

        resetButton.addEventListener('click', () => {
            applyDateBoundsAndClamp(true);
            renderQuickDatePills();
            resetGroupFilters();
            clearQuickRoomCode();
            hasSearched = false;
            cardsContainer.replaceChildren();
            cardsContainer.hidden = true;
            hidePagination();
            guideBox.hidden = false;
            statusMessage.textContent = 'Đã xóa bộ lọc. Chọn tiêu chí và bấm Tra cứu phòng.';
        });

        searchButton.disabled = false;
        resetButton.disabled = false;
        statusMessage.textContent = '';

        // Hỗ trợ mở nhanh từ URL deep-link: ?date=YYYY-MM-DD&room=D9-201 hoặc ?mode=single|multi
        const params = new URLSearchParams(location.search);
        const paramDate = params.get('date')?.trim() ?? '';
        const paramRoom = params.get('room')?.trim() ?? '';
        const paramMode = params.get('mode')?.trim().toLowerCase() ?? '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(paramDate)) {
            dateInput.value = paramDate;
        }
        if (!isStaffUser() && (paramDate || paramRoom || paramMode)) {
            const diff = /^\d{4}-\d{2}-\d{2}$/.test(paramDate) ? diffDaysFromToday(paramDate) : 0;
            if (paramMode === 'multi') {
                await selectStep1Mode('NHIEU_PHONG', { force: true, preserveDate: Boolean(paramDate), unlockException: diff < 7 });
            } else if (paramMode === 'single' || paramRoom) {
                await selectStep1Mode('MOT_PHONG', { force: true, preserveDate: Boolean(paramDate), unlockException: diff >= 7 });
            } else if (diff >= 7) {
                await selectStep1Mode('NHIEU_PHONG', { force: true, preserveDate: true });
            } else {
                await selectStep1Mode('MOT_PHONG', { force: true, preserveDate: true });
            }
        }
        if (paramRoom) {
            resetGroupFilters();
            codeInput.value = paramRoom;
            if (roomCodeHint) roomCodeHint.hidden = false;
            await performSearch();
        }
    } catch {
        statusMessage.textContent = 'Không tải được danh mục phòng. Vui lòng tải lại trang.';
    }
}

initialize();
