const express = require('express');
const path = require('node:path');
const { default: readWorkbook } = require('read-excel-file/node');
const bookings = require('./booking-store');

const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const requiredHeaders = ['Mã phòng', 'Ngày', 'Ca', 'Tình trạng'];
const roomTypeHeader = 'Loại phòng';
const capacityHeader = 'Sức chứa';
const noteHeader = 'Ghi chú';
const validHeaders = new Set([...requiredHeaders, roomTypeHeader, capacityHeader, noteHeader]);
const statuses = new Map([
    ['TRONG', 'TRONG'], ['CO_DINH', 'CO_LICH_CO_DINH'], ['KHONG_KHA_DUNG', 'KHONG_KHA_DUNG']
]);
const maxRows = 5000;

function cellText(value) {
    return typeof value === 'string' ? value.trim().normalize('NFC') : '';
}

function calendarDate(value) {
    // Ngày Excel là ngày trên lịch, không phải một thời điểm cần cộng/trừ múi giờ.
    if (value instanceof Date) return value.toJSON()?.slice(0, 10);
    const text = cellText(value);
    const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
    if (!parts) return text;
    const [, day, month, year] = parts;
    return `${year}-${month}-${day}`;
}

function parseCapacity(value) {
    if (value === null || value === undefined) return { value: undefined };
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return { value: undefined };
        if (!/^\d+$/.test(trimmed)) return { error: true };
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 10000
            ? { value: parsed }
            : { error: true };
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) && value >= 1 && value <= 10000
            ? { value }
            : { error: true };
    }
    return { error: true };
}

function validateWorkbook(workbook, isValidDate) {
    const rows = [];
    const errors = [];
    const seen = new Map();
    const seenRoomMeta = new Map();

    for (const { sheet, data } of workbook) {
        if (!data.length) continue;
        const headers = data[0].map(cellText);
        const missing = requiredHeaders.filter(header => !headers.includes(header));
        if (missing.length) {
            errors.push({ sheet, row: 1, message: `Thiếu cột: ${missing.join(', ')}.` });
        }
        if (headers.some(header => !validHeaders.has(header)) || new Set(headers).size !== headers.length) {
            errors.push({ sheet, row: 1, message: 'Tiêu đề có cột trống, lặp hoặc sai tên. Dùng các cột trong mẫu.' });
        }
        if (errors.some(error => error.sheet === sheet && error.row === 1)) continue;

        const [roomColumn, dateColumn, slotColumn, statusColumn] = requiredHeaders.map(header => headers.indexOf(header));
        const roomTypeColumn = headers.indexOf(roomTypeHeader);
        const capacityColumn = headers.indexOf(capacityHeader);
        const noteColumn = headers.indexOf(noteHeader);

        for (let index = 1; index < data.length; index++) {
            const cells = data[index];
            if (cells.every(cell => cell === null || cell === undefined || (typeof cell === 'string' && !cell.trim()))) continue;
            const row = index + 1;
            const message = [];
            const room = cells[roomColumn];
            const roomCode = Number.isSafeInteger(room) ? String(room) : cellText(room);
            const date = calendarDate(cells[dateColumn]);
            const slotCode = cellText(cells[slotColumn]);
            const status = statuses.get(cellText(cells[statusColumn]));
            const rawRoomType = roomTypeColumn < 0 ? undefined : cells[roomTypeColumn];
            const rawCapacity = capacityColumn < 0 ? undefined : cells[capacityColumn];
            const note = noteColumn < 0 ? undefined : cells[noteColumn];

            if (!roomCode) message.push('Nhập Mã phòng.');
            if (!isValidDate(date)) message.push('Nhập Ngày hợp lệ theo YYYY-MM-DD hoặc DD/MM/YYYY.');
            if (!slotCode) message.push('Nhập mã ca trong cột Ca.');
            if (!status) message.push('Tình trạng phải là TRONG, CO_DINH hoặc KHONG_KHA_DUNG.');

            let roomType;
            if (rawRoomType != null) {
                if (typeof rawRoomType !== 'string') {
                    message.push('Loại phòng phải là văn bản hoặc để trống.');
                } else {
                    const trimmed = cellText(rawRoomType);
                    if (trimmed.length > 100) message.push('Loại phòng tối đa 100 ký tự.');
                    else if (trimmed) roomType = trimmed;
                }
            }

            const capacityResult = capacityColumn < 0 ? { value: undefined } : parseCapacity(rawCapacity);
            if (capacityResult.error) {
                message.push('Sức chứa phải là số nguyên dương (1–10.000) hoặc để trống.');
            }
            const capacity = capacityResult.value;

            if (note != null && typeof note !== 'string' && typeof note !== 'number') {
                message.push('Ghi chú phải là văn bản hoặc để trống.');
            }
            if (message.length) {
                errors.push({ sheet, row, message: message.join(' ') });
                continue;
            }

            const key = JSON.stringify([roomCode, date, slotCode]);
            const first = seen.get(key);
            if (first) {
                errors.push({ sheet, row, message: `Trùng phòng–ngày–ca với dòng ${first.row} (trang tính ${first.sheet}).` });
                continue;
            }

            const metaErrors = [];
            const prevMeta = seenRoomMeta.get(roomCode);
            if (roomType !== undefined && prevMeta?.roomType && prevMeta.roomType.value !== roomType) {
                metaErrors.push(`Loại phòng của ${roomCode} không khớp với dòng ${prevMeta.roomType.row} (trang tính ${prevMeta.roomType.sheet}).`);
            }
            if (capacity !== undefined && prevMeta?.capacity && prevMeta.capacity.value !== capacity) {
                metaErrors.push(`Sức chứa của ${roomCode} không khớp với dòng ${prevMeta.capacity.row} (trang tính ${prevMeta.capacity.sheet}).`);
            }
            if (metaErrors.length) {
                errors.push({ sheet, row, message: metaErrors.join(' ') });
                continue;
            }

            if (roomType !== undefined || capacity !== undefined) {
                const nextMeta = prevMeta ?? {};
                if (roomType !== undefined && !nextMeta.roomType) nextMeta.roomType = { value: roomType, sheet, row };
                if (capacity !== undefined && !nextMeta.capacity) nextMeta.capacity = { value: capacity, sheet, row };
                seenRoomMeta.set(roomCode, nextMeta);
            }

            seen.set(key, { sheet, row });
            rows.push({
                sheet,
                row,
                roomCode,
                date,
                slotCode,
                status,
                roomType,
                capacity,
                note: noteColumn < 0 ? undefined : String(note ?? '').trim() || null
            });
        }
    }
    if (!rows.length && !errors.length) errors.push({ row: 2, message: 'Nhập ít nhất một dòng lịch phòng.' });
    return { rows, errors };
}

