const { randomBytes } = require('node:crypto');
const express = require('express');
const bookings = require('./booking-store');
const registerScheduleImportRoutes = require('./schedule-import-routes');
const { normalizeEmail, isValidEmail } = require('./review-email');
const { createCaptcha, verifyCaptcha } = require('./captcha');

const sessions = new Map();
const sessionDuration = 8 * 60 * 60 * 1000;
const cookieName = 'booking_session';
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' };
const recordStatuses = new Set(['', 'CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY', 'TU_CHOI', 'DA_HUY']);
const usernamePattern = /^[a-z0-9_]{4,32}$/;

function isStrongPassword(password) {
    return typeof password === 'string'
        && password.length >= 8
        && password.length <= 128
        && /[A-Z]/.test(password)
        && /[a-z]/.test(password)
        && /\d/.test(password);
}

function isValidPhone(phone) {
    return typeof phone === 'string'
        && phone.length <= 25
        && /^\+?[\d ().-]+$/.test(phone)
        && /^\d{7,16}$/.test(phone.replace(/\D/g, ''));
}

function sessionCookieOptions(req) {
    return {
        ...cookieOptions,
        secure: Boolean(req.secure || process.env.COOKIE_SECURE === 'true')
    };
}

function createRateLimiter({ windowMs, max }) {
    const buckets = new Map();
    return (req, res, next) => {
        const now = Date.now();
        for (const [key, entry] of buckets) {
            if (entry.resetAt <= now) buckets.delete(key);
        }
        const key = req.ip || req.socket?.remoteAddress || 'unknown';
        const current = buckets.get(key);
        if (!current || current.resetAt <= now) {
            buckets.set(key, { count: 1, resetAt: now + windowMs });
            return next();
        }
        if (current.count >= max) {
            return res.status(429).json({ error: 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.' });
        }
        current.count += 1;
        return next();
    };
}

function clearUserSessions(userId) {
    for (const [token, session] of sessions) {
        if (session.userId === userId) {
            sessions.delete(token);
        }
    }
}

function sessionToken(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)booking_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function requireUser(req, res, next) {
    const token = sessionToken(req);
    const session = sessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
        sessions.delete(token);
        return res.status(401).json({ error: 'Bạn cần đăng nhập để sử dụng chức năng này.' });
    }
    req.userId = session.userId;
    req.userRole = session.role;
    next();
}

function requireStaff(req, res, next) {
    if (req.userRole !== 'staff') {
        const isCancelApproved = req.method === 'PATCH' && req.originalUrl.includes('/api/booking-records/') && req.originalUrl.endsWith('/cancel');
        return res.status(403).json({
            error: isCancelApproved
                ? 'Chỉ cán bộ quản lý mới được phép hủy đơn đã duyệt.'
                : 'Chỉ cán bộ quản lý mới được thực hiện chức năng này.'
        });
    }
    next();
}

function validateOrder(body, isValidDate) {
    const contactLimits = { fullName: 120, phone: 25, email: 254, unit: 120, purpose: 500 };
    const data = {};
    for (const [key, maxLength] of Object.entries(contactLimits)) {
        const value = body?.[key];
        if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
            return { error: 'Vui lòng nhập đủ thông tin hợp lệ trên biểu mẫu.' };
        }
        data[key] = value.trim();
    }
    data.email = normalizeEmail(data.email);
    if (!/^\+?[\d ().-]+$/.test(data.phone) || !/^\d{7,16}$/.test(data.phone.replace(/\D/g, ''))) {
        return { error: 'Số điện thoại không hợp lệ.' };
    }
    if (!isValidEmail(data.email)) {
        return { error: 'Email không hợp lệ.' };
    }

    const rawItems = Array.isArray(body?.items)
        ? body.items
        : [{
            roomCode: body?.roomCode,
            date: body?.date,
            slotCode: body?.slotCode,
            periodCode: body?.periodCode,
            periodCodes: body?.periodCodes
        }];

    if (!rawItems.length || rawItems.length > 120) {
        return { error: 'Vui lòng chọn từ 1 đến 120 khung phòng, ngày và tiết hợp lệ.' };
    }

    const items = [];
    for (const raw of rawItems) {
        const roomCode = typeof raw?.roomCode === 'string' ? raw.roomCode.trim() : '';
        const date = typeof raw?.date === 'string' ? raw.date.trim() : '';
        const slotCode = typeof raw?.slotCode === 'string' ? raw.slotCode.trim() : '';
        if (!roomCode || roomCode.length > 100 || !date || date.length > 10 || !slotCode || slotCode.length > 40) {
            return { error: 'Vui lòng nhập đủ thông tin hợp lệ trên biểu mẫu.' };
        }
        if (!isValidDate(date)) {
            return { error: 'Ngày sử dụng không hợp lệ.' };
        }
        const entry = { roomCode, date, slotCode };
        if (Array.isArray(raw?.periodCodes)) {
            if (!raw.periodCodes.length || raw.periodCodes.length > 15) {
                return { error: 'Danh sách tiết học không hợp lệ.' };
            }
            const cleaned = [];
            for (const pc of raw.periodCodes) {
                if (typeof pc !== 'string' || !pc.trim() || pc.trim().length > 10) {
                    return { error: 'Mã tiết học không hợp lệ.' };
                }
                cleaned.push(pc.trim().toUpperCase());
            }
            entry.periodCodes = cleaned;
        } else if (raw?.periodCode !== undefined && raw?.periodCode !== null && raw?.periodCode !== '') {
            if (typeof raw.periodCode !== 'string' || !raw.periodCode.trim() || raw.periodCode.trim().length > 10) {
                return { error: 'Mã tiết học không hợp lệ.' };
            }
            entry.periodCode = raw.periodCode.trim().toUpperCase();
        }
        items.push(entry);
    }

    data.items = items;
    data.roomCode = items[0].roomCode;
    data.date = items[0].date;
    data.slotCode = items[0].slotCode;
    if (items[0].periodCode) data.periodCode = items[0].periodCode;
    if (items[0].periodCodes) data.periodCodes = items[0].periodCodes;
    if (body?.bookingMode !== undefined && body?.bookingMode !== null && body?.bookingMode !== '') {
        const mode = typeof body.bookingMode === 'string' ? body.bookingMode.trim().toUpperCase() : '';
        if (mode !== 'MOT_PHONG' && mode !== 'NHIEU_PHONG') {
            return { error: 'Chế độ đăng ký phòng không hợp lệ.' };
        }
        data.bookingMode = mode;
    }
    data.allowOutOfRange = Boolean(body?.allowOutOfRange);
    return { data };
}

