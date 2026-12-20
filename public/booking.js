const form = document.getElementById('booking-form');
const access = document.getElementById('booking-access');
const dashboard = document.getElementById('booking-dashboard');
const loginLink = document.getElementById('booking-login');
const frameList = document.getElementById('frame-list');
const frameStatus = document.getElementById('frame-status');
const history = document.getElementById('booking-history');
const historyTable = document.getElementById('history-table');
const historyStatus = document.getElementById('history-status');
const ordersFilterBar = document.getElementById('orders-status-filters');
const ordersSearchInput = document.getElementById('orders-search');
const countAllEl = document.getElementById('orders-count-all');
const countPendingEl = document.getElementById('orders-count-pending');
const countApprovedEl = document.getElementById('orders-count-approved');
const countCancelReqEl = document.getElementById('orders-count-cancel-req');
const countRejectedEl = document.getElementById('orders-count-rejected');
const countCancelledEl = document.getElementById('orders-count-cancelled');
const cancelReqModal = document.getElementById('cancel-request-modal');
const cancelReqSubtitle = document.getElementById('cancel-req-subtitle');
const cancelReqForm = document.getElementById('cancel-request-form');
const cancelReqReason = document.getElementById('cancel-request-reason');
const cancelReqError = document.getElementById('cancel-request-error');
const cancelReqSubmit = document.getElementById('cancel-request-submit');
const cancelReqClose = document.getElementById('cancel-request-close');
const cancelQuotaBar = document.getElementById('cancel-quota-bar');
const cancelQuotaCount = document.getElementById('cancel-quota-count');
const cancelQuotaNote = document.getElementById('cancel-quota-note');
const selfCancelModal = document.getElementById('self-cancel-modal');
const selfCancelSubtitle = document.getElementById('self-cancel-subtitle');
const selfCancelForm = document.getElementById('self-cancel-form');
const selfCancelReason = document.getElementById('self-cancel-reason');
const selfCancelError = document.getElementById('self-cancel-error');
const selfCancelSubmit = document.getElementById('self-cancel-submit');
const selfCancelClose = document.getElementById('self-cancel-close');
const orderDetail = document.getElementById('order-detail');
const orderDetailStatus = document.getElementById('order-detail-status');
const orderDetailFields = document.getElementById('order-detail-fields');
const orderDetailClose = document.getElementById('order-detail-close');
const captchaImage = document.getElementById('captcha-image');
const captchaRefresh = document.getElementById('captcha-refresh');
const captchaIdInput = document.getElementById('captcha-id');
const captchaCodeInput = document.getElementById('captcha-code');
const successModal = document.getElementById('booking-success-modal');
const successModalSubtitle = document.getElementById('success-modal-subtitle');
const successModalSummary = document.getElementById('success-modal-summary');
const successModalWarning = document.getElementById('success-modal-warning');
const modalViewOrdersBtn = document.getElementById('modal-view-orders');
const modalCloseBtn = document.getElementById('modal-close');
const submissionStatus = document.getElementById('submission-status');
const submitButton = form.querySelector('button[type="submit"]');
const frameFields = ['roomCode', 'date', 'slotCode'];
const frameLabels = { TRONG: 'Trống (TRONG)', CO_LICH_CO_DINH: 'Có lịch cố định', KHONG_KHA_DUNG: 'Không khả dụng' };
const orderLabels = {
    CHO_DUYET: 'Chờ duyệt',
    DA_DUYET: 'Đã duyệt',
    YEU_CAU_HUY: 'Chờ duyệt hủy',
    DA_HUY: 'Đã hủy',
    TU_CHOI: 'Từ chối'
};
const cancelRoleLabels = {
    NGUOI_DANG_KY: 'Người đăng ký',
    QUAN_LY: 'Cán bộ quản lý (Phòng KHĐT-KT)'
};
const registrationTypeLabels = {
    MOT_PHONG: 'Một phòng',
    NHIEU_PHONG: 'Nhiều phòng'
};
const timeFormat = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short'
});
let options;
let allMyOrders = [];
let activeOrderStatusFilter = '';
let currentProfile = null;
let activeDetailCode = null;
let activeCancelReqOrder = null;
let activeSelfCancelOrder = null;
let dailyCancelUsed = 0;
let dailyCancelLimit = 3;
let cooldownRemainingSeconds = 0;
let detailAbortController;

