const access = document.getElementById('review-access');
const dashboard = document.getElementById('review-dashboard');
const loginLink = document.getElementById('review-login');
const filterBar = document.getElementById('review-filters');
const countAllEl = document.getElementById('count-all');
const countMultiRoomEl = document.getElementById('count-multi-room');
const countRushEl = document.getElementById('count-rush');
const countCancelRequestsEl = document.getElementById('count-cancel-requests');
const countConflictsEl = document.getElementById('count-conflicts');
const countHighEl = document.getElementById('count-high');
const queueBody = document.getElementById('review-queue');
const detail = document.getElementById('review-detail');
const fields = document.getElementById('review-fields');
const conflictsHeading = document.getElementById('review-conflicts-heading');
const conflictsWrap = document.getElementById('review-conflicts-wrap');
const conflictsBody = document.getElementById('review-conflicts');
const noConflictsEl = document.getElementById('review-no-conflicts');
const form = document.getElementById('review-form');
const reasonLabel = document.getElementById('review-reason-label');
const reasonInput = document.getElementById('review-reason');
const formStatus = document.getElementById('review-form-status');
const feedback = document.getElementById('review-feedback');
const pendingActions = document.getElementById('review-pending-actions');
const cancelActions = document.getElementById('review-cancel-actions');
const rejectButton = form.querySelector('button[value="reject"]');
const approveButton = form.querySelector('button[value="approve"]');
const rejectCancelButton = form.querySelector('button[value="reject_cancel"]');
const approveCancelButton = form.querySelector('button[value="approve_cancel"]');
const openSearchLink = document.getElementById('review-open-search');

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
const formatSlot = order => order.periodLabel
    ? `${order.slotName} • ${order.periodLabel}`
    : `${order.slotName} (${order.startTime}–${order.endTime})`;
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

function priorityBadgeClassForTier(tier) {
    if (tier === 5) return 'priority-badge priority-tier-5';
    if (tier === 4) return 'priority-badge priority-tier-4';
    if (tier === 3) return 'priority-badge priority-tier-3';
    if (tier === 2) return 'priority-badge priority-tier-2';
    return 'priority-badge priority-tier-1';
}

function classifyPriority(order) {
    const tier = Number(order?.priorityTier) || 3;
    return {
        tier,
        key: order?.priorityKey || 'SINGLE_NEAR_STANDARD',
        isHighPriority: Boolean(order?.isHighPriority ?? tier === 5),
        isMultiRoom: Boolean(order?.isMultiRoom ?? order?.registrationType === 'NHIEU_PHONG'),
        isRushMultiRoom: Boolean(order?.isRushMultiRoom ?? tier === 1),
        isFarSingleRoom: Boolean(order?.isFarSingleRoom ?? tier === 2),
        label: order?.priorityLabel || 'Ưu tiên thường',
        shortLabel: order?.priorityShortLabel || order?.priorityLabel || 'Ưu tiên thường',
        reason: order?.priorityReason || '',
        warning: order?.priorityWarning || null,
        className: priorityBadgeClassForTier(tier)
    };
}

function compareByFifo(a, b) {
    const timeDiff = Date.parse(a.submittedAt) - Date.parse(b.submittedAt);
    if (timeDiff !== 0) return timeDiff;
    return String(a.code).localeCompare(String(b.code), 'en', { numeric: true });
}