function registerBookingRoutes(app, isValidDate) {
    const authLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const bookingLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });

    registerScheduleImportRoutes(app, requireUser, requireStaff, isValidDate);
    app.use(express.json());
    app.use(['/api/session', '/api/register', '/api/forgot-password', '/api/captcha', '/api/booking-options', '/api/bookings', '/api/reviews', '/api/booking-records'], (_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });

    app.get('/api/captcha', (_req, res) => res.json(createCaptcha()));
    app.get('/api/booking-policy', (_req, res) => {
        const today = bookings.dateFromToday(0);
        const lastPeriodStartedToday = bookings.periodHasStarted(today, '19:30');
        const { hotlinePhone, hotlineEmail } = bookings.getHotlineContact();
        return res.json({
            today,
            singleNearDefaultDate: lastPeriodStartedToday ? bookings.dateFromToday(1) : today,
            singleNearMaxDate: bookings.dateFromToday(6),
            multiPlannedMinDate: bookings.dateFromToday(7),
            maxScheduleDate: bookings.dateFromToday(28),
            lastPeriodStartedToday,
            hotlinePhone,
            hotlineEmail
        });
    });

    app.post('/api/session', authLimiter, (req, res) => {
        const { username, password } = req.body ?? {};
        const user = bookings.authenticateUser(username, password);
        if (!user) {
            return res.status(401).json({ error: 'Tên đăng nhập hoặc mật khẩu không đúng.' });
        }
        for (const [token, session] of sessions) {
            if (session.expiresAt <= Date.now()) sessions.delete(token);
        }
        sessions.delete(sessionToken(req));
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { userId: user.username, role: user.role, expiresAt: Date.now() + sessionDuration });
        res.cookie(cookieName, token, { ...sessionCookieOptions(req), maxAge: sessionDuration });
        return res.json(user);
    });

    app.get('/api/session', requireUser, (req, res) => {
        const user = bookings.getUserByUsername(req.userId) ?? { username: req.userId, role: req.userRole };
        return res.json({
            ...user,
            ...bookings.getCancelPolicyStatus(req.userId)
        });
    });

    app.delete('/api/session', (req, res) => {
        sessions.delete(sessionToken(req));
        res.clearCookie(cookieName, sessionCookieOptions(req));
        res.status(204).end();
    });

    app.post('/api/register', authLimiter, (req, res) => {
        const { username, password, fullName, email, phone = '', unit = '', captchaId, captchaCode } = req.body ?? {};
        if (!verifyCaptcha(captchaId, captchaCode)) {
            return res.status(400).json({ error: 'Mã bảo vệ (Captcha) không chính xác hoặc đã hết hạn.' });
        }
        const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
        if (!usernamePattern.test(cleanUsername)) {
            return res.status(400).json({ error: 'Tên đăng nhập phải từ 4–32 ký tự, chỉ gồm chữ cái, số và dấu gạch dưới (_).' });
        }
        if (!isStrongPassword(password)) {
            return res.status(400).json({ error: 'Mật khẩu phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.' });
        }
        if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
            return res.status(400).json({ error: 'Vui lòng nhập họ tên hợp lệ (tối đa 120 ký tự).' });
        }
        const cleanEmail = normalizeEmail(email);
        if (!cleanEmail || cleanEmail.length > 254 || !isValidEmail(cleanEmail)) {
            return res.status(400).json({ error: 'Email không hợp lệ.' });
        }
        const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
        if (cleanPhone && !isValidPhone(cleanPhone)) {
            return res.status(400).json({ error: 'Số điện thoại không hợp lệ.' });
        }
        const cleanUnit = typeof unit === 'string' ? unit.trim() : '';
        if (cleanUnit.length > 120) {
            return res.status(400).json({ error: 'Đơn vị hoặc lớp tối đa 120 ký tự.' });
        }

        const result = bookings.registerUser({
            username: cleanUsername,
            password,
            fullName: fullName.trim(),
            email: cleanEmail,
            phone: cleanPhone || null,
            unit: cleanUnit || null
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        return res.status(201).json({
            user: result.user,
            message: 'Đăng ký tài khoản thành công. Bạn có thể đăng nhập ngay.'
        });
    });

    app.post('/api/forgot-password', authLimiter, (req, res) => {
        const { username, email, newPassword, captchaId, captchaCode } = req.body ?? {};
        if (!verifyCaptcha(captchaId, captchaCode)) {
            return res.status(400).json({ error: 'Mã bảo vệ (Captcha) không chính xác hoặc đã hết hạn.' });
        }
        const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
        if (!cleanUsername) {
            return res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập.' });
        }
        const cleanEmail = normalizeEmail(email);
        if (!cleanEmail || !isValidEmail(cleanEmail)) {
            return res.status(400).json({ error: 'Email không hợp lệ.' });
        }
        if (!isStrongPassword(newPassword)) {
            return res.status(400).json({ error: 'Mật khẩu mới phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.' });
        }

        const result = bookings.resetUserPassword({
            username: cleanUsername,
            email: cleanEmail,
            newPassword
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        clearUserSessions(result.user.username);
        return res.json({ message: 'Đặt lại mật khẩu thành công. Vui lòng đăng nhập lại bằng mật khẩu mới.' });
    });

    app.get('/api/booking-options', requireUser, (req, res) => res.json(bookings.getOptions(req.userId)));
    app.get('/api/bookings', requireUser, (req, res) => res.json({
        orders: bookings.ordersForUser.all(req.userId),
        ...bookings.getCancelPolicyStatus(req.userId)
    }));
    app.get('/api/bookings/:code', requireUser, (req, res) => {
        const order = bookings.orderForUser.get(req.userId, req.params.code);
        return order ? res.json(order) : res.status(404).json({ error: 'Không tìm thấy đơn.' });
    });
    app.post('/api/bookings', requireUser, bookingLimiter, (req, res) => {
        if (!verifyCaptcha(req.body?.captchaId, req.body?.captchaCode)) {
            return res.status(400).json({ error: 'Mã bảo vệ (Captcha) không chính xác hoặc đã hết hạn.' });
        }
        const { error, data } = validateOrder(req.body, isValidDate);
        if (error) return res.status(400).json({ error });
        const result = bookings.createOrder(req.userId, data);
        if (result.error) {
            const payload = { error: result.error };
            if (result.cooldown_remaining_seconds) {
                payload.cooldown_remaining_seconds = result.cooldown_remaining_seconds;
            }
            return res.status(result.status || 409).json(payload);
        }
        return res.status(201).json(result);
    });
    app.patch('/api/bookings/:code/cancel', requireUser, (req, res) => {
        const rawReason = req.body?.reason;
        if (rawReason !== undefined && (typeof rawReason !== 'string' || rawReason.length > 500)) {
            return res.status(400).json({ error: 'Lý do hủy tối đa 500 ký tự.' });
        }
        const result = bookings.cancelOrder(req.userId, req.params.code, rawReason ?? '');
        if (result.error) return res.status(result.status).json({ error: result.error });
        return res.json({
            ...result.order,
            order: result.order,
            daily_cancel_used: result.daily_cancel_used,
            daily_cancel_limit: result.daily_cancel_limit,
            cooldown_remaining_seconds: result.cooldown_remaining_seconds
        });
    });
    app.patch('/api/bookings/:code/request-cancel', requireUser, (req, res) => {
        const { reason } = req.body ?? {};
        if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
            return res.status(400).json({ error: 'Vui lòng nhập lý do xin hủy phòng (tối đa 500 ký tự).' });
        }
        const result = bookings.requestCancelApprovedOrder(req.userId, req.params.code.trim(), reason.trim());
        if (result.error) return res.status(result.status).json({ error: result.error });
        return res.json(result);
    });

    app.use('/api/booking-records', requireUser, requireStaff);
    app.get('/api/booking-records', (req, res) => {
        const { code = '', roomCode = '', from = '', to = '', status = '' } = req.query;
        if (![code, roomCode, from, to, status].every(value => typeof value === 'string')) {
            return res.status(400).json({ error: 'Mỗi bộ lọc chỉ nhận một giá trị.' });
        }
        if ((from && !isValidDate(from)) || (to && !isValidDate(to))) {
            return res.status(400).json({ error: 'Ngày sử dụng không hợp lệ.' });
        }
        if (from && to && from > to) {
            return res.status(400).json({ error: 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.' });
        }
        if (!recordStatuses.has(status)) {
            return res.status(400).json({ error: 'Trạng thái hồ sơ không hợp lệ.' });
        }
        return res.json(bookings.listBookingRecords({ code: code.trim(), roomCode: roomCode.trim(), from, to, status }));
    });
    app.get('/api/booking-records/:code', (req, res) => {
        const record = bookings.getBookingRecord(req.params.code.trim());
        return record ? res.json(record) : res.status(404).json({ error: 'Không tìm thấy hồ sơ trong phạm vi tra cứu.' });
    });
    app.patch('/api/booking-records/:code/cancel', (req, res) => {
        const { reason } = req.body ?? {};
        if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
            return res.status(400).json({ error: 'Hãy nhập lý do hủy đơn (tối đa 500 ký tự).' });
        }
        try {
            const result = bookings.cancelApprovedOrder(req.userId, req.params.code.trim(), reason.trim());
            if (result.error) return res.status(result.status).json({ error: result.error });
            return res.json(result);
        } catch (error) {
            console.error('Không hủy được đơn đã duyệt:', error.message);
            return res.status(500).json({ error: 'Không lưu được thao tác hủy đơn. Vui lòng thử lại.' });
        }
    });

    app.use('/api/reviews', requireUser, requireStaff);
    app.get('/api/reviews', (_req, res) => res.json(bookings.listReviewQueue()));
    app.get('/api/reviews/room-schedule', (req, res) => {
        const { date = '', slotCode = '', roomCode = '' } = req.query;
        if (![date, slotCode, roomCode].every(value => typeof value === 'string')) {
            return res.status(400).json({ error: 'Mỗi bộ lọc chỉ nhận một giá trị.' });
        }
        if (date && !isValidDate(date)) {
            return res.status(400).json({ error: 'Ngày sử dụng không hợp lệ.' });
        }
        if (slotCode && !bookings.slotByCode.get(slotCode)) {
            return res.status(400).json({ error: 'Ca sử dụng không hợp lệ.' });
        }
        return res.json(bookings.getStaffRoomSchedule({ date, slotCode, roomCode: roomCode.trim() }));
    });
    app.get('/api/reviews/:code', (req, res) => {
        const review = bookings.getReview(req.params.code);
        return review ? res.json(review) : res.status(404).json({ error: 'Không tìm thấy đơn.' });
    });
    app.patch('/api/reviews/:code', (req, res) => {
        const { decision, reason } = req.body ?? {};
        const validDecisions = new Set(['approve', 'reject', 'approve_cancel', 'reject_cancel']);
        if (!validDecisions.has(decision)) {
            return res.status(400).json({ error: 'Hãy chọn thao tác xử lý hợp lệ.' });
        }
        const needsReason = decision === 'reject' || decision === 'reject_cancel';
        if (needsReason && (typeof reason !== 'string' || !reason.trim() || reason.length > 500)) {
            const msg = decision === 'reject_cancel'
                ? 'Hãy nhập lý do từ chối yêu cầu hủy (tối đa 500 ký tự).'
                : 'Hãy nhập lý do từ chối (tối đa 500 ký tự).';
            return res.status(400).json({ error: msg });
        }
        try {
            const result = bookings.reviewOrder(req.userId, req.params.code, decision, needsReason ? reason.trim() : null);
            if (result.error) return res.status(result.status).json({ error: result.error });
            return res.json(result);
        } catch (error) {
            if (error?.errcode === 5 || /SQLITE_BUSY|database is locked/i.test(error?.message ?? '')) {
                return res.status(409).json({
                    error: 'Khung giờ đang được cán bộ khác xử lý đồng thời. Vui lòng tải lại để kiểm tra trạng thái đơn.'
                });
            }
            console.error('Không xử lý được đơn đăng ký:', error.message);
            return res.status(500).json({ error: 'Không lưu được kết quả xét duyệt. Vui lòng thử lại.' });
        }
    });
}

module.exports = registerBookingRoutes;