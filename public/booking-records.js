const form = document.getElementById('records-form');
const dashboard = document.getElementById('records-dashboard');
const access = document.getElementById('records-access');
const loginLink = document.getElementById('records-login');
const resultStatus = document.getElementById('records-status');
const table = document.getElementById('records-table');
const rows = document.getElementById('records-list');
const detail = document.getElementById('record-detail');
const detailStatus = document.getElementById('record-detail-status');
const fields = document.getElementById('record-fields');
const cancelForm = document.getElementById('record-cancel-form');
const cancelReasonInput = document.getElementById('record-cancel-reason');
const cancelStatus = document.getElementById('record-cancel-status');
const cancelSubmit = cancelForm.querySelector('button[type="submit"]');
const submit = form.querySelector('button[type="submit"]');

const statuses = { CHO_DUYET: 'Chờ duyệt', DA_DUYET: 'Đã duyệt', TU_CHOI: 'Từ chối', DA_HUY: 'Đã hủy' };
const cancelRoleLabels = {
    NGUOI_DANG_KY: 'Người đăng ký',
    QUAN_LY: 'Cán bộ quản lý (Phòng KHĐT-KT)'
};
const registrationTypeLabels = {
    MOT_PHONG: 'Một phòng',
    NHIEU_PHONG: 'Nhiều phòng'
};
const emailStatuses = { PENDING: 'Đang chờ gửi', SENDING: 'Đang gửi', SENT: 'Đã gửi', FAILED: 'Gửi lỗi' };
const vietnamTime = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium'
});
let detailRequest;
let currentRecordCode = null;

const formatDate = value => value.split('-').reverse().join('/');
const formatTime = value => vietnamTime.format(new Date(value));
const formatSlot = entry => `${entry.slotName} (${entry.startTime}–${entry.endTime})`;

async function request(path, options) {
    const response = await fetch('/api/booking-records' + path, options);
    const data = await response.json();
    if (response.status === 401 || response.status === 403) {
        access.textContent = data.error;
        loginLink.hidden = false;
        dashboard.hidden = true;
    }
    if (!response.ok) throw new Error(data.error);
    return data;
}

function renderRows(records) {
    rows.replaceChildren();
    for (const record of records) {
        const row = rows.insertRow();
        const link = document.createElement('a');
        link.href = '#' + encodeURIComponent(record.code);
        link.textContent = record.code;
        row.insertCell().append(link);
        for (const value of [
            record.fullName, record.roomCode, formatDate(record.date), formatSlot(record),
            formatTime(record.submittedAt), statuses[record.status]
        ]) {
            row.insertCell().textContent = value;
        }
    }
    table.hidden = records.length === 0;
    resultStatus.textContent = records.length ? `Tìm thấy ${records.length} hồ sơ.` : 'Không tìm thấy hồ sơ phù hợp.';
}

function renderDetail(record) {
    const values = [
        ['Mã đơn', record.code],
        ['Loại đăng ký', registrationTypeLabels[record.registrationType] ?? record.registrationType ?? 'Một phòng'],
        ['Người đăng ký', `${record.fullName} (${record.username})`],
        ['Điện thoại', record.phone], ['Email', record.email], ['Đơn vị hoặc lớp', record.unit],
        ['Mục đích', record.purpose], ['Phòng', record.roomCode], ['Ngày sử dụng', formatDate(record.date)],
        ['Ca', formatSlot(record)], ['Thời điểm gửi', formatTime(record.submittedAt)], ['Trạng thái', statuses[record.status]]
    ];
    if (record.reviewedBy) values.push(['Người xử lý', record.reviewedBy]);
    if (record.reviewedAt) values.push(['Thời điểm xử lý', formatTime(record.reviewedAt)]);
    if (record.rejectionReason) values.push(['Lý do từ chối', record.rejectionReason]);
    if (record.approvedOrderCode) values.push(['Mã đơn được cấp phòng', record.approvedOrderCode]);
    if (record.cancelledBy) values.push(['Người hủy', record.cancelledBy]);
    if (record.cancelledByRole) values.push(['Vai trò người hủy', cancelRoleLabels[record.cancelledByRole] ?? record.cancelledByRole]);
    if (record.cancelledAt) values.push(['Thời điểm hủy', formatTime(record.cancelledAt)]);
    if (record.cancellationReason) values.push(['Lý do hủy', record.cancellationReason]);
    if (record.emailLogs?.length) {
        const summary = record.emailLogs.map(log => {
            const label = statuses[log.result] ?? log.result;
            const state = emailStatuses[log.status] ?? log.status;
            const extra = log.sentAt ? ` lúc ${formatTime(log.sentAt)}` : (log.lastError ? ` (${log.lastError})` : '');
            return `${label}: ${state}${extra}`;
        }).join(' | ');
        values.push(['Email thông báo', summary]);
    }

    for (const [label, value] of values) {
        const term = document.createElement('dt');
        term.textContent = label;
        const description = document.createElement('dd');
        description.textContent = value;
        fields.append(term, description);
    }
    fields.hidden = false;

    currentRecordCode = record.code;
    cancelForm.reset();
    cancelStatus.textContent = '';
    cancelForm.hidden = !record.canCancel;
}

