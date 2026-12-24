process.env.BOOKING_DB_PATH = ':memory:';
process.env.MIN_ADVANCE_DAYS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const { readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const { app, setTestDeps, resetTestDeps } = require('../server');
const bookings = require('../booking-store');
const emailVerif = require('../email-verification');

const sentOtpEmails = [];
const defaultMockMailer = async mail => {
    sentOtpEmails.push(mail);
    return { ok: true };
};
const defaultMockMxResolver = async () => [{ exchange: 'mx.example.internal', priority: 10 }];

setTestDeps({
    otpMailer: defaultMockMailer,
    mxResolver: defaultMockMxResolver
});

function extractCaptchaCode(svg) {
    return [...svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(match => match[1]).join('');
}

function inject({ method = 'GET', url = '/', headers = {}, body = null, cookie = '', ip = '10.0.0.1' }) {
    return new Promise((resolve, reject) => {
        const socket = new PassThrough();
        socket.remoteAddress = ip;
        socket.writable = true;
        socket.destroy = () => {};

        const req = new http.IncomingMessage(socket);
        req.method = method;
        req.url = url;
        req.headers = {};
        for (const [key, value] of Object.entries(headers)) {
            req.headers[key.toLowerCase()] = value;
        }
        if (cookie) req.headers.cookie = cookie;

        let payloadBuffer = null;
        if (Buffer.isBuffer(body)) {
            payloadBuffer = body;
        } else if (body !== null && body !== undefined) {
            payloadBuffer = Buffer.from(JSON.stringify(body), 'utf8');
            if (!req.headers['content-type']) {
                req.headers['content-type'] = 'application/json';
            }
        }
        if (payloadBuffer) {
            req.headers['content-length'] = String(payloadBuffer.length);
        }

        const chunks = [];
        const res = new http.ServerResponse(req);
        res.assignSocket(socket);
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);

        // Capture body written after HTTP header block on the raw socket.
        const rawChunks = [];
        socket.on('data', chunk => rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));

        res.write = (chunk, encoding, cb) => {
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
            return originalWrite(chunk, encoding, cb);
        };
        res.end = (chunk, encoding, cb) => {
            if (chunk && typeof chunk !== 'function') {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
            }
            return originalEnd(chunk, encoding, cb);
        };

        res.on('finish', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const respHeaders = res.getHeaders();
            const setCookie = respHeaders['set-cookie'];
            const firstCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
            const sessionCookie = firstCookie ? firstCookie.split(';')[0] : '';
            let json = null;
            if (rawBody) {
                try {
                    json = JSON.parse(rawBody);
                } catch {
                    json = null;
                }
            }
            resolve({
                status: res.statusCode,
                headers: respHeaders,
                text: rawBody,
                json,
                cookie: sessionCookie
            });
        });

        res.on('error', reject);

        app(req, res);

        if (payloadBuffer) {
            req.push(payloadBuffer);
        }
        req.push(null);
    });
}

async function getSolvedCaptcha(ip = '10.0.0.1') {
    const res = await inject({ method: 'GET', url: '/api/captcha', ip });
    assert.equal(res.status, 200);
    assert.ok(res.json.captchaId && res.json.svg.includes('<svg'));
    return {
        captchaId: res.json.captchaId,
        captchaCode: extractCaptchaCode(res.json.svg)
    };
}

async function login(username, password, ip = '10.0.0.2') {
    const res = await inject({
        method: 'POST',
        url: '/api/session',
        body: { username, password },
        ip
    });
    return res;
}

async function registerUserViaOtp({ username, password, fullName, email, phone = '', unit = '' }, ip = '10.0.0.3') {
    const cap = await getSolvedCaptcha(ip);
    const normalizedEmail = email.trim().toLowerCase();
    const reqRes = await inject({
        method: 'POST',
        url: '/api/register/request-otp',
        ip,
        body: { username, password, fullName, email, phone, unit, ...cap }
    });
    assert.equal(reqRes.status, 200, `request-otp phải trả 200 cho ${username}, nhận ${reqRes.status}: ${reqRes.text}`);
    assert.equal(reqRes.json.otpCode, undefined, 'Không bao giờ được trả otpCode trong JSON');
    const lastMail = [...sentOtpEmails].reverse().find(m => m.to === normalizedEmail);
    assert.ok(lastMail, `Phải gửi email OTP tới ${normalizedEmail}`);
    const verifyRes = await inject({
        method: 'POST',
        url: '/api/register/verify-otp',
        ip,
        body: { verificationId: reqRes.json.verificationId, otpCode: lastMail.otpCode }
    });
    return { reqRes, verifyRes, mail: lastMail };
}

async function resetPasswordViaOtp({ username, email, newPassword }, ip = '10.0.0.4') {
    const cap = await getSolvedCaptcha(ip);
    const normalizedEmail = email.trim().toLowerCase();
    const reqRes = await inject({
        method: 'POST',
        url: '/api/forgot-password/request-otp',
        ip,
        body: { username, email, ...cap }
    });
    assert.equal(reqRes.status, 200, `forgot-password/request-otp phải trả 200 cho ${username}, nhận ${reqRes.status}: ${reqRes.text}`);
    assert.equal(reqRes.json.otpCode, undefined, 'Không bao giờ được trả otpCode trong JSON');
    const lastMail = [...sentOtpEmails].reverse().find(m => m.to === normalizedEmail && m.purpose === 'RESET_PASSWORD');
    assert.ok(lastMail, `Phải gửi email OTP RESET_PASSWORD tới ${normalizedEmail}`);
    const verifyRes = await inject({
        method: 'POST',
        url: '/api/forgot-password/verify-otp',
        ip,
        body: {
            verificationId: reqRes.json.verificationId,
            otpCode: lastMail.otpCode,
            newPassword,
            confirmPassword: newPassword
        }
    });
    return { reqRes, verifyRes, mail: lastMail };
}

test('1. Đăng ký tài khoản mới, đăng nhập, đặt lại mật khẩu và phân quyền RBAC', async () => {
    const ip = '10.0.1.1';

    const { verifyRes: regRes } = await registerUserViaOtp({
        username: 'sv_test01',
        password: 'Password123',
        fullName: 'Lê Minh Tuấn',
        email: 'SV_TEST01@UEH.EDU.VN',
        phone: '0909888777',
        unit: 'Lớp K49-HTTT'
    }, ip);
    assert.equal(regRes.status, 201);
    assert.equal(regRes.json.user.username, 'sv_test01');
    assert.equal(regRes.json.user.role, 'applicant');
    assert.equal(regRes.json.user.email, 'sv_test01@ueh.edu.vn');
    assert.equal(regRes.json.user.emailVerified, true);

    // Trùng username bị từ chối 409 ở bước request-otp
    const captchaDup = await getSolvedCaptcha(ip);
    const dupRes = await inject({
        method: 'POST',
        url: '/api/register/request-otp',
        ip,
        body: {
            username: 'sv_test01',
            password: 'Password123',
            fullName: 'Người khác',
            email: 'other@ueh.edu.vn',
            ...captchaDup
        }
    });
    assert.equal(dupRes.status, 409);

    // Đăng nhập tài khoản mới và kiểm tra GET /api/session trả đủ hồ sơ
    const loginRes = await login('sv_test01', 'Password123', ip);
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.cookie.startsWith('booking_session='));
    const sessionRes = await inject({ method: 'GET', url: '/api/session', cookie: loginRes.cookie, ip });
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.json.fullName, 'Lê Minh Tuấn');
    assert.equal(sessionRes.json.phone, '0909888777');

    // Phân quyền RBAC: chưa đăng nhập -> 401; applicant gọi API quản lý -> 403
    const unauthReviews = await inject({ method: 'GET', url: '/api/reviews', ip });
    assert.equal(unauthReviews.status, 401);
    const applicantReviews = await inject({ method: 'GET', url: '/api/reviews', cookie: loginRes.cookie, ip });
    assert.equal(applicantReviews.status, 403);
    const applicantRecords = await inject({ method: 'GET', url: '/api/booking-records', cookie: loginRes.cookie, ip });
    assert.equal(applicantRecords.status, 403);

    // Quên mật khẩu qua OTP 6 số: đổi mật khẩu thật và thu hồi session cũ
    const { verifyRes: resetRes } = await resetPasswordViaOtp({
        username: 'sv_test01',
        email: 'sv_test01@ueh.edu.vn',
        newPassword: 'NewPassword456'
    }, ip);
    assert.equal(resetRes.status, 200);

    const oldSessionCheck = await inject({ method: 'GET', url: '/api/session', cookie: loginRes.cookie, ip });
    assert.equal(oldSessionCheck.status, 401);

    const oldPassLogin = await login('sv_test01', 'Password123', ip);
    assert.equal(oldPassLogin.status, 401);

    const newPassLogin = await login('sv_test01', 'NewPassword456', ip);
    assert.equal(newPassLogin.status, 200);
});

test('2. Captcha SVG: chặn mã sai, chặn dùng lại mã (replay) và chấp nhận mã đúng', async () => {
    const ip = '10.0.2.1';
    const userLogin = await login('demo01', 'Demo3260!', ip);
    assert.equal(userLogin.status, 200);

    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: userLogin.cookie, ip });
    const openFrame = optRes.json.frames.find(f => f.roomCode === 'D9-103' && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.expired);
    assert.ok(openFrame);

    const basePayload = {
        fullName: 'Nguyễn Văn An',
        phone: '0901234561',
        email: 'demo01@ueh.edu.vn',
        unit: 'Khoa CNTT',
        purpose: 'Kiểm thử Captcha',
        roomCode: openFrame.roomCode,
        date: openFrame.date,
        slotCode: openFrame.slotCode
    };

    const c1 = await getSolvedCaptcha(ip);
    const wrongRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: userLogin.cookie,
        ip,
        body: { ...basePayload, captchaId: c1.captchaId, captchaCode: 'WRONG' }
    });
    assert.equal(wrongRes.status, 400);
    assert.match(wrongRes.json.error, /Captcha/);

    // Dùng lại captchaId cũ ngay cả khi truyền mã đúng -> vẫn bị chặn 400
    const replayAfterFail = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: userLogin.cookie,
        ip,
        body: { ...basePayload, ...c1 }
    });
    assert.equal(replayAfterFail.status, 400);

    // Dùng captcha mới hợp lệ -> thành công 201 và sinh mã tuần tự DK000101
    const c2 = await getSolvedCaptcha(ip);
    const okRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: userLogin.cookie,
        ip,
        body: { ...basePayload, ...c2 }
    });
    assert.equal(okRes.status, 201);
    assert.equal(okRes.json.order.code, 'DK000101');
    assert.equal(okRes.json.order.registrationType, 'MOT_PHONG');

    // Dùng lại captchaId đã dùng thành công -> bị chặn 400
    const replayAfterSuccess = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: userLogin.cookie,
        ip,
        body: { ...basePayload, ...c2 }
    });
    assert.equal(replayAfterSuccess.status, 400);
});

test('3. Quy tắc gửi đơn: chặn ca đã qua, khung cố định/không khả dụng, trùng bản thân & cảnh báo trùng người khác', async () => {
    const ip = '10.0.3.1';
    const user1 = await login('demo01', 'Demo3260!', ip);
    const user2 = await login('demo02', 'Demo3260!', ip);

    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user1.cookie, ip });
    const frames = optRes.json.frames;
    const sangFrame = frames.find(f => f.roomCode === 'D9-103' && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.expired);
    const fixedFrame = frames.find(f => f.roomCode === 'D9-103' && f.status === 'CO_LICH_CO_DINH' && !f.expired);
    const unavailFrame = frames.find(f => f.roomCode === 'D9-103' && f.status === 'KHONG_KHA_DUNG' && !f.expired);
    assert.ok(sangFrame && fixedFrame && unavailFrame);

    const contact1 = {
        fullName: 'Nguyễn Văn An',
        phone: '0901234561',
        email: 'demo01@ueh.edu.vn',
        unit: 'Khoa CNTT',
        purpose: 'Học bù'
    };

    // Chặn ca đã qua (ngày quá khứ)
    const capPast = await getSolvedCaptcha(ip);
    const pastRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: { ...contact1, roomCode: 'D9-103', date: '2020-01-01', slotCode: 'CA_SANG', ...capPast }
    });
    assert.equal(pastRes.status, 409);
    assert.match(pastRes.json.error, /đã bắt đầu/);

    // Chặn khung CO_LICH_CO_DINH
    const capFixed = await getSolvedCaptcha(ip);
    const fixedRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: { ...contact1, roomCode: fixedFrame.roomCode, date: fixedFrame.date, slotCode: fixedFrame.slotCode, ...capFixed }
    });
    assert.equal(fixedRes.status, 409);
    assert.match(fixedRes.json.error, /lịch cố định/);

    // Chặn khung KHONG_KHA_DUNG
    const capUnavail = await getSolvedCaptcha(ip);
    const unavailRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: { ...contact1, roomCode: unavailFrame.roomCode, date: unavailFrame.date, slotCode: unavailFrame.slotCode, ...capUnavail }
    });
    assert.equal(unavailRes.status, 409);
    assert.match(unavailRes.json.error, /không khả dụng/);

    // Chặn chính demo01 gửi trùng đơn CHO_DUYET (đã gửi DK000101 ở test 2)
    const capSelfDup = await getSolvedCaptcha(ip);
    const selfDupRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: { ...contact1, roomCode: sangFrame.roomCode, date: sangFrame.date, slotCode: sangFrame.slotCode, ...capSelfDup }
    });
    assert.equal(selfDupRes.status, 409);
    assert.match(selfDupRes.json.error, /đã có đơn chờ duyệt/);

    // Người dùng khác (demo02) gửi trùng khung CHO_DUYET -> vẫn cho gửi nhưng kèm cảnh báo
    const capOther = await getSolvedCaptcha(ip);
    const otherRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user2.cookie,
        ip,
        body: {
            fullName: 'Trần Thị Bình',
            phone: '0901234562',
            email: 'demo02@ueh.edu.vn',
            unit: 'Lớp K48-KTPM',
            purpose: 'Họp nhóm',
            roomCode: sangFrame.roomCode,
            date: sangFrame.date,
            slotCode: sangFrame.slotCode,
            ...capOther
        }
    });
    assert.equal(otherRes.status, 201);
    assert.equal(otherRes.json.order.code, 'DK000102');
    assert.ok(otherRes.json.warning && otherRes.json.warning.includes('đang chờ duyệt'));
});

