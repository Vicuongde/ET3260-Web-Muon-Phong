const { createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } = require('node:crypto');
const dns = require('node:dns');

const singleAddress = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/u;

function normalizeEmail(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(value) {
    return singleAddress.test(normalizeEmail(value));
}

const OTP_TTL_MS = 10 * 60 * 1000; // 10 phút
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 giây
const OTP_MAX_RESENDS = 3;
const OTP_MAX_ATTEMPTS = 5;
const MX_TIMEOUT_MS = 3000; // 3 giây
const GOOGLE_SIGNUP_TTL_MS = 10 * 60 * 1000; // 10 phút
const EPHEMERAL_SIGNUP_SECRET = randomBytes(32).toString('hex');

const BLOCKED_EMAIL_DOMAINS = Object.freeze([
    'example.com',
    'example.org',
    'example.net',
    'test.com',
    'localhost',
    'invalid',
    'mailinator.com',
    'yopmail.com',
    'yopmail.fr',
    'yopmail.net',
    'yomail.com',
    '10minutemail.com',
    '10minutemail.net',
    'guerrillamail.com',
    'guerrillamailblock.com',
    'guerrillamail.org',
    'guerrillamail.net',
    'guerrillamail.de',
    'grr.la',
    'tempmail.com',
    'temp-mail.org',
    'temp-mail.io',
    'tmpmail.org',
    'tmpmail.net',
    'trashmail.com',
    'trashmail.net',
    'trash-mail.com',
    'sharklasers.com',
    'getnada.com',
    'dispostable.com',
    'fakeinbox.com',
    'throwawaymail.com',
    'maildrop.cc',
    'mohmal.com',
    'mintemail.com',
    'emailondeck.com',
    'mailnesia.com',
    'inboxkitten.com',
    'tempail.com',
    'emailfake.com',
    'fakemail.net',
    'generator.email',
    'burnermail.io',
    'mytemp.email',
    'spam4.me'
]);

const TYPO_DOMAIN_SUGGESTIONS = Object.freeze({
    // Gmail
    'gmial.com': 'gmail.com',
    'gmai.com': 'gmail.com',
    'gamil.com': 'gmail.com',
    'gnail.com': 'gmail.com',
    'gmaill.com': 'gmail.com',
    'gmail.con': 'gmail.com',
    'gmail.co': 'gmail.com',
    'gmail.cm': 'gmail.com',
    'gmal.com': 'gmail.com',
    'gmail.om': 'gmail.com',
    // Email sinh viên HUST (@sis.hust.edu.vn)
    'sis.hut.edu.vn': 'sis.hust.edu.vn',
    'sis.hust.ed.vn': 'sis.hust.edu.vn',
    'sis.hust.edu': 'sis.hust.edu.vn',
    'sis.hust.edu.v': 'sis.hust.edu.vn',
    'sis.hust.vn': 'sis.hust.edu.vn',
    'sis.hust.com': 'sis.hust.edu.vn',
    'hust.sis.edu.vn': 'sis.hust.edu.vn',
    'si.hust.edu.vn': 'sis.hust.edu.vn',
    // Email UEH (@ueh.edu.vn)
    'ueh.ed.vn': 'ueh.edu.vn',
    'ueh.edu': 'ueh.edu.vn',
    'ueh.edu.v': 'ueh.edu.vn',
    'ueh.vn': 'ueh.edu.vn',
    'ueh.edu.com': 'ueh.edu.vn',
    'uhe.edu.vn': 'ueh.edu.vn',
    'ueh.eu.vn': 'ueh.edu.vn',
    'ueh.edu.n': 'ueh.edu.vn',
    'euh.edu.vn': 'ueh.edu.vn',
    // Các nhà cung cấp phổ biến khác
    'yaho.com': 'yahoo.com',
    'yahooo.com': 'yahoo.com',
    'yahoo.con': 'yahoo.com',
    'hotmial.com': 'hotmail.com',
    'hotmal.com': 'hotmail.com',
    'outlok.com': 'outlook.com',
    'outllok.com': 'outlook.com'
});

function canonicalizeEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    const atIdx = email.indexOf('@');
    if (atIdx <= 0) return email;
    const local = email.slice(0, atIdx);
    const domain = email.slice(atIdx + 1);
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
        const baseLocal = local.split('+')[0].replace(/\./g, '');
        return `${baseLocal}@gmail.com`;
    }
    return `${local}@${domain}`;
}