const displayDate = date => date.split('-').reverse().join('/');
const displaySlot = (name, start, end) => `${name} (${start}–${end})`;
const displayGroupedSlot = item => item.periodLabel
    ? `${item.slotName} • ${item.periodLabel}`
    : displaySlot(item.slotName, item.startTime, item.endTime);
const getOrderItems = order => {
    if (Array.isArray(order.groupedItems) && order.groupedItems.length) return order.groupedItems;
    if (Array.isArray(order.items) && order.items.length) return order.items;
    return [{
        roomCode: order.roomCode,
        date: order.date,
        slotCode: order.slotCode,
        slotName: order.slotName,
        startTime: order.startTime,
        endTime: order.endTime,
        periodLabel: order.periodLabel || ''
    }];
};

function showLogin() {
    const next = location.hash === '#my-requests' ? '?next=orders' : '';
    access.textContent = 'Bạn cần đăng nhập để gửi hoặc xem đơn.';
    dashboard.hidden = true;
    loginLink.href = '/login.html' + next;
    loginLink.hidden = false;
}

async function api(path, config) {
    const response = await fetch(path, config);
    if (response.status === 401) showLogin();
    if (response.status === 204) return null;
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Không xử lý được yêu cầu.');
    return data;
}

function addCells(row, values) {
    for (const value of values) row.insertCell().textContent = value;
}

function frameLabel(frame) {
    return frame.reserved ? 'Đã có đơn được duyệt' : frameLabels[frame.status];
}

function updateFrameStatus() {
    const selected = frameFields.map(field => form.elements[field].value.trim());
    if (selected.some(value => !value)) {
        frameStatus.textContent = 'Chọn phòng, ngày và ca để kiểm tra lịch nền.';
        return;
    }
    const frame = options.frames.find(item => frameFields.every((field, index) => item[field] === selected[index]));
    if (!frame) {
        frameStatus.textContent = `Khung phòng, ngày và ca này chưa mở (đang chọn ${selected[0]} · ${displayDate(selected[1])}).`;
        return;
    }
    if (frame.expired) {
        frameStatus.textContent = `Lịch nền: ${frameLabel(frame)} (Ca sử dụng đã bắt đầu, không thể đăng ký).`;
        return;
    }
    if (frame.tooSoon && options.minAdvanceDays > 0) {
        frameStatus.textContent = `Lịch nền: ${frameLabel(frame)}. Yêu cầu đăng ký phòng trực tuyến phải gửi trước ít nhất ${options.minAdvanceDays} ngày làm việc.`;
        return;
    }
    const label = `Lịch nền: ${frameLabel(frame)}.`;
    frameStatus.textContent = frame.warning ? `${label} ${frame.warning}` : label;
}

