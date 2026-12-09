const access = document.getElementById('review-access');
const dashboard = document.getElementById('review-dashboard');
const loginLink = document.getElementById('review-login');
const queueBody = document.getElementById('review-queue');
const detail = document.getElementById('review-detail');
const fields = document.getElementById('review-fields');
const conflictsList = document.getElementById('review-conflicts');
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

let selectedCode = null;
let currentCanApprove = false;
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

function statusBadgeClass(displayStatus) {
    if (displayStatus === 'Trống') return 'available';
    if (displayStatus === 'Có yêu cầu chờ duyệt') return 'pending';
    return 'scheduled';
}

function renderQueue(orders) {
    queueBody.replaceChildren();
    document.getElementById('review-empty').hidden = orders.length > 0;
    document.getElementById('review-table').hidden = orders.length === 0;
    for (const order of orders) {
        const row = queueBody.insertRow();
        const notes = [];
        if (order.conflictCount > 0) notes.push(`trùng ${order.conflictCount} đơn chờ`);
        if (order.expired) notes.push('đã quá giờ bắt đầu');
        const slotSummary = `${order.roomCode} · ${formatDate(order.date)} · ${formatSlot(order)}` +
            (notes.length ? ` (${notes.join(', ')})` : '');

        for (const value of [order.code, order.fullName, slotSummary]) {
            row.insertCell().textContent = value;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Mở đơn';
        button.addEventListener('click', () => openOrder(order.code));
        row.insertCell().append(button);
    }
}

function renderDetails({ order, conflicts, frameCheck }) {
    fields.replaceChildren();
    const frameSummary = frameCheck.blockReason
        ? `${frameCheck.displayStatus} — Không thể duyệt: ${frameCheck.blockReason}`
        : `${frameCheck.displayStatus} (Có thể duyệt)`;

    const detailRows = [
        ['Mã đơn', order.code],
        ['Người đăng ký', `${order.fullName} (${order.username})`],
        ['Điện thoại', order.phone],
        ['Email', order.email],
        ['Đơn vị hoặc lớp', order.unit],
        ['Mục đích', order.purpose],
        ['Phòng', order.roomCode],
        ['Ngày', formatDate(order.date)],
        ['Ca', formatSlot(order)],
        ['Tình trạng phòng hiện tại', frameSummary]
    ];
    if (frameCheck.note) detailRows.push(['Ghi chú lịch nền', frameCheck.note]);

    for (const [label, value] of detailRows) {
        const title = document.createElement('dt');
        title.textContent = label;
        const description = document.createElement('dd');
        description.textContent = value;
        fields.append(title, description);
    }

    conflictsList.replaceChildren();
    for (const conflict of conflicts) {
        const item = document.createElement('li');
        item.textContent = `${conflict.code} · ${conflict.fullName} (${conflict.unit}) `;
        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.textContent = 'Mở đơn này';
        viewBtn.addEventListener('click', () => openOrder(conflict.code));
        item.append(viewBtn);
        conflictsList.append(item);
    }
    document.getElementById('review-no-conflicts').hidden = conflicts.length > 0;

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
        detail.scrollIntoView();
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
                btn.textContent = `${pending.fullName} (${pending.code.slice(0, 11)}…)`;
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