function classifyEmailDomain(rawEmail) {
    const email = normalizeEmail(rawEmail);
    const atIdx = email.indexOf('@');
    const domain = atIdx > 0 ? email.slice(atIdx + 1) : '';
    if (domain === 'sis.hust.edu.vn') {
        return { code: 'HUST_SIS', label: 'Email sinh viên HUST (@sis.hust.edu.vn)' };
    }
    if (domain === 'ueh.edu.vn') {
        return { code: 'UEH', label: 'Email UEH (@ueh.edu.vn)' };
    }
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
        return { code: 'GOOGLE_GMAIL', label: 'Email Gmail (@gmail.com)' };
    }
    return { code: 'OTHER', label: 'Email cá nhân / đơn vị khác' };
}

function getAllowedRegisterDomains() {
    const raw = String(process.env.REGISTER_ALLOWED_DOMAINS || '').trim();
    if (!raw) return [];
    const seen = new Set();
    const list = [];
    for (const part of raw.split(',')) {
        const clean = part.trim().toLowerCase().replace(/^@+/, '');
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            list.push(clean);
        }
    }
    return list;
}

function checkAllowedRegisterDomain(rawEmail) {
    const allowed = getAllowedRegisterDomains();
    if (!allowed.length) return { ok: true };
    const email = normalizeEmail(rawEmail);
    const atIdx = email.indexOf('@');
    const domain = atIdx > 0 ? email.slice(atIdx + 1) : '';
    const isMatched = allowed.includes(domain)
        || (domain === 'googlemail.com' && allowed.includes('gmail.com'));
    if (isMatched) return { ok: true };

    const listFormatted = allowed.map(d => `@${d}`).join(', ');
    return {
        ok: false,
        errorCode: 'DOMAIN_NOT_ALLOWED',
        message: `Hệ thống hiện chỉ chấp nhận đăng ký bằng các tên miền: ${listFormatted}.`
    };
}

function validateEmailFormatAndDomain(rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!email || email.length > 254 || !isValidEmail(email)) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Địa chỉ email không đúng định dạng. Vui lòng kiểm tra lại.'
        };
    }

    const parts = email.split('@');
    if (parts.length !== 2) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Địa chỉ email không đúng định dạng. Vui lòng kiểm tra lại.'
        };
    }

    const [local, domain] = parts;
    if (!local || !domain || domain.includes('..')) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Địa chỉ email không đúng định dạng. Vui lòng kiểm tra lại.'
        };
    }

    // 2. Chặn domain rác / tạm thời (kiểm tra trước TLD để bắt cả localhost/invalid)
    const isBlocked = BLOCKED_EMAIL_DOMAINS.some(
        blocked => domain === blocked || domain.endsWith(`.${blocked}`)
    );
    if (isBlocked) {
        return {
            ok: false,
            errorCode: 'DISPOSABLE_EMAIL',
            message: 'Không chấp nhận email tạm thời hoặc tên miền mẫu. Vui lòng sử dụng email thật đang hoạt động (@sis.hust.edu.vn, @ueh.edu.vn, Gmail...).'
        };
    }

    // 3. Gợi ý sửa lỗi gõ nhầm domain (bao gồm Gmail, @sis.hust.edu.vn, @ueh.edu.vn...)
    const suggestedDomain = TYPO_DOMAIN_SUGGESTIONS[domain];
    if (suggestedDomain) {
        return {
            ok: false,
            errorCode: 'EMAIL_TYPO',
            suggestedEmail: `${local}@${suggestedDomain}`,
            message: `Tên miền email có vẻ bị gõ nhầm (@${domain}). Có phải bạn muốn nhập @${suggestedDomain}?`
        };
    }

    const labels = domain.split('.');
    if (labels.length < 2) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Tên miền email không hợp lệ. Vui lòng sử dụng địa chỉ email thật.'
        };
    }
    const tld = labels[labels.length - 1];
    if (tld.length < 2 || !/^[a-z0-9-]+$/i.test(tld) || labels.some(lbl => !lbl || lbl.startsWith('-') || lbl.endsWith('-'))) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Tên miền email không hợp lệ. Vui lòng sử dụng địa chỉ email thật.'
        };
    }

    // 4. Kiểm tra allowlist REGISTER_ALLOWED_DOMAINS (nếu được bật)
    const allowCheck = checkAllowedRegisterDomain(email);
    if (!allowCheck.ok) {
        return allowCheck;
    }

    // 5. Kiểm tra quy tắc local-part theo từng loại email
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
        const baseLocal = local.split('+')[0];
        if (
            baseLocal.length < 6
            || baseLocal.length > 30
            || !/^[a-z0-9.]+$/.test(baseLocal)
            || baseLocal.startsWith('.')
            || baseLocal.endsWith('.')
            || baseLocal.includes('..')
            || local.includes('..')
            || local.startsWith('.')
            || local.endsWith('.')
        ) {
            return {
                ok: false,
                errorCode: 'INVALID_GMAIL_FORMAT',
                message: 'Tên tài khoản Gmail không hợp lệ (cần từ 6–30 ký tự chữ cái, chữ số hoặc dấu chấm không liền nhau).'
            };
        }
    } else if (domain === 'sis.hust.edu.vn') {
        if (
            local.length < 3
            || !/^[a-z0-9._-]+$/.test(local)
            || local.startsWith('.')
            || local.endsWith('.')
            || local.includes('..')
        ) {
            return {
                ok: false,
                errorCode: 'INVALID_UNIVERSITY_EMAIL',
                message: 'Địa chỉ email sinh viên HUST (@sis.hust.edu.vn) không đúng định dạng.'
            };
        }
    } else if (domain === 'ueh.edu.vn') {
        if (
            local.length < 2
            || !/^[a-z0-9._-]+$/.test(local)
            || local.startsWith('.')
            || local.endsWith('.')
            || local.includes('..')
        ) {
            return {
                ok: false,
                errorCode: 'INVALID_UNIVERSITY_EMAIL',
                message: 'Địa chỉ email UEH (@ueh.edu.vn) không đúng định dạng.'
            };
        }
    } else if (local.includes('..') || local.startsWith('.') || local.endsWith('.')) {
        return {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            message: 'Địa chỉ email không đúng định dạng. Vui lòng kiểm tra lại.'
        };
    }

    return {
        ok: true,
        email,
        canonicalEmail: canonicalizeEmail(email),
        domain,
        classification: classifyEmailDomain(email)
    };
}