function selectFrame(frame) {
    form.elements.roomCode.value = frame.roomCode;
    form.elements.date.value = frame.date;
    form.elements.slotCode.value = frame.slotCode;
    updateFrameStatus();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFrames() {
    const slotsByCode = new Map(options.slots.map(slot => [slot.code, slot]));
    frameList.replaceChildren();
    for (const frame of options.frames) {
        const slot = slotsByCode.get(frame.slotCode);
        const label = frame.expired ? `${frameLabel(frame)} (Đã quá giờ)` : frameLabel(frame);
        const row = frameList.insertRow();
        addCells(row, [
            frame.roomCode, displayDate(frame.date), displaySlot(slot.name, slot.startTime, slot.endTime),
            frame.warning ? `${label}. ${frame.warning}` : label
        ]);
        const pickCell = row.insertCell();
        if (frame.status === 'TRONG' && !frame.reserved && !frame.expired) {
            const pickButton = document.createElement('button');
            pickButton.type = 'button';
            pickButton.textContent = 'Chọn khung';
            pickButton.addEventListener('click', () => selectFrame(frame));
            pickCell.append(pickButton);
        } else {
            pickCell.textContent = '—';
        }
    }
    updateFrameStatus();
}

function closeOrderDetail() {
    detailAbortController?.abort();
    activeDetailCode = null;
    orderDetailFields.replaceChildren();
    orderDetailFields.hidden = true;
    orderDetailStatus.textContent = '';
    orderDetail.hidden = true;
}

async function loadCaptcha() {
    captchaIdInput.value = '';
    captchaCodeInput.value = '';
    captchaImage.replaceChildren();
    try {
        const { captchaId, svg } = await api('/api/captcha');
        captchaIdInput.value = captchaId;
        const img = document.createElement('img');
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        img.alt = 'Mã bảo vệ Captcha';
        img.width = 180;
        img.height = 54;
        captchaImage.append(img);
    } catch {
        captchaImage.textContent = 'Không tải được mã bảo vệ.';
    }
}

function renderOrderDetail(order) {
    orderDetailFields.replaceChildren();
    const items = getOrderItems(order);
    const frameRows = items.length > 1
        ? [
            ['Số khung phòng / ca', `${items.length} khung`],
            ['Danh sách khung đăng ký', items.map((item, idx) => `${idx + 1}. ${item.roomCode} · ${displayDate(item.date)} · ${displayGroupedSlot(item)}`).join('\n')]
        ]
        : [
            ['Phòng', items[0].roomCode],
            ['Ngày sử dụng', displayDate(items[0].date)],
            ['Ca & Tiết sử dụng', displayGroupedSlot(items[0])]
        ];
    const rows = [
        ['Mã đơn', order.code],
        ['Loại đăng ký', registrationTypeLabels[order.registrationType] ?? order.registrationType ?? 'Một phòng'],
        ['Mức ưu tiên', order.priorityLabel ?? 'Ưu tiên thường'],
        ...(order.priorityWarning ? [['Lưu ý ưu tiên', order.priorityWarning]] : []),
        ['Trạng thái', orderLabels[order.status] ?? order.status],
        ['Họ tên', order.fullName],
        ['Số điện thoại', order.phone],
        ['Email', order.email],
        ['Đơn vị hoặc lớp', order.unit],
        ...frameRows,
        ['Mục đích sử dụng', order.purpose],
        ['Thời điểm gửi', timeFormat.format(new Date(order.submittedAt))]
    ];

    if (order.reviewedBy || order.reviewedAt) {
        const isCancelledAfterApprove = order.status === 'DA_HUY';
        rows.push([
            isCancelledAfterApprove ? 'Người duyệt trước đó' : 'Người xử lý',
            order.reviewedBy ?? '—'
        ]);
        if (order.reviewedAt) {
            rows.push([
                isCancelledAfterApprove ? 'Thời điểm duyệt trước đó' : 'Thời điểm xử lý',
                timeFormat.format(new Date(order.reviewedAt))
            ]);
        }
    }
    if (order.rejectionReason) {
        rows.push(['Lý do từ chối', order.rejectionReason]);
    }
    if (order.approvedOrderCode) {
        rows.push(['Mã đơn được cấp phòng', order.approvedOrderCode]);
    }
    if (order.cancelRequestedAt) {
        rows.push(['Thời điểm yêu cầu hủy', timeFormat.format(new Date(order.cancelRequestedAt))]);
    }
    if (order.cancelRequestReason) {
        rows.push(['Lý do xin hủy', order.cancelRequestReason]);
    }
    if (order.cancelRejectNote) {
        rows.push(['Phản hồi từ chối hủy của cán bộ', order.cancelRejectNote]);
    }
    if (order.cancelledBy || order.cancelledAt) {
        rows.push(['Người hủy', order.cancelledBy ?? '—']);
        if (order.cancelledByRole) {
            rows.push(['Vai trò người hủy', cancelRoleLabels[order.cancelledByRole] ?? order.cancelledByRole]);
        }
        if (order.cancelledAt) {
            rows.push(['Thời điểm hủy', timeFormat.format(new Date(order.cancelledAt))]);
        }
    }
    if (order.cancellationReason) {
        rows.push(['Lý do hủy', order.cancellationReason]);
    }

    for (const [label, value] of rows) {
        const term = document.createElement('dt');
        term.textContent = label;
        const desc = document.createElement('dd');
        desc.textContent = value;
        if (String(value).includes('\n')) desc.style.whiteSpace = 'pre-line';
        orderDetailFields.append(term, desc);
    }
    orderDetailFields.hidden = false;
}

async function openOrderDetail(code) {
    detailAbortController?.abort();
    const controller = new AbortController();
    detailAbortController = controller;
    activeDetailCode = code;
    orderDetailFields.replaceChildren();
    orderDetailFields.hidden = true;
    orderDetailStatus.textContent = 'Đang tải chi tiết đơn…';
    orderDetail.hidden = false;
    orderDetail.scrollIntoView();

    try {
        const order = await api(`/api/bookings/${encodeURIComponent(code)}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        renderOrderDetail(order);
        orderDetailStatus.textContent = '';
    } catch (error) {
        if (!controller.signal.aborted) {
            orderDetailStatus.textContent = error.message;
        }
    }
}

function orderStatusBadgeClass(status) {
    if (status === 'DA_DUYET') return 'slot-status-pill slot-pill-available';
    if (status === 'CHO_DUYET') return 'slot-status-pill slot-pill-pending';
    if (status === 'YEU_CAU_HUY') return 'slot-status-pill slot-pill-cancel-req';
    if (status === 'TU_CHOI') return 'slot-status-pill slot-pill-busy';
    return 'slot-status-pill slot-pill-closed';
}

function updateOrderFilterCounts() {
    if (!countAllEl) return;
    countAllEl.textContent = String(allMyOrders.length);
    countPendingEl.textContent = String(allMyOrders.filter(o => o.status === 'CHO_DUYET').length);
    countApprovedEl.textContent = String(allMyOrders.filter(o => o.status === 'DA_DUYET').length);
    if (countCancelReqEl) countCancelReqEl.textContent = String(allMyOrders.filter(o => o.status === 'YEU_CAU_HUY').length);
    countRejectedEl.textContent = String(allMyOrders.filter(o => o.status === 'TU_CHOI').length);
    countCancelledEl.textContent = String(allMyOrders.filter(o => o.status === 'DA_HUY').length);
}

function renderFilteredHistory() {
    const keyword = (ordersSearchInput?.value ?? '').trim().toUpperCase();
    const visibleOrders = allMyOrders.filter(order => {
        if (activeOrderStatusFilter && order.status !== activeOrderStatusFilter) return false;
        if (keyword) {
            const items = getOrderItems(order);
            const matchCode = order.code.toUpperCase().includes(keyword);
            const matchRoom = items.some(item => item.roomCode.toUpperCase().includes(keyword));
            if (!matchCode && !matchRoom) return false;
        }
        return true;
    });

    history.replaceChildren();
    historyTable.hidden = visibleOrders.length === 0;
    if (allMyOrders.length === 0) {
        historyStatus.textContent = 'Bạn chưa có đơn đăng ký nào. Bấm "+ Đăng ký phòng mới" để tra cứu và đặt phòng.';
    } else if (visibleOrders.length === 0) {
        historyStatus.textContent = 'Không tìm thấy đơn phù hợp với bộ lọc hiện tại.';
    } else {
        historyStatus.textContent = `Hiển thị ${visibleOrders.length} / ${allMyOrders.length} đơn đăng ký.`;
    }

    for (const order of visibleOrders) {
        const items = getOrderItems(order);
        const row = history.insertRow();

        const codeCell = row.insertCell();
        const codeStrong = document.createElement('strong');
        codeStrong.textContent = order.code;
        codeCell.append(codeStrong);
        if (items.length > 1) {
            const multiTag = document.createElement('div');
            multiTag.className = 'multi-order-tag';
            multiTag.textContent = `Nhiều phòng (${items.length} khung)`;
            codeCell.append(multiTag);
        }
        if (order.priorityLabel) {
            const prioTag = document.createElement('div');
            prioTag.className = `priority-badge priority-tier-${order.priorityTier || 3} priority-compact`;
            prioTag.textContent = order.priorityLabel;
            codeCell.append(prioTag);
        }

        const roomCell = row.insertCell();
        const dateCell = row.insertCell();
        const slotCell = row.insertCell();
        if (items.length === 1) {
            roomCell.textContent = items[0].roomCode;
            dateCell.textContent = displayDate(items[0].date);
            slotCell.textContent = displayGroupedSlot(items[0]);
        } else {
            for (const item of items) {
                const rLine = document.createElement('div');
                rLine.className = 'multi-cell-line';
                rLine.textContent = item.roomCode;
                roomCell.append(rLine);

                const dLine = document.createElement('div');
                dLine.className = 'multi-cell-line';
                dLine.textContent = displayDate(item.date);
                dateCell.append(dLine);

                const sLine = document.createElement('div');
                sLine.className = 'multi-cell-line';
                sLine.textContent = displayGroupedSlot(item);
                slotCell.append(sLine);
            }
        }

        const purposeCell = row.insertCell();
        purposeCell.className = 'orders-purpose-cell';
        purposeCell.textContent = order.purpose;

        row.insertCell().textContent = timeFormat.format(new Date(order.submittedAt));

        const statusCell = row.insertCell();
        const badge = document.createElement('span');
        badge.className = orderStatusBadgeClass(order.status);
        badge.textContent = orderLabels[order.status] ?? order.status;
        statusCell.append(badge);

        const noteCell = row.insertCell();
        noteCell.className = 'orders-note-cell';
        let hasNote = false;
        if (order.reviewedAt) {
            const reviewNote = document.createElement('p');
            reviewNote.className = 'booking-history-note';
            reviewNote.textContent = order.status === 'DA_HUY'
                ? `Đã duyệt trước đó bởi ${order.reviewedBy} lúc ${timeFormat.format(new Date(order.reviewedAt))}`
                : `${order.reviewedBy} xử lý lúc ${timeFormat.format(new Date(order.reviewedAt))}`;
            noteCell.append(reviewNote);
            hasNote = true;
        }
        if (order.rejectionReason) {
            const reason = document.createElement('p');
            reason.className = 'booking-history-note';
            reason.textContent = `Lý do từ chối: ${order.rejectionReason}`;
            noteCell.append(reason);
            hasNote = true;
        }
        if (order.status === 'YEU_CAU_HUY' && order.cancelRequestReason) {
            const cancelReqNote = document.createElement('p');
            cancelReqNote.className = 'booking-history-note';
            cancelReqNote.textContent = `Lý do xin hủy: ${order.cancelRequestReason}`;
            noteCell.append(cancelReqNote);
            hasNote = true;
        }
        if (order.status === 'DA_DUYET' && order.cancelRejectNote) {
            const rejectCancelNote = document.createElement('p');
            rejectCancelNote.className = 'booking-history-note';
            rejectCancelNote.textContent = `Phòng KHĐT-KT từ chối yêu cầu hủy: ${order.cancelRejectNote}`;
            noteCell.append(rejectCancelNote);
            hasNote = true;
        }
        if (order.cancelledAt) {
            const cancelNote = document.createElement('p');
            cancelNote.className = 'booking-history-note';
            const roleText = order.cancelledByRole ? ` (${cancelRoleLabels[order.cancelledByRole] ?? order.cancelledByRole})` : '';
            cancelNote.textContent = `${order.cancelledBy}${roleText} hủy lúc ${timeFormat.format(new Date(order.cancelledAt))}`;
            noteCell.append(cancelNote);
            hasNote = true;
        }
        if (order.status === 'DA_HUY' && order.cancellationReason) {
            const reason = document.createElement('p');
            reason.className = 'booking-history-note';
            reason.textContent = `Lý do hủy: ${order.cancellationReason}`;
            noteCell.append(reason);
            hasNote = true;
        }
        if (!hasNote) {
            noteCell.textContent = order.status === 'CHO_DUYET' ? 'Đang chờ Phòng KHĐT-KT xét duyệt' : '—';
        }

        const action = row.insertCell();
        const buttons = document.createElement('div');
        buttons.className = 'booking-row-actions';

        const detailButton = document.createElement('button');
        detailButton.type = 'button';
        detailButton.textContent = 'Xem chi tiết';
        detailButton.addEventListener('click', () => openOrderDetail(order.code));
        buttons.append(detailButton);

        if (order.status === 'CHO_DUYET') {
            const quotaExhausted = dailyCancelUsed >= dailyCancelLimit;
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'self-cancel-btn';
            cancelBtn.textContent = 'Hủy yêu cầu';
            cancelBtn.disabled = quotaExhausted;
            if (!quotaExhausted) {
                cancelBtn.addEventListener('click', () => openSelfCancelModal(order));
            }
            buttons.append(cancelBtn);
            if (quotaExhausted) {
                const exhaustedNote = document.createElement('span');
                exhaustedNote.className = 'order-action-note';
                exhaustedNote.textContent = `Đã hết lượt tự hủy trong ngày (${dailyCancelUsed}/${dailyCancelLimit}). Liên hệ Phòng KHĐT-KT nếu cần hỗ trợ.`;
                buttons.append(exhaustedNote);
            }
        } else if (order.status === 'DA_DUYET') {
            const reqCancelBtn = document.createElement('button');
            reqCancelBtn.type = 'button';
            reqCancelBtn.className = 'cancel-request-btn';
            reqCancelBtn.textContent = 'Yêu cầu hủy phòng';
            reqCancelBtn.addEventListener('click', () => openCancelRequestModal(order));
            buttons.append(reqCancelBtn);
        } else if (order.status === 'YEU_CAU_HUY') {
            const waitingCancelNote = document.createElement('span');
            waitingCancelNote.className = 'order-action-note';
            waitingCancelNote.textContent = 'Đang chờ cán bộ duyệt hủy';
            buttons.append(waitingCancelNote);
        }
        action.append(buttons);
    }
}

function openCancelRequestModal(order) {
    activeCancelReqOrder = order;
    const items = getOrderItems(order);
    const summary = items.length > 1
        ? `${order.code} (${items.length} khung phòng/ca)`
        : `${order.code} · Phòng ${items[0].roomCode} · ${displayDate(items[0].date)} · ${items[0].slotName}`;
    cancelReqSubtitle.textContent = `Gửi yêu cầu hủy cho đơn ${summary}. Lịch phòng sẽ được giải phóng sau khi Phòng KHĐT-KT xác nhận hủy.`;
    cancelReqReason.value = '';
    cancelReqError.textContent = '';
    cancelReqModal.hidden = false;
    document.body.classList.add('modal-open');
    cancelReqReason.focus();
}

function closeCancelRequestModal() {
    activeCancelReqOrder = null;
    cancelReqModal.hidden = true;
    document.body.classList.remove('modal-open');
}

function updateCancelQuotaDisplay() {
    if (!cancelQuotaBar || !cancelQuotaCount) return;
    cancelQuotaCount.textContent = `${dailyCancelUsed} / ${dailyCancelLimit} lượt`;
    const exhausted = dailyCancelUsed >= dailyCancelLimit;
    cancelQuotaBar.classList.toggle('is-exhausted', exhausted);
    if (cancelQuotaNote) {
        if (exhausted) {
            cancelQuotaNote.textContent = `— Đã hết lượt tự hủy trong ngày (${dailyCancelUsed}/${dailyCancelLimit}). Liên hệ Phòng KHĐT-KT nếu cần hỗ trợ.`;
            cancelQuotaNote.hidden = false;
        } else if (cooldownRemainingSeconds > 0) {
            cancelQuotaNote.textContent = `— Vừa tự hủy đơn (chờ ${cooldownRemainingSeconds} giây trước khi gửi đơn mới).`;
            cancelQuotaNote.hidden = false;
        } else {
            cancelQuotaNote.textContent = '';
            cancelQuotaNote.hidden = true;
        }
    }
}

function openSelfCancelModal(order) {
    activeSelfCancelOrder = order;
    const items = getOrderItems(order);
    const summary = items.length > 1
        ? `${order.code} (${items.length} khung phòng/ca)`
        : `${order.code} · Phòng ${items[0].roomCode} · ${displayDate(items[0].date)} · ${items[0].slotName}`;
    selfCancelSubtitle.textContent = `Bạn có chắc chắn muốn hủy yêu cầu đang chờ duyệt ${summary}? (Lượt tự hủy hôm nay: ${dailyCancelUsed}/${dailyCancelLimit}).`;
    selfCancelReason.value = '';
    selfCancelError.textContent = '';
    selfCancelModal.hidden = false;
    document.body.classList.add('modal-open');
    selfCancelReason.focus();
}

function closeSelfCancelModal() {
    activeSelfCancelOrder = null;
    selfCancelModal.hidden = true;
    document.body.classList.remove('modal-open');
}

function renderHistory(payload) {
    if (Array.isArray(payload)) {
        allMyOrders = payload;
    } else {
        allMyOrders = payload?.orders ?? [];
        if (typeof payload?.daily_cancel_used === 'number') dailyCancelUsed = payload.daily_cancel_used;
        if (typeof payload?.daily_cancel_limit === 'number') dailyCancelLimit = payload.daily_cancel_limit;
        if (typeof payload?.cooldown_remaining_seconds === 'number') cooldownRemainingSeconds = payload.cooldown_remaining_seconds;
    }
    updateCancelQuotaDisplay();
    updateOrderFilterCounts();
    renderFilteredHistory();
}

function syncRoomOptions() {
    const roomSelect = form.elements.roomCode;
    const previous = roomSelect.value;
    roomSelect.replaceChildren(new Option('Chọn phòng', ''));
    for (const room of options.rooms) {
        const type = room.roomType ?? 'Chưa có dữ liệu loại phòng';
        const capacity = room.capacity === null ? 'Chưa có dữ liệu sức chứa' : `${room.capacity} người`;
        const label = `${room.code} · ${type} · ${capacity}`;
        roomSelect.add(new Option(room.demo ? `${label} (minh họa)` : label, room.code));
    }
    if (previous && options.rooms.some(room => room.code === previous)) {
        roomSelect.value = previous;
    }
}

async function refresh() {
    try {
        const [nextOptions, orders] = await Promise.all([api('/api/booking-options'), api('/api/bookings')]);
        options = nextOptions;
        syncRoomOptions();
        renderFrames();
        renderHistory(orders);
    } catch {
        historyStatus.textContent = 'Không tải được dữ liệu mới. Vui lòng tải lại trang.';
    }
}

async function cancelOrder(order, button) {
    if (!window.confirm(`Hủy đơn ${order.code}?`)) return;
    button.disabled = true;
    try {
        await api(`/api/bookings/${encodeURIComponent(order.code)}/cancel`, { method: 'PATCH' });
        await refresh();
        if (activeDetailCode === order.code) {
            await openOrderDetail(order.code);
        }
    } catch (error) {
        historyStatus.textContent = error.message;
        button.disabled = false;
    }
}

const handleFrameFieldChange = event => {
    if (frameFields.includes(event.target.name)) updateFrameStatus();
};
form.addEventListener('change', handleFrameFieldChange);
form.addEventListener('input', handleFrameFieldChange);

function resetBookingFormAfterSubmit() {
    form.elements.roomCode.value = '';
    form.elements.date.value = '';
    form.elements.slotCode.value = '';
    form.elements.purpose.value = '';
    if (currentProfile) {
        if (currentProfile.fullName) form.elements.fullName.value = currentProfile.fullName;
        if (currentProfile.phone) form.elements.phone.value = currentProfile.phone;
        if (currentProfile.email) form.elements.email.value = currentProfile.email;
        if (currentProfile.unit) form.elements.unit.value = currentProfile.unit;
    }
    updateFrameStatus();
}

function closeSuccessModal() {
    successModal.hidden = true;
    document.body.classList.remove('modal-open');
}

function showSuccessModal(order, warning) {
    successModalSubtitle.textContent = `Email xác nhận đã được gửi tới ${order.email}. Yêu cầu đang chờ Phòng KHĐT-KT xét duyệt.`;
    successModalSummary.replaceChildren();
    const summaryRows = [
        ['Mã đơn', order.code],
        ['Phòng', order.roomCode],
        ['Ngày sử dụng', displayDate(order.date)],
        ['Ca sử dụng', displaySlot(order.slotName, order.startTime, order.endTime)],
        ['Trạng thái', orderLabels[order.status] ?? order.status]
    ];
    for (const [label, value] of summaryRows) {
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        successModalSummary.append(dt, dd);
    }
    if (warning) {
        successModalWarning.textContent = warning;
        successModalWarning.hidden = false;
    } else {
        successModalWarning.textContent = '';
        successModalWarning.hidden = true;
    }
    successModal.hidden = false;
    document.body.classList.add('modal-open');
    modalViewOrdersBtn.focus();
}

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    submissionStatus.textContent = '';
    try {
        const { order, warning } = await api('/api/bookings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(new FormData(form)))
        });
        const message = `Đã gửi yêu cầu đăng ký thành công. Yêu cầu đang chờ xét duyệt. Mã đơn: ${order.code}.`;
        submissionStatus.textContent = warning ? `${message} ${warning}` : message;
        resetBookingFormAfterSubmit();
        await refresh();
        showSuccessModal(order, warning);
    } catch (error) {
        submissionStatus.textContent = error.message;
    } finally {
        await loadCaptcha();
        submitButton.disabled = false;
    }
});

modalCloseBtn.addEventListener('click', closeSuccessModal);
modalViewOrdersBtn.addEventListener('click', async () => {
    closeSuccessModal();
    await refresh();
    document.getElementById('my-requests').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
successModal.addEventListener('click', event => {
    if (event.target === successModal) closeSuccessModal();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        if (!successModal.hidden) closeSuccessModal();
        if (cancelReqModal && !cancelReqModal.hidden) closeCancelRequestModal();
        if (selfCancelModal && !selfCancelModal.hidden) closeSelfCancelModal();
    }
});

if (selfCancelClose) {
    selfCancelClose.addEventListener('click', closeSelfCancelModal);
}
if (selfCancelModal) {
    selfCancelModal.addEventListener('click', event => {
        if (event.target === selfCancelModal) closeSelfCancelModal();
    });
}
if (selfCancelForm) {
    selfCancelForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!activeSelfCancelOrder || selfCancelSubmit.disabled) return;
        selfCancelSubmit.disabled = true;
        selfCancelError.textContent = '';
        const targetCode = activeSelfCancelOrder.code;
        const reason = selfCancelReason.value.trim();
        try {
            const result = await api(`/api/bookings/${encodeURIComponent(targetCode)}/cancel`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason })
            });
            if (typeof result?.daily_cancel_used === 'number') dailyCancelUsed = result.daily_cancel_used;
            if (typeof result?.daily_cancel_limit === 'number') dailyCancelLimit = result.daily_cancel_limit;
            if (typeof result?.cooldown_remaining_seconds === 'number') cooldownRemainingSeconds = result.cooldown_remaining_seconds;
            closeSelfCancelModal();
            await refresh();
            historyStatus.textContent = `Đã tự hủy đơn ${targetCode}. Lượt tự hủy trong ngày: ${dailyCancelUsed}/${dailyCancelLimit}.`;
            if (activeDetailCode === targetCode) {
                await openOrderDetail(targetCode);
            }
        } catch (error) {
            selfCancelError.textContent = error.message;
        } finally {
            selfCancelSubmit.disabled = false;
        }
    });
}

if (cancelReqClose) {
    cancelReqClose.addEventListener('click', closeCancelRequestModal);
}
if (cancelReqModal) {
    cancelReqModal.addEventListener('click', event => {
        if (event.target === cancelReqModal) closeCancelRequestModal();
    });
}
if (cancelReqForm) {
    cancelReqForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!activeCancelReqOrder || cancelReqSubmit.disabled) return;
        const reason = cancelReqReason.value.trim();
        if (!reason) {
            cancelReqError.textContent = 'Vui lòng nhập lý do xin hủy phòng.';
            cancelReqReason.focus();
            return;
        }
        cancelReqSubmit.disabled = true;
        cancelReqError.textContent = '';
        const targetCode = activeCancelReqOrder.code;
        try {
            await api(`/api/bookings/${encodeURIComponent(targetCode)}/request-cancel`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason })
            });
            closeCancelRequestModal();
            await refresh();
            historyStatus.textContent = `Đã gửi yêu cầu hủy phòng cho đơn ${targetCode}. Yêu cầu đang chờ Phòng KHĐT-KT xác nhận.`;
            if (activeDetailCode === targetCode) {
                await openOrderDetail(targetCode);
            }
        } catch (error) {
            cancelReqError.textContent = error.message;
        } finally {
            cancelReqSubmit.disabled = false;
        }
    });
}

if (ordersFilterBar) {
    ordersFilterBar.addEventListener('click', event => {
        const button = event.target.closest('.review-filter-btn');
        if (!button) return;
        activeOrderStatusFilter = button.dataset.status ?? '';
        for (const btn of ordersFilterBar.querySelectorAll('.review-filter-btn')) {
            btn.classList.toggle('is-active', btn === button);
        }
        renderFilteredHistory();
    });
}
if (ordersSearchInput) {
    ordersSearchInput.addEventListener('input', renderFilteredHistory);
}

captchaRefresh.addEventListener('click', loadCaptcha);
orderDetailClose.addEventListener('click', closeOrderDetail);

async function initialize() {
    try {
        const profile = await api('/api/session');
        currentProfile = profile;
        const [bookingOptions, orders] = await Promise.all([api('/api/booking-options'), api('/api/bookings')]);
        options = bookingOptions;
        if (profile.fullName && !form.elements.fullName.value) form.elements.fullName.value = profile.fullName;
        if (profile.phone && !form.elements.phone.value) form.elements.phone.value = profile.phone;
        if (profile.email && !form.elements.email.value) form.elements.email.value = profile.email;
        if (profile.unit && !form.elements.unit.value) form.elements.unit.value = profile.unit;

        syncRoomOptions();
        const slotSelect = form.elements.slotCode;
        slotSelect.replaceChildren(new Option('Chọn ca', ''));
        for (const slot of options.slots) {
            slotSelect.add(new Option(displaySlot(slot.name, slot.startTime, slot.endTime), slot.code));
        }
        const firstBookable = options.frames.find(frame => frame.status === 'TRONG' && !frame.reserved && !frame.expired);
        form.elements.date.value = firstBookable?.date ?? options.frames[0]?.date ?? '';
        access.textContent = '';
        dashboard.hidden = false;
        renderFrames();
        renderHistory(orders);
        await loadCaptcha();
        if (location.hash === '#my-requests') document.getElementById('my-requests').scrollIntoView();
    } catch (error) {
        if (loginLink.hidden) access.textContent = error.message;
    }
}

initialize();