test('4. Xét duyệt, tự động từ chối đơn trùng, từ chối thủ công, tự hủy & hủy sau duyệt + Outbox 4 trạng thái', async () => {
    const ip = '10.0.4.1';
    const staff = await login('canbo_demo', 'CanBo3260!', ip);
    const user1 = await login('demo01', 'Demo3260!', ip);
    assert.equal(staff.status, 200);

    // Từ chối thủ công không có lý do -> 400
    const rejectNoReason = await inject({
        method: 'PATCH',
        url: '/api/reviews/DK000101',
        cookie: staff.cookie,
        ip,
        body: { decision: 'reject', reason: '   ' }
    });
    assert.equal(rejectNoReason.status, 400);

    // Duyệt DK000101 -> chuyển DA_DUYET và tự động từ chối DK000102 bởi HỆ THỐNG
    const approveRes = await inject({
        method: 'PATCH',
        url: '/api/reviews/DK000101',
        cookie: staff.cookie,
        ip,
        body: { decision: 'approve' }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.order.status, 'DA_DUYET');
    assert.equal(approveRes.json.rejectedConflicts, 1);

    const rejectedDetail = await inject({
        method: 'GET',
        url: '/api/booking-records/DK000102',
        cookie: staff.cookie,
        ip
    });
    assert.equal(rejectedDetail.status, 200);
    assert.equal(rejectedDetail.json.status, 'TU_CHOI');
    assert.equal(rejectedDetail.json.reviewedBy, 'HỆ THỐNG');
    assert.match(rejectedDetail.json.rejectionReason, /D9-103/);
    assert.match(rejectedDetail.json.rejectionReason, /Ca sáng \(CA_SANG\)/);
    assert.match(rejectedDetail.json.rejectionReason, /DK000101/);

    // Kiểm tra trạng thái khung trên GET /api/rooms đã chuyển sang "Đã có lịch"
    const approvedDate = approveRes.json.order.date;
    const roomsRes = await inject({
        method: 'GET',
        url: `/api/rooms?date=${approvedDate}&slotCode=CA_SANG`,
        ip
    });
    assert.equal(roomsRes.status, 200);
    const d9103 = roomsRes.json.find(room => room.code === 'D9-103');
    assert.equal(d9103.scheduleStatus, 'Đã có lịch');

    // Tạo thêm đơn cho D9-104 CA_CHIEU để người dùng tự hủy (vai_tro_nguoi_huy = 'NGUOI_DANG_KY')
    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user1.cookie, ip });
    const d9104Frame = optRes.json.frames.find(f => f.roomCode === 'D9-104' && f.slotCode === 'CA_CHIEU' && f.status === 'TRONG' && !f.expired);
    assert.ok(d9104Frame);

    const capSelf = await getSolvedCaptcha(ip);
    const createSelfRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Văn An',
            phone: '0901234561',
            email: 'demo01@ueh.edu.vn',
            unit: 'Khoa CNTT',
            purpose: 'Tự học nhóm',
            roomCode: d9104Frame.roomCode,
            date: d9104Frame.date,
            slotCode: d9104Frame.slotCode,
            ...capSelf
        }
    });
    assert.equal(createSelfRes.status, 201);
    const selfCode = createSelfRes.json.order.code;

    const selfCancelRes = await inject({
        method: 'PATCH',
        url: `/api/bookings/${selfCode}/cancel`,
        cookie: user1.cookie,
        ip
    });
    assert.equal(selfCancelRes.status, 200);
    assert.equal(selfCancelRes.json.status, 'DA_HUY');
    assert.equal(selfCancelRes.json.cancelledByRole, 'NGUOI_DANG_KY');
    // Dịch thời điểm hủy lùi 65s để không ảnh hưởng bước tạo đơn ở Test 5 (Cooldown 60s được kiểm thử riêng ở Test 8)
    bookings._shiftCancelledAtForTest(selfCode, 65);

    // Cán bộ hủy đơn đã duyệt DK000101 -> vai_tro_nguoi_huy = 'QUAN_LY' và giữ nguyên vết duyệt cũ
    const staffCancelRes = await inject({
        method: 'PATCH',
        url: '/api/booking-records/DK000101/cancel',
        cookie: staff.cookie,
        ip,
        body: { reason: 'Bảo trì hệ thống điện đột xuất' }
    });
    assert.equal(staffCancelRes.status, 200);
    assert.equal(staffCancelRes.json.order.status, 'DA_HUY');
    assert.equal(staffCancelRes.json.order.cancelledByRole, 'QUAN_LY');
    assert.equal(staffCancelRes.json.order.reviewedBy, 'canbo_demo');
    assert.ok(staffCancelRes.json.order.reviewedAt);

    // Kiểm tra Outbox ghi nhận đủ 4 trạng thái
    const claimed = [];
    let job;
    while ((job = bookings.claimReviewEmail())) {
        claimed.push(job);
    }
    const statuses = [...new Set(claimed.map(item => item.result))].sort();
    assert.deepEqual(statuses, ['CHO_DUYET', 'DA_DUYET', 'DA_HUY', 'TU_CHOI']);
});

test('5. Nhập lịch phòng từ Excel hợp lệ và Atomic Rollback khi xung đột đơn DA_DUYET', async () => {
    const ip = '10.0.5.1';
    const staff = await login('canbo_demo', 'CanBo3260!', ip);
    const user1 = await login('demo01', 'Demo3260!', ip);

    // Nhập file mẫu templates/lich-phong-mau.xlsx qua POST /api/schedule-import
    const templateBuffer = readFileSync(path.join(__dirname, '..', 'templates', 'lich-phong-mau.xlsx'));
    const importRes = await inject({
        method: 'POST',
        url: '/api/schedule-import',
        cookie: staff.cookie,
        ip,
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        body: templateBuffer
    });
    assert.equal(importRes.status, 200);
    assert.ok(importRes.json.added + importRes.json.updated + importRes.json.unchanged >= 3);

    // Tạo và duyệt 1 đơn trên D9-104 CA_CHIEU để kiểm tra chốt chặn atomic rollback
    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user1.cookie, ip });
    const d9104Frame = optRes.json.frames.find(f => f.roomCode === 'D9-104' && f.slotCode === 'CA_CHIEU' && f.status === 'TRONG' && !f.expired);
    assert.ok(d9104Frame);

    const cap = await getSolvedCaptcha(ip);
    const createRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Văn An',
            phone: '0901234561',
            email: 'demo01@ueh.edu.vn',
            unit: 'Khoa CNTT',
            purpose: 'Kiểm thử rollback Excel',
            roomCode: d9104Frame.roomCode,
            date: d9104Frame.date,
            slotCode: d9104Frame.slotCode,
            ...cap
        }
    });
    assert.equal(createRes.status, 201);
    const approvedCode = createRes.json.order.code;

    const appRes = await inject({
        method: 'PATCH',
        url: `/api/reviews/${approvedCode}`,
        cookie: staff.cookie,
        ip,
        body: { decision: 'approve' }
    });
    assert.equal(appRes.status, 200);

    // Gọi importSchedule gồm 1 dòng mới hợp lệ (ngày xa ngoài khung seed 29 ngày) và 1 dòng xung đột đơn DA_DUYET
    const rollbackDate = bookings.dateFromToday(40);
    const batchResult = bookings.importSchedule([
        { sheet: 'LichPhong', row: 2, roomCode: 'D9-103', date: rollbackDate, slotCode: 'CA_SANG', status: 'TRONG', note: 'Dòng hợp lệ phải bị rollback' },
        { sheet: 'LichPhong', row: 3, roomCode: d9104Frame.roomCode, date: d9104Frame.date, slotCode: d9104Frame.slotCode, status: 'CO_LICH_CO_DINH', note: 'Xung đột đơn đã duyệt' }
    ], []);

    assert.equal(batchResult.hasConflict, true);
    assert.ok(batchResult.errors.some(err => err.message.includes(approvedCode)));

    // Xác nhận dòng hợp lệ ở dòng 2 KHÔNG bị ghi vào SQLite (atomic rollback 100%)
    const framesOnRollbackDate = bookings.scheduleFrames.all(rollbackDate);
    assert.equal(framesOnRollbackDate.length, 0);
});

test('6. Hai cán bộ (canbo_demo và canbo02) duyệt đồng thời: chỉ tối đa 1 đơn được cấp khung', async () => {
    const ip = '10.0.6.1';
    const [staff1, staff2, user1, user2] = await Promise.all([
        login('canbo_demo', 'CanBo3260!', ip),
        login('canbo02', 'CanBo3260!', ip),
        login('demo01', 'Demo3260!', ip),
        login('demo02', 'Demo3260!', ip)
    ]);
    assert.equal(staff1.status, 200);
    assert.equal(staff2.status, 200);
    assert.equal(staff2.json.role, 'staff');
    assert.equal(staff2.json.fullName, 'Chuyên viên Phòng KHĐT-KT 02');

    // Chọn một khung TRONG chưa có đơn đã duyệt (D9-103 ngày kia CA_SANG)
    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user1.cookie, ip });
    const targetFrame = optRes.json.frames.find(
        f => f.roomCode === 'D9-103' && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.reserved && !f.expired
    );
    assert.ok(targetFrame, 'Phải có khung D9-103 CA_SANG đang trống');

    const cap1 = await getSolvedCaptcha(ip);
    const ord1Res = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Văn An',
            phone: '0901234561',
            email: 'demo01@ueh.edu.vn',
            unit: 'Khoa CNTT',
            purpose: 'Kiểm thử duyệt đồng thời 1',
            roomCode: targetFrame.roomCode,
            date: targetFrame.date,
            slotCode: targetFrame.slotCode,
            ...cap1
        }
    });
    assert.equal(ord1Res.status, 201);
    const code1 = ord1Res.json.order.code;

    const cap2 = await getSolvedCaptcha(ip);
    const ord2Res = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user2.cookie,
        ip,
        body: {
            fullName: 'Trần Thị Bình',
            phone: '0901234562',
            email: 'demo02@ueh.edu.vn',
            unit: 'Lớp K48-KTPM',
            purpose: 'Kiểm thử duyệt đồng thời 2',
            roomCode: targetFrame.roomCode,
            date: targetFrame.date,
            slotCode: targetFrame.slotCode,
            ...cap2
        }
    });
    assert.equal(ord2Res.status, 201);
    const code2 = ord2Res.json.order.code;

    // Hai cán bộ bắn đồng thời 2 yêu cầu duyệt 2 đơn tranh chấp cùng khung giờ
    const [resStaff1, resStaff2] = await Promise.all([
        inject({
            method: 'PATCH',
            url: `/api/reviews/${code1}`,
            cookie: staff1.cookie,
            ip,
            body: { decision: 'approve' }
        }),
        inject({
            method: 'PATCH',
            url: `/api/reviews/${code2}`,
            cookie: staff2.cookie,
            ip,
            body: { decision: 'approve' }
        })
    ]);

    const responseStatuses = [resStaff1.status, resStaff2.status].sort((a, b) => a - b);
    assert.deepEqual(responseStatuses, [200, 409]);

    // Kiểm tra trạng thái cuối cùng trong CSDL: đúng 1 đơn DA_DUYET, 1 đơn TU_CHOI bởi HỆ THỐNG
    const [rec1, rec2] = await Promise.all([
        inject({ method: 'GET', url: `/api/booking-records/${code1}`, cookie: staff1.cookie, ip }),
        inject({ method: 'GET', url: `/api/booking-records/${code2}`, cookie: staff2.cookie, ip })
    ]);
    assert.equal(rec1.status, 200);
    assert.equal(rec2.status, 200);

    const records = [rec1.json, rec2.json];
    const approvedList = records.filter(r => r.status === 'DA_DUYET');
    const rejectedList = records.filter(r => r.status === 'TU_CHOI');
    assert.equal(approvedList.length, 1);
    assert.equal(rejectedList.length, 1);
    assert.ok(['canbo_demo', 'canbo02'].includes(approvedList[0].reviewedBy));
    assert.equal(rejectedList[0].reviewedBy, 'HỆ THỐNG');
    assert.equal(rejectedList[0].approvedOrderCode, approvedList[0].code);

    // Kiểm tra REVIEW_EMAIL_OUTBOX có đủ thông báo cho cả đơn được duyệt và đơn bị từ chối
    const queued = [];
    let job;
    while ((job = bookings.claimReviewEmail())) {
        queued.push(job);
    }
    const approvedMail = queued.find(j => j.orderCode === approvedList[0].code && j.result === 'DA_DUYET');
    const rejectedMail = queued.find(j => j.orderCode === rejectedList[0].code && j.result === 'TU_CHOI');
    assert.ok(approvedMail, 'Outbox phải có email DA_DUYET cho đơn thắng cuộc');
    assert.ok(rejectedMail, 'Outbox phải có email TU_CHOI cho đơn bị tự động từ chối');
});

test('7. Phase 5: Chống spam đơn chờ, đặt nhiều phòng (NHIEU_PHONG) & luồng Yêu cầu hủy phòng (YEU_CAU_HUY)', async () => {
    const ip = '10.0.7.1';
    const [staff, user1, user2] = await Promise.all([
        login('canbo_demo', 'CanBo3260!', ip),
        login('demo01', 'Demo3260!', ip),
        login('demo02', 'Demo3260!', ip)
    ]);
    assert.equal(staff.status, 200);
    assert.equal(user1.status, 200);
    assert.equal(user2.status, 200);

    // Lấy khung TRONG trên tầng 2: frame1 (<= 7 ngày cho 1 phòng), frame2 & frame3 (>= 8 ngày, 2 phòng khác nhau cho NHIEU_PHONG)
    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user1.cookie, ip });
    const singleMax = optRes.json.singleRoomMaxDate;
    const multiMin = optRes.json.multiRoomMinDate;
    const freeSingle = optRes.json.frames.filter(
        f => f.roomCode.startsWith('D9-20') && f.status === 'TRONG' && !f.reserved && !f.expired && f.date <= singleMax
    );
    const freeMulti = optRes.json.frames.filter(
        f => f.roomCode.startsWith('D9-20') && f.status === 'TRONG' && !f.reserved && !f.expired && f.date >= multiMin
    );
    assert.ok(freeSingle.length >= 2, 'Phải có ít nhất 2 khung trống tầng 2 trong vòng 1 tuần');
    assert.ok(freeMulti.length >= 2, 'Phải có ít nhất 2 khung trống tầng 2 sau 1 tuần');
    const frame1 = freeSingle[0];
    const frame1Alt = freeSingle[1];
    const frame2 = freeMulti[0];
    const frame3 = freeMulti.find(f => f.roomCode !== frame2.roomCode);
    assert.ok(frame3, 'Phải có khung thứ 3 ở phòng khác với frame2');

    // 7.1 Chống spam: user1 gửi đơn thứ nhất (CHO_DUYET)
    const cap1 = await getSolvedCaptcha(ip);
    const firstOrderRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Văn An',
            phone: '0901234561',
            email: 'demo01@gmail.com',
            unit: 'Khoa CNTT',
            purpose: 'Kiểm thử chống spam đơn 1',
            roomCode: frame1.roomCode,
            date: frame1.date,
            slotCode: frame1.slotCode,
            ...cap1
        }
    });
    assert.equal(firstOrderRes.status, 201);
    const firstCode = firstOrderRes.json.order.code;

    // user1 tiếp tục gửi đơn thứ hai trên khung khác khi đơn 1 vẫn CHO_DUYET -> bị chặn 409
    const capSpam = await getSolvedCaptcha(ip);
    const spamRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Văn An',
            phone: '0901234561',
            email: 'demo01@gmail.com',
            unit: 'Khoa CNTT',
            purpose: 'Cố tình gửi đơn thứ hai khi đang chờ duyệt',
            roomCode: frame1Alt.roomCode,
            date: frame1Alt.date,
            slotCode: frame1Alt.slotCode,
            ...capSpam
        }
    });
    assert.equal(spamRes.status, 409);
    assert.match(spamRes.json.error, new RegExp(firstCode));
    assert.match(spamRes.json.error, /Vui lòng chờ cán bộ xét duyệt \(Đã duyệt hoặc Từ chối\) trước khi đăng ký lượt tiếp theo\./);
    assert.doesNotMatch(spamRes.json.error, /spam/i);

    // 7.2 Đặt nhiều phòng / nhiều ca trong 1 đơn (NHIEU_PHONG) bằng user2
    const capMulti = await getSolvedCaptcha(ip);
    const multiRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: user2.cookie,
        ip,
        body: {
            fullName: 'Trần Thị Bình',
            phone: '0901234562',
            email: 'demo02@gmail.com',
            unit: 'Lớp K48-KTPM',
            purpose: 'Tổ chức thi thực hành nhiều phòng',
            items: [
                { roomCode: frame2.roomCode, date: frame2.date, slotCode: frame2.slotCode },
                { roomCode: frame3.roomCode, date: frame3.date, slotCode: frame3.slotCode }
            ],
            ...capMulti
        }
    });
    assert.equal(multiRes.status, 201);
    const multiCode = multiRes.json.order.code;
    assert.equal(multiRes.json.order.registrationType, 'NHIEU_PHONG');
    assert.equal(multiRes.json.order.groupedItems.length, 2);

    // Cán bộ duyệt đơn NHIEU_PHONG -> cả 2 khung chuyển sang Đã có lịch
    const approveMulti = await inject({
        method: 'PATCH',
        url: `/api/reviews/${multiCode}`,
        cookie: staff.cookie,
        ip,
        body: { decision: 'approve' }
    });
    assert.equal(approveMulti.status, 200);
    assert.equal(approveMulti.json.order.status, 'DA_DUYET');

    const checkFrame2 = await inject({
        method: 'GET',
        url: `/api/rooms?date=${frame2.date}&slotCode=${frame2.slotCode}`,
        ip
    });
    assert.equal(checkFrame2.json.find(r => r.code === frame2.roomCode).scheduleStatus, 'Đã có lịch');

    // 7.3 Luồng Yêu cầu hủy phòng (YEU_CAU_HUY)
    const reqCancelRes = await inject({
        method: 'PATCH',
        url: `/api/bookings/${multiCode}/request-cancel`,
        cookie: user2.cookie,
        ip,
        body: { reason: 'Lớp thay đổi lịch thi sang tuần sau' }
    });
    assert.equal(reqCancelRes.status, 200);
    assert.equal(reqCancelRes.json.order.status, 'YEU_CAU_HUY');
    assert.equal(reqCancelRes.json.order.cancelRequestReason, 'Lớp thay đổi lịch thi sang tuần sau');

    // Khi đang YEU_CAU_HUY, phòng vẫn giữ nguyên Đã có lịch cho đến khi cán bộ duyệt hủy
    const checkWhileCancelReq = await inject({
        method: 'GET',
        url: `/api/rooms?date=${frame2.date}&slotCode=${frame2.slotCode}`,
        ip
    });
    assert.equal(checkWhileCancelReq.json.find(r => r.code === frame2.roomCode).scheduleStatus, 'Đã có lịch');

    // Đơn YEU_CAU_HUY xuất hiện trong hàng chờ xử lý của cán bộ
    const queueRes = await inject({ method: 'GET', url: '/api/reviews', cookie: staff.cookie, ip });
    assert.ok(queueRes.json.some(item => item.code === multiCode && item.status === 'YEU_CAU_HUY'));

    // Cán bộ từ chối yêu cầu hủy -> đơn quay lại DA_DUYET và lưu cancelRejectNote
    const rejectCancelRes = await inject({
        method: 'PATCH',
        url: `/api/reviews/${multiCode}`,
        cookie: staff.cookie,
        ip,
        body: { decision: 'reject_cancel', reason: 'Đã sắp xếp giám thị, vui lòng giữ nguyên lịch' }
    });
    assert.equal(rejectCancelRes.status, 200);
    assert.equal(rejectCancelRes.json.order.status, 'DA_DUYET');
    assert.equal(rejectCancelRes.json.order.cancelRejectNote, 'Đã sắp xếp giám thị, vui lòng giữ nguyên lịch');

    // user2 gửi lại yêu cầu hủy và lần này cán bộ chấp nhận hủy -> chuyển DA_HUY và giải phóng cả 2 phòng về Trống
    const reqCancelAgain = await inject({
        method: 'PATCH',
        url: `/api/bookings/${multiCode}/request-cancel`,
        cookie: user2.cookie,
        ip,
        body: { reason: 'Khoa đã có công văn hoãn thi chính thức' }
    });
    assert.equal(reqCancelAgain.status, 200);
    assert.equal(reqCancelAgain.json.order.status, 'YEU_CAU_HUY');

    const approveCancelRes = await inject({
        method: 'PATCH',
        url: `/api/reviews/${multiCode}`,
        cookie: staff.cookie,
        ip,
        body: { decision: 'approve_cancel' }
    });
    assert.equal(approveCancelRes.status, 200);
    assert.equal(approveCancelRes.json.order.status, 'DA_HUY');
    assert.equal(approveCancelRes.json.order.cancelledBy, 'canbo_demo');
    assert.equal(approveCancelRes.json.order.cancelledByRole, 'QUAN_LY');

    const checkFreed2 = await inject({
        method: 'GET',
        url: `/api/rooms?date=${frame2.date}&slotCode=${frame2.slotCode}`,
        ip
    });
    const checkFreed3 = await inject({
        method: 'GET',
        url: `/api/rooms?date=${frame3.date}&slotCode=${frame3.slotCode}`,
        ip
    });
    assert.equal(checkFreed2.json.find(r => r.code === frame2.roomCode).scheduleStatus, 'Trống');
    assert.equal(checkFreed3.json.find(r => r.code === frame3.roomCode).scheduleStatus, 'Trống');

    // Kiểm tra Outbox ghi nhận các sự kiện hủy duyệt
    const queued = [];
    let job;
    while ((job = bookings.claimReviewEmail())) {
        queued.push(job);
    }
    const results = new Set(queued.filter(j => j.orderCode === multiCode).map(j => j.result));
    assert.ok(results.has('YEU_CAU_HUY'), 'Outbox phải có email YEU_CAU_HUY');
    assert.ok(results.has('TU_CHOI_HUY'), 'Outbox phải có email TU_CHOI_HUY');
    assert.ok(results.has('DA_HUY'), 'Outbox phải có email DA_HUY');
});

