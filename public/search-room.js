const form = document.getElementById('room-search');
const buildingSelect = document.getElementById('building');
const floorSelect = document.getElementById('floor');
const codeInput = document.getElementById('room-code');
const timeInputs = ['date', 'start-time', 'end-time'].map(id => document.getElementById(id));
const slotSelect = document.getElementById('search-slot');
const clearTimeButton = document.getElementById('clear-time');
const statusMessage = document.getElementById('room-status');
const results = document.getElementById('room-results');
const tableSection = document.querySelector('.room-table');
const searchButton = form.querySelector('button[type="submit"]');
let scheduleRequest;

function updateFloorOptions(rooms) {
    const building = buildingSelect.value;
    const previousFloor = floorSelect.value;
    const floors = rooms
        .filter(room => room.floor !== null && (!building || room.building === building))
        .map(room => room.floor);
    const uniqueFloors = [...new Set(floors)].sort((a, b) => a - b);

    floorSelect.replaceChildren(new Option('Tất cả tầng', ''));
    for (const floor of uniqueFloors) {
        floorSelect.add(new Option(floor, floor));
    }
    if (previousFloor !== '' && uniqueFloors.includes(Number(previousFloor))) {
        floorSelect.value = previousFloor;
    }
}

function renderRooms(rooms, scheduleSummary = '') {
    const building = buildingSelect.value;
    const floor = floorSelect.value;
    const code = codeInput.value.trim().toUpperCase();
    const matches = rooms.filter(room =>
        (!building || room.building === building) &&
        (!floor || String(room.floor) === floor) &&
        room.code.toUpperCase().includes(code)
    );

    results.replaceChildren();
    for (const [index, room] of matches.entries()) {
        const row = results.insertRow();
        const schedule = room.scheduleStatus ?? 'Chưa chọn ngày và giờ';
        const suffix = room.demo ? ' (minh họa)' : '';
        const capacity = room.capacity == null ? 'Chưa có dữ liệu' : `${room.capacity} người${suffix}`;
        const type = room.roomType == null ? 'Chưa có dữ liệu' : room.roomType + suffix;
        for (const value of [index + 1, room.code, room.building, room.floor ?? '—', schedule, capacity, type]) {
            row.insertCell().textContent = value;
        }
    }

    tableSection.hidden = matches.length === 0;
    const resultSummary = matches.length
        ? `Tìm thấy ${matches.length} mã phòng.`
        : 'Không tìm thấy phòng phù hợp.';
    statusMessage.textContent = scheduleSummary ? `${resultSummary} ${scheduleSummary}` : resultSummary;
}

function showSearchMessage(message) {
    tableSection.hidden = true;
    statusMessage.textContent = message;
}

async function searchRooms(catalog) {
    scheduleRequest?.abort();
    scheduleRequest = undefined;

    const [date, start, end] = timeInputs.map(input => input.disabled ? '' : input.value);
    const slotCode = slotSelect.value;
    if (timeInputs.some(input => !input.validity.valid)) {
        showSearchMessage('Ngày hoặc giờ không hợp lệ.');
        return;
    }
    if (!date && !start && !end && !slotCode) {
        renderRooms(catalog);
        return;
    }
    if (!date || (!slotCode && (!start || !end))) {
        showSearchMessage(slotCode ? 'Hãy nhập ngày để tra cứu theo ca.' : 'Hãy nhập đủ ngày, giờ bắt đầu và giờ kết thúc.');
        return;
    }
    if (!slotCode && start >= end) {
        showSearchMessage('Giờ bắt đầu phải trước giờ kết thúc.');
        return;
    }

    const request = new AbortController();
    scheduleRequest = request;
    const query = new URLSearchParams(slotCode ? { date, slotCode } : { date, start, end });
    const period = slotCode ? slotSelect.selectedOptions[0].textContent : `${start}–${end}`;
    showSearchMessage('Đang tra cứu lịch…');
    try {
        const response = await fetch(`/api/rooms?${query}`, { signal: request.signal });
        const data = await response.json();
        if (request.signal.aborted) {
            return;
        }
        if (!response.ok) {
            showSearchMessage(data.error);
            return;
        }

        const displayDate = date.split('-').reverse().join('/');
        renderRooms(data, `Tra cứu ngày ${displayDate}, ${period}.`);
    } catch {
        if (!request.signal.aborted) {
            showSearchMessage('Không tải được lịch phòng. Vui lòng thử lại.');
        }
    }
}

async function loadCatalog() {
    try {
        const [catalogResponse, slotsResponse] = await Promise.all([fetch('/api/rooms'), fetch('/api/room-slots')]);
        if (!catalogResponse.ok || !slotsResponse.ok) {
            throw new Error('Không tải được dữ liệu tra cứu.');
        }
        const [rooms, slots] = await Promise.all([catalogResponse.json(), slotsResponse.json()]);
        for (const slot of slots) {
            slotSelect.add(new Option(`${slot.name} (${slot.startTime}–${slot.endTime})`, slot.code));
        }
        const buildings = [...new Set(rooms.map(room => room.building))]
            .sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
        for (const building of buildings) {
            buildingSelect.add(new Option(building, building));
        }

        updateFloorOptions(rooms);
        buildingSelect.addEventListener('change', () => updateFloorOptions(rooms));
        function updateTimeMode() {
            for (const input of timeInputs.slice(1)) input.disabled = Boolean(slotSelect.value);
        }
        slotSelect.addEventListener('change', updateTimeMode);
        form.addEventListener('submit', event => {
            event.preventDefault();
            searchRooms(rooms);
        });
        clearTimeButton.addEventListener('click', () => {
            for (const input of timeInputs) {
                input.value = '';
            }
            slotSelect.value = '';
            updateTimeMode();
            searchRooms(rooms);
        });

        updateTimeMode();
        renderRooms(rooms);
        searchButton.disabled = false;
        clearTimeButton.disabled = false;
    } catch {
        statusMessage.textContent = 'Không tải được danh mục phòng HUST. Vui lòng tải lại trang.';
    }
}

loadCatalog();
