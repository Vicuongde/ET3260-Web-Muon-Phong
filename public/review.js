const access = document.getElementById('review-access');
const dashboard = document.getElementById('review-dashboard');
const loginLink = document.getElementById('review-login');
const filterBar = document.getElementById('review-filters');
const countAllEl = document.getElementById('count-all');
const countConflictsEl = document.getElementById('count-conflicts');
const countHighEl = document.getElementById('count-high');
const queueBody = document.getElementById('review-queue');
const detail = document.getElementById('review-detail');
const fields = document.getElementById('review-fields');
const conflictsWrap = document.getElementById('review-conflicts-wrap');
const conflictsBody = document.getElementById('review-conflicts');
const noConflictsEl = document.getElementById('review-no-conflicts');
const form = document.getElementById('review-form');
const reasonInput = document.getElementById('review-reason');
const formStatus = document.getElementById('review-form-status');
const feedback = document.getElementById('review-feedback');
const rejectButton = form.querySelector('button[value="reject"]');
const approveButton = form.querySelector('button[value="approve"]');

const scheduleForm = document.getElementById('staff-schedule-form');
const scheduleSlotSelect = document.getElementById('staff-schedule-slot');
const scheduleReset = document.getElementById('staff-schedule-reset');
const scheduleStatus = document.getElementById('staff-schedule-status');
const scheduleTable = document.getElementById('staff-schedule-table');
const scheduleList = document.getElementById('staff-schedule-list');
const scheduleSubmit = scheduleForm.querySelector('button[type="submit"]');

const baseLabels = {
    TRONG: 'Trống',
    CO_LICH_CO_DINH: 'Lịch cố định',
    KHONG_KHA_DUNG: 'Không khả dụng'
};

const vnDateTimeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
});

const HIGH_PRIORITY_PHRASES = [
    'kiểm tra', 'học bù', 'giảng dạy', 'thực hành',
    'bảo vệ', 'đồ án', 'tuyển sinh', 'ôn thi', 'lớp học phần'
];
const HIGH_PRIORITY_SINGLE_WORD = /(^|[^\p{L}\p{N}])thi([^\p{L}\p{N}]|$)/u;

const MEDIUM_PRIORITY_PHRASES = [
    'hội thảo', 'seminar', 'tập huấn', 'nghiên cứu',
    'khoa', 'viện', 'bộ môn', 'họp', 'tọa đàm'
];

let allEnrichedQueue = [];
let activeFilter = 'all';
let selectedCode = null;
let currentCanApprove = false;
let currentFifoRank = 1;
let currentConflictCount = 0;
let selection = 0;
let processing = false;

function showLogin(message) {
    access.textContent = message;
    dashboard.hidden = true;
    loginLink.hidden = false;
}

async function api(path, options) {
    const response = await fetch(path, options);
    if (response.status === 204) return null;
    const data = await response.json();
    if (!response.ok) {
        if (response.status === 401 || response.status === 403) showLogin(data.error);
        throw new Error(data.error || 'Không xử lý được yêu cầu.');
    }
    return data;
}

const formatDate = value => value.split('-').reverse().join('/');
const formatSlot = order => `${order.slotName} (${order.startTime}–${order.endTime})`;

function formatSubmittedAt(iso) {
    if (!iso) return '—';
    const parts = Object.fromEntries(
        vnDateTimeParts.formatToParts(new Date(iso)).map(part => [part.type, part.value])
    );
    return `${parts.hour}:${parts.minute}:${parts.second} ${parts.day}/${parts.month}/${parts.year}`;
}

function formatFifoDelta(deltaMs) {
    const totalSeconds = Math.max(0, Math.floor(deltaMs / 1000));
    if (totalSeconds < 60) {
        return `Sau đơn #1: +${totalSeconds} giây`;
    }
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes < 60) {
        return `Sau đơn #1: +${totalMinutes} phút`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours < 24) {
        return `Sau đơn #1: +${hours} giờ ${String(minutes).padStart(2, '0')} phút`;
    }
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `Sau đơn #1: +${days} ngày ${remHours} giờ`;
}

function classifyPriority(purpose) {
    const normalized = String(purpose || '').toLowerCase().normalize('NFC');
    if (HIGH_PRIORITY_SINGLE_WORD.test(normalized) || HIGH_PRIORITY_PHRASES.some(kw => normalized.includes(kw))) {
        return {
            level: 'high',
            label: 'ƯU TIÊN CAO • Đào tạo / Thi cử',
            shortLabel: 'Ưu tiên cao',
            className: 'priority-badge priority-high'
        };
    }
    if (MEDIUM_PRIORITY_PHRASES.some(kw => normalized.includes(kw))) {
        return {
            level: 'medium',
            label: 'ƯU TIÊN TRUNG BÌNH • Hội thảo / Sự kiện khoa',
            shortLabel: 'Ưu tiên trung bình',
            className: 'priority-badge priority-medium'
        };
    }
    return {
        level: 'standard',
        label: 'TIÊU CHUẨN • Sinh hoạt CLB / Khác',
        shortLabel: 'Tiêu chuẩn',
        className: 'priority-badge priority-standard'
    };
}

function compareByFifo(a, b) {
    const timeDiff = Date.parse(a.submittedAt) - Date.parse(b.submittedAt);
    if (timeDiff !== 0) return timeDiff;
    return String(a.code).localeCompare(String(b.code), 'en', { numeric: true });
}

function buildFifoBadge(fifoRank, groupSize, deltaMs) {
    const wrap = document.createElement('div');
    wrap.className = 'fifo-cell-wrap';

    const badge = document.createElement('span');
    if (fifoRank === 1 && groupSize > 1) {
        badge.className = 'fifo-badge fifo-first';
        badge.textContent = '#1 FIFO • Gửi sớm nhất';
    } else if (fifoRank === 1) {
        badge.className = 'fifo-badge fifo-single';
        badge.textContent = '#1 FIFO • Không trùng đơn';
    } else {
        badge.className = 'fifo-badge fifo-later';
        badge.textContent = `#${fifoRank} FIFO`;
    }
    wrap.append(badge);

    if (fifoRank > 1 && deltaMs != null) {
        const deltaEl = document.createElement('span');
        deltaEl.className = 'fifo-delta';
        deltaEl.textContent = formatFifoDelta(deltaMs);
        wrap.append(deltaEl);
    }
    return wrap;
}

function enrichQueueWithFifo(orders) {
    const groups = new Map();
    for (const order of orders) {
        const key = `${order.roomCode}|${order.date}|${order.slotCode}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(order);
    }

    const sortedGroups = [...groups.values()].map(group => {
        group.sort(compareByFifo);
        const firstTime = Date.parse(group[0].submittedAt);
        return group.map((order, idx) => ({
            ...order,
            fifoRank: idx + 1,
            groupSize: group.length,
            fifoDeltaMs: idx === 0 ? 0 : Math.max(0, Date.parse(order.submittedAt) - firstTime),
            priority: classifyPriority(order.purpose)
        }));
    });

    // Sắp xếp nhóm theo thời điểm gửi sớm nhất của đơn #1 trong nhóm để các đơn cùng khung đứng liền kề nhau
    sortedGroups.sort((g1, g2) => compareByFifo(g1[0], g2[0]));
    return sortedGroups.flat();
}

function statusBadgeClass(displayStatus) {
    if (displayStatus === 'Trống') return 'available';
    if (displayStatus === 'Có yêu cầu chờ duyệt') return 'pending';
    return 'scheduled';
}

function updateFilterCounts() {
    countAllEl.textContent = String(allEnrichedQueue.length);
    countConflictsEl.textContent = String(allEnrichedQueue.filter(o => o.groupSize > 1).length);
    countHighEl.textContent = String(allEnrichedQueue.filter(o => o.priority.level === 'high').length);
}

function renderQueue(orders) {
    allEnrichedQueue = enrichQueueWithFifo(orders);
    updateFilterCounts();
    renderFilteredQueue();
}

function renderFilteredQueue() {
    const visible = allEnrichedQueue.filter(order => {
        if (activeFilter === 'conflicts') return order.groupSize > 1;
        if (activeFilter === 'high') return order.priority.level === 'high';
        return true;
    });

    queueBody.replaceChildren();
    document.getElementById('review-empty').hidden = visible.length > 0;
    document.getElementById('review-table').hidden = visible.length === 0;

    for (const order of visible) {
        const row = queueBody.insertRow();
        if (order.groupSize > 1) row.classList.add('review-row-conflict');

        // Cột 1: Thứ tự FIFO & Thời gian gửi
        const fifoCell = row.insertCell();
        fifoCell.append(buildFifoBadge(order.fifoRank, order.groupSize, order.fifoDeltaMs));
        const timeLine = document.createElement('div');
        timeLine.className = 'fifo-timestamp';
        timeLine.textContent = formatSubmittedAt(order.submittedAt);
        fifoCell.append(timeLine);

        // Cột 2: Mã đơn
        row.insertCell().textContent = order.code;

        // Cột 3: Người đăng ký & Đơn vị
        const userCell = row.insertCell();
        const nameEl = document.createElement('div');
        nameEl.className = 'review-applicant-name';
        nameEl.textContent = order.fullName;
        const unitEl = document.createElement('div');
        unitEl.className = 'review-applicant-unit';
        unitEl.textContent = order.unit;
        userCell.append(nameEl, unitEl);

        // Cột 4: Phòng và ca + cảnh báo trùng
        const slotCell = row.insertCell();
        const slotMain = document.createElement('div');
        slotMain.textContent = `${order.roomCode} · ${formatDate(order.date)} · ${formatSlot(order)}`;
        slotCell.append(slotMain);

        if (order.groupSize > 1 || order.expired) {
            const tags = document.createElement('div');
            tags.className = 'review-slot-tags';
            if (order.groupSize > 1) {
                const conflictBadge = document.createElement('span');
                conflictBadge.className = 'conflict-warn-badge';
                conflictBadge.textContent = `Trùng ${order.groupSize - 1} đơn chờ`;
                tags.append(conflictBadge);
            }
            if (order.expired) {
                const expBadge = document.createElement('span');
                expBadge.className = 'expired-warn-badge';
                expBadge.textContent = 'Đã quá giờ bắt đầu';
                tags.append(expBadge);
            }
            slotCell.append(tags);
        }

        // Cột 5: Gợi ý ưu tiên
        const prioCell = row.insertCell();
        const prioBadge = document.createElement('span');
        prioBadge.className = order.priority.className;
        prioBadge.textContent = order.priority.label;
        prioCell.append(prioBadge);

        // Cột 6: Thao tác
        const actionCell = row.insertCell();
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Mở đơn';
        button.addEventListener('click', () => openOrder(order.code));
        actionCell.append(button);
    }
}

function renderDetails({ order, conflicts, frameCheck }) {
    fields.replaceChildren();
    const frameSummary = frameCheck.blockReason
        ? `${frameCheck.displayStatus} — Không thể duyệt: ${frameCheck.blockReason}`
        : `${frameCheck.displayStatus} (Có thể duyệt)`;

    // Xếp hàng đợi FIFO cho toàn bộ nhóm gồm đơn đang mở + các đơn chờ trùng khung
    const groupOrders = [order, ...conflicts].sort(compareByFifo);
    const firstTime = Date.parse(groupOrders[0].submittedAt);
    const rankedGroup = groupOrders.map((item, idx) => ({
        ...item,
        fifoRank: idx + 1,
        groupSize: groupOrders.length,
        fifoDeltaMs: idx === 0 ? 0 : Math.max(0, Date.parse(item.submittedAt) - firstTime),
        priority: classifyPriority(item.purpose)
    }));

    const currentRanked = rankedGroup.find(item => item.code === order.code) ?? rankedGroup[0];
    currentFifoRank = currentRanked.fifoRank;
    currentConflictCount = conflicts.length;

    const detailRows = [
        ['Mã đơn', order.code],
        ['Vị trí hàng đợi FIFO', buildFifoBadge(currentRanked.fifoRank, currentRanked.groupSize, currentRanked.fifoDeltaMs)],
        ['Gợi ý mức ưu tiên', (() => {
            const b = document.createElement('span');
            b.className = currentRanked.priority.className;
            b.textContent = currentRanked.priority.label;
            return b;
        })()],
        ['Thời điểm gửi', formatSubmittedAt(order.submittedAt)],
        ['Người đăng ký', `${order.fullName} (${order.username})`],
        ['Đơn vị hoặc lớp', order.unit],
        ['Điện thoại', order.phone],
        ['Email', order.email],
        ['Phòng – Ngày – Ca', `${order.roomCode} · ${formatDate(order.date)} · ${formatSlot(order)}`],
        ['Mục đích sử dụng', order.purpose],
        ['Tình trạng phòng hiện tại', frameSummary]
    ];
    if (frameCheck.note) detailRows.push(['Ghi chú lịch nền', frameCheck.note]);

    for (const [label, value] of detailRows) {
        const title = document.createElement('dt');
        title.textContent = label;
        const description = document.createElement('dd');
        if (value instanceof Node) {
            description.append(value);
        } else {
            description.textContent = value;
        }
        fields.append(title, description);
    }

    // Bảng Đối chiếu các đơn trùng khung giờ (khi có >= 2 đơn chờ cùng khung)
    conflictsBody.replaceChildren();
    const hasComparison = rankedGroup.length >= 2;
    noConflictsEl.hidden = hasComparison;
    conflictsWrap.hidden = !hasComparison;

    if (hasComparison) {
        for (const item of rankedGroup) {
            const row = conflictsBody.insertRow();
            const isCurrent = item.code === order.code;
            if (isCurrent) row.classList.add('comparison-row-current');

            row.insertCell().append(buildFifoBadge(item.fifoRank, item.groupSize, item.fifoDeltaMs));
            row.insertCell().textContent = item.code;

            const whoCell = row.insertCell();
            whoCell.textContent = `${item.fullName} (${item.unit})`;

            row.insertCell().textContent = formatSubmittedAt(item.submittedAt);

            const prioCell = row.insertCell();
            const prioBadge = document.createElement('span');
            prioBadge.className = item.priority.className;
            prioBadge.textContent = item.priority.shortLabel;
            prioCell.append(prioBadge);

            const purposeCell = row.insertCell();
            purposeCell.className = 'comparison-purpose-cell';
            purposeCell.textContent = item.purpose;

            const viewCell = row.insertCell();
            if (isCurrent) {
                const tag = document.createElement('span');
                tag.className = 'comparison-current-tag';
                tag.textContent = 'Đang xem';
                viewCell.append(tag);
            } else {
                const viewBtn = document.createElement('button');
                viewBtn.type = 'button';
                viewBtn.textContent = 'Xem đơn này';
                viewBtn.addEventListener('click', () => openOrder(item.code));
                viewCell.append(viewBtn);
            }
        }
    }

    currentCanApprove = Boolean(frameCheck.canApprove);
    form.hidden = order.status !== 'CHO_DUYET';
    approveButton.disabled = !currentCanApprove;
    formStatus.textContent = order.status === 'CHO_DUYET' && frameCheck.blockReason
        ? `Không thể duyệt đơn này (${frameCheck.blockReason}). Cán bộ có thể nhập lý do để từ chối.`
        : '';
}

async function openOrder(code) {
    if (processing) return;
    const version = ++selection;
    selectedCode = null;
    currentCanApprove = false;
    currentFifoRank = 1;
    currentConflictCount = 0;
    detail.hidden = true;
    form.reset();
    formStatus.textContent = '';
    feedback.textContent = '';
    try {
        const result = await api(`/api/reviews/${encodeURIComponent(code)}`);
        if (version !== selection) return;
        selectedCode = code;
        renderDetails(result);
        detail.hidden = false;
        detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (result.order.status !== 'CHO_DUYET') feedback.textContent = 'Đơn này đã kết thúc xử lý.';
    } catch (error) {
        if (version === selection) feedback.textContent = error.message;
    }
}

function renderRoomSchedule(frames) {
    scheduleList.replaceChildren();
    scheduleTable.hidden = frames.length === 0;
    scheduleStatus.textContent = frames.length
        ? `Hiển thị ${frames.length} khung lịch phòng.`
        : 'Không tìm thấy khung lịch phòng phù hợp.';

    for (const frame of frames) {
        const row = scheduleList.insertRow();
        const roomMeta = [frame.roomType, frame.capacity != null ? `${frame.capacity} người` : null].filter(Boolean).join(' · ');
        row.insertCell().textContent = roomMeta ? `${frame.roomCode} (${roomMeta})` : frame.roomCode;
        row.insertCell().textContent = formatDate(frame.date);
        row.insertCell().textContent = formatSlot(frame);
        row.insertCell().textContent = frame.note
            ? `${baseLabels[frame.baseStatus] ?? frame.baseStatus} (${frame.note})`
            : (baseLabels[frame.baseStatus] ?? frame.baseStatus);

        const statusCell = row.insertCell();
        const badge = document.createElement('span');
        badge.className = statusBadgeClass(frame.displayStatus);
        badge.textContent = frame.expired ? `${frame.displayStatus} (Đã qua giờ)` : frame.displayStatus;
        statusCell.append(badge);

        const approvedCell = row.insertCell();
        if (frame.approvedOrder) {
            const link = document.createElement('a');
            link.href = `/booking-records.html#${encodeURIComponent(frame.approvedOrder.code)}`;
            link.textContent = `${frame.approvedOrder.code} · ${frame.approvedOrder.fullName}`;
            approvedCell.append(link);
        } else {
            approvedCell.textContent = '—';
        }

        const pendingCell = row.insertCell();
        if (frame.pendingOrders.length) {
            for (const [index, pending] of frame.pendingOrders.entries()) {
                if (index > 0) pendingCell.append(document.createElement('br'));
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = `${pending.fullName} (${pending.code})`;
                btn.addEventListener('click', () => openOrder(pending.code));
                pendingCell.append(btn);
            }
        } else {
            pendingCell.textContent = '0 đơn';
        }
    }
}