test('8. Hủy đơn phân tầng 2 cấp & Chống spam: Không gửi mail tự hủy CHO_DUYET, Cooldown 60s & Quota 3 lần/ngày', async () => {
    const ip = '10.0.8.1';
    const { verifyRes: regRes } = await registerUserViaOtp({
        username: 'sv_cancel_quota',
        password: 'Password123',
        fullName: 'Lê Minh C',
        email: 'leminhc@gmail.com',
        phone: '0911223344',
        unit: 'Lớp K49-KTPM'
    }, ip);
    assert.equal(regRes.status, 201);

    const user = await login('sv_cancel_quota', 'Password123', ip);
    assert.equal(user.status, 200);

    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: user.cookie, ip });
    const freeFrames = optRes.json.frames.filter(
        f => f.roomCode.startsWith('D3-') && f.status === 'TRONG' && !f.reserved && !f.expired
    );
    assert.ok(freeFrames.length >= 4, 'Phải có ít nhất 4 khung trống ở tòa D3');

    const submitOne = async (frame, purpose) => {
        const cap = await getSolvedCaptcha(ip);
        return inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: user.cookie,
            ip,
            body: {
                fullName: 'Lê Minh C',
                phone: '0911223344',
                email: 'leminhc@gmail.com',
                unit: 'Lớp K49-KTPM',
                purpose,
                roomCode: frame.roomCode,
                date: frame.date,
                slotCode: frame.slotCode,
                ...cap
            }
        });
    };

    // 8.1 Tự hủy đơn CHO_DUYET lần 1 -> thành công, KHÔNG sinh email DA_HUY vào Outbox
    const ord1 = await submitOne(freeFrames[0], 'Tự học nhóm lần 1');
    assert.equal(ord1.status, 201);
    const code1 = ord1.json.order.code;

    // Dọn sạch email CHO_DUYET trước khi tự hủy
    while (bookings.claimReviewEmail()) { /* drain */ }

    const cancel1 = await inject({
        method: 'PATCH',
        url: `/api/bookings/${code1}/cancel`,
        cookie: user.cookie,
        ip,
        body: { reason: 'Chọn nhầm phòng' }
    });
    assert.equal(cancel1.status, 200);
    assert.equal(cancel1.json.status, 'DA_HUY');
    assert.equal(cancel1.json.cancelledBy, 'Lê Minh C');
    assert.equal(cancel1.json.cancelledByRole, 'NGUOI_DANG_KY');
    assert.equal(cancel1.json.cancellationReason, 'Chọn nhầm phòng');
    assert.equal(cancel1.json.daily_cancel_used, 1);
    assert.equal(cancel1.json.daily_cancel_limit, 3);
    assert.ok(cancel1.json.cooldown_remaining_seconds > 0);

    // Xác nhận KHÔNG tạo email thông báo DA_HUY cho đơn tự hủy ở trạng thái CHO_DUYET
    assert.equal(bookings.claimReviewEmail(), undefined, 'Không được tạo email/webhook khi tự hủy đơn CHO_DUYET');

    // Kiểm tra GET /api/bookings trả về thông tin hạn mức
    const listRes = await inject({ method: 'GET', url: '/api/bookings', cookie: user.cookie, ip });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.daily_cancel_used, 1);
    assert.equal(listRes.json.daily_cancel_limit, 3);
    assert.ok(listRes.json.cooldown_remaining_seconds > 0);
    assert.ok(Array.isArray(listRes.json.orders));

    // 8.2 Chốt chặn Cooldown 60 giây: gửi đơn mới ngay lập tức -> bị chặn 429
    const blockedByCooldown = await submitOne(freeFrames[1], 'Gửi lại ngay khi đang cooldown');
    assert.equal(blockedByCooldown.status, 429);
    assert.match(blockedByCooldown.json.error, /Vui lòng đợi \d+ giây nữa trước khi gửi yêu cầu đăng ký mới\./);
    assert.doesNotMatch(blockedByCooldown.json.error, /spam/i);
    assert.ok(blockedByCooldown.json.cooldown_remaining_seconds > 0);

    // Sau khi hết 60 giây -> được gửi đơn mới bình thường
    bookings._shiftCancelledAtForTest(code1, 61);
    const ord2 = await submitOne(freeFrames[1], 'Tự học nhóm lần 2');
    assert.equal(ord2.status, 201);
    const code2 = ord2.json.order.code;

    // 8.3 Chốt chặn Quota 3 lần/ngày: hủy lần 2, lần 3 thành công -> lần 4 bị chặn 429
    const cancel2 = await inject({ method: 'PATCH', url: `/api/bookings/${code2}/cancel`, cookie: user.cookie, ip });
    assert.equal(cancel2.status, 200);
    assert.equal(cancel2.json.daily_cancel_used, 2);
    assert.equal(cancel2.json.cancellationReason, 'Người đăng ký tự hủy yêu cầu đang chờ duyệt');

    bookings._shiftCancelledAtForTest(code2, 61);
    const ord3 = await submitOne(freeFrames[2], 'Tự học nhóm lần 3');
    assert.equal(ord3.status, 201);
    const code3 = ord3.json.order.code;

    const cancel3 = await inject({ method: 'PATCH', url: `/api/bookings/${code3}/cancel`, cookie: user.cookie, ip });
    assert.equal(cancel3.status, 200);
    assert.equal(cancel3.json.daily_cancel_used, 3);

    bookings._shiftCancelledAtForTest(code3, 61);
    const ord4 = await submitOne(freeFrames[3], 'Tự học nhóm lần 4');
    assert.equal(ord4.status, 201);
    const code4 = ord4.json.order.code;

    const cancel4Blocked = await inject({ method: 'PATCH', url: `/api/bookings/${code4}/cancel`, cookie: user.cookie, ip });
    assert.equal(cancel4Blocked.status, 429);
    assert.equal(
        cancel4Blocked.json.error,
        'Bạn đã vượt quá số lần tự hủy đơn trong ngày (tối đa 3 lần). Vui lòng liên hệ Phòng KHĐT-KT nếu cần hỗ trợ.'
    );
});

