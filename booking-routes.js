const { randomBytes } = require('node:crypto');
const express = require('express');
const bookings = require('./booking-store');
const registerScheduleImportRoutes = require('./schedule-import-routes');
const { normalizeEmail, isValidEmail, sendOtpEmail } = require('./review-email');
const { createCaptcha, verifyCaptcha } = require('./captcha');
const {
    OTP_TTL_MS,
    OTP_RESEND_COOLDOWN_MS,
    OTP_MAX_RESENDS,
    OTP_MAX_ATTEMPTS,
    validateEmailFormatAndDomain,
    checkEmailMx,
    generateOtpCode,
    hashOtpCode,
    verifyOtpCode,
    maskEmail,
    getAllowedRegisterDomains,
    checkAllowedRegisterDomain,
    getGoogleClientId,
    verifyGoogleIdToken,
    signGoogleSignupToken,
    verifyGoogleSignupToken
} = require('./email-verification');

const runtimeDeps = {
    otpMailer: null,
    mxResolver: null,
    googleTokenVerifier: null
};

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

function registerBookingRoutes(app, isValidDate, deps = {}) {
    const authLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const googleAuthLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const otpRequestIpLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
    const otpVerifyIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });
    const otpResendIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const resetRequestIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const resetVerifyIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });
    const resetResendIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 15 });
    const bookingLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });
    const getOtpMailer = () => (deps.otpMailer !== undefined ? deps.otpMailer : runtimeDeps.otpMailer);
    const getMxResolver = () => (deps.mxResolver !== undefined ? deps.mxResolver : runtimeDeps.mxResolver);
    const getGoogleTokenVerifier = () => (deps.googleTokenVerifier !== undefined ? deps.googleTokenVerifier : runtimeDeps.googleTokenVerifier);

    function issueSessionCookie(req, res, user) {
        for (const [token, session] of sessions) {
            if (session.expiresAt <= Date.now()) sessions.delete(token);
        }
        sessions.delete(sessionToken(req));
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { userId: user.username, role: user.role, expiresAt: Date.now() + sessionDuration });
        res.cookie(cookieName, token, { ...sessionCookieOptions(req), maxAge: sessionDuration });
    }

    registerScheduleImportRoutes(app, requireUser, requireStaff, isValidDate);
    app.use(express.json());
    app.use([
        '/api/session',
        '/api/auth/config', '/api/auth/google', '/api/auth/google/complete',
        '/api/register', '/api/register/request-otp', '/api/register/verify-otp', '/api/register/resend-otp',
        '/api/forgot-password', '/api/forgot-password/request-otp', '/api/forgot-password/verify-otp', '/api/forgot-password/resend-otp',
        '/api/captcha', '/api/booking-options', '/api/bookings', '/api/reviews', '/api/booking-records'
    ], (_req, res, next) => {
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

    app.get('/api/auth/config', (_req, res) => {
        const googleClientId = getGoogleClientId();
        const allowedEmailDomains = getAllowedRegisterDomains();
        return res.json({
            googleAuthEnabled: Boolean(googleClientId),
            googleClientId: googleClientId || null,
            allowedEmailDomains,
            domainRestrictionEnabled: allowedEmailDomains.length > 0,
            suggestedUniversityDomains: ['sis.hust.edu.vn', 'ueh.edu.vn']
        });
    });

    app.post('/api/auth/google', googleAuthLimiter, async (req, res) => {
        const { credential } = req.body ?? {};
        const verifier = getGoogleTokenVerifier();
        const verified = typeof verifier === 'function'
            ? await verifier(credential)
            : await verifyGoogleIdToken(credential);
        if (!verified || !verified.ok) {
            return res.status(verified?.status || 401).json({
                error: verified?.error || 'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.',
                errorCode: verified?.errorCode || 'INVALID_GOOGLE_TOKEN'
            });
        }

        const profile = verified.profile;
        const existing = bookings.findUserByGoogle({
            googleSub: profile.sub,
            canonicalEmail: profile.canonicalEmail,
            email: profile.email
        });
        if (existing) {
            if (existing.googleSub && existing.googleSub !== profile.sub) {
                return res.status(409).json({
                    error: 'Tài khoản ứng với địa chỉ email này đã được liên kết với một tài khoản Google khác.'
                });
            }
            let activeUser = existing;
            if (!existing.googleSub || !existing.emailVerified) {
                const linked = bookings.linkGoogleSubToUser({ username: existing.username, googleSub: profile.sub });
                if (!linked.ok) {
                    return res.status(linked.status).json({ error: linked.error });
                }
                activeUser = linked.user;
            }
            const cleanUser = {
                username: activeUser.username,
                role: activeUser.role,
                fullName: activeUser.fullName,
                email: activeUser.email,
                phone: activeUser.phone,
                unit: activeUser.unit,
                emailVerified: Boolean(activeUser.emailVerified),
                emailVerifiedAt: activeUser.emailVerifiedAt || null
            };
            issueSessionCookie(req, res, cleanUser);
            return res.status(200).json({ ok: true, mode: 'LOGIN', user: cleanUser });
        }

        const allowCheck = checkAllowedRegisterDomain(profile.email);
        if (!allowCheck.ok) {
            return res.status(400).json({ error: allowCheck.message, errorCode: allowCheck.errorCode });
        }

        const googleSignupToken = signGoogleSignupToken(profile);
        return res.status(200).json({
            ok: true,
            mode: 'COMPLETE_SIGNUP',
            googleSignupToken,
            profile: {
                email: profile.email,
                fullName: profile.fullName
            }
        });
    });

    app.post('/api/auth/google/complete', googleAuthLimiter, (req, res) => {
        const { googleSignupToken, username, fullName, phone = '', unit = '', password, confirmPassword } = req.body ?? {};
        const tokenResult = verifyGoogleSignupToken(googleSignupToken);
        if (!tokenResult.ok) {
            return res.status(401).json({ error: tokenResult.error });
        }
        const profile = tokenResult.profile;
        const allowCheck = checkAllowedRegisterDomain(profile.email);
        if (!allowCheck.ok) {
            return res.status(400).json({ error: allowCheck.message, errorCode: allowCheck.errorCode });
        }

        const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
        if (!usernamePattern.test(cleanUsername)) {
            return res.status(400).json({ error: 'Tên đăng nhập phải từ 4–32 ký tự, chỉ gồm chữ cái, số và dấu gạch dưới (_).' });
        }
        if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
            return res.status(400).json({ error: 'Vui lòng nhập họ tên hợp lệ (tối đa 120 ký tự).' });
        }
        const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
        if (cleanPhone && !isValidPhone(cleanPhone)) {
            return res.status(400).json({ error: 'Số điện thoại không hợp lệ.' });
        }
        const cleanUnit = typeof unit === 'string' ? unit.trim() : '';
        if (cleanUnit.length > 120) {
            return res.status(400).json({ error: 'Đơn vị hoặc lớp tối đa 120 ký tự.' });
        }
        if (!isStrongPassword(password)) {
            return res.status(400).json({ error: 'Mật khẩu phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.' });
        }
        if (confirmPassword !== undefined && confirmPassword !== password) {
            return res.status(400).json({ error: 'Mật khẩu nhập lại không khớp.' });
        }

        const created = bookings.createGoogleVerifiedUser({
            username: cleanUsername,
            password,
            fullName: fullName.trim(),
            email: profile.email,
            phone: cleanPhone || null,
            unit: cleanUnit || null,
            googleSub: profile.sub
        });
        if (!created.ok) {
            return res.status(created.status).json({ error: created.error });
        }

        issueSessionCookie(req, res, created.user);
        return res.status(201).json({
            ok: true,
            user: created.user,
            message: 'Đăng ký và đăng nhập bằng Google thành công.'
        });
    });

    app.post('/api/session', authLimiter, (req, res) => {
        const { username, password } = req.body ?? {};
        const user = bookings.authenticateUser(username, password);
        if (!user) {
            return res.status(401).json({ error: 'Tên đăng nhập hoặc mật khẩu không đúng.' });
        }
        issueSessionCookie(req, res, user);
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

    // Khóa endpoint đăng ký cũ không qua OTP 6 số
    app.post('/api/register', (_req, res) => {
        return res.status(400).json({
            error: 'Đăng ký tài khoản bắt buộc xác thực email bằng mã OTP 6 số. Vui lòng sử dụng quy trình /api/register/request-otp và /api/register/verify-otp.'
        });
    });

    app.post('/api/register/request-otp', otpRequestIpLimiter, async (req, res) => {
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
        const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
        if (cleanPhone && !isValidPhone(cleanPhone)) {
            return res.status(400).json({ error: 'Số điện thoại không hợp lệ.' });
        }
        const cleanUnit = typeof unit === 'string' ? unit.trim() : '';
        if (cleanUnit.length > 120) {
            return res.status(400).json({ error: 'Đơn vị hoặc lớp tối đa 120 ký tự.' });
        }

        // Lớp 1: cú pháp, chặn domain rác, gợi ý gõ nhầm, allowlist & chuẩn local-part
        const emailCheck = validateEmailFormatAndDomain(email);
        if (!emailCheck.ok) {
            const errPayload = { error: emailCheck.message, errorCode: emailCheck.errorCode };
            if (emailCheck.suggestedEmail) errPayload.suggestedEmail = emailCheck.suggestedEmail;
            return res.status(400).json(errPayload);
        }
        const cleanEmail = emailCheck.email;

        // Kiểm tra trùng username hoặc email trước khi tra DNS MX / gửi thư
        const conflict = bookings.findUserConflict({ username: cleanUsername, email: cleanEmail });
        if (conflict) {
            return res.status(409).json({ error: conflict.error });
        }

        // Giới hạn theo email (tối đa 5 yêu cầu / 15 phút) và chống lách cooldown 60s
        const nowMs = Date.now();
        const windowStartIso = new Date(nowMs - 15 * 60 * 1000).toISOString();
        const recentStats = bookings.getRecentOtpRequestStats({
            email: cleanEmail,
            purpose: 'REGISTER',
            windowStartIso
        });
        if (recentStats.count >= 5) {
            return res.status(429).json({
                error: 'Email này đã yêu cầu mã xác thực quá nhiều lần. Vui lòng thử lại sau 15 phút.'
            });
        }
        if (recentStats.latestActive && Date.parse(recentStats.latestActive.resendAvailableAt) > nowMs) {
            const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(recentStats.latestActive.resendAvailableAt) - nowMs) / 1000));
            return res.status(429).json({
                error: `Vui lòng đợi ${retryAfterSeconds} giây nữa trước khi yêu cầu mã xác thực mới cho email này.`,
                retryAfterSeconds
            });
        }

        // Lớp 2: kiểm tra bản ghi DNS MX
        const mxResult = await checkEmailMx(cleanEmail, { mxResolver: getMxResolver() });
        if (!mxResult.ok) {
            return res.status(400).json({ error: mxResult.message, errorCode: mxResult.errorCode });
        }

        // Lớp 3: sinh OTP 6 số, lưu bảng chờ & gửi email thật
        bookings.purgeExpiredEmailVerifications(24);
        const otpCode = generateOtpCode();
        const { hash: otpHash, salt: otpSalt } = hashOtpCode(otpCode);
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
        const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

        const created = bookings.createRegisterVerification({
            email: cleanEmail,
            username: cleanUsername,
            password,
            fullName: fullName.trim(),
            phone: cleanPhone || null,
            unit: cleanUnit || null,
            requestIp: req.ip || req.socket?.remoteAddress || null,
            otpHash,
            otpSalt,
            expiresAt,
            resendAvailableAt,
            maxAttempts: OTP_MAX_ATTEMPTS,
            nowIso
        });
        if (!created.ok) {
            return res.status(created.status).json({ error: created.error });
        }

        const sendResult = await sendOtpEmail({
            to: cleanEmail,
            fullName: fullName.trim(),
            otpCode,
            purpose: 'REGISTER',
            expiresMinutes: Math.round(OTP_TTL_MS / 60000)
        }, getOtpMailer());

        if (!sendResult.ok) {
            bookings.deleteVerificationById(created.id);
            const status = sendResult.errorCode === 'MAIL_NOT_CONFIGURED' ? 503 : 502;
            return res.status(status).json({
                error: sendResult.error,
                errorCode: sendResult.errorCode
            });
        }

        return res.status(200).json({
            ok: true,
            verificationId: created.id,
            email: cleanEmail,
            maskedEmail: maskEmail(cleanEmail),
            expiresAt,
            expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
            resendAvailableAt,
            resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
            resendRemaining: OTP_MAX_RESENDS,
            message: 'Mã xác thực 6 chữ số đã được gửi tới email của bạn. Vui lòng kiểm tra hộp thư (kể cả mục Thư rác / Spam).'
        });
    });

    app.post('/api/register/verify-otp', otpVerifyIpLimiter, (req, res) => {
        const { verificationId, otpCode } = req.body ?? {};
        const cleanId = typeof verificationId === 'string' ? verificationId.trim() : '';
        if (!cleanId) {
            return res.status(400).json({ error: 'Thiếu mã phiên xác thực. Vui lòng đăng ký lại.' });
        }
        const cleanOtp = typeof otpCode === 'string' ? otpCode.trim() : String(otpCode ?? '').trim();
        if (!/^\d{6}$/.test(cleanOtp)) {
            return res.status(400).json({ error: 'Mã OTP phải gồm đúng 6 chữ số.' });
        }

        const result = bookings.verifyAndCreateRegisteredUser({
            verificationId: cleanId,
            otpCode: cleanOtp,
            verifyFn: verifyOtpCode
        });
        if (!result.ok) {
            const payload = { error: result.error, errorCode: result.errorCode };
            if (result.remainingAttempts !== undefined) payload.remainingAttempts = result.remainingAttempts;
            if (result.locked !== undefined) payload.locked = result.locked;
            return res.status(result.status).json(payload);
        }

        return res.status(201).json({
            ok: true,
            user: result.user,
            message: 'Xác thực email và đăng ký tài khoản thành công. Bạn có thể đăng nhập ngay.'
        });
    });

    app.post('/api/register/resend-otp', otpResendIpLimiter, async (req, res) => {
        const { verificationId } = req.body ?? {};
        const cleanId = typeof verificationId === 'string' ? verificationId.trim() : '';
        if (!cleanId) {
            return res.status(400).json({ error: 'Thiếu mã phiên xác thực. Vui lòng đăng ký lại.' });
        }

        const row = bookings.getVerificationById(cleanId, 'REGISTER');
        if (!row) {
            return res.status(404).json({ error: 'Phiên xác thực không tồn tại. Vui lòng đăng ký lại.' });
        }
        if (row.consumedAt) {
            return res.status(400).json({ error: 'Phiên xác thực này đã kết thúc. Vui lòng đăng ký lại.' });
        }

        let payload = {};
        try {
            payload = JSON.parse(row.payloadJson || '{}');
        } catch {
            return res.status(400).json({ error: 'Dữ liệu phiên đăng ký không hợp lệ. Vui lòng đăng ký lại.' });
        }

        const conflict = bookings.findUserConflict({ username: payload.username, email: row.email });
        if (conflict) {
            return res.status(409).json({ error: conflict.error });
        }

        if (row.resendCount >= OTP_MAX_RESENDS) {
            return res.status(429).json({
                error: `Bạn đã dùng hết số lần gửi lại mã OTP (tối đa ${OTP_MAX_RESENDS} lần). Vui lòng quay lại sửa thông tin để tạo phiên đăng ký mới.`,
                errorCode: 'MAX_RESENDS'
            });
        }

        const nowMs = Date.now();
        const cooldownMs = Date.parse(row.resendAvailableAt) - nowMs;
        if (cooldownMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
            return res.status(429).json({
                error: `Vui lòng đợi ${retryAfterSeconds} giây nữa trước khi gửi lại mã OTP.`,
                errorCode: 'COOLDOWN',
                retryAfterSeconds
            });
        }

        const otpCode = generateOtpCode();
        const { hash: otpHash, salt: otpSalt } = hashOtpCode(otpCode);
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
        const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

        // Gửi email TRƯỚC để nếu lỗi gửi thư thì không làm mất mã OTP cũ và không trừ lượt gửi lại
        const sendResult = await sendOtpEmail({
            to: row.email,
            fullName: payload.fullName || 'Bạn',
            otpCode,
            purpose: 'REGISTER',
            expiresMinutes: Math.round(OTP_TTL_MS / 60000)
        }, getOtpMailer());

        if (!sendResult.ok) {
            const status = sendResult.errorCode === 'MAIL_NOT_CONFIGURED' ? 503 : 502;
            return res.status(status).json({
                error: sendResult.error,
                errorCode: sendResult.errorCode
            });
        }

        const rotated = bookings.rotateVerificationOtp({
            verificationId: cleanId,
            purpose: 'REGISTER',
            otpHash,
            otpSalt,
            expiresAt,
            resendAvailableAt,
            nowIso,
            maxResends: OTP_MAX_RESENDS
        });
        if (!rotated.ok) {
            const resp = { error: rotated.error, errorCode: rotated.errorCode };
            if (rotated.retryAfterSeconds !== undefined) resp.retryAfterSeconds = rotated.retryAfterSeconds;
            return res.status(rotated.status).json(resp);
        }

        return res.status(200).json({
            ok: true,
            verificationId: cleanId,
            email: row.email,
            maskedEmail: maskEmail(row.email),
            expiresAt,
            expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
            resendAvailableAt,
            resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
            resendRemaining: rotated.resendRemaining,
            message: 'Đã gửi lại mã OTP mới. Mã cũ đã được vô hiệu hóa.'
        });
    });

    // Khóa đường tắt POST /api/forgot-password cũ không qua OTP 6 số
    app.post('/api/forgot-password', (_req, res) => {
        return res.status(400).json({
            error: 'Đặt lại mật khẩu bắt buộc xác thực email bằng mã OTP 6 số. Vui lòng sử dụng quy trình /api/forgot-password/request-otp và /api/forgot-password/verify-otp.'
        });
    });

    app.post('/api/forgot-password/request-otp', resetRequestIpLimiter, async (req, res) => {
        const { username, email, captchaId, captchaCode } = req.body ?? {};
        if (!verifyCaptcha(captchaId, captchaCode)) {
            return res.status(400).json({ error: 'Mã bảo vệ (Captcha) không chính xác hoặc đã hết hạn.' });
        }
        const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
        if (!cleanUsername) {
            return res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập.' });
        }
        const cleanEmail = normalizeEmail(email);
        if (!cleanEmail || !isValidEmail(cleanEmail)) {
            return res.status(400).json({ error: 'Vui lòng nhập địa chỉ email hợp lệ.' });
        }

        const matchedUser = bookings.findUserForPasswordReset({ username: cleanUsername, email: cleanEmail });
        if (!matchedUser) {
            return res.status(400).json({ error: 'Tên đăng nhập hoặc email không khớp với tài khoản đã đăng ký.' });
        }

        const nowMs = Date.now();
        const windowStartIso = new Date(nowMs - 15 * 60 * 1000).toISOString();
        const recentStats = bookings.getRecentOtpRequestStats({
            email: cleanEmail,
            purpose: 'RESET_PASSWORD',
            windowStartIso
        });
        if (recentStats.count >= 5) {
            return res.status(429).json({
                error: 'Email này đã yêu cầu mã đặt lại mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.'
            });
        }
        if (recentStats.latestActive && Date.parse(recentStats.latestActive.resendAvailableAt) > nowMs) {
            const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(recentStats.latestActive.resendAvailableAt) - nowMs) / 1000));
            return res.status(429).json({
                error: `Vui lòng đợi ${retryAfterSeconds} giây nữa trước khi yêu cầu mã xác thực mới cho email này.`,
                retryAfterSeconds
            });
        }

        bookings.purgeExpiredEmailVerifications(24);
        const otpCode = generateOtpCode();
        const { hash: otpHash, salt: otpSalt } = hashOtpCode(otpCode);
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
        const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

        const created = bookings.createResetPasswordVerification({
            username: matchedUser.username,
            email: cleanEmail,
            requestIp: req.ip || req.socket?.remoteAddress || null,
            otpHash,
            otpSalt,
            expiresAt,
            resendAvailableAt,
            maxAttempts: OTP_MAX_ATTEMPTS,
            nowIso
        });

        const sendResult = await sendOtpEmail({
            to: cleanEmail,
            fullName: matchedUser.fullName,
            otpCode,
            purpose: 'RESET_PASSWORD',
            expiresMinutes: Math.round(OTP_TTL_MS / 60000)
        }, getOtpMailer());

        if (!sendResult.ok) {
            bookings.deleteVerificationById(created.id);
            const status = sendResult.errorCode === 'MAIL_NOT_CONFIGURED' ? 503 : 502;
            return res.status(status).json({
                error: sendResult.error,
                errorCode: sendResult.errorCode
            });
        }

        return res.status(200).json({
            ok: true,
            verificationId: created.id,
            email: cleanEmail,
            maskedEmail: maskEmail(cleanEmail),
            expiresAt,
            expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
            resendAvailableAt,
            resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
            resendRemaining: OTP_MAX_RESENDS,
            message: 'Mã xác thực 6 chữ số đã được gửi tới email đăng ký của bạn. Vui lòng kiểm tra hộp thư (kể cả mục Thư rác / Spam).'
        });
    });

    app.post('/api/forgot-password/verify-otp', resetVerifyIpLimiter, (req, res) => {
        const { verificationId, otpCode, newPassword, confirmPassword } = req.body ?? {};
        const cleanId = typeof verificationId === 'string' ? verificationId.trim() : '';
        if (!cleanId) {
            return res.status(400).json({ error: 'Thiếu mã phiên xác thực. Vui lòng thực hiện lại.' });
        }
        const cleanOtp = typeof otpCode === 'string' ? otpCode.trim() : String(otpCode ?? '').trim();
        if (!/^\d{6}$/.test(cleanOtp)) {
            return res.status(400).json({ error: 'Mã OTP phải gồm đúng 6 chữ số.' });
        }
        if (!isStrongPassword(newPassword)) {
            return res.status(400).json({ error: 'Mật khẩu mới phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.' });
        }
        if (confirmPassword !== undefined && confirmPassword !== newPassword) {
            return res.status(400).json({ error: 'Mật khẩu nhập lại không khớp.' });
        }

        const result = bookings.verifyAndResetPassword({
            verificationId: cleanId,
            otpCode: cleanOtp,
            newPassword,
            verifyFn: verifyOtpCode
        });
        if (!result.ok) {
            const payload = { error: result.error, errorCode: result.errorCode };
            if (result.remainingAttempts !== undefined) payload.remainingAttempts = result.remainingAttempts;
            if (result.locked !== undefined) payload.locked = result.locked;
            return res.status(result.status).json(payload);
        }

        // Thu hồi toàn bộ phiên đăng nhập cũ của tài khoản vừa đổi mật khẩu
        const currentToken = sessionToken(req);
        const currentSession = currentToken ? sessions.get(currentToken) : null;
        clearUserSessions(result.username);
        if (currentSession && currentSession.userId === result.username) {
            res.clearCookie(cookieName, sessionCookieOptions(req));
        }

        return res.status(200).json({
            ok: true,
            message: result.message
        });
    });

    app.post('/api/forgot-password/resend-otp', resetResendIpLimiter, async (req, res) => {
        const { verificationId } = req.body ?? {};
        const cleanId = typeof verificationId === 'string' ? verificationId.trim() : '';
        if (!cleanId) {
            return res.status(400).json({ error: 'Thiếu mã phiên xác thực. Vui lòng thực hiện lại.' });
        }

        const row = bookings.getVerificationById(cleanId, 'RESET_PASSWORD');
        if (!row) {
            return res.status(404).json({ error: 'Phiên xác thực đặt lại mật khẩu không tồn tại. Vui lòng thực hiện lại.' });
        }
        if (row.consumedAt) {
            return res.status(400).json({ error: 'Phiên xác thực này đã kết thúc. Vui lòng thực hiện lại.' });
        }

        let payload = {};
        try {
            payload = JSON.parse(row.payloadJson || '{}');
        } catch {
            return res.status(400).json({ error: 'Dữ liệu phiên đặt lại mật khẩu không hợp lệ. Vui lòng thực hiện lại.' });
        }

        const matchedUser = bookings.findUserForPasswordReset({ username: payload.username, email: row.email });
        if (!matchedUser) {
            return res.status(400).json({ error: 'Thông tin tài khoản đã thay đổi. Vui lòng thực hiện lại yêu cầu đặt lại mật khẩu.' });
        }

        if (row.resendCount >= OTP_MAX_RESENDS) {
            return res.status(429).json({
                error: `Bạn đã dùng hết số lần gửi lại mã OTP (tối đa ${OTP_MAX_RESENDS} lần). Vui lòng quay lại để tạo yêu cầu mới.`,
                errorCode: 'MAX_RESENDS'
            });
        }

        const nowMs = Date.now();
        const cooldownMs = Date.parse(row.resendAvailableAt) - nowMs;
        if (cooldownMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
            return res.status(429).json({
                error: `Vui lòng đợi ${retryAfterSeconds} giây nữa trước khi gửi lại mã OTP.`,
                errorCode: 'COOLDOWN',
                retryAfterSeconds
            });
        }

        const otpCode = generateOtpCode();
        const { hash: otpHash, salt: otpSalt } = hashOtpCode(otpCode);
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
        const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

        const sendResult = await sendOtpEmail({
            to: row.email,
            fullName: matchedUser.fullName,
            otpCode,
            purpose: 'RESET_PASSWORD',
            expiresMinutes: Math.round(OTP_TTL_MS / 60000)
        }, getOtpMailer());

        if (!sendResult.ok) {
            const status = sendResult.errorCode === 'MAIL_NOT_CONFIGURED' ? 503 : 502;
            return res.status(status).json({
                error: sendResult.error,
                errorCode: sendResult.errorCode
            });
        }

        const rotated = bookings.rotateVerificationOtp({
            verificationId: cleanId,
            purpose: 'RESET_PASSWORD',
            otpHash,
            otpSalt,
            expiresAt,
            resendAvailableAt,
            nowIso,
            maxResends: OTP_MAX_RESENDS
        });
        if (!rotated.ok) {
            const resp = { error: rotated.error, errorCode: rotated.errorCode };
            if (rotated.retryAfterSeconds !== undefined) resp.retryAfterSeconds = rotated.retryAfterSeconds;
            return res.status(rotated.status).json(resp);
        }

        return res.status(200).json({
            ok: true,
            verificationId: cleanId,
            email: row.email,
            maskedEmail: maskEmail(row.email),
            expiresAt,
            expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
            resendAvailableAt,
            resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
            resendRemaining: rotated.resendRemaining,
            message: 'Đã gửi lại mã OTP mới. Mã cũ đã được vô hiệu hóa.'
        });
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
        const dbUser = bookings.getUserByUsername(req.userId);
        if (!dbUser) {
            return res.status(401).json({ error: 'Tài khoản không tồn tại hoặc phiên đăng nhập đã hết hạn.' });
        }
        if (!dbUser.emailVerified) {
            return res.status(403).json({
                errorCode: 'EMAIL_NOT_VERIFIED',
                error: bookings.MSG_EMAIL_NOT_VERIFIED
            });
        }
        if (!verifyCaptcha(req.body?.captchaId, req.body?.captchaCode)) {
            return res.status(400).json({ error: 'Mã bảo vệ (Captcha) không chính xác hoặc đã hết hạn.' });
        }
        const sanitizedBody = {
            ...(req.body ?? {}),
            email: normalizeEmail(dbUser.email)
        };
        const { error, data } = validateOrder(sanitizedBody, isValidDate);
        if (error) return res.status(400).json({ error });
        const result = bookings.createOrder(req.userId, data);
        if (result.error) {
            const payload = { error: result.error };
            if (result.errorCode) payload.errorCode = result.errorCode;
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

registerBookingRoutes.setRuntimeDeps = ({ otpMailer, mxResolver, googleTokenVerifier } = {}) => {
    if (otpMailer !== undefined) runtimeDeps.otpMailer = otpMailer;
    if (mxResolver !== undefined) runtimeDeps.mxResolver = mxResolver;
    if (googleTokenVerifier !== undefined) runtimeDeps.googleTokenVerifier = googleTokenVerifier;
};

registerBookingRoutes.resetRuntimeDeps = () => {
    runtimeDeps.otpMailer = null;
    runtimeDeps.mxResolver = null;
    runtimeDeps.googleTokenVerifier = null;
};

module.exports = registerBookingRoutes;