function comparePriorityThenFifo(a, b) {
    const tierDiff = (b.priority?.tier ?? b.priorityTier ?? 0) - (a.priority?.tier ?? a.priorityTier ?? 0);
    if (tierDiff !== 0) return tierDiff;
    return compareByFifo(a, b);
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
    const cancelRequests = orders
        .filter(order => order.status === 'YEU_CAU_HUY')
        .sort((a, b) => Date.parse(a.cancelRequestedAt || a.submittedAt) - Date.parse(b.cancelRequestedAt || b.submittedAt))
        .map(order => ({
            ...order,
            fifoRank: 0,
            groupSize: 1,
            fifoDeltaMs: 0,
            priority: classifyPriority(order)
        }));

    const pendingOrders = orders.filter(order => order.status === 'CHO_DUYET');
    const groups = new Map();
    for (const order of pendingOrders) {
        const key = `${order.roomCode}|${order.date}|${order.slotCode}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ ...order, priority: classifyPriority(order) });
    }

    const sortedGroups = [...groups.values()].map(group => {
        group.sort(comparePriorityThenFifo);
        const firstTime = Math.min(...group.map(o => Date.parse(o.submittedAt)));
        return group.map((order, idx) => ({
            ...order,
            fifoRank: idx + 1,
            groupSize: group.length,
            fifoDeltaMs: Math.max(0, Date.parse(order.submittedAt) - firstTime)
        }));
    });

    // Sắp xếp nhóm theo bậc ưu tiên cao nhất (NHIEU_PHONG lên đầu), sau đó theo FIFO
    sortedGroups.sort((g1, g2) => comparePriorityThenFifo(g1[0], g2[0]));
    return [...cancelRequests, ...sortedGroups.flat()];
}

function statusBadgeClass(displayStatus) {
    if (displayStatus === 'Trống') return 'available';
    if (displayStatus === 'Có yêu cầu chờ duyệt') return 'pending';
    return 'scheduled';
}

function updateFilterCounts() {
    countAllEl.textContent = String(allEnrichedQueue.length);
    if (countMultiRoomEl) {
        countMultiRoomEl.textContent = String(allEnrichedQueue.filter(o => o.status === 'CHO_DUYET' && o.priority.isMultiRoom).length);
    }
    if (countRushEl) {
        countRushEl.textContent = String(allEnrichedQueue.filter(o => o.status === 'CHO_DUYET' && o.priority.isRushMultiRoom).length);
    }
    if (countCancelRequestsEl) {
        countCancelRequestsEl.textContent = String(allEnrichedQueue.filter(o => o.status === 'YEU_CAU_HUY').length);
    }
    countConflictsEl.textContent = String(allEnrichedQueue.filter(o => o.status === 'CHO_DUYET' && o.groupSize > 1).length);
    countHighEl.textContent = String(allEnrichedQueue.filter(o => o.status === 'CHO_DUYET' && o.priority.isHighPriority).length);
}

function renderQueue(orders) {
    allEnrichedQueue = enrichQueueWithFifo(orders);
    updateFilterCounts();
    renderFilteredQueue();
}

function renderFilteredQueue() {
    const visible = allEnrichedQueue.filter(order => {
        if (activeFilter === 'multi_room') return order.status === 'CHO_DUYET' && order.priority.isMultiRoom;
        if (activeFilter === 'rush') return order.status === 'CHO_DUYET' && order.priority.isRushMultiRoom;
        if (activeFilter === 'cancel_requests') return order.status === 'YEU_CAU_HUY';
        if (activeFilter === 'conflicts') return order.status === 'CHO_DUYET' && order.groupSize > 1;
        if (activeFilter === 'high') return order.status === 'CHO_DUYET' && order.priority.isHighPriority;
        return true;
    });

    queueBody.replaceChildren();
    document.getElementById('review-empty').hidden = visible.length > 0;
    document.getElementById('review-table').hidden = visible.length === 0;

    for (const order of visible) {
        const isCancelReq = order.status === 'YEU_CAU_HUY';
        const items = getOrderItems(order);
        const row = queueBody.insertRow();
        if (isCancelReq) row.classList.add('review-row-cancel-req');
        else if (order.groupSize > 1) row.classList.add('review-row-conflict');

        // Cột 1: Thứ tự FIFO / Yêu cầu hủy & Thời gian gửi
        const fifoCell = row.insertCell();
        if (isCancelReq) {
            const badge = document.createElement('span');
            badge.className = 'review-cancel-req-badge';
            badge.textContent = 'YÊU CẦU HỦY PHÒNG';
            fifoCell.append(badge);
            const timeLine = document.createElement('div');
            timeLine.className = 'fifo-timestamp';
            timeLine.textContent = `Xin hủy: ${formatSubmittedAt(order.cancelRequestedAt || order.submittedAt)}`;
            fifoCell.append(timeLine);
        } else {
            fifoCell.append(buildFifoBadge(order.fifoRank, order.groupSize, order.fifoDeltaMs));
            const timeLine = document.createElement('div');
            timeLine.className = 'fifo-timestamp';
            timeLine.textContent = formatSubmittedAt(order.submittedAt);
            fifoCell.append(timeLine);
        }

        // Cột 2: Mã đơn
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
        for (const item of items) {
            const slotMain = document.createElement('div');
            slotMain.className = items.length > 1 ? 'multi-cell-line' : '';
            slotMain.textContent = `${item.roomCode} · ${formatDate(item.date)} · ${formatSlot(item)}`;
            slotCell.append(slotMain);
        }

        if (!isCancelReq && (order.groupSize > 1 || order.expired)) {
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

        // Cột 5: Gợi ý ưu tiên hoặc Lý do xin hủy
        const prioCell = row.insertCell();
        if (isCancelReq) {
            const reasonPreview = document.createElement('div');
            reasonPreview.className = 'review-cancel-reason-preview';
            reasonPreview.textContent = `Lý do hủy: ${order.cancelRequestReason || '—'}`;
            prioCell.append(reasonPreview);
        } else {
            const prioBadge = document.createElement('span');
            prioBadge.className = order.priority.className;
            prioBadge.textContent = order.priority.label;
            prioCell.append(prioBadge);
            if (order.priority.isMultiRoom && order.priority.reason) {
                const prioNote = document.createElement('div');
                prioNote.className = 'review-priority-reason';
                prioNote.textContent = order.priority.reason;
                prioCell.append(prioNote);
            }
        }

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
    const isCancelReq = order.status === 'YEU_CAU_HUY';
    const items = getOrderItems(order);
    if (openSearchLink) {
        const searchQuery = new URLSearchParams({ date: items[0].date, room: items[0].roomCode });
        openSearchLink.href = `/search-room.html?${searchQuery}`;
    }

    const frameRows = items.length > 1
        ? [
            ['Loại đăng ký', `Nhiều phòng / nhiều ca (${items.length} khung)`],
            ['Danh sách khung đăng ký', items.map((item, idx) => `${idx + 1}. ${item.roomCode} · ${formatDate(item.date)} · ${formatSlot(item)}`).join('\n')]
        ]
        : [
            ['Phòng – Ngày – Ca', `${items[0].roomCode} · ${formatDate(items[0].date)} · ${formatSlot(items[0])}`]
        ];

    if (isCancelReq) {
        const detailRows = [
            ['Mã đơn', order.code],
            ['Trạng thái hiện tại', (() => {
                const badge = document.createElement('span');
                badge.className = 'review-cancel-req-badge';
                badge.textContent = 'YÊU CẦU HỦY PHÒNG (Chờ duyệt hủy)';
                return badge;
            })()],
            ['Thời điểm yêu cầu hủy', formatSubmittedAt(order.cancelRequestedAt)],
            ['Lý do xin hủy của người đăng ký', order.cancelRequestReason || '—'],
            ['Người đăng ký', `${order.fullName} (${order.username})`],
            ['Đơn vị hoặc lớp', order.unit],
            ['Điện thoại', order.phone],
            ['Email', order.email],
            ...frameRows,
            ['Mục đích sử dụng ban đầu', order.purpose],
            ['Đã duyệt trước đó bởi', `${order.reviewedBy || '—'} lúc ${formatSubmittedAt(order.reviewedAt)}`]
        ];

        for (const [label, value] of detailRows) {
            const title = document.createElement('dt');
            title.textContent = label;
            const description = document.createElement('dd');
            if (value instanceof Node) {
                description.append(value);
            } else {
                description.textContent = value;
                if (String(value).includes('\n')) description.style.whiteSpace = 'pre-line';
            }
            fields.append(title, description);
        }

        if (conflictsHeading) conflictsHeading.hidden = true;
        noConflictsEl.hidden = true;
        conflictsWrap.hidden = true;
        currentCanApprove = false;
        currentConflictCount = 0;

        form.hidden = false;
        if (pendingActions) pendingActions.hidden = true;
        if (cancelActions) cancelActions.hidden = false;
        if (reasonLabel) reasonLabel.textContent = 'Ghi chú phản hồi (bắt buộc khi từ chối yêu cầu hủy)';
        formStatus.textContent = 'Chấp nhận hủy sẽ chuyển đơn sang Đã hủy và giải phóng khung phòng về trạng thái Trống.';
        return;
    }

    const frameSummary = frameCheck.blockReason
        ? `${frameCheck.displayStatus} — Không thể duyệt: ${frameCheck.blockReason}`
        : `${frameCheck.displayStatus} (Có thể duyệt)`;

    // Xếp hàng đợi Ưu tiên -> FIFO cho toàn bộ nhóm gồm đơn đang mở + các đơn chờ trùng khung
    const groupOrders = [order, ...conflicts]
        .map(item => ({ ...item, priority: classifyPriority(item) }))
        .sort(comparePriorityThenFifo);
    const firstTime = Math.min(...groupOrders.map(o => Date.parse(o.submittedAt)));
    const rankedGroup = groupOrders.map((item, idx) => ({
        ...item,
        fifoRank: idx + 1,
        groupSize: groupOrders.length,
        fifoDeltaMs: Math.max(0, Date.parse(item.submittedAt) - firstTime)
    }));

    const currentRanked = rankedGroup.find(item => item.code === order.code) ?? rankedGroup[0];
    currentFifoRank = currentRanked.fifoRank;
    currentConflictCount = conflicts.length;

    const detailRows = [
        ['Mã đơn', order.code],
        ['Thứ tự xét duyệt', buildFifoBadge(currentRanked.fifoRank, currentRanked.groupSize, currentRanked.fifoDeltaMs)],
        ['Gợi ý mức ưu tiên', (() => {
            const wrap = document.createElement('div');
            const b = document.createElement('span');
            b.className = currentRanked.priority.className;
            b.textContent = currentRanked.priority.label;
            wrap.append(b);
            if (currentRanked.priority.reason) {
                const note = document.createElement('div');
                note.className = 'review-priority-reason';
                note.textContent = currentRanked.priority.reason;
                wrap.append(note);
            }
            return wrap;
        })()],
        ['Thời điểm gửi', formatSubmittedAt(order.submittedAt)],
        ['Người đăng ký', `${order.fullName} (${order.username})`],
        ['Đơn vị hoặc lớp', order.unit],
        ['Điện thoại', order.phone],
        ['Email', order.email],
        ...frameRows,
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
            if (String(value).includes('\n')) description.style.whiteSpace = 'pre-line';
        }
        fields.append(title, description);
    }

    // Bảng Đối chiếu các đơn trùng khung giờ (khi có >= 2 đơn chờ cùng khung)
    if (conflictsHeading) conflictsHeading.hidden = false;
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
            const purposeText = document.createElement('div');
            purposeText.textContent = item.purpose;
            purposeCell.append(purposeText);
            if (!isCurrent && item.overlapSummary) {
                const overlapNote = document.createElement('div');
                overlapNote.className = 'review-overlap-note';
                overlapNote.textContent = `Trùng: ${item.overlapSummary}`;
                purposeCell.append(overlapNote);
            }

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
    if (pendingActions) pendingActions.hidden = false;
    if (cancelActions) cancelActions.hidden = true;
    if (reasonLabel) reasonLabel.textContent = 'Lý do từ chối (bắt buộc khi từ chối)';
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
        if (result.order.status === 'DA_HUY' && result.order.cancelledByRole === 'NGUOI_DANG_KY') {
            selectedCode = null;
            detail.hidden = true;
            feedback.textContent = 'Người đăng ký đã tự hủy yêu cầu này trước đó.';
            try {
                const queue = await api('/api/reviews');
                renderQueue(queue);
            } catch {
                // Giữ nguyên thông báo nhẹ nhàng nếu không tải lại được ngay
            }
            return;
        }
        selectedCode = code;
        renderDetails(result);
        detail.hidden = false;
        detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (result.order.status !== 'CHO_DUYET' && result.order.status !== 'YEU_CAU_HUY') {
            feedback.textContent = 'Đơn này đã kết thúc xử lý.';
        }
    } catch (error) {
        if (version === selection) feedback.textContent = error.message;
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
    if ((decision === 'reject' || decision === 'reject_cancel') && !reason) {
        formStatus.textContent = decision === 'reject_cancel'
            ? 'Hãy nhập lý do từ chối yêu cầu hủy.'
            : 'Hãy nhập lý do từ chối.';
        reasonInput.focus();
        return;
    }

    if (decision === 'approve' && currentConflictCount > 0) {
        const confirmMessage = `Đơn ${selectedCode} đang ở vị trí #${currentFifoRank} FIFO. Nếu duyệt đơn này, hệ thống sẽ cấp phòng và tự động TỪ CHỐI ${currentConflictCount} đơn chờ trùng khung giờ còn lại (kèm gửi email thông báo). Bạn có chắc chắn muốn duyệt?`;
        if (!window.confirm(confirmMessage)) return;
    }
    if (decision === 'approve_cancel') {
        const confirmMessage = `Xác nhận chấp nhận hủy phòng cho đơn ${selectedCode}? Khung lịch phòng sẽ được giải phóng về trạng thái Trống và gửi email thông báo cho người đăng ký.`;
        if (!window.confirm(confirmMessage)) return;
    }

    processing = true;
    rejectButton.disabled = true;
    approveButton.disabled = true;
    if (rejectCancelButton) rejectCancelButton.disabled = true;
    if (approveCancelButton) approveCancelButton.disabled = true;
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
        if (decision === 'approve_cancel') {
            feedback.textContent = `Đã chấp nhận hủy đơn ${order.code}. Khung lịch phòng đã được giải phóng về trạng thái Trống.`;
        } else if (decision === 'reject_cancel') {
            feedback.textContent = `Đã từ chối yêu cầu hủy của đơn ${order.code}. Đơn giữ nguyên trạng thái Đã duyệt.`;
        } else {
            const result = decision === 'approve' ? 'Đã duyệt' : 'Đã từ chối';
            feedback.textContent = `${result} đơn ${order.code}.` +
                (rejectedConflicts ? ` Đã tự động từ chối ${rejectedConflicts} đơn trùng khung.` : '');
        }
        try {
            const queue = await api('/api/reviews');
            renderQueue(queue);
        } catch {
            feedback.textContent += ' Hãy tải lại trang để cập nhật danh sách.';
        }
    } catch (error) {
        if (error.message && error.message.includes('Người đăng ký đã tự hủy')) {
            selectedCode = null;
            detail.hidden = true;
            feedback.textContent = 'Người đăng ký đã tự hủy yêu cầu này trước đó.';
            try {
                const queue = await api('/api/reviews');
                renderQueue(queue);
            } catch {
                // Bỏ qua lỗi tải lại phụ
            }
        } else {
            formStatus.textContent = error.message;
        }
    } finally {
        processing = false;
        rejectButton.disabled = false;
        approveButton.disabled = !currentCanApprove;
        if (rejectCancelButton) rejectCancelButton.disabled = false;
        if (approveCancelButton) approveCancelButton.disabled = false;
    }
});

async function initialize() {
    try {
        const { role } = await api('/api/session');
        if (role !== 'staff') {
            showLogin('Chỉ cán bộ được xét duyệt đơn.');
            return;
        }
        const queue = await api('/api/reviews');
        renderQueue(queue);
        access.textContent = '';
        dashboard.hidden = false;
    } catch (error) {
        if (loginLink.hidden) access.textContent = error.message;
    }
}

initialize();