async function loadRoomSchedule() {
    const dateInput = scheduleForm.elements.date;
    if (!dateInput.validity.valid) {
        scheduleStatus.textContent = 'Ngày sử dụng không hợp lệ.';
        scheduleTable.hidden = true;
        return;
    }
    scheduleSubmit.disabled = true;
    scheduleStatus.textContent = 'Đang kiểm tra tình trạng phòng…';
    try {
        const query = new URLSearchParams(new FormData(scheduleForm));
        const frames = await api('/api/reviews/room-schedule?' + query);
        renderRoomSchedule(frames);
    } catch (error) {
        scheduleTable.hidden = true;
        scheduleStatus.textContent = error.message;
    } finally {
        scheduleSubmit.disabled = false;
    }
}

filterBar.addEventListener('click', event => {
    const button = event.target.closest('.review-filter-btn');
    if (!button) return;
    activeFilter = button.dataset.filter || 'all';
    for (const btn of filterBar.querySelectorAll('.review-filter-btn')) {
        btn.classList.toggle('is-active', btn === button);
    }
    renderFilteredQueue();
});

form.addEventListener('submit', async event => {
    event.preventDefault();
    const decision = event.submitter?.value;
    if (!selectedCode || !decision || processing) return;
    if (decision === 'approve' && !currentCanApprove) return;

    const reason = reasonInput.value.trim();
    if (decision === 'reject' && !reason) {
        formStatus.textContent = 'Hãy nhập lý do từ chối.';
        reasonInput.focus();
        return;
    }

    if (decision === 'approve' && currentConflictCount > 0) {
        const confirmMessage = `Đơn ${selectedCode} đang ở vị trí #${currentFifoRank} FIFO. Nếu duyệt đơn này, hệ thống sẽ cấp phòng và tự động TỪ CHỐI ${currentConflictCount} đơn chờ trùng khung giờ còn lại (kèm gửi email thông báo). Bạn có chắc chắn muốn duyệt?`;
        if (!window.confirm(confirmMessage)) return;
    }

    processing = true;
    rejectButton.disabled = true;
    approveButton.disabled = true;
    formStatus.textContent = '';
    try {
        const { order, rejectedConflicts } = await api(`/api/reviews/${encodeURIComponent(selectedCode)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ decision, reason })
        });
        selectedCode = null;
        currentCanApprove = false;
        currentFifoRank = 1;
        currentConflictCount = 0;
        detail.hidden = true;
        const result = decision === 'approve' ? 'Đã duyệt' : 'Đã từ chối';
        feedback.textContent = `${result} đơn ${order.code}.` +
            (rejectedConflicts ? ` Đã tự động từ chối ${rejectedConflicts} đơn trùng khung.` : '');
        try {
            const [queue] = await Promise.all([api('/api/reviews'), loadRoomSchedule()]);
            renderQueue(queue);
        } catch {
            feedback.textContent += ' Hãy tải lại trang để cập nhật danh sách.';
        }
    } catch (error) {
        formStatus.textContent = error.message;
    } finally {
        processing = false;
        rejectButton.disabled = false;
        approveButton.disabled = !currentCanApprove;
    }
});

scheduleForm.addEventListener('submit', event => {
    event.preventDefault();
    loadRoomSchedule();
});

scheduleReset.addEventListener('click', () => {
    scheduleForm.reset();
    loadRoomSchedule();
});

document.getElementById('review-logout').addEventListener('click', async () => {
    try {
        await api('/api/session', { method: 'DELETE' });
        try { sessionStorage.removeItem('et3260_nav_session'); } catch {}
        location.assign('/login.html');
    } catch {
        feedback.textContent = 'Không đăng xuất được. Vui lòng thử lại.';
    }
});

async function initialize() {
    try {
        const { username, role } = await api('/api/session');
        if (role !== 'staff') {
            showLogin('Chỉ cán bộ được xét duyệt đơn.');
            return;
        }
        const [queue, slots] = await Promise.all([api('/api/reviews'), api('/api/room-slots')]);
        for (const slot of slots) {
            scheduleSlotSelect.add(new Option(`${slot.name} (${slot.startTime}–${slot.endTime})`, slot.code));
        }
        renderQueue(queue);
        access.textContent = '';
        document.getElementById('review-user').textContent = `Cán bộ ${username}`;
        dashboard.hidden = false;
        await loadRoomSchedule();
    } catch (error) {
        if (loginLink.hidden) access.textContent = error.message;
    }
}

initialize();