async function checkEmailMx(email, { mxResolver } = {}) {
    const envFlag = String(process.env.EMAIL_CHECK_MX ?? '').trim().toLowerCase();
    if (envFlag === 'false' || envFlag === '0') {
        return { ok: true, skipped: true };
    }

    const normalized = normalizeEmail(email);
    const domain = normalized.split('@')[1] || '';
    if (!domain) {
        return {
            ok: false,
            errorCode: 'MX_NOT_FOUND',
            message: 'Tên miền email này không tồn tại hoặc không có máy chủ nhận thư. Vui lòng dùng địa chỉ email thật đang hoạt động.'
        };
    }

    const resolveFn = typeof mxResolver === 'function' ? mxResolver : d => dns.promises.resolveMx(d);
    let timer = null;
    try {
        const records = await Promise.race([
            resolveFn(domain),
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    reject(Object.assign(new Error('DNS MX lookup timeout'), { code: 'ETIMEOUT' }));
                }, MX_TIMEOUT_MS);
                timer.unref?.();
            })
        ]);

        const hasValidMx = Array.isArray(records) && records.some(
            rec => rec && typeof rec.exchange === 'string' && rec.exchange.trim() !== '' && rec.exchange.trim() !== '.'
        );
        if (hasValidMx) {
            return { ok: true };
        }
        return {
            ok: false,
            errorCode: 'MX_NOT_FOUND',
            message: 'Tên miền email này không tồn tại hoặc không có máy chủ nhận thư. Vui lòng dùng địa chỉ email thật đang hoạt động.'
        };
    } catch (error) {
        const code = error?.code || '';
        if (code === 'ENOTFOUND' || code === 'ENODATA') {
            return {
                ok: false,
                errorCode: 'MX_NOT_FOUND',
                message: 'Tên miền email này không tồn tại hoặc không có máy chủ nhận thư. Vui lòng dùng địa chỉ email thật đang hoạt động.'
            };
        }
        console.warn(`[email-verification] Bỏ qua kiểm tra DNS MX cho "${domain}" do lỗi tạm thời (${code || error?.message || 'UNKNOWN'}).`);
        return { ok: true, warning: 'MX_CHECK_SKIPPED' };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function generateOtpCode() {
    return String(randomInt(100000, 1000000));
}

function hashOtpCode(otpCode, salt = randomBytes(16).toString('hex')) {
    const hash = scryptSync(String(otpCode), salt, 32).toString('hex');
    return { hash, salt };
}

function verifyOtpCode(otpCode, expectedHash, salt) {
    const code = typeof otpCode === 'string' ? otpCode.trim() : String(otpCode ?? '').trim();
    if (!/^\d{6}$/.test(code) || !expectedHash || !salt) return false;
    try {
        const derived = scryptSync(code, salt, 32);
        const expected = Buffer.from(expectedHash, 'hex');
        return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch {
        return false;
    }
}

function maskEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    const atIndex = email.indexOf('@');
    if (atIndex <= 0) return email;
    const local = email.slice(0, atIndex);
    const domain = email.slice(atIndex + 1);
    const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
    return `${visible}***@${domain}`;
}

function getGoogleClientId() {
    return String(process.env.GOOGLE_CLIENT_ID || '').trim();
}

async function verifyGoogleIdToken(idToken, { expectedClientId = getGoogleClientId(), fetchImpl = fetch } = {}) {
    const clientId = String(expectedClientId || '').trim();
    if (!clientId) {
        return {
            ok: false,
            status: 503,
            errorCode: 'GOOGLE_AUTH_NOT_CONFIGURED',
            error: 'Chức năng đăng nhập/đăng ký bằng Google chưa được cấu hình.'
        };
    }

    const tokenStr = typeof idToken === 'string' ? idToken.trim() : '';
    if (!tokenStr || tokenStr.split('.').length !== 3) {
        return {
            ok: false,
            status: 401,
            errorCode: 'INVALID_GOOGLE_TOKEN',
            error: 'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.'
        };
    }

    try {
        const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokenStr)}`;
        const response = await fetchImpl(url, {
            method: 'GET',
            signal: AbortSignal.timeout(10000)
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data || data.error) {
            return {
                ok: false,
                status: 401,
                errorCode: 'INVALID_GOOGLE_TOKEN',
                error: 'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.'
            };
        }

        const validIssuer = data.iss === 'https://accounts.google.com' || data.iss === 'accounts.google.com';
        const validAudience = data.aud === clientId;
        const emailVerified = String(data.email_verified).toLowerCase() === 'true';
        const notExpired = Number(data.exp) * 1000 > Date.now();
        const sub = typeof data.sub === 'string' ? data.sub.trim() : '';
        const email = normalizeEmail(data.email);

        if (!validIssuer || !validAudience || !emailVerified || !notExpired || !sub || !isValidEmail(email)) {
            return {
                ok: false,
                status: 401,
                errorCode: 'INVALID_GOOGLE_TOKEN',
                error: 'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.'
            };
        }

        return {
            ok: true,
            profile: {
                sub,
                email,
                canonicalEmail: canonicalizeEmail(email),
                fullName: String(data.name || data.given_name || '').trim()
            }
        };
    } catch {
        return {
            ok: false,
            status: 401,
            errorCode: 'INVALID_GOOGLE_TOKEN',
            error: 'Phiên xác thực Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.'
        };
    }
}

function getGoogleSignupSecret() {
    return String(process.env.GOOGLE_SIGNUP_SECRET || process.env.SESSION_SECRET || EPHEMERAL_SIGNUP_SECRET);
}

function signGoogleSignupToken(profile, ttlMs = GOOGLE_SIGNUP_TTL_MS) {
    const payloadObj = {
        sub: String(profile.sub),
        email: normalizeEmail(profile.email),
        canonicalEmail: canonicalizeEmail(profile.email),
        fullName: String(profile.fullName || '').trim(),
        exp: Date.now() + ttlMs
    };
    const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = createHmac('sha256', getGoogleSignupSecret()).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

function verifyGoogleSignupToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) {
        return { ok: false, error: 'Phiên đăng ký Google không hợp lệ. Vui lòng xác thực lại bằng Google.' };
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
        return { ok: false, error: 'Phiên đăng ký Google không hợp lệ. Vui lòng xác thực lại bằng Google.' };
    }
    const [encoded, providedSig] = parts;
    const expectedSig = createHmac('sha256', getGoogleSignupSecret()).update(encoded).digest('base64url');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
        return { ok: false, error: 'Phiên đăng ký Google không hợp lệ. Vui lòng xác thực lại bằng Google.' };
    }
    try {
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        if (!parsed || typeof parsed.exp !== 'number' || parsed.exp <= Date.now() || !parsed.sub || !parsed.email) {
            return { ok: false, error: 'Phiên đăng ký Google đã hết hạn. Vui lòng xác thực lại bằng Google.' };
        }
        return {
            ok: true,
            profile: {
                sub: String(parsed.sub),
                email: normalizeEmail(parsed.email),
                canonicalEmail: canonicalizeEmail(parsed.email),
                fullName: String(parsed.fullName || '').trim()
            }
        };
    } catch {
        return { ok: false, error: 'Phiên đăng ký Google không hợp lệ. Vui lòng xác thực lại bằng Google.' };
    }
}

module.exports = {
    OTP_TTL_MS,
    OTP_RESEND_COOLDOWN_MS,
    OTP_MAX_RESENDS,
    OTP_MAX_ATTEMPTS,
    MX_TIMEOUT_MS,
    GOOGLE_SIGNUP_TTL_MS,
    BLOCKED_EMAIL_DOMAINS,
    TYPO_DOMAIN_SUGGESTIONS,
    normalizeEmail,
    isValidEmail,
    canonicalizeEmail,
    classifyEmailDomain,
    getAllowedRegisterDomains,
    checkAllowedRegisterDomain,
    validateEmailFormatAndDomain,
    checkEmailMx,
    generateOtpCode,
    hashOtpCode,
    verifyOtpCode,
    maskEmail,
    getGoogleClientId,
    verifyGoogleIdToken,
    signGoogleSignupToken,
    verifyGoogleSignupToken
};