async function openDetail() {
    detailRequest?.abort();
    fields.replaceChildren();
    fields.hidden = true;
    cancelForm.hidden = true;
    currentRecordCode = null;
    detail.hidden = !location.hash || dashboard.hidden;
    if (detail.hidden) return;

    const requestController = new AbortController();
    detailRequest = requestController;
    detailStatus.textContent = 'Đang tải chi tiết hồ sơ…';
    detail.scrollIntoView();
    try {
        const code = decodeURIComponent(location.hash.slice(1));
        const record = await request('/' + encodeURIComponent(code), { signal: requestController.signal });
        if (requestController.signal.aborted) return;
        renderDetail(record);
        detailStatus.textContent = '';
    } catch (error) {
        if (!requestController.signal.aborted) {
            detailStatus.textContent = error instanceof URIError ? 'Mã hồ sơ trong đường dẫn không hợp lệ.' : error.message;
        }
    }
}

async function loadRecords() {
    const { from, to } = form.elements;
    table.hidden = true;
    if (!from.validity.valid || !to.validity.valid) {
        resultStatus.textContent = 'Ngày sử dụng không hợp lệ.';
        return;
    }
    if (from.value && to.value && from.value > to.value) {
        resultStatus.textContent = 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.';
        return;
    }
    submit.disabled = true;
    resultStatus.textContent = 'Đang tải hồ sơ…';
    try {
        const records = await request('?' + new URLSearchParams(new FormData(form)));
        access.textContent = '';
        dashboard.hidden = false;
        renderRows(records);
    } catch (error) {
        if (dashboard.hidden && loginLink.hidden) access.textContent = error.message;
        else resultStatus.textContent = error.message;
    } finally {
        submit.disabled = false;
    }
}

cancelForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!currentRecordCode || cancelSubmit.disabled) return;
    const reason = cancelReasonInput.value.trim();
    if (!reason) {
        cancelStatus.textContent = 'Hãy nhập lý do hủy đơn.';
        cancelReasonInput.focus();
        return;
    }
    if (!window.confirm(`Hủy đơn đã duyệt ${currentRecordCode} và hoàn trả khung phòng?`)) return;

    cancelSubmit.disabled = true;
    cancelStatus.textContent = '';
    try {
        await request(`/${encodeURIComponent(currentRecordCode)}/cancel`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        await loadRecords();
        await openDetail();
        detailStatus.textContent = 'Đã hủy đơn đã duyệt, hoàn trả khung phòng và đưa thông báo vào hàng đợi email.';
    } catch (error) {
        cancelStatus.textContent = error.message;
    } finally {
        cancelSubmit.disabled = false;
    }
});

form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled) return;
    history.replaceState(null, '', location.pathname + location.search);
    openDetail();
    loadRecords();
});
window.addEventListener('hashchange', openDetail);
loadRecords().then(openDetail);