test('9. Phase 7: Kiến trúc Ca -> Tiết (15 tiết), overlap từng tiết, Excel rollback, duyệt đồng thời & giải phóng đúng tiết', async () => {
    const ip = '10.0.9.1';

    // 9.1 Xác nhận 3 ca chuẩn mới và 15 tiết học T01..T15
    const slotsRes = await inject({ method: 'GET', url: '/api/room-slots', ip });
    assert.equal(slotsRes.status, 200);
    assert.deepEqual(
        slotsRes.json.map(s => [s.code, s.startTime, s.endTime]),
        [
            ['CA_SANG', '06:45', '11:50'],
            ['CA_CHIEU', '12:30', '17:35'],
            ['CA_TOI', '17:45', '20:15']
        ]
    );

    const periodsRes = await inject({ method: 'GET', url: '/api/room-periods', ip });
    assert.equal(periodsRes.status, 200);
    assert.equal(periodsRes.json.length, 15);
    assert.equal(periodsRes.json[0].code, 'T01');
    assert.equal(periodsRes.json[0].startTime, '06:45');
    assert.equal(periodsRes.json[14].code, 'T15');
    assert.equal(periodsRes.json[14].endTime, '20:15');

    // Tạo 3 tài khoản người đăng ký mới để test độc lập + đăng nhập 2 cán bộ
    const registerAndLogin = async (username, fullName, email) => {
        const { verifyRes: reg } = await registerUserViaOtp({
            username, password: 'Password123', fullName, email, phone: '0912345678', unit: 'Khoa CNTT'
        }, ip);
        assert.equal(reg.status, 201);
        const lg = await login(username, 'Password123', ip);
        assert.equal(lg.status, 200);
        return lg;
    };

    const [staff1, staff2, u1, u2, u3] = await Promise.all([
        login('canbo_demo', 'CanBo3260!', ip),
        login('canbo02', 'CanBo3260!', ip),
        registerAndLogin('sv_p7_u1', 'Nguyễn Tiết Một', 'p7user01@gmail.com'),
        registerAndLogin('sv_p7_u2', 'Trần Tiết Hai', 'p7user02@gmail.com'),
        registerAndLogin('sv_p7_u3', 'Lê Tiết Bốn', 'p7user03@gmail.com')
    ]);

    // Chọn 1 khung CA_SANG TRONG chưa hết giờ trên tòa C7 (trong vòng 1 tuần cho đơn 1 phòng)
    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: u1.cookie, ip });
    const singleMax = optRes.json.singleRoomMaxDate;
    const multiMin = optRes.json.multiRoomMinDate;
    const sangFrames = optRes.json.frames.filter(
        f => f.roomCode.startsWith('C7-') && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.reserved && !f.expired && f.date <= singleMax
    );
    assert.ok(sangFrames.length >= 2, 'Phải có ít nhất 2 khung CA_SANG trống ở C7');
    const targetFrame = sangFrames[0];
    const cleanFrame = sangFrames.find(f => f.roomCode !== targetFrame.roomCode || f.date !== targetFrame.date);
    assert.ok(cleanFrame);

    const bookPeriods = async (userSession, fullName, email, frame, periodCodes, purpose) => {
        const cap = await getSolvedCaptcha(ip);
        return inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: userSession.cookie,
            ip,
            body: {
                fullName,
                phone: '0912345678',
                email,
                unit: 'Khoa CNTT',
                purpose,
                roomCode: frame.roomCode,
                date: frame.date,
                slotCode: frame.slotCode,
                periodCodes,
                ...cap
            }
        });
    };

    // 9.2 User 1 đặt T01, T02 -> MOT_PHONG; User 2 đặt T02, T03 (trùng T02); User 3 đặt T04, T05 (không trùng)
    const ord1Res = await bookPeriods(u1, 'Nguyễn Tiết Một', 'p7u1@gmail.com', targetFrame, ['T01', 'T02'], 'Học bù Tiết 1-2');
    assert.equal(ord1Res.status, 201);
    const code1 = ord1Res.json.order.code;
    assert.equal(ord1Res.json.order.registrationType, 'MOT_PHONG');
    assert.match(ord1Res.json.order.periodLabel, /Tiết 1–2/);

    const ord2Res = await bookPeriods(u2, 'Trần Tiết Hai', 'p7u2@gmail.com', targetFrame, ['T02', 'T03'], 'Ôn thi Tiết 2-3');
    assert.equal(ord2Res.status, 201);
    const code2 = ord2Res.json.order.code;
    assert.ok(ord2Res.json.warning && ord2Res.json.warning.includes('Tiết 2'));

    const ord3Res = await bookPeriods(u3, 'Lê Tiết Bốn', 'p7u3@gmail.com', targetFrame, ['T04', 'T05'], 'Thực hành Tiết 4-5');
    assert.equal(ord3Res.status, 201);
    const code3 = ord3Res.json.order.code;
    assert.equal(ord3Res.json.warning, null);

    // 9.3 Duyệt User 1 -> T01, T02 thành Đã có lịch; User 2 tự động TU_CHOI (nhắc Tiết 2 & code1); User 3 vẫn CHO_DUYET; T06 vẫn Trống
    const app1 = await inject({
        method: 'PATCH',
        url: `/api/reviews/${code1}`,
        cookie: staff1.cookie,
        ip,
        body: { decision: 'approve' }
    });
    assert.equal(app1.status, 200);
    assert.equal(app1.json.rejectedConflicts, 1);

    const rec2 = await inject({ method: 'GET', url: `/api/booking-records/${code2}`, cookie: staff1.cookie, ip });
    assert.equal(rec2.json.status, 'TU_CHOI');
    assert.equal(rec2.json.reviewedBy, 'HỆ THỐNG');
    assert.match(rec2.json.rejectionReason, /Tiết 2/);
    assert.match(rec2.json.rejectionReason, new RegExp(code1));

    const rec3 = await inject({ method: 'GET', url: `/api/booking-records/${code3}`, cookie: staff1.cookie, ip });
    assert.equal(rec3.json.status, 'CHO_DUYET');

    const roomsAfterApp1 = await inject({
        method: 'GET',
        url: `/api/rooms?date=${targetFrame.date}&includeSlots=1`,
        ip
    });
    const roomInfo1 = roomsAfterApp1.json.find(r => r.code === targetFrame.roomCode);
    const sangSlot1 = roomInfo1.slots.find(s => s.slotCode === 'CA_SANG');
    assert.match(sangSlot1.status, /^Còn trống 4\/6 tiết/);
    assert.equal(sangSlot1.bookableWholeShift, false);
    assert.equal(sangSlot1.periodStatuses.find(p => p.code === 'T01').status, 'Đã có lịch');
    assert.equal(sangSlot1.periodStatuses.find(p => p.code === 'T02').status, 'Đã có lịch');
    assert.equal(sangSlot1.periodStatuses.find(p => p.code === 'T04').status, 'Có yêu cầu chờ duyệt');
    assert.equal(sangSlot1.periodStatuses.find(p => p.code === 'T06').status, 'Trống');

    // 9.4 Import Excel đổi ca đã có đơn duyệt từng tiết sang CO_DINH -> Atomic rollback; ca sạch khác -> thành công khóa đủ 6 tiết
    const conflictImport = bookings.importSchedule([
        { sheet: 'LichPhong', row: 2, roomCode: cleanFrame.roomCode, date: cleanFrame.date, slotCode: cleanFrame.slotCode, status: 'CO_LICH_CO_DINH', note: 'Phải rollback' },
        { sheet: 'LichPhong', row: 3, roomCode: targetFrame.roomCode, date: targetFrame.date, slotCode: targetFrame.slotCode, status: 'CO_LICH_CO_DINH', note: 'Xung đột T01-T02' }
    ], []);
    assert.equal(conflictImport.hasConflict, true);
    assert.ok(conflictImport.errors.some(e => e.message.includes(code1) && e.message.includes('Tiết 1–2')));

    const cleanImport = bookings.importSchedule([
        { sheet: 'LichPhong', row: 2, roomCode: cleanFrame.roomCode, date: cleanFrame.date, slotCode: cleanFrame.slotCode, status: 'CO_LICH_CO_DINH', note: 'Lịch cố định mới' }
    ], []);
    assert.equal(cleanImport.errors, undefined);
    const roomsCleanCheck = await inject({ method: 'GET', url: `/api/rooms?date=${cleanFrame.date}&includeSlots=1`, ip });
    const cleanSlot = roomsCleanCheck.json.find(r => r.code === cleanFrame.roomCode).slots.find(s => s.slotCode === 'CA_SANG');
    assert.equal(cleanSlot.status, 'Đã có lịch');
    assert.ok(cleanSlot.periodStatuses.every(p => p.status === 'Đã có lịch' && !p.bookable));

    // 9.5 Tranh chấp đồng thời khi duyệt 2 đơn trùng đúng 1 tiết (T05) từ 2 cán bộ
    const ord4Res = await bookPeriods(u2, 'Trần Tiết Hai', 'p7u2@gmail.com', targetFrame, ['T05', 'T06'], 'Tranh chấp T05');
    assert.equal(ord4Res.status, 201);
    const code4 = ord4Res.json.order.code;

    const [conc1, conc2] = await Promise.all([
        inject({ method: 'PATCH', url: `/api/reviews/${code3}`, cookie: staff1.cookie, ip, body: { decision: 'approve' } }),
        inject({ method: 'PATCH', url: `/api/reviews/${code4}`, cookie: staff2.cookie, ip, body: { decision: 'approve' } })
    ]);
    assert.deepEqual([conc1.status, conc2.status].sort((a, b) => a - b), [200, 409]);

    const winnerCode = conc1.status === 200 ? code3 : code4;
    const winnerKeepPeriod = winnerCode === code3 ? 'T04' : 'T06';

    // 9.6 Duyệt approve_cancel cho User 1 (T01, T02) -> chỉ T01, T02 về Trống, tiết của đơn thắng (T04-T05 hoặc T05-T06) vẫn Đã có lịch
    const reqCancel1 = await inject({
        method: 'PATCH',
        url: `/api/bookings/${code1}/request-cancel`,
        cookie: u1.cookie,
        ip,
        body: { reason: 'Đổi sang tuần sau' }
    });
    assert.equal(reqCancel1.status, 200);

    const appCancel1 = await inject({
        method: 'PATCH',
        url: `/api/reviews/${code1}`,
        cookie: staff1.cookie,
        ip,
        body: { decision: 'approve_cancel' }
    });
    assert.equal(appCancel1.status, 200);
    assert.equal(appCancel1.json.order.status, 'DA_HUY');

    const roomsAfterCancel1 = await inject({ method: 'GET', url: `/api/rooms?date=${targetFrame.date}&includeSlots=1`, ip });
    const sangAfterCancel = roomsAfterCancel1.json.find(r => r.code === targetFrame.roomCode).slots.find(s => s.slotCode === 'CA_SANG');
    assert.equal(sangAfterCancel.periodStatuses.find(p => p.code === 'T01').status, 'Trống');
    assert.equal(sangAfterCancel.periodStatuses.find(p => p.code === 'T02').status, 'Trống');
    assert.equal(sangAfterCancel.periodStatuses.find(p => p.code === winnerKeepPeriod).status, 'Đã có lịch');

    // 9.7 Outbox email chứa nhãn dải tiết (Tiết 1–2)
    const mailJobs = [];
    let j;
    while ((j = bookings.claimReviewEmail())) mailJobs.push(j);
    const mail1 = mailJobs.find(m => m.orderCode === code1 && m.result === 'DA_DUYET');
    assert.ok(mail1, 'Phải có email DA_DUYET cho đơn code1');
    assert.match(mail1.body, /Tiết 1–2/);

    // 9.8 Đơn đặt 2 phòng khác nhau (sau 1 tuần) -> NHIEU_PHONG
    const multiRoomFrames = optRes.json.frames.filter(
        f => f.roomCode.startsWith('D5-') && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.reserved && !f.expired && f.date >= multiMin
    );
    const mf1 = multiRoomFrames[0];
    const mf2 = multiRoomFrames.find(f => f.roomCode !== mf1.roomCode);
    assert.ok(mf1 && mf2);
    const capMultiRoom = await getSolvedCaptcha(ip);
    const multiRoomRes = await inject({
        method: 'POST',
        url: '/api/bookings',
        cookie: u1.cookie,
        ip,
        body: {
            fullName: 'Nguyễn Tiết Một',
            phone: '0912345678',
            email: 'p7u1@gmail.com',
            unit: 'Khoa CNTT',
            purpose: 'Thi 2 phòng cùng tiết',
            items: [
                { roomCode: mf1.roomCode, date: mf1.date, slotCode: mf1.slotCode, periodCode: 'T01' },
                { roomCode: mf2.roomCode, date: mf2.date, slotCode: mf2.slotCode, periodCode: 'T01' }
            ],
            ...capMultiRoom
        }
    });
    assert.equal(multiRoomRes.status, 201);
    assert.equal(multiRoomRes.json.order.registrationType, 'NHIEU_PHONG');
});

test('10. Phase 8: Seed 29 ngày, phân tầng ưu tiên 5 bậc (0..6 / >=7), ngoại lệ mềm, Outbox & neo leadDays', async () => {
    const ip = '10.0.10.1';

    // 10.1 Seed 29 ngày (today -> today + 28) và short-circuit nhanh ở lần gọi thứ 2
    const day28 = bookings.dateFromToday(28);
    const framesDay28 = bookings.scheduleFrames.all(day28);
    assert.ok(framesDay28.length > 0, 'Phải có lịch nền ở ngày today + 28');
    const secondSeed = bookings.seedAllBuildingsSchedule(28);
    assert.equal(secondSeed.skipped, true, 'Lần gọi seed thứ 2 phải short-circuit');

    const registerUser = async (username, fullName, email) => {
        const { verifyRes: r } = await registerUserViaOtp({
            username, password: 'Password123', fullName, email, phone: '0987654321', unit: 'Khoa CNTT'
        }, ip);
        assert.equal(r.status, 201);
        const lg = await login(username, 'Password123', ip);
        assert.equal(lg.status, 200);
        return lg;
    };

    const [staff, uT4, uT3, uT2, uT1, uT1Mix, uT5a, uT5b] = await Promise.all([
        login('canbo_demo', 'CanBo3260!', ip),
        registerUser('p8_u1', 'Phạm Thi Cử', 'p8user01@gmail.com'),
        registerUser('p8_u2', 'Nguyễn Thường', 'p8user02@gmail.com'),
        registerUser('p8_u3', 'Lê Đặt Xa', 'p8user03@gmail.com'),
        registerUser('p8_u4', 'Trần Đặt Gấp', 'p8user04@gmail.com'),
        registerUser('p8_u5', 'Vũ Trộn Ngày', 'p8user05@gmail.com'),
        registerUser('p8_u6', 'Hoàng Kế Hoạch 1', 'p8user06@gmail.com'),
        registerUser('p8_u7', 'Đặng Kế Hoạch 2', 'p8user07@gmail.com')
    ]);

    const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: uT4.cookie, ip });
    assert.equal(optRes.json.singleNearMaxDate, bookings.dateFromToday(6));
    assert.equal(optRes.json.multiPlannedMinDate, bookings.dateFromToday(7));
    assert.equal(optRes.json.maxScheduleDate, bookings.dateFromToday(28));
    assert.ok(optRes.json.hotlinePhone);

    const day6 = optRes.json.singleNearMaxDate;
    const day7 = optRes.json.multiPlannedMinDate;
    const day10 = bookings.dateFromToday(10);

    const findFree = (date, prefix, count = 4) => {
        const list = [];
        const seenRooms = new Set();
        for (const f of optRes.json.frames) {
            if (f.date === date && f.roomCode.startsWith(prefix) && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.reserved && !f.expired && !seenRooms.has(f.roomCode)) {
                seenRooms.add(f.roomCode);
                list.push(f);
                if (list.length >= count) break;
            }
        }
        return list;
    };

    const [d6r1, d6r2, d6r3, d6r4] = findFree(day6, 'D6-', 4);
    const [d7r1, d7r2, d7r3, d7r4] = findFree(day7, 'D6-', 4);
    const [d10r1, d10r2] = findFree(day10, 'D6-', 2);
    assert.ok(d6r1 && d6r2 && d6r3 && d6r4 && d7r1 && d7r2 && d7r3 && d7r4 && d10r1 && d10r2);

    const submitBooking = async (user, bodyExtra) => {
        const cap = await getSolvedCaptcha(ip);
        return inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: user.cookie,
            ip,
            body: {
                fullName: 'Người kiểm thử Phase 8',
                phone: '0987654321',
                email: 'testp8@gmail.com',
                unit: 'Khoa CNTT',
                purpose: 'Sinh hoạt câu lạc bộ',
                ...bodyExtra,
                ...cap
            }
        });
    };

    // 10.6 Gửi 1 phòng kèm bookingMode: 'NHIEU_PHONG' -> chặn 400 kèm MSG_MULTI_ROOM_MIN
    const badMulti = await submitBooking(uT4, {
        bookingMode: 'NHIEU_PHONG',
        roomCode: d10r1.roomCode,
        date: day10,
        slotCode: 'CA_SANG',
        periodCodes: ['T01']
    });
    assert.equal(badMulti.status, 400);
    assert.equal(badMulti.json.error, bookings.MSG_MULTI_ROOM_MIN);

    // 10.2 MOT_PHONG ở today + 6: tier 4 (thi cử) & tier 3 (thường), priorityWarning === null
    const resT4 = await submitBooking(uT4, {
        bookingMode: 'MOT_PHONG',
        purpose: 'Thi kết thúc học phần ET3260',
        roomCode: d6r1.roomCode,
        date: day6,
        slotCode: 'CA_SANG',
        periodCodes: ['T01', 'T02']
    });
    assert.equal(resT4.status, 201);
    assert.equal(resT4.json.priorityTier, 4);
    assert.equal(resT4.json.priorityWarning, null);

    const resT3 = await submitBooking(uT3, {
        bookingMode: 'MOT_PHONG',
        purpose: 'Sinh hoạt câu lạc bộ tin học',
        roomCode: d6r2.roomCode,
        date: day6,
        slotCode: 'CA_SANG',
        periodCodes: ['T01']
    });
    assert.equal(resT3.status, 201);
    assert.equal(resT3.json.priorityTier, 3);
    assert.equal(resT3.json.priorityWarning, null);

    // 10.3 MOT_PHONG ở today + 7 (ngoại lệ đặt xa) -> 201, tier 2, isFarSingleRoom, MSG_SINGLE_FAR_WARNING
    const resT2 = await submitBooking(uT2, {
        bookingMode: 'MOT_PHONG',
        allowOutOfRange: true,
        purpose: 'Học bù đặt xa',
        roomCode: d7r1.roomCode,
        date: day7,
        slotCode: 'CA_SANG',
        periodCodes: ['T03']
    });
    assert.equal(resT2.status, 201);
    assert.equal(resT2.json.priorityTier, 2);
    assert.equal(resT2.json.isFarSingleRoom, true);
    assert.equal(resT2.json.priorityWarning, bookings.MSG_SINGLE_FAR_WARNING);

    // 10.4 NHIEU_PHONG (2 phòng) ở today + 6 (ngoại lệ đặt gấp) -> 201, tier 1, isRushMultiRoom, warning có hotline
    const resT1 = await submitBooking(uT1, {
        bookingMode: 'NHIEU_PHONG',
        allowOutOfRange: true,
        items: [
            { roomCode: d6r3.roomCode, date: day6, slotCode: 'CA_SANG', periodCode: 'T02' },
            { roomCode: d6r4.roomCode, date: day6, slotCode: 'CA_SANG', periodCode: 'T02' }
        ]
    });
    assert.equal(resT1.status, 201);
    assert.equal(resT1.json.priorityTier, 1);
    assert.equal(resT1.json.isRushMultiRoom, true);
    assert.match(resT1.json.priorityWarning, /02838295299/);

    // 10.5 NHIEU_PHONG trộn ngày (today + 6 và today + 10) -> vẫn bị xếp tier 1
    const resT1Mix = await submitBooking(uT1Mix, {
        bookingMode: 'NHIEU_PHONG',
        allowOutOfRange: true,
        items: [
            { roomCode: d6r3.roomCode, date: day6, slotCode: 'CA_SANG', periodCode: 'T03' },
            { roomCode: d10r2.roomCode, date: day10, slotCode: 'CA_SANG', periodCode: 'T03' }
        ]
    });
    assert.equal(resT1Mix.status, 201);
    assert.equal(resT1Mix.json.priorityTier, 1);

    // 10.7 NHIEU_PHONG (2 phòng) ở today + 7 (gửi SAU CÙNG) -> 201, tier 5, isHighPriority === true, priorityWarning === null
    const resT5a = await submitBooking(uT5a, {
        bookingMode: 'NHIEU_PHONG',
        items: [
            { roomCode: d7r1.roomCode, date: day7, slotCode: 'CA_SANG', periodCode: 'T01' },
            { roomCode: d7r2.roomCode, date: day7, slotCode: 'CA_SANG', periodCode: 'T01' }
        ]
    });
    assert.equal(resT5a.status, 201);
    assert.equal(resT5a.json.priorityTier, 5);
    assert.equal(resT5a.json.isHighPriority, true);
    assert.equal(resT5a.json.priorityWarning, null);

    const resT5b = await submitBooking(uT5b, {
        bookingMode: 'NHIEU_PHONG',
        items: [
            { roomCode: d7r3.roomCode, date: day7, slotCode: 'CA_SANG', periodCode: 'T01' },
            { roomCode: d7r4.roomCode, date: day7, slotCode: 'CA_SANG', periodCode: 'T01' }
        ]
    });
    assert.equal(resT5b.status, 201);
    assert.equal(resT5b.json.priorityTier, 5);

    // 10.8 Kiểm tra thứ tự GET /api/reviews: tier 5 (#1, #2 FIFO) -> tier 4 -> tier 3 -> tier 2 -> tier 1
    const reviewRes = await inject({ method: 'GET', url: '/api/reviews', cookie: staff.cookie, ip });
    assert.equal(reviewRes.status, 200);
    const pending = reviewRes.json.filter(o => o.status === 'CHO_DUYET');
    const pos = code => pending.findIndex(o => o.code === code);
    const i5a = pos(resT5a.json.order.code);
    const i5b = pos(resT5b.json.order.code);
    const i4 = pos(resT4.json.order.code);
    const i3 = pos(resT3.json.order.code);
    const i2 = pos(resT2.json.order.code);
    const i1 = pos(resT1.json.order.code);
    assert.ok(i5a >= 0 && i5a < i5b && i5b < i4 && i4 < i3 && i3 < i2 && i2 < i1,
        `Thứ tự phải là tier 5a < 5b < 4 < 3 < 2 < 1, thực tế: ${[i5a, i5b, i4, i3, i2, i1].join(', ')}`);

    // 10.9 Kiểm tra REVIEW_EMAIL_OUTBOX có dòng Mức ưu tiên: và không chứa "spam"
    const mails = [];
    let job;
    while ((job = bookings.claimReviewEmail())) mails.push(job);
    const mailT5 = mails.find(m => m.orderCode === resT5a.json.order.code && m.result === 'CHO_DUYET');
    assert.ok(mailT5, 'Outbox phải có email CHO_DUYET cho đơn tier 5');
    assert.match(mailT5.body, /Mức ưu tiên: Ưu tiên cao • Kế hoạch lớn/);
    assert.doesNotMatch(mailT5.body, /spam/i);

    // 10.10 Kiểm tra neo leadDays theo submittedAt (không bị tụt bậc khi ngày sử dụng tiến gần)
    const anchored = bookings.computeOrderPriority({
        registrationType: 'NHIEU_PHONG',
        submittedAt: '2026-12-10T02:00:00.000Z',
        purpose: 'Sự kiện',
        items: [
            { roomCode: 'D6-101', date: '2026-12-18' },
            { roomCode: 'D6-102', date: '2026-12-18' }
        ]
    });
    assert.equal(anchored.leadDaysMin, 8);
    assert.equal(anchored.priorityTier, 5);
});

test('11. Phase 10: Schema 9 bảng (EMAIL_VERIFICATION_CODES), UNIQUE email, migration 1 lần & dọn giao diện Cán bộ', async () => {
    const ip = '10.0.11.1';
    const db = bookings._db;

    // 11.1 Xác nhận đủ 9 bảng, 2 cột mới ở NGUOI_DUNG và idx_nguoi_dung_email_unique
    const tableNames = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map(row => row.name);
    assert.deepEqual(tableNames, [
        'CA_SU_DUNG',
        'CHI_TIET_DON_DANG_KY',
        'DON_DANG_KY',
        'EMAIL_VERIFICATION_CODES',
        'LICH_PHONG',
        'NGUOI_DUNG',
        'PHONG',
        'REVIEW_EMAIL_OUTBOX',
        'TIET_HOC'
    ]);

    const userCols = db.prepare('PRAGMA table_info(NGUOI_DUNG)').all().map(c => c.name);
    assert.ok(userCols.includes('email_verified'));
    assert.ok(userCols.includes('email_verified_at'));

    const uniqueIdx = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_nguoi_dung_email_unique'").get();
    assert.ok(uniqueIdx, 'Phải có UNIQUE INDEX idx_nguoi_dung_email_unique');
    assert.match(uniqueIdx.sql, /UNIQUE/i);
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);

    // 11.2 Cả 4 tài khoản demo đều có emailVerified === true và emailVerifiedAt !== null qua GET /api/session
    for (const [username, password] of [
        ['demo01', 'Demo3260!'],
        ['demo02', 'Demo3260!'],
        ['canbo_demo', 'CanBo3260!'],
        ['canbo02', 'CanBo3260!']
    ]) {
        const lg = await login(username, password, ip);
        assert.equal(lg.status, 200);
        assert.equal(lg.json.emailVerified, true);
        assert.ok(lg.json.emailVerifiedAt);

        const sess = await inject({ method: 'GET', url: '/api/session', cookie: lg.cookie, ip });
        assert.equal(sess.status, 200);
        assert.equal(sess.json.emailVerified, true);
        assert.ok(sess.json.emailVerifiedAt);
    }

    // 11.3 Trùng email không phân biệt hoa/thường & khoảng trắng -> 409 Conflict ở /api/register/request-otp
    const capDupEmail = await getSolvedCaptcha(ip);
    const dupEmailRes = await inject({
        method: 'POST',
        url: '/api/register/request-otp',
        ip,
        body: {
            username: 'sv_dup_email_p10',
            password: 'Password123',
            fullName: 'Người trùng email',
            email: '  DEMO01@UEH.EDU.VN  ',
            phone: '0901112223',
            unit: 'Khoa CNTT',
            ...capDupEmail
        }
    });
    assert.equal(dupEmailRes.status, 409);
    assert.equal(dupEmailRes.json.error, bookings.MSG_DUPLICATE_EMAIL);

    // Endpoint POST /api/register cũ bị khóa -> luôn trả 400
    const legacyRegRes = await inject({
        method: 'POST',
        url: '/api/register',
        ip,
        body: { username: 'legacy_u', password: 'Password123', fullName: 'A', email: 'legacy@ueh.edu.vn' }
    });
    assert.equal(legacyRegRes.status, 400);

    // 11.4 Ràng buộc CHECK của EMAIL_VERIFICATION_CODES
    const insertCode = db.prepare(`
        INSERT INTO EMAIL_VERIFICATION_CODES
            (id, email, purpose, code_hash, code_salt, payload_json, attempts, max_attempts, expires_at, resend_available_at, resend_count, created_at, request_ip)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const resendIso = new Date(Date.now() + 60 * 1000).toISOString();

    assert.throws(() => {
        insertCode.run('id-bad-purpose', 'a@ueh.edu.vn', 'INVALID', 'h', 's', null, 0, 5, expIso, resendIso, 0, nowIso, '127.0.0.1');
    }, /CHECK constraint failed/i);

    assert.throws(() => {
        insertCode.run('id-bad-resend', 'a@ueh.edu.vn', 'REGISTER', 'h', 's', null, 0, 5, expIso, resendIso, 4, nowIso, '127.0.0.1');
    }, /CHECK constraint failed/i);

    insertCode.run('id-ok-reg', 'a@ueh.edu.vn', 'REGISTER', 'h1', 's1', '{"username":"u1"}', 0, 5, expIso, resendIso, 0, nowIso, '127.0.0.1');
    insertCode.run('id-ok-rst', 'b@ueh.edu.vn', 'RESET_PASSWORD', 'h2', 's2', null, 0, 5, expIso, resendIso, 3, nowIso, '127.0.0.1');
    const savedCodes = db.prepare("SELECT id, purpose FROM EMAIL_VERIFICATION_CODES WHERE id IN ('id-ok-reg', 'id-ok-rst') ORDER BY id").all();
    assert.equal(savedCodes.length, 2);

    // 11.5 Kiểm tra migration ĐÚNG 1 LẦN từ DB cũ giả lập
    const legacyDb = new DatabaseSync(':memory:');
    try {
        legacyDb.exec(`
            PRAGMA foreign_keys = ON;
            CREATE TABLE NGUOI_DUNG (
                username TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('applicant', 'staff')),
                full_name TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT,
                unit TEXT,
                created_at TEXT NOT NULL
            ) STRICT;
        `);
        legacyDb.prepare(`
            INSERT INTO NGUOI_DUNG (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at)
            VALUES ('old_user', 'h', 's', 'applicant', 'Người dùng cũ', 'old@ueh.edu.vn', NULL, NULL, '2026-01-01T00:00:00.000Z')
        `).run();

        const firstMig = bookings.migrateUserAndVerificationSchema(legacyDb, '2026-12-24T00:00:00.000Z');
        assert.equal(firstMig.addedEmailVerified, true);
        assert.equal(firstMig.backfilledUsers, 1);
        assert.equal(firstMig.emailUniqueIndexCreated, true);

        const oldUserRow = legacyDb.prepare("SELECT email_verified, email_verified_at FROM NGUOI_DUNG WHERE username = 'old_user'").get();
        assert.equal(oldUserRow.email_verified, 1);
        assert.equal(oldUserRow.email_verified_at, '2026-01-01T00:00:00.000Z');

        // Chèn thêm user mới có email_verified = 0, chạy migration lần 2 -> phải giữ nguyên 0
        legacyDb.prepare(`
            INSERT INTO NGUOI_DUNG (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at, email_verified, email_verified_at)
            VALUES ('new_unverified', 'h', 's', 'applicant', 'Người chưa xác thực', 'unverified@ueh.edu.vn', NULL, NULL, '2026-12-24T00:00:00.000Z', 0, NULL)
        `).run();

        const secondMig = bookings.migrateUserAndVerificationSchema(legacyDb, '2026-12-24T01:00:00.000Z');
        assert.equal(secondMig.addedEmailVerified, false);
        assert.equal(secondMig.backfilledUsers, 0);

        const unverifiedRow = legacyDb.prepare("SELECT email_verified, email_verified_at FROM NGUOI_DUNG WHERE username = 'new_unverified'").get();
        assert.equal(unverifiedRow.email_verified, 0);
        assert.equal(unverifiedRow.email_verified_at, null);
    } finally {
        legacyDb.close();
    }

    // 11.6 Không sập khi DB cũ có email trùng -> bỏ qua unique index & trả danh sách trùng
    const dupDb = new DatabaseSync(':memory:');
    try {
        dupDb.exec(`
            CREATE TABLE NGUOI_DUNG (
                username TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('applicant', 'staff')),
                full_name TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT,
                unit TEXT,
                created_at TEXT NOT NULL
            ) STRICT;
            INSERT INTO NGUOI_DUNG VALUES ('u_a', 'h', 's', 'applicant', 'A', 'dup@ueh.edu.vn', NULL, NULL, '2026-01-01T00:00:00.000Z');
            INSERT INTO NGUOI_DUNG VALUES ('u_b', 'h', 's', 'applicant', 'B', '  DUP@UEH.EDU.VN ', NULL, NULL, '2026-01-02T00:00:00.000Z');
        `);
        const warnings = [];
        const origWarn = console.warn;
        console.warn = (...args) => warnings.push(args.join(' '));
        let dupMig;
        try {
            dupMig = bookings.migrateUserAndVerificationSchema(dupDb);
        } finally {
            console.warn = origWarn;
        }
        assert.equal(dupMig.emailUniqueIndexCreated, false);
        assert.equal(dupMig.duplicateEmails.length, 1);
        assert.equal(dupMig.duplicateEmails[0].normalized_email, 'dup@ueh.edu.vn');
        assert.ok(warnings.some(w => w.includes('dup@ueh.edu.vn')));
    } finally {
        dupDb.close();
    }

    // 11.7 Kiểm tra tĩnh giao diện Cán bộ trong public/search-room.js và public/navbar.js
    const searchRoomSrc = readFileSync(path.join(__dirname, '..', 'public', 'search-room.js'), 'utf8');
    const navbarSrc = readFileSync(path.join(__dirname, '..', 'public', 'navbar.js'), 'utf8');
    assert.match(searchRoomSrc, /TITLE_STAFF\s*=\s*'Tra cứu phòng - Hệ thống mượn phòng học'/);
    assert.match(searchRoomSrc, /H1_STAFF\s*=\s*'Tra cứu phòng'/);
    assert.match(searchRoomSrc, /SUBTITLE_STAFF\s*=\s*'Chọn ngày và lọc theo Tòa, Tầng, Phòng, Sức chứa hoặc Ca sử dụng để tra cứu từng tiết\.'/);
    assert.match(searchRoomSrc, /applyRolePageHeader/);
    assert.match(navbarSrc, /P\. KHĐT-KT \(\$\{user\.username\}\)/);
});

test('12. Phase 11: Lọc email 3 lớp, đăng ký OTP 6 số, khóa sai 5 lần, resend cooldown/giới hạn & chặn POST /api/register cũ', async () => {
    const db = bookings._db;
    const prevWebhook = process.env.EMAIL_WEBHOOK_URL;
    const prevSmtp = process.env.SMTP_HOST;

    try {
        // 12.1 Chặn email domain rác (yopmail.com, a.mailinator.com, example.com) với 400, không gọi otpMailer
        for (const [idx, badEmail] of ['abc@yopmail.com', 'xyz@a.mailinator.com', 'demo@example.com'].entries()) {
            const ip = `10.0.12.${idx + 1}`;
            const cap = await getSolvedCaptcha(ip);
            const beforeMailCount = sentOtpEmails.length;
            const res = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: `p11_bad_${idx}`,
                    password: 'Password123',
                    fullName: 'Test Disposable',
                    email: badEmail,
                    ...cap
                }
            });
            assert.equal(res.status, 400);
            assert.equal(res.json.errorCode, 'DISPOSABLE_EMAIL');
            assert.equal(sentOtpEmails.length, beforeMailCount, 'Không được gọi mailer khi domain rác');
        }

        // 12.2 Chặn domain không có MX (ENOTFOUND & ENODATA) với 400; lỗi ETIMEOUT thì fail-open vẫn gửi OTP
        for (const [idx, errCode] of ['ENOTFOUND', 'ENODATA'].entries()) {
            setTestDeps({
                otpMailer: defaultMockMailer,
                mxResolver: async () => { throw Object.assign(new Error(errCode), { code: errCode }); }
            });
            const ip = `10.0.12.${10 + idx}`;
            const cap = await getSolvedCaptcha(ip);
            const beforeMailCount = sentOtpEmails.length;
            const res = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: `p11_nomx_${idx}`,
                    password: 'Password123',
                    fullName: 'Test No MX',
                    email: `nomx${idx}@nonexistent-domain-et3260.vn`,
                    ...cap
                }
            });
            assert.equal(res.status, 400);
            assert.equal(res.json.errorCode, 'MX_NOT_FOUND');
            assert.equal(sentOtpEmails.length, beforeMailCount);
        }

        // ETIMEOUT -> fail-open và gửi OTP bình thường
        setTestDeps({
            otpMailer: defaultMockMailer,
            mxResolver: async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); }
        });
        {
            const ip = '10.0.12.20';
            const cap = await getSolvedCaptcha(ip);
            const beforeCount = sentOtpEmails.length;
            const origWarn = console.warn;
            console.warn = () => {};
            let res;
            try {
                res = await inject({
                    method: 'POST',
                    url: '/api/register/request-otp',
                    ip,
                    body: {
                        username: 'p11_failopen',
                        password: 'Password123',
                        fullName: 'Test FailOpen',
                        email: 'failopen@ueh.edu.vn',
                        ...cap
                    }
                });
            } finally {
                console.warn = origWarn;
            }
            assert.equal(res.status, 200);
            assert.equal(sentOtpEmails.length, beforeCount + 1);
            bookings.deleteVerificationById(res.json.verificationId);
        }

        // 12.3 Chưa cấu hình mail (không webhook, không SMTP, không mailerOverride) -> 503 và không để sót dòng rác
        delete process.env.EMAIL_WEBHOOK_URL;
        delete process.env.SMTP_HOST;
        setTestDeps({ otpMailer: null, mxResolver: defaultMockMxResolver });
        {
            const ip = '10.0.12.21';
            const cap = await getSolvedCaptcha(ip);
            const res = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: 'p11_nomailcfg',
                    password: 'Password123',
                    fullName: 'Test No Mail Config',
                    email: 'nomailcfg@ueh.edu.vn',
                    ...cap
                }
            });
            assert.equal(res.status, 503);
            assert.equal(res.json.errorCode, 'MAIL_NOT_CONFIGURED');
            const leftover = db.prepare("SELECT COUNT(*) AS c FROM EMAIL_VERIFICATION_CODES WHERE email = 'nomailcfg@ueh.edu.vn'").get().c;
            assert.equal(leftover, 0, 'Không được để sót bản ghi chờ khi gửi mail thất bại');
        }

        // 12.4 Lỗi gửi mail ở request-otp -> 502, dọn sạch bản ghi chờ và cho phép thử lại ngay
        let failOnce = true;
        setTestDeps({
            otpMailer: async mail => {
                if (failOnce) {
                    failOnce = false;
                    return { ok: false, errorCode: 'SMTP_ERROR', error: 'Lỗi SMTP tạm thời' };
                }
                sentOtpEmails.push(mail);
                return { ok: true };
            },
            mxResolver: defaultMockMxResolver
        });
        {
            const ip = '10.0.12.22';
            const cap1 = await getSolvedCaptcha(ip);
            const resFail = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: 'p11_retry_ok',
                    password: 'Password123',
                    fullName: 'Nguyễn Văn Thử',
                    email: 'retryok@ueh.edu.vn',
                    ...cap1
                }
            });
            assert.equal(resFail.status, 502);
            const leftover = db.prepare("SELECT COUNT(*) AS c FROM EMAIL_VERIFICATION_CODES WHERE email = 'retryok@ueh.edu.vn'").get().c;
            assert.equal(leftover, 0);

            // Thử lại ngay -> thành công 200, KHÔNG trả otpCode, CHƯA có trong NGUOI_DUNG, payload_json KHÔNG chứa mật khẩu thô
            const cap2 = await getSolvedCaptcha(ip);
            const resOk = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: 'p11_retry_ok',
                    password: 'SecretPassword999',
                    fullName: 'Nguyễn Văn Thử',
                    email: 'retryok@ueh.edu.vn',
                    ...cap2
                }
            });
            assert.equal(resOk.status, 200);
            assert.equal(resOk.json.otpCode, undefined);
            assert.ok(resOk.json.verificationId);
            assert.equal(bookings.getUserByUsername('p11_retry_ok'), null, 'Chưa được tạo tài khoản trước khi verify OTP');

            const verifRow = bookings.getVerificationById(resOk.json.verificationId, 'REGISTER');
            assert.ok(verifRow);
            assert.doesNotMatch(verifRow.payloadJson, /SecretPassword999/, 'payload_json tuyệt đối không chứa mật khẩu thô');

            // 12.5 Nhập sai OTP 5 lần -> attempts tăng bền trong DB và lần 5 khóa phiên
            const firstOtp = sentOtpEmails[sentOtpEmails.length - 1].otpCode;
            const wrongOtp = firstOtp === '000000' ? '111111' : '000000';
            for (let attempt = 1; attempt <= 5; attempt++) {
                const wrongRes = await inject({
                    method: 'POST',
                    url: '/api/register/verify-otp',
                    ip: '10.0.12.30',
                    body: { verificationId: resOk.json.verificationId, otpCode: wrongOtp }
                });
                assert.equal(wrongRes.status, 400);
                assert.equal(wrongRes.json.remainingAttempts, 5 - attempt);
                assert.equal(wrongRes.json.locked, attempt === 5);
                const afterRow = bookings.getVerificationById(resOk.json.verificationId, 'REGISTER');
                assert.equal(afterRow.attempts, attempt, 'attempts phải được COMMIT bền vào DB');
            }
            // Lần 6 (dù gửi mã đúng) vẫn bị chặn 429 vì đã khóa
            const lockedRes = await inject({
                method: 'POST',
                url: '/api/register/verify-otp',
                ip: '10.0.12.30',
                body: { verificationId: resOk.json.verificationId, otpCode: firstOtp }
            });
            assert.equal(lockedRes.status, 429);
            assert.equal(lockedRes.json.locked, true);

            // 12.6 resend-otp trong lúc cooldown 60s -> 429
            const resendTooSoon = await inject({
                method: 'POST',
                url: '/api/register/resend-otp',
                ip: '10.0.12.31',
                body: { verificationId: resOk.json.verificationId }
            });
            assert.equal(resendTooSoon.status, 429);
            assert.equal(resendTooSoon.json.errorCode, 'COOLDOWN');

            // Qua cooldown nhưng mail resend lỗi -> 502, KHÔNG mất mã cũ và KHÔNG trừ lượt resend_count
            db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
                .run(new Date(Date.now() - 5000).toISOString(), resOk.json.verificationId);
            setTestDeps({
                otpMailer: async () => ({ ok: false, errorCode: 'SMTP_DOWN', error: 'Lỗi gửi lại' }),
                mxResolver: defaultMockMxResolver
            });
            const resendMailErr = await inject({
                method: 'POST',
                url: '/api/register/resend-otp',
                ip: '10.0.12.31',
                body: { verificationId: resOk.json.verificationId }
            });
            assert.equal(resendMailErr.status, 502);
            assert.equal(bookings.getVerificationById(resOk.json.verificationId, 'REGISTER').resendCount, 0);

            // Bật lại mailer OK -> resend lần 1, 2, 3 thành công; attempts reset 0; mã cũ bị vô hiệu; lần 4 -> 429
            setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
            let latestOtp = firstOtp;
            for (let r = 1; r <= 3; r++) {
                db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
                    .run(new Date(Date.now() - 5000).toISOString(), resOk.json.verificationId);
                const rRes = await inject({
                    method: 'POST',
                    url: '/api/register/resend-otp',
                    ip: '10.0.12.31',
                    body: { verificationId: resOk.json.verificationId }
                });
                assert.equal(rRes.status, 200);
                assert.equal(rRes.json.otpCode, undefined);
                assert.equal(rRes.json.resendRemaining, 3 - r);
                latestOtp = sentOtpEmails[sentOtpEmails.length - 1].otpCode;
                const rowAfterResend = bookings.getVerificationById(resOk.json.verificationId, 'REGISTER');
                assert.equal(rowAfterResend.attempts, 0, 'Resend phải reset attempts về 0');
                assert.equal(rowAfterResend.resendCount, r);
            }
            // Lần resend thứ 4 -> 429 MAX_RESENDS
            db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
                .run(new Date(Date.now() - 5000).toISOString(), resOk.json.verificationId);
            const resend4 = await inject({
                method: 'POST',
                url: '/api/register/resend-otp',
                ip: '10.0.12.31',
                body: { verificationId: resOk.json.verificationId }
            });
            assert.equal(resend4.status, 429);
            assert.equal(resend4.json.errorCode, 'MAX_RESENDS');

            // Mã cũ firstOtp (nếu khác latestOtp) không còn hợp lệ
            if (firstOtp !== latestOtp) {
                const oldOtpRes = await inject({
                    method: 'POST',
                    url: '/api/register/verify-otp',
                    ip: '10.0.12.32',
                    body: { verificationId: resOk.json.verificationId, otpCode: firstOtp }
                });
                assert.equal(oldOtpRes.status, 400);
            }

            // 12.7 OTP hết hạn -> 400 EXPIRED
            db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET expires_at = ? WHERE id = ?')
                .run(new Date(Date.now() - 1000).toISOString(), resOk.json.verificationId);
            const expiredRes = await inject({
                method: 'POST',
                url: '/api/register/verify-otp',
                ip: '10.0.12.32',
                body: { verificationId: resOk.json.verificationId, otpCode: latestOtp }
            });
            assert.equal(expiredRes.status, 400);
            assert.equal(expiredRes.json.errorCode, 'EXPIRED');

            // Khôi phục expires_at còn hạn -> verify OTP đúng -> 201, tạo user email_verified=1, replay bị 400, login thành công
            db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET expires_at = ? WHERE id = ?')
                .run(new Date(Date.now() + 600000).toISOString(), resOk.json.verificationId);
            const verifyOk = await inject({
                method: 'POST',
                url: '/api/register/verify-otp',
                ip: '10.0.12.32',
                body: { verificationId: resOk.json.verificationId, otpCode: latestOtp }
            });
            assert.equal(verifyOk.status, 201);
            assert.equal(verifyOk.json.user.username, 'p11_retry_ok');
            assert.equal(verifyOk.json.user.emailVerified, true);
            assert.ok(verifyOk.json.user.emailVerifiedAt);

            const consumedRow = bookings.getVerificationById(resOk.json.verificationId, 'REGISTER');
            assert.ok(consumedRow.consumedAt, 'Phải đánh dấu consumed_at sau khi xác thực thành công');

            const replayRes = await inject({
                method: 'POST',
                url: '/api/register/verify-otp',
                ip: '10.0.12.32',
                body: { verificationId: resOk.json.verificationId, otpCode: latestOtp }
            });
            assert.equal(replayRes.status, 400);
            assert.equal(replayRes.json.errorCode, 'ALREADY_USED');

            const loginOk = await login('p11_retry_ok', 'SecretPassword999', '10.0.12.32');
            assert.equal(loginOk.status, 200);
            assert.equal(loginOk.json.emailVerified, true);
        }

        // 12.8 Xung đột phát sinh muộn trước khi verify -> trả 409 và đánh dấu consumed_at
        {
            const ip = '10.0.12.40';
            const cap = await getSolvedCaptcha(ip);
            const reqRes = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip,
                body: {
                    username: 'p11_race_a',
                    password: 'Password123',
                    fullName: 'Race A',
                    email: 'race_conflict@ueh.edu.vn',
                    ...cap
                }
            });
            assert.equal(reqRes.status, 200);
            const otpRace = sentOtpEmails[sentOtpEmails.length - 1].otpCode;

            // Giả lập một tài khoản khác kịp chèn cùng email trước khi người này bấm xác nhận OTP
            const directInsert = bookings.registerUser({
                username: 'p11_race_b',
                password: 'Password123',
                fullName: 'Race B',
                email: 'race_conflict@ueh.edu.vn',
                emailVerified: 1
            });
            assert.ok(directInsert.user);

            const verifyRace = await inject({
                method: 'POST',
                url: '/api/register/verify-otp',
                ip,
                body: { verificationId: reqRes.json.verificationId, otpCode: otpRace }
            });
            assert.equal(verifyRace.status, 409);
            assert.ok(bookings.getVerificationById(reqRes.json.verificationId, 'REGISTER').consumedAt);
        }

        // 12.9 Kiểm tra tĩnh public/register.html và public/register.js
        const regHtml = readFileSync(path.join(__dirname, '..', 'public', 'register.html'), 'utf8');
        const regJs = readFileSync(path.join(__dirname, '..', 'public', 'register.js'), 'utf8');
        assert.match(regHtml, /<form id="registerForm"[^>]*novalidate/);
        assert.match(regHtml, /<form id="otpVerifyForm"[^>]*novalidate/);
        assert.match(regHtml, /id="register-step-1"/);
        assert.match(regHtml, /id="register-step-2"/);
        assert.doesNotMatch(regJs, /\balert\s*\(/);
    } finally {
        if (prevWebhook === undefined) delete process.env.EMAIL_WEBHOOK_URL;
        else process.env.EMAIL_WEBHOOK_URL = prevWebhook;
        if (prevSmtp === undefined) delete process.env.SMTP_HOST;
        else process.env.SMTP_HOST = prevSmtp;
        resetTestDeps();
        setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
    }
});

test('13. Phase 12: Khóa email đã xác thực khi đặt phòng & Quên mật khẩu 2 bước OTP 6 số', async () => {
    const db = bookings._db;
    const prevWebhook = process.env.EMAIL_WEBHOOK_URL;
    const prevSmtp = process.env.SMTP_HOST;

    try {
        // 13.1 Chặn tài khoản email_verified = 0 đặt phòng -> 403 EMAIL_NOT_VERIFIED, không tạo đơn & không đẩy outbox
        const unverifiedInsert = bookings.registerUser({
            username: 'p12_unverified',
            password: 'Password123',
            fullName: 'Người chưa xác thực',
            email: 'p12_unverified@ueh.edu.vn',
            phone: '0901112233',
            unit: 'Khoa CNTT',
            emailVerified: 0
        });
        assert.ok(unverifiedInsert.user);
        assert.equal(unverifiedInsert.user.emailVerified, false);

        const unvLogin = await login('p12_unverified', 'Password123', '10.0.13.1');
        assert.equal(unvLogin.status, 200);
        assert.equal(unvLogin.json.emailVerified, false);

        const optRes = await inject({ method: 'GET', url: '/api/booking-options', cookie: unvLogin.cookie, ip: '10.0.13.1' });
        const freeFrames = optRes.json.frames.filter(
            f => f.roomCode.startsWith('B1-') && f.slotCode === 'CA_SANG' && f.status === 'TRONG' && !f.reserved && !f.expired && f.date <= optRes.json.singleNearMaxDate
        );
        assert.ok(freeFrames.length >= 2, 'Phải có ít nhất 2 khung trống ở B1');

        // Dọn outbox cũ
        while (bookings.claimReviewEmail()) { /* drain */ }

        const capUnv = await getSolvedCaptcha('10.0.13.1');
        const unvBookRes = await inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: unvLogin.cookie,
            ip: '10.0.13.1',
            body: {
                fullName: 'Người chưa xác thực',
                phone: '0901112233',
                email: 'p12_unverified@ueh.edu.vn',
                unit: 'Khoa CNTT',
                purpose: 'Thử đặt phòng khi chưa xác thực email',
                roomCode: freeFrames[0].roomCode,
                date: freeFrames[0].date,
                slotCode: freeFrames[0].slotCode,
                periodCodes: ['T01'],
                ...capUnv
            }
        });
        assert.equal(unvBookRes.status, 403);
        assert.equal(unvBookRes.json.errorCode, 'EMAIL_NOT_VERIFIED');
        assert.equal(unvBookRes.json.error, bookings.MSG_EMAIL_NOT_VERIFIED);
        assert.equal(bookings.ordersForUser.all('p12_unverified').length, 0);
        assert.equal(bookings.claimReviewEmail(), undefined);

        // 13.2 Chống giả mạo contact_email khi đặt phòng: gửi 'gia_mao@example.com' -> vẫn lưu đúng email trong NGUOI_DUNG
        const { verifyRes: regVerified } = await registerUserViaOtp({
            username: 'p12_verified_a',
            password: 'Password123',
            fullName: 'Nguyễn Xác Thực A',
            email: 'p12_verified_a@ueh.edu.vn',
            phone: '0902223344',
            unit: 'Khoa CNTT'
        }, '10.0.13.2');
        assert.equal(regVerified.status, 201);
        const verLoginA = await login('p12_verified_a', 'Password123', '10.0.13.2');
        assert.equal(verLoginA.status, 200);

        const capSpoof = await getSolvedCaptcha('10.0.13.2');
        const spoofBookRes = await inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: verLoginA.cookie,
            ip: '10.0.13.2',
            body: {
                fullName: 'Nguyễn Xác Thực A',
                phone: '0902223344',
                email: 'gia_mao@example.com',
                unit: 'Khoa CNTT',
                purpose: 'Kiểm thử chống giả mạo email',
                roomCode: freeFrames[0].roomCode,
                date: freeFrames[0].date,
                slotCode: freeFrames[0].slotCode,
                periodCodes: ['T01'],
                ...capSpoof
            }
        });
        assert.equal(spoofBookRes.status, 201);
        assert.equal(spoofBookRes.json.order.email, 'p12_verified_a@ueh.edu.vn');
        const spoofMail = bookings.claimReviewEmail();
        assert.ok(spoofMail);
        assert.equal(spoofMail.recipient, 'p12_verified_a@ueh.edu.vn');

        // 13.3 Gọi đặt phòng KHÔNG truyền trường email trong body -> vẫn tạo đơn 201 dùng email từ DB
        const { verifyRes: regVerifiedB } = await registerUserViaOtp({
            username: 'p12_verified_b',
            password: 'Password123',
            fullName: 'Trần Xác Thực B',
            email: 'p12_verified_b@ueh.edu.vn',
            phone: '0903334455',
            unit: 'Khoa CNTT'
        }, '10.0.13.3');
        assert.equal(regVerifiedB.status, 201);
        const verLoginB = await login('p12_verified_b', 'Password123', '10.0.13.3');

        const capNoEmail = await getSolvedCaptcha('10.0.13.3');
        const noEmailBookRes = await inject({
            method: 'POST',
            url: '/api/bookings',
            cookie: verLoginB.cookie,
            ip: '10.0.13.3',
            body: {
                fullName: 'Trần Xác Thực B',
                phone: '0903334455',
                unit: 'Khoa CNTT',
                purpose: 'Đặt phòng không gửi email trong body',
                roomCode: freeFrames[1].roomCode,
                date: freeFrames[1].date,
                slotCode: freeFrames[1].slotCode,
                periodCodes: ['T02'],
                ...capNoEmail
            }
        });
        assert.equal(noEmailBookRes.status, 201);
        assert.equal(noEmailBookRes.json.order.email, 'p12_verified_b@ueh.edu.vn');

        // 13.4 Khóa đường tắt POST /api/forgot-password cũ -> luôn trả 400
        const legacyForgot = await inject({
            method: 'POST',
            url: '/api/forgot-password',
            ip: '10.0.13.4',
            body: { username: 'p12_unverified', email: 'p12_unverified@ueh.edu.vn', newPassword: 'NewPassword123' }
        });
        assert.equal(legacyForgot.status, 400);

        // 13.5 POST /api/forgot-password/request-otp: sai username hoặc sai email -> cùng 400 thông báo gộp, không gọi mailer
        const beforeWrongMail = sentOtpEmails.length;
        for (const [idx, pair] of [
            { username: 'khong_ton_tai', email: 'p12_unverified@ueh.edu.vn' },
            { username: 'p12_unverified', email: 'sai_email@ueh.edu.vn' }
        ].entries()) {
            const cap = await getSolvedCaptcha(`10.0.13.${10 + idx}`);
            const r = await inject({
                method: 'POST',
                url: '/api/forgot-password/request-otp',
                ip: `10.0.13.${10 + idx}`,
                body: { ...pair, ...cap }
            });
            assert.equal(r.status, 400);
            assert.equal(r.json.error, 'Tên đăng nhập hoặc email không khớp với tài khoản đã đăng ký.');
        }
        assert.equal(sentOtpEmails.length, beforeWrongMail);

        // Thiếu cấu hình mail -> 503 và không để sót dòng rác
        delete process.env.EMAIL_WEBHOOK_URL;
        delete process.env.SMTP_HOST;
        setTestDeps({ otpMailer: null, mxResolver: defaultMockMxResolver });
        {
            const cap = await getSolvedCaptcha('10.0.13.15');
            const r503 = await inject({
                method: 'POST',
                url: '/api/forgot-password/request-otp',
                ip: '10.0.13.15',
                body: { username: 'p12_unverified', email: 'p12_unverified@ueh.edu.vn', ...cap }
            });
            assert.equal(r503.status, 503);
            assert.equal(r503.json.errorCode, 'MAIL_NOT_CONFIGURED');
            const leftover = db.prepare("SELECT COUNT(*) AS c FROM EMAIL_VERIFICATION_CODES WHERE email = 'p12_unverified@ueh.edu.vn' AND purpose = 'RESET_PASSWORD'").get().c;
            assert.equal(leftover, 0);
        }

        // Gửi mail lỗi -> 502 và xóa bản ghi chờ
        setTestDeps({
            otpMailer: async () => ({ ok: false, errorCode: 'SMTP_ERR', error: 'Lỗi SMTP' }),
            mxResolver: defaultMockMxResolver
        });
        {
            const cap = await getSolvedCaptcha('10.0.13.16');
            const r502 = await inject({
                method: 'POST',
                url: '/api/forgot-password/request-otp',
                ip: '10.0.13.16',
                body: { username: 'p12_unverified', email: 'p12_unverified@ueh.edu.vn', ...cap }
            });
            assert.equal(r502.status, 502);
            const leftover = db.prepare("SELECT COUNT(*) AS c FROM EMAIL_VERIFICATION_CODES WHERE email = 'p12_unverified@ueh.edu.vn' AND purpose = 'RESET_PASSWORD'").get().c;
            assert.equal(leftover, 0);
        }

        // Bật lại mailer OK -> mở 2 phiên đăng nhập đồng thời cho p12_unverified rồi chạy luồng reset OTP
        setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
        const sessA = await login('p12_unverified', 'Password123', '10.0.13.17');
        const sessB = await login('p12_unverified', 'Password123', '10.0.13.18');
        assert.equal(sessA.status, 200);
        assert.equal(sessB.status, 200);

        const capResetReq = await getSolvedCaptcha('10.0.13.20');
        const resetReqRes = await inject({
            method: 'POST',
            url: '/api/forgot-password/request-otp',
            ip: '10.0.13.20',
            body: { username: 'p12_unverified', email: 'p12_unverified@ueh.edu.vn', ...capResetReq }
        });
        assert.equal(resetReqRes.status, 200);
        assert.equal(resetReqRes.json.otpCode, undefined);
        const resetVerifId = resetReqRes.json.verificationId;
        const resetRow = bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD');
        assert.ok(resetRow);
        assert.equal(resetRow.payloadJson, JSON.stringify({ username: 'p12_unverified' }));
        const firstResetOtp = sentOtpEmails[sentOtpEmails.length - 1].otpCode;

        // 13.6 Cách ly purpose: dùng verificationId RESET_PASSWORD gọi vào /api/register/* -> 404 (và ngược lại)
        const crossRegVerify = await inject({
            method: 'POST',
            url: '/api/register/verify-otp',
            ip: '10.0.13.21',
            body: { verificationId: resetVerifId, otpCode: firstResetOtp }
        });
        assert.equal(crossRegVerify.status, 404);
        const crossRegResend = await inject({
            method: 'POST',
            url: '/api/register/resend-otp',
            ip: '10.0.13.21',
            body: { verificationId: resetVerifId }
        });
        assert.equal(crossRegResend.status, 404);

        const capTmpReg = await getSolvedCaptcha('10.0.13.22');
        const tmpRegReq = await inject({
            method: 'POST',
            url: '/api/register/request-otp',
            ip: '10.0.13.22',
            body: { username: 'p12_cross_tmp', password: 'Password123', fullName: 'Cross', email: 'p12_cross@ueh.edu.vn', ...capTmpReg }
        });
        assert.equal(tmpRegReq.status, 200);
        const crossResetVerify = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            ip: '10.0.13.22',
            body: { verificationId: tmpRegReq.json.verificationId, otpCode: '123456', newPassword: 'NewPassword123' }
        });
        assert.equal(crossResetVerify.status, 404);
        const crossResetResend = await inject({
            method: 'POST',
            url: '/api/forgot-password/resend-otp',
            ip: '10.0.13.22',
            body: { verificationId: tmpRegReq.json.verificationId }
        });
        assert.equal(crossResetResend.status, 404);
        bookings.deleteVerificationById(tmpRegReq.json.verificationId);

        // 13.7 Validate mật khẩu mới yếu trước khi kiểm OTP -> 400 và attempts vẫn = 0
        const weakPassRes = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            ip: '10.0.13.23',
            body: { verificationId: resetVerifId, otpCode: '000000', newPassword: 'abc' }
        });
        assert.equal(weakPassRes.status, 400);
        assert.equal(bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD').attempts, 0);

        // 13.8 Nhập sai OTP 5 lần -> lưu bền attempts và lần 5 khóa phiên
        const wrongResetOtp = firstResetOtp === '000000' ? '111111' : '000000';
        for (let attempt = 1; attempt <= 5; attempt++) {
            const wRes = await inject({
                method: 'POST',
                url: '/api/forgot-password/verify-otp',
                ip: '10.0.13.24',
                body: { verificationId: resetVerifId, otpCode: wrongResetOtp, newPassword: 'NewPassword789' }
            });
            assert.equal(wRes.status, 400);
            assert.equal(wRes.json.remainingAttempts, 5 - attempt);
            assert.equal(wRes.json.locked, attempt === 5);
            assert.equal(bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD').attempts, attempt);
        }
        const lockedResetRes = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            ip: '10.0.13.24',
            body: { verificationId: resetVerifId, otpCode: firstResetOtp, newPassword: 'NewPassword789' }
        });
        assert.equal(lockedResetRes.status, 429);
        assert.equal(lockedResetRes.json.locked, true);

        // 13.9 resend-otp: cooldown 60s -> 429; gửi lỗi không mất mã/không trừ lượt; qua cooldown gửi 3 lần OK, lần 4 -> 429
        const resetResendSoon = await inject({
            method: 'POST',
            url: '/api/forgot-password/resend-otp',
            ip: '10.0.13.25',
            body: { verificationId: resetVerifId }
        });
        assert.equal(resetResendSoon.status, 429);
        assert.equal(resetResendSoon.json.errorCode, 'COOLDOWN');

        db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
            .run(new Date(Date.now() - 5000).toISOString(), resetVerifId);
        setTestDeps({
            otpMailer: async () => ({ ok: false, errorCode: 'SMTP_DOWN', error: 'Lỗi tạm thời' }),
            mxResolver: defaultMockMxResolver
        });
        const resetResendFail = await inject({
            method: 'POST',
            url: '/api/forgot-password/resend-otp',
            ip: '10.0.13.25',
            body: { verificationId: resetVerifId }
        });
        assert.equal(resetResendFail.status, 502);
        assert.equal(bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD').resendCount, 0);

        setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
        let latestResetOtp = firstResetOtp;
        for (let r = 1; r <= 3; r++) {
            db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
                .run(new Date(Date.now() - 5000).toISOString(), resetVerifId);
            const rRes = await inject({
                method: 'POST',
                url: '/api/forgot-password/resend-otp',
                ip: '10.0.13.25',
                body: { verificationId: resetVerifId }
            });
            assert.equal(rRes.status, 200);
            assert.equal(rRes.json.otpCode, undefined);
            assert.equal(rRes.json.resendRemaining, 3 - r);
            latestResetOtp = sentOtpEmails[sentOtpEmails.length - 1].otpCode;
            assert.equal(bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD').attempts, 0);
        }
        db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET resend_available_at = ? WHERE id = ?')
            .run(new Date(Date.now() - 5000).toISOString(), resetVerifId);
        const resetResend4 = await inject({
            method: 'POST',
            url: '/api/forgot-password/resend-otp',
            ip: '10.0.13.25',
            body: { verificationId: resetVerifId }
        });
        assert.equal(resetResend4.status, 429);
        assert.equal(resetResend4.json.errorCode, 'MAX_RESENDS');

        // 13.10 OTP hết hạn -> 400 EXPIRED
        db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET expires_at = ? WHERE id = ?')
            .run(new Date(Date.now() - 1000).toISOString(), resetVerifId);
        const expiredReset = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            ip: '10.0.13.26',
            body: { verificationId: resetVerifId, otpCode: latestResetOtp, newPassword: 'NewPassword789' }
        });
        assert.equal(expiredReset.status, 400);
        assert.equal(expiredReset.json.errorCode, 'EXPIRED');

        // 13.11 Đổi mật khẩu thành công -> thu hồi CẢ 2 phiên cũ (cookieA & cookieB), tự kích hoạt email_verified = 1, replay bị 400
        db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET expires_at = ? WHERE id = ?')
            .run(new Date(Date.now() + 600000).toISOString(), resetVerifId);
        const resetOk = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            cookie: sessA.cookie,
            ip: '10.0.13.26',
            body: { verificationId: resetVerifId, otpCode: latestResetOtp, newPassword: 'NewPassword789', confirmPassword: 'NewPassword789' }
        });
        assert.equal(resetOk.status, 200);
        assert.ok(bookings.getVerificationById(resetVerifId, 'RESET_PASSWORD').consumedAt);

        // Replay bị 400
        const resetReplay = await inject({
            method: 'POST',
            url: '/api/forgot-password/verify-otp',
            ip: '10.0.13.26',
            body: { verificationId: resetVerifId, otpCode: latestResetOtp, newPassword: 'AnotherPassword999' }
        });
        assert.equal(resetReplay.status, 400);
        assert.equal(resetReplay.json.errorCode, 'ALREADY_USED');

        // Cả 2 phiên cũ đều bị thu hồi (401)
        const checkA = await inject({ method: 'GET', url: '/api/session', cookie: sessA.cookie, ip: '10.0.13.26' });
        const checkB = await inject({ method: 'GET', url: '/api/session', cookie: sessB.cookie, ip: '10.0.13.26' });
        assert.equal(checkA.status, 401);
        assert.equal(checkB.status, 401);

        // Mật khẩu cũ -> 401; mật khẩu mới -> 200 và emailVerified đã tự kích hoạt thành true!
        const oldLogin = await login('p12_unverified', 'Password123', '10.0.13.27');
        assert.equal(oldLogin.status, 401);
        const newLogin = await login('p12_unverified', 'NewPassword789', '10.0.13.27');
        assert.equal(newLogin.status, 200);
        assert.equal(newLogin.json.emailVerified, true);

        // 13.12 Kiểm tra tĩnh giao diện Phase 12
        const searchHtml = readFileSync(path.join(__dirname, '..', 'public', 'search-room.html'), 'utf8');
        const forgotHtml = readFileSync(path.join(__dirname, '..', 'public', 'forgot-password.html'), 'utf8');
        const forgotJs = readFileSync(path.join(__dirname, '..', 'public', 'forgot-password.js'), 'utf8');
        assert.match(searchHtml, /id="qb-email"[^>]*readonly/);
        assert.match(searchHtml, /Email đã xác thực của tài khoản/);
        assert.match(forgotHtml, /<form id="forgotPasswordForm"[^>]*novalidate/);
        assert.match(forgotHtml, /<form id="forgotVerifyForm"[^>]*novalidate/);
        assert.match(forgotHtml, /id="forgot-step-1"/);
        assert.match(forgotHtml, /id="forgot-step-2"/);
        assert.doesNotMatch(forgotJs, /\balert\s*\(/);
    } finally {
        if (prevWebhook === undefined) delete process.env.EMAIL_WEBHOOK_URL;
        else process.env.EMAIL_WEBHOOK_URL = prevWebhook;
        if (prevSmtp === undefined) delete process.env.SMTP_HOST;
        else process.env.SMTP_HOST = prevSmtp;
        resetTestDeps();
        setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
    }
});

test('14. Phase 12.5: Canonical Gmail, email trường HUST/UEH, allowlist, gợi ý typo, rate limit IP & Google Auth', async () => {
    const prevAllowed = process.env.REGISTER_ALLOWED_DOMAINS;
    const prevGoogleClient = process.env.GOOGLE_CLIENT_ID;

    try {
        // 14.1 canonicalizeEmail: Gmail chuẩn hóa dấu chấm/+tag/googlemail; email trường GIỮ NGUYÊN dấu chấm
        assert.equal(
            emailVerif.canonicalizeEmail('V.I.CuongDe6677+test@googlemail.com'),
            'vicuongde6677@gmail.com'
        );
        assert.notEqual(
            emailVerif.canonicalizeEmail('an.nv233314@sis.hust.edu.vn'),
            emailVerif.canonicalizeEmail('annv233314@sis.hust.edu.vn')
        );
        assert.equal(emailVerif.canonicalizeEmail('  An.NV233314@SIS.HUST.EDU.VN '), 'an.nv233314@sis.hust.edu.vn');

        // 14.2 classifyEmailDomain
        assert.equal(emailVerif.classifyEmailDomain('an.nv233314@sis.hust.edu.vn').code, 'HUST_SIS');
        assert.equal(emailVerif.classifyEmailDomain('sinhvien@ueh.edu.vn').code, 'UEH');
        assert.equal(emailVerif.classifyEmailDomain('abcdef@gmail.com').code, 'GOOGLE_GMAIL');
        assert.equal(emailVerif.classifyEmailDomain('user@outlook.com').code, 'OTHER');

        // 14.3 Đăng ký OTP thành công bằng @sis.hust.edu.vn (có dấu chấm) và @ueh.edu.vn khi mở
        delete process.env.REGISTER_ALLOWED_DOMAINS;
        const { verifyRes: hustReg } = await registerUserViaOtp({
            username: 'sv_hust_01',
            password: 'Password123',
            fullName: 'Nguyễn Văn HUST',
            email: 'an.nv233314@sis.hust.edu.vn'
        }, '10.0.14.1');
        assert.equal(hustReg.status, 201);
        assert.equal(hustReg.json.user.email, 'an.nv233314@sis.hust.edu.vn');

        // Địa chỉ không có dấu chấm trên @sis.hust.edu.vn là hộp thư khác -> vẫn đăng ký được
        const { verifyRes: hustReg2 } = await registerUserViaOtp({
            username: 'sv_hust_02',
            password: 'Password123',
            fullName: 'Nguyễn Văn HUST 2',
            email: 'annv233314@sis.hust.edu.vn'
        }, '10.0.14.2');
        assert.equal(hustReg2.status, 201);

        // 14.4 Khi bật REGISTER_ALLOWED_DOMAINS=sis.hust.edu.vn,ueh.edu.vn
        process.env.REGISTER_ALLOWED_DOMAINS = 'sis.hust.edu.vn, ueh.edu.vn';
        const { verifyRes: uehAllowReg } = await registerUserViaOtp({
            username: 'sv_ueh_allow',
            password: 'Password123',
            fullName: 'Sinh viên UEH',
            email: 'sv.allow@ueh.edu.vn'
        }, '10.0.14.3');
        assert.equal(uehAllowReg.status, 201);

        for (const [idx, blockedMail] of ['user123456@yahoo.com', 'user123456@gmail.com'].entries()) {
            const cap = await getSolvedCaptcha(`10.0.14.${10 + idx}`);
            const r = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: `10.0.14.${10 + idx}`,
                body: { username: `p125_notallow_${idx}`, password: 'Password123', fullName: 'A', email: blockedMail, ...cap }
            });
            assert.equal(r.status, 400);
            assert.equal(r.json.errorCode, 'DOMAIN_NOT_ALLOWED');
        }

        // Google Auth với email mới @gmail.com khi allowlist chỉ cho phép trường -> 400 DOMAIN_NOT_ALLOWED
        setTestDeps({
            otpMailer: defaultMockMailer,
            mxResolver: defaultMockMxResolver,
            googleTokenVerifier: async () => ({
                ok: true,
                profile: {
                    sub: 'google-sub-blocked-domain',
                    email: 'newgoogleuser@gmail.com',
                    canonicalEmail: 'newgoogleuser@gmail.com',
                    fullName: 'New Google User'
                }
            })
        });
        const gBlocked = await inject({
            method: 'POST',
            url: '/api/auth/google',
            ip: '10.0.14.12',
            body: { credential: 'a.b.c' }
        });
        assert.equal(gBlocked.status, 400);
        assert.equal(gBlocked.json.errorCode, 'DOMAIN_NOT_ALLOWED');

        // Nhưng đăng nhập tài khoản cũ đã tồn tại vẫn hoạt động
        const oldLoginStillWorks = await login('demo01', 'Demo3260!', '10.0.14.12');
        assert.equal(oldLoginStillWorks.status, 200);

        // Mở lại REGISTER_ALLOWED_DOMAINS
        delete process.env.REGISTER_ALLOWED_DOMAINS;

        // 14.5 Chặn trùng bí danh Gmail & chặn lách cooldown 60s qua biến thể dấu chấm / +tag
        const { verifyRes: gmailReg } = await registerUserViaOtp({
            username: 'sv_gmail_orig',
            password: 'Password123',
            fullName: 'Gmail Gốc',
            email: 'nguoi.test@gmail.com'
        }, '10.0.14.15');
        assert.equal(gmailReg.status, 201);

        for (const [idx, aliasEmail] of ['nguoitest+2@gmail.com', 'nguoitest@googlemail.com'].entries()) {
            const cap = await getSolvedCaptcha(`10.0.14.${16 + idx}`);
            const dupAlias = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: `10.0.14.${16 + idx}`,
                body: { username: `sv_gmail_alias_${idx}`, password: 'Password123', fullName: 'Alias', email: aliasEmail, ...cap }
            });
            assert.equal(dupAlias.status, 409);
        }

        // Chặn lách cooldown 60s bằng biến thể +tag / dấu chấm
        const capCd1 = await getSolvedCaptcha('10.0.14.20');
        const reqCd1 = await inject({
            method: 'POST',
            url: '/api/register/request-otp',
            ip: '10.0.14.20',
            body: { username: 'sv_cd_canon1', password: 'Password123', fullName: 'CD 1', email: 'cooldown.user@gmail.com', ...capCd1 }
        });
        assert.equal(reqCd1.status, 200);

        const capCd2 = await getSolvedCaptcha('10.0.14.21');
        const reqCd2 = await inject({
            method: 'POST',
            url: '/api/register/request-otp',
            ip: '10.0.14.21',
            body: { username: 'sv_cd_canon2', password: 'Password123', fullName: 'CD 2', email: 'cooldownuser+bypass@gmail.com', ...capCd2 }
        });
        assert.equal(reqCd2.status, 429);
        bookings.deleteVerificationById(reqCd1.json.verificationId);

        // 14.6 Chặn yomail.com, gợi ý typo cho cả 3 loại domain & chặn Gmail sai local-part (không gọi mailer)
        const mailCountBeforeChecks = sentOtpEmails.length;
        {
            const cap = await getSolvedCaptcha('10.0.14.25');
            const yomailRes = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: '10.0.14.25',
                body: { username: 'sv_yomail', password: 'Password123', fullName: 'Yo', email: 'abc12345@yomail.com', ...cap }
            });
            assert.equal(yomailRes.status, 400);
            assert.equal(yomailRes.json.errorCode, 'DISPOSABLE_EMAIL');
        }

        for (const [idx, [bad, expectedSuggested]] of [
            ['abc1234@gmial.com', 'abc1234@gmail.com'],
            ['an.nv@sis.hut.edu.vn', 'an.nv@sis.hust.edu.vn'],
            ['sv@ueh.ed.vn', 'sv@ueh.edu.vn']
        ].entries()) {
            const cap = await getSolvedCaptcha(`10.0.14.${26 + idx}`);
            const typoRes = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: `10.0.14.${26 + idx}`,
                body: { username: `sv_typo_${idx}`, password: 'Password123', fullName: 'Typo', email: bad, ...cap }
            });
            assert.equal(typoRes.status, 400);
            assert.equal(typoRes.json.errorCode, 'EMAIL_TYPO');
            assert.equal(typoRes.json.suggestedEmail, expectedSuggested);
        }

        for (const [idx, badGmail] of ['ab@gmail.com', 'a..bcd@gmail.com'].entries()) {
            const cap = await getSolvedCaptcha(`10.0.14.${30 + idx}`);
            const badGmailRes = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: `10.0.14.${30 + idx}`,
                body: { username: `sv_badgm_${idx}`, password: 'Password123', fullName: 'BadGM', email: badGmail, ...cap }
            });
            assert.equal(badGmailRes.status, 400);
            assert.equal(badGmailRes.json.errorCode, 'INVALID_GMAIL_FORMAT');
        }
        assert.equal(sentOtpEmails.length, mailCountBeforeChecks, 'Không được gọi mailer khi bị chặn ở Lớp 1');

        // 14.7 Rate limit IP cho request-otp: 10 req / 15 phút -> request thứ 11 trả 429
        const rlIp = '10.0.14.99';
        for (let i = 0; i < 10; i++) {
            const r = await inject({
                method: 'POST',
                url: '/api/register/request-otp',
                ip: rlIp,
                body: { captchaId: 'bad', captchaCode: 'bad' }
            });
            assert.equal(r.status, 400);
        }
        const r11 = await inject({
            method: 'POST',
            url: '/api/register/request-otp',
            ip: rlIp,
            body: { captchaId: 'bad', captchaCode: 'bad' }
        });
        assert.equal(r11.status, 429);

        // 14.8 GET /api/auth/config
        delete process.env.GOOGLE_CLIENT_ID;
        let cfgRes = await inject({ method: 'GET', url: '/api/auth/config', ip: '10.0.14.40' });
        assert.equal(cfgRes.status, 200);
        assert.equal(cfgRes.json.googleAuthEnabled, false);
        assert.equal(cfgRes.json.domainRestrictionEnabled, false);

        process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
        process.env.REGISTER_ALLOWED_DOMAINS = 'sis.hust.edu.vn,ueh.edu.vn';
        cfgRes = await inject({ method: 'GET', url: '/api/auth/config', ip: '10.0.14.40' });
        assert.equal(cfgRes.json.googleAuthEnabled, true);
        assert.equal(cfgRes.json.googleClientId, 'test-client-id.apps.googleusercontent.com');
        assert.equal(cfgRes.json.domainRestrictionEnabled, true);
        assert.deepEqual(cfgRes.json.allowedEmailDomains, ['sis.hust.edu.vn', 'ueh.edu.vn']);
        delete process.env.REGISTER_ALLOWED_DOMAINS;

        // 14.9 Luồng Google Auth đầy đủ
        // Token sai / email_verified=false / sai aud qua verifyGoogleIdToken trực tiếp
        const badAud = await emailVerif.verifyGoogleIdToken('a.b.c', {
            expectedClientId: 'expected-client',
            fetchImpl: async () => ({ ok: true, json: async () => ({ aud: 'wrong-client', iss: 'https://accounts.google.com', email_verified: 'true', exp: Math.floor(Date.now() / 1000) + 300, sub: 's1', email: 'gooduser@gmail.com' }) })
        });
        assert.equal(badAud.ok, false);
        assert.equal(badAud.status, 401);

        const unverifiedGoogle = await emailVerif.verifyGoogleIdToken('a.b.c', {
            expectedClientId: 'expected-client',
            fetchImpl: async () => ({ ok: true, json: async () => ({ aud: 'expected-client', iss: 'https://accounts.google.com', email_verified: 'false', exp: Math.floor(Date.now() / 1000) + 300, sub: 's1', email: 'gooduser@gmail.com' }) })
        });
        assert.equal(unverifiedGoogle.ok, false);
        assert.equal(unverifiedGoogle.status, 401);

        // Google account mới -> COMPLETE_SIGNUP + googleSignupToken (chưa ghi NGUOI_DUNG)
        setTestDeps({
            otpMailer: defaultMockMailer,
            mxResolver: defaultMockMxResolver,
            googleTokenVerifier: async () => ({
                ok: true,
                profile: {
                    sub: 'google-sub-1001',
                    email: 'nguyenvan.google@gmail.com',
                    canonicalEmail: 'nguyenvangoogle@gmail.com',
                    fullName: 'Nguyễn Văn Google'
                }
            })
        });
        const gNewRes = await inject({ method: 'POST', url: '/api/auth/google', ip: '10.0.14.50', body: { credential: 'x.y.z' } });
        assert.equal(gNewRes.status, 200);
        assert.equal(gNewRes.json.mode, 'COMPLETE_SIGNUP');
        assert.ok(gNewRes.json.googleSignupToken);
        assert.equal(bookings.findUserByGoogle({ googleSub: 'google-sub-1001' }), null);

        // Token bị sửa chữ ký -> 401
        const tamperedRes = await inject({
            method: 'POST',
            url: '/api/auth/google/complete',
            ip: '10.0.14.50',
            body: {
                googleSignupToken: `${gNewRes.json.googleSignupToken}tamper`,
                username: 'sv_google_new',
                fullName: 'Nguyễn Văn Google',
                password: 'Password123',
                confirmPassword: 'Password123'
            }
        });
        assert.equal(tamperedRes.status, 401);

        // Hoàn tất đăng ký Google (cố tình gửi email giả trong body -> vẫn lấy email thật từ token)
        const gCompleteRes = await inject({
            method: 'POST',
            url: '/api/auth/google/complete',
            ip: '10.0.14.50',
            body: {
                googleSignupToken: gNewRes.json.googleSignupToken,
                username: 'sv_google_new',
                fullName: 'Nguyễn Văn Google',
                email: 'gia_mao@yahoo.com',
                phone: '0905556677',
                unit: 'Lớp K49-KTPM',
                password: 'Password123',
                confirmPassword: 'Password123'
            }
        });
        assert.equal(gCompleteRes.status, 201);
        assert.equal(gCompleteRes.json.user.email, 'nguyenvan.google@gmail.com');
        assert.equal(gCompleteRes.json.user.emailVerified, true);
        assert.ok(gCompleteRes.cookie.startsWith('booking_session='));

        // Replay lại cùng googleSignupToken -> 409 vì user/google_sub đã tồn tại
        const gReplay = await inject({
            method: 'POST',
            url: '/api/auth/google/complete',
            ip: '10.0.14.50',
            body: {
                googleSignupToken: gNewRes.json.googleSignupToken,
                username: 'sv_google_new2',
                fullName: 'Replay',
                password: 'Password123',
                confirmPassword: 'Password123'
            }
        });
        assert.equal(gReplay.status, 409);

        // Lần 2 đăng nhập bằng cùng Google account -> mode LOGIN
        const gLoginAgain = await inject({ method: 'POST', url: '/api/auth/google', ip: '10.0.14.51', body: { credential: 'x.y.z' } });
        assert.equal(gLoginAgain.status, 200);
        assert.equal(gLoginAgain.json.mode, 'LOGIN');
        assert.equal(gLoginAgain.json.user.username, 'sv_google_new');
        assert.ok(gLoginAgain.cookie.startsWith('booking_session='));

        // Tài khoản Google KHÁC (sub khác) nhưng trùng canonical_email -> 409
        setTestDeps({
            otpMailer: defaultMockMailer,
            mxResolver: defaultMockMxResolver,
            googleTokenVerifier: async () => ({
                ok: true,
                profile: {
                    sub: 'google-sub-impostor',
                    email: 'nguyenvangoogle+fake@gmail.com',
                    canonicalEmail: 'nguyenvangoogle@gmail.com',
                    fullName: 'Impostor'
                }
            })
        });
        const gImpostor = await inject({ method: 'POST', url: '/api/auth/google', ip: '10.0.14.52', body: { credential: 'x.y.z' } });
        assert.equal(gImpostor.status, 409);

        // Liên kết tự động an toàn cho tài khoản OTP cũ (sv_gmail_orig) chưa có google_sub
        setTestDeps({
            otpMailer: defaultMockMailer,
            mxResolver: defaultMockMxResolver,
            googleTokenVerifier: async () => ({
                ok: true,
                profile: {
                    sub: 'google-sub-link-existing',
                    email: 'nguoi.test@gmail.com',
                    canonicalEmail: 'nguoitest@gmail.com',
                    fullName: 'Gmail Gốc'
                }
            })
        });
        const gLinkExisting = await inject({ method: 'POST', url: '/api/auth/google', ip: '10.0.14.53', body: { credential: 'x.y.z' } });
        assert.equal(gLinkExisting.status, 200);
        assert.equal(gLinkExisting.json.mode, 'LOGIN');
        assert.equal(gLinkExisting.json.user.username, 'sv_gmail_orig');
    } finally {
        if (prevAllowed === undefined) delete process.env.REGISTER_ALLOWED_DOMAINS;
        else process.env.REGISTER_ALLOWED_DOMAINS = prevAllowed;
        if (prevGoogleClient === undefined) delete process.env.GOOGLE_CLIENT_ID;
        else process.env.GOOGLE_CLIENT_ID = prevGoogleClient;
        resetTestDeps();
        setTestDeps({ otpMailer: defaultMockMailer, mxResolver: defaultMockMxResolver });
    }
});
