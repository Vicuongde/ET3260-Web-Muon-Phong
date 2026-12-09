const express = require('express');
const { readFile } = require('node:fs/promises');
const path = require('path');
const bookings = require('./booking-store');
const registerBookingRoutes = require('./booking-routes');
const { startReviewEmailWorker } = require('./review-email');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const eventLabels = { class: 'Có lịch học', exam: 'Có lịch thi' };
const frameLabels = { TRONG: 'Trống', KHONG_KHA_DUNG: 'Không khả dụng', CO_LICH_CO_DINH: 'Đã có lịch' };
const frameStatusPriority = {
    'Trống': 1,
    'Có yêu cầu chờ duyệt': 2,
    'Không khả dụng': 3,
    'Đã có lịch': 4
};

function isValidDate(date) {
    return typeof date === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) &&
        new Date(`${date}T00:00:00Z`).toJSON()?.slice(0, 10) === date;
}

function validateScheduleQuery(date, start, end) {
    if (date === '' && start === '' && end === '') {
        return null;
    }
    if (!date || !start || !end) {
        return 'Hãy nhập đủ ngày, giờ bắt đầu và giờ kết thúc.';
    }
    if (!isValidDate(date)) {
        return 'Ngày không hợp lệ.';
    }
    if (typeof start !== 'string' || typeof end !== 'string' ||
        !timePattern.test(start) || !timePattern.test(end)) {
        return 'Giờ bắt đầu và giờ kết thúc phải theo định dạng HH:mm.';
    }
    if (start >= end) {
        return 'Giờ bắt đầu phải trước giờ kết thúc.';
    }
    return null;
}

function getScheduleStatus(roomDay, start, end) {
    if (!roomDay || start < roomDay.windowStart || end > roomDay.windowEnd) {
        return 'Chưa đủ dữ liệu';
    }
    const labels = roomDay.events
        .filter(event => start < event.end && event.start < end)
        .map(event => eventLabels[event.type] ?? 'Chưa đủ dữ liệu');
    return [...new Set(labels)].join(' · ') || 'Không thấy lịch trong dữ liệu mẫu';
}

app.get('/api/room-slots', (_req, res) => res.json(bookings.slots.all()));

app.get('/api/rooms', async (req, res) => {
    const { date = '', slotCode = '' } = req.query;
    let { start = '', end = '' } = req.query;
    if (slotCode !== '') {
        const slot = typeof slotCode === 'string' && bookings.slotByCode.get(slotCode);
        if (!slot || start !== '' || end !== '') {
            return res.status(400).json({ error: 'Chọn ca hợp lệ hoặc tìm theo giờ nhập.' });
        }
        ({ startTime: start, endTime: end } = slot);
    }
    const validationError = validateScheduleQuery(date, start, end);
    if (validationError) {
        return res.status(400).json({ error: validationError });
    }

    let rooms;
    try {
        const source = await readFile(path.join(__dirname, 'hust-room-catalog.json'), 'utf8');
        const { groups } = JSON.parse(source);
        const details = new Map(bookings.roomDetails.all().map(room => [room.code, room]));
        rooms = groups
            .filter(({ name }) => name !== 'Sân thể thao')
            .flatMap(({ name, entries }) => entries.map(({ code, floor }) => ({
                code,
                building: name,
                floor: floor ?? null,
                capacity: details.get(code)?.capacity ?? null,
                roomType: details.get(code)?.roomType ?? null,
                demo: Boolean(details.get(code)?.demo)
            })));
    } catch (error) {
        console.error('Không đọc được danh mục phòng HUST:', error.message);
        return res.status(503).json({ error: 'Không tải được danh mục phòng HUST.' });
    }

    if (!date) {
        return res.json(rooms);
    }

    try {
        const source = await readFile(path.join(__dirname, 'hust-schedule-sample.json'), 'utf8');
        const { roomDays } = JSON.parse(source);
        const roomDaysByCode = new Map(roomDays
            .filter(roomDay => roomDay.date === date)
            .map(roomDay => [roomDay.roomCode, roomDay]));
        const frames = bookings.scheduleFrames.all(date);
        const hasSqlFramesForDate = frames.length > 0;
        const frameStatusByRoom = new Map();
        for (const frame of frames) {
            const reserved = frame.reserved || frame.status === 'CO_LICH_CO_DINH';
            const overlaps = start < frame.endTime && frame.startTime < end;
            if (slotCode ? frame.slotCode === slotCode : overlaps) {
                const label = reserved
                    ? 'Đã có lịch'
                    : (frame.status === 'TRONG' && frame.pending ? 'Có yêu cầu chờ duyệt' : frameLabels[frame.status]);
                const current = frameStatusByRoom.get(frame.roomCode);
                if (!current || (frameStatusPriority[label] ?? 0) > (frameStatusPriority[current] ?? 0)) {
                    frameStatusByRoom.set(frame.roomCode, label);
                }
            }
        }
        return res.json(rooms.map(room => ({
            ...room,
            scheduleStatus: frameStatusByRoom.get(room.code)
                ?? (hasSqlFramesForDate ? 'Chưa đủ dữ liệu' : getScheduleStatus(roomDaysByCode.get(room.code), start, end))
        })));
    } catch (error) {
        console.error('Không đọc được lịch mẫu HUST:', error.message);
        return res.status(503).json({ error: 'Không tải được lịch mẫu HUST.' });
    }
});

registerBookingRoutes(app, isValidDate);

// Hiển thị các file giao diện trong thư mục public
app.use(express.static(path.join(__dirname, 'public')));

// Khởi động máy chủ
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Website đang chạy tại http://localhost:${PORT}`);
        startReviewEmailWorker();
    });
}

module.exports = { app, isValidDate };