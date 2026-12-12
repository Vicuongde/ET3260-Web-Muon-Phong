const form = document.getElementById('room-search');
const dateInput = document.getElementById('date');
const buildingSelect = document.getElementById('building');
const floorSelect = document.getElementById('floor');
const roomSelect = document.getElementById('room-select');
const capacitySelect = document.getElementById('capacity-filter');
const slotSelect = document.getElementById('search-slot');
const codeInput = document.getElementById('room-code');
const codeDatalist = document.getElementById('room-code-list');
const resetButton = document.getElementById('reset-filters');
const searchButton = form.querySelector('button[type="submit"]');
const guideBox = document.getElementById('search-guide');
const statusMessage = document.getElementById('room-status');
const cardsContainer = document.getElementById('room-cards');

// Quick-booking modal elements
const qbModal = document.getElementById('quick-booking-modal');
const qbForm = document.getElementById('quick-booking-form');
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
const qbError = document.getElementById('qb-error');
const qbSubmit = document.getElementById('qb-submit');
const qbCancel = document.getElementById('qb-cancel');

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

const formatDateVN = iso => iso ? iso.split('-').reverse().join('/') : '';
const getTodayVN = () => vnTodayFormatter.format(new Date());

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
    if (status === 'Trống') return 'slot-pill-available';
    if (status === 'Có yêu cầu chờ duyệt') return 'slot-pill-pending';
    if (status === 'Đã có lịch' || status === 'Không khả dụng' || status.startsWith('Có lịch')) {
        return 'slot-pill-busy';
    }
    return 'slot-pill-closed';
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
        statusMessage.textContent = `Không tìm thấy phòng phù hợp trong ngày ${formatDateVN(date)}.`;
        return;
    }

    const isStaff = currentUser && (currentUser.role === 'staff' || currentUser.role === 'QUAN_LY');

    for (const room of matches) {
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
            const slotRow = document.createElement('div');
            slotRow.className = 'room-slot-item';

            const info = document.createElement('div');
            info.className = 'room-slot-info';

            const slotName = document.createElement('div');
            slotName.className = 'room-slot-title';
            slotName.textContent = `${slot.slotName} (${slot.startTime}–${slot.endTime})`;

            const pill = document.createElement('span');
            pill.className = `slot-status-pill ${slotStatusClass(slot.status, slot.expired)}`;
            pill.textContent = slot.expired && slot.status !== 'Chưa mở lịch'
                ? `${slot.status} (Đã quá giờ)`
                : slot.status;

            info.append(slotName, pill);

            let noteText = '';
            if (slot.status === 'Có yêu cầu chờ duyệt' && !slot.expired) {
                noteText = 'Đã có đơn chờ duyệt, vẫn có thể gửi đơn';
            } else if (slot.note) {
                noteText = slot.note;
            }
            if (noteText) {
                const note = document.createElement('p');
                note.className = 'room-slot-note';
                note.textContent = noteText;
                info.append(note);
            }

            const actionWrap = document.createElement('div');
            actionWrap.className = 'room-slot-action';

            if (!isStaff) {
                if (slot.canBook) {
                    const bookBtn = document.createElement('button');
                    bookBtn.type = 'button';
                    bookBtn.className = 'slot-book-btn';
                    bookBtn.textContent = 'Đăng ký ngay';
                    bookBtn.addEventListener('click', () => handleQuickBookClick(room, date, slot));
                    actionWrap.append(bookBtn);
                } else {
                    const lockedLabel = document.createElement('span');
                    lockedLabel.className = 'slot-locked-label';
                    lockedLabel.textContent = slot.expired ? 'Đã quá giờ' : 'Không thể đặt';
                    actionWrap.append(lockedLabel);
                }
            }

            slotRow.append(info, actionWrap);
            slotsWrap.append(slotRow);
        }

        card.append(header, slotsWrap);
        cardsContainer.append(card);
    }

    guideBox.hidden = true;
    cardsContainer.hidden = false;
    const slotText = slotFilter ? `, ${slotSelect.selectedOptions[0].textContent}` : ', cả 3 ca';
    statusMessage.textContent = `Tìm thấy ${matches.length} phòng cho ngày ${formatDateVN(date)}${slotText}.`;
}

async function performSearch() {
    scheduleRequest?.abort();
    scheduleRequest = undefined;

    const date = dateInput.value;
    if (!date || !dateInput.validity.valid) {
        cardsContainer.hidden = true;
        statusMessage.textContent = 'Vui lòng chọn ngày sử dụng hợp lệ.';
        return;
    }

    if (!hasAnyFilterSelected()) {
        cardsContainer.hidden = true;
        guideBox.hidden = false;
        statusMessage.textContent = 'Vui lòng chọn ít nhất một tiêu chí (Tòa, Tầng, Sức chứa hoặc Mã phòng) để tra cứu.';
        return;
    }

    const controller = new AbortController();
    scheduleRequest = controller;
    hasSearched = true;
    guideBox.hidden = true;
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

function closeQuickModal() {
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
    const rows = [
        ['Mã đơn', order.code],
        ['Phòng', order.roomCode],
        ['Ngày sử dụng', formatDateVN(order.date)],
        ['Ca sử dụng', `${order.slotName} (${order.startTime}–${order.endTime})`],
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

async function handleQuickBookClick(room, date, slot) {
    if (!currentUser) {
        const proceed = window.confirm('Bạn cần đăng nhập bằng tài khoản Người đăng ký để gửi yêu cầu mượn phòng. Chuyển đến trang Đăng nhập ngay?');
        if (proceed) location.assign('/login.html');
        return;
    }
    if (currentUser.role === 'staff' || currentUser.role === 'QUAN_LY') {
        return;
    }

    qbError.textContent = '';
    qbRoom.value = room.code;
    qbDate.value = date;
    qbDateDisplay.value = formatDateVN(date);
    qbSlot.value = slot.slotCode;
    qbSlotDisplay.value = `${slot.slotName} (${slot.startTime}–${slot.endTime})`;
    qbFullName.value = currentUser.fullName || '';
    qbPhone.value = currentUser.phone || '';
    qbEmail.value = currentUser.email || '';
    qbUnit.value = currentUser.unit || '';
    qbPurpose.value = '';

    if (slot.status === 'Có yêu cầu chờ duyệt') {
        qbWarning.textContent = 'Lưu ý: Khung giờ này đã có đơn chờ duyệt của người khác, bạn vẫn có thể gửi đơn để Phòng KHĐT-KT xem xét.';
        qbWarning.hidden = false;
    } else {
        qbWarning.textContent = '';
        qbWarning.hidden = true;
    }

    qbModal.hidden = false;
    document.body.classList.add('modal-open');
    await loadQuickCaptcha();
    qbPurpose.focus();
}

qbForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (qbSubmit.disabled) return;
    qbSubmit.disabled = true;
    qbError.textContent = '';

    try {
        const payload = {
            roomCode: qbRoom.value,
            date: qbDate.value,
            slotCode: qbSlot.value,
            fullName: qbFullName.value,
            phone: qbPhone.value,
            email: qbEmail.value,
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
            qbError.textContent = data.error || 'Không thể gửi yêu cầu đăng ký.';
            await loadQuickCaptcha();
            return;
        }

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
        qbSubmit.disabled = false;
    }
});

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
        const [catalogRes, slotsRes, sessionRes] = await Promise.all([
            fetch('/api/rooms'),
            fetch('/api/room-slots'),
            fetch('/api/session', { cache: 'no-store' })
        ]);
        if (!catalogRes.ok || !slotsRes.ok) {
            throw new Error('Không tải được dữ liệu tra cứu.');
        }
        const [rooms, slots] = await Promise.all([catalogRes.json(), slotsRes.json()]);
        if (sessionRes.ok) {
            currentUser = await sessionRes.json();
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

        buildingSelect.addEventListener('change', () => {
            updateFloorOptions();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        floorSelect.addEventListener('change', () => {
            updateRoomOptions();
            if (hasSearched && hasAnyFilterSelected()) performSearch();
        });
        roomSelect.addEventListener('change', () => {
            if (roomSelect.value) {
                codeInput.value = '';
                performSearch();
            } else if (hasSearched && hasAnyFilterSelected()) {
                performSearch();
            }
        });
        codeInput.addEventListener('change', () => {
            const exact = catalogRooms.find(r => r.code.toUpperCase() === codeInput.value.trim().toUpperCase());
            if (exact) {
                performSearch();
            }
        });

        form.addEventListener('submit', event => {
            event.preventDefault();
            performSearch();
        });

        resetButton.addEventListener('click', () => {
            dateInput.value = getTodayVN();
            buildingSelect.value = '';
            floorSelect.value = '';
            capacitySelect.value = '';
            slotSelect.value = '';
            codeInput.value = '';
            updateFloorOptions();
            hasSearched = false;
            cardsContainer.replaceChildren();
            cardsContainer.hidden = true;
            guideBox.hidden = false;
            statusMessage.textContent = 'Đã xóa bộ lọc. Chọn tiêu chí và bấm Tra cứu phòng.';
        });

        searchButton.disabled = false;
        resetButton.disabled = false;
        statusMessage.textContent = '';
    } catch {
        statusMessage.textContent = 'Không tải được danh mục phòng. Vui lòng tải lại trang.';
    }
}

initialize();