function registerScheduleImportRoutes(app, requireUser, requireStaff, isValidDate) {
    const endpoint = '/api/schedule-import';
    app.use(endpoint, (_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, requireUser, requireStaff);
    app.get(endpoint + '/template.xlsx', (_req, res) => {
        res.download(path.join(__dirname, 'templates', 'lich-phong-mau.xlsx'));
    });

    const upload = express.raw({ type: xlsxType, limit: '2mb', inflate: false });
    app.post(endpoint, upload, async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) {
            return res.status(400).json({ error: 'Hãy chọn tệp Excel .xlsx hợp lệ.' });
        }

        let workbook;
        try {
            workbook = await readWorkbook(req.body);
        } catch (error) {
            const position = /\brow (\d+), col (\d+)/.exec(error.message);
            return res.status(400).json(position ? {
                error: 'Không đọc được dữ liệu trong tệp Excel.',
                errors: [{ row: Number(position[1]), message: `Kiểm tra ô ở cột ${position[2]}.` }]
            } : { error: 'Không đọc được tệp. Hãy lưu lại dưới định dạng .xlsx.' });
        }
        if (workbook.reduce((total, { data }) => total + Math.max(0, data.length - 1), 0) > maxRows) {
            return res.status(400).json({ error: 'Mỗi tệp được chứa tối đa 5.000 dòng lịch.' });
        }

        const { rows, errors } = validateWorkbook(workbook, isValidDate);
        try {
            const result = bookings.importSchedule(rows, errors);
            if (result.errors) {
                return res.status(result.hasConflict ? 409 : 400).json({
                    error: 'Không nhập được lịch. Chưa ghi dòng nào.',
                    errors: result.errors
                });
            }
            return res.json({ ...result.counts, warnings: result.warnings ?? [] });
        } catch (error) {
            console.error('Không lưu được lịch nhập từ Excel:', error.message);
            return res.status(500).json({ error: 'Không lưu được lịch. Chưa ghi dòng nào.' });
        }
    }, (error, _req, res, next) => {
        if (error.type === 'entity.too.large') {
            return res.status(413).json({ error: 'Tệp Excel vượt giới hạn 2 MB.' });
        }
        if (error.status === 415) {
            return res.status(415).json({ error: 'Không đọc được kiểu nén của yêu cầu tải tệp.' });
        }
        return next(error);
    });
}

module.exports = registerScheduleImportRoutes;