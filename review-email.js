const { createHash } = require('node:crypto');
const nodemailer = require('nodemailer');
const bookings = require('./booking-store');

const singleAddress = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/u;

function normalizeEmail(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(value) {
    return singleAddress.test(normalizeEmail(value));
}

function parseSender(rawFrom) {
    const trimmed = typeof rawFrom === 'string' ? rawFrom.trim() : '';
    if (!trimmed) return null;
    if (singleAddress.test(trimmed)) {
        return { headerFrom: trimmed, envelopeFrom: normalizeEmail(trimmed) };
    }
    const match = /^([^<>"]+)\s*<([^<>]+)>$/.exec(trimmed);
    if (!match) return null;
    const displayName = match[1].trim();
    const address = normalizeEmail(match[2]);
    if (!displayName || !singleAddress.test(address)) return null;
    return { headerFrom: `${displayName} <${address}>`, envelopeFrom: address };
}

function flag(name, fallback) {
    const value = process.env[name];
    if (value === undefined || value === '') return fallback;
    if (value !== 'true' && value !== 'false') throw new Error(`${name} phải là true hoặc false.`);
    return value === 'true';
}

function escapeHtml(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function textToHtml(text) {
    return `<div style="font-family:Segoe UI,Arial,sans-serif;line-height:1.6;color:#222;">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`;
}

function hasMailConfig() {
    return Boolean(process.env.EMAIL_WEBHOOK_URL?.trim() || process.env.SMTP_HOST?.trim());
}

function createMailer() {
    const webhookUrl = process.env.EMAIL_WEBHOOK_URL?.trim();
    if (webhookUrl) {
        let parsedUrl;
        try {
            parsedUrl = new URL(webhookUrl);
        } catch {
            throw new Error('EMAIL_WEBHOOK_URL không phải URL hợp lệ.');
        }
        if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            throw new Error('EMAIL_WEBHOOK_URL phải dùng giao thức http hoặc https.');
        }
        return {
            mode: 'webhook',
            webhookUrl,
            fromName: 'Phong KHDT-KT',
            close: () => {}
        };
    }

    const host = process.env.SMTP_HOST?.trim();
    if (!host) return null;

    const port = Number(process.env.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT không hợp lệ.');
    const secure = flag('SMTP_SECURE', port === 465);
    const sender = parseSender(process.env.SMTP_FROM);
    if (!sender) throw new Error('SMTP_FROM phải là một địa chỉ email hợp lệ (ví dụ: email@domain hoặc "Tên hiển thị <email@domain>").');

    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (Boolean(user) !== Boolean(pass)) throw new Error('Cần khai báo cả SMTP_USER và SMTP_PASS khi dùng xác thực.');
    const auth = user && pass ? { user, pass } : undefined;
    const transport = nodemailer.createTransport({
        host, port, secure, auth, requireTLS: !secure && flag('SMTP_REQUIRE_TLS', Boolean(auth)),
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 20000
    });
    return {
        mode: 'smtp',
        from: sender.headerFrom,
        envelopeFrom: sender.envelopeFrom,
        transport,
        close: () => transport.close()
    };
}

async function deliverViaWebhook(mailer, { recipient, subject, text, html }) {
    const response = await fetch(mailer.webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
            to: recipient,
            subject,
            text,
            html: html || textToHtml(text),
            fromName: mailer.fromName
        })
    });
    const rawText = await response.text();
    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        throw Object.assign(
            new Error(`Webhook không trả JSON hợp lệ (HTTP ${response.status}).`),
            { code: `WEBHOOK_HTTP_${response.status}` }
        );
    }
    if (!response.ok || parsed?.ok !== true) {
        const detail = typeof parsed?.error === 'string' && parsed.error.trim()
            ? parsed.error.trim().slice(0, 120)
            : `HTTP_${response.status}`;
        throw Object.assign(new Error(detail), { code: `WEBHOOK_ERROR: ${detail}` });
    }
    return { accepted: [recipient] };
}

async function deliver(mailer, job) {
    const recipient = normalizeEmail(job.recipient);
    if (!singleAddress.test(recipient)) throw Object.assign(new Error('Địa chỉ nhận không hợp lệ.'), { code: 'INVALID_RECIPIENT' });
    const subject = job.subject || `Thông báo đơn ${job.orderCode}`;
    const text = job.body || '';

    if (mailer.mode === 'webhook') {
        await deliverViaWebhook(mailer, { recipient, subject, text });
        return;
    }

    const id = createHash('sha256').update(`${job.orderCode}/${job.result}`).digest('hex');
    const result = await mailer.transport.sendMail({
        from: mailer.from,
        to: { address: recipient },
        envelope: { from: mailer.envelopeFrom, to: [recipient] },
        subject,
        text,
        messageId: `<${id}@et3260.local>`
    });
    if (result.accepted.length !== 1) throw Object.assign(new Error('SMTP không nhận thư.'), { code: 'RECIPIENT_REJECTED' });
}

async function drain(mailer) {
    const counts = { sent: 0, failed: 0 };
    let job;
    while ((job = bookings.claimReviewEmail())) {
        let failure = null;
        try {
            await deliver(mailer, job);
        } catch (error) {
            if (error?.name === 'TimeoutError') {
                failure = 'WEBHOOK_TIMEOUT';
            } else {
                failure = [error.code, error.errno, error.responseCode].filter(Boolean).join(' ')
                    || error.name
                    || 'EMAIL_ERROR';
            }
        }
        if (bookings.settleReviewEmail(job, failure)) counts[failure ? 'failed' : 'sent']++;
    }
    return counts;
}

function startReviewEmailWorker() {
    let mailer;
    try {
        mailer = createMailer();
    } catch (error) {
        console.error('Cấu hình email xét duyệt:', error.message);
        return;
    }
    if (!mailer) return;

    let running = false;
    async function tick() {
        if (running) return;
        running = true;
        try {
            await drain(mailer);
        } catch (error) {
            console.error('Không xử lý được hàng đợi email xét duyệt:', error.code ?? 'SQLITE_ERROR');
        } finally {
            running = false;
        }
    }
    tick();
    setInterval(tick, 1000).unref();
}

async function retry() {
    const mailer = createMailer();
    if (!mailer) throw new Error('Hãy cấu hình EMAIL_WEBHOOK_URL hoặc SMTP_HOST và SMTP_FROM trước khi thử lại.');
    try {
        const requeued = bookings.retryFailedReviewEmails();
        const { sent, failed } = await drain(mailer);
        console.log(`Đưa lại vào hàng đợi ${requeued} email lỗi. Lượt này gửi ${sent}, lỗi ${failed}.`);
        if (failed) process.exitCode = 1;
    } finally {
        mailer.close();
    }
}

if (require.main === module) {
    retry().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

function formatOtpEmail({ fullName, otpCode, purpose = 'REGISTER', expiresMinutes = 10 }) {
    const displayName = (typeof fullName === 'string' && fullName.trim()) ? fullName.trim() : 'Bạn';
    const isReset = purpose === 'RESET_PASSWORD';
    const subject = isReset
        ? '[UEH - Mượn phòng] Mã xác thực đặt lại mật khẩu'
        : '[UEH - Mượn phòng] Mã xác thực đăng ký tài khoản';
    const actionText = isReset
        ? 'đặt lại mật khẩu tài khoản'
        : 'đăng ký tài khoản người sử dụng';

    const text = [
        `Xin chào ${displayName},`,
        '',
        `Bạn đang thực hiện ${actionText} trên Hệ thống Mượn phòng học & phòng máy tính (Phòng KHĐT-KT - UEH).`,
        '',
        `Mã xác thực OTP của bạn là: ${otpCode}`,
        `Mã có hiệu lực trong ${expiresMinutes} phút.`,
        '',
        'Lưu ý bảo mật: Tuyệt đối không chia sẻ mã xác thực này cho bất kỳ ai.',
        'Nếu bạn không thực hiện yêu cầu này, vui lòng bỏ qua email này.',
        '',
        'Trân trọng,',
        'Phòng KHĐT-KT — Hệ thống Mượn phòng học & phòng máy tính UEH'
    ].join('\n');

    const html = `
<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #d5dddd;border-radius:12px;overflow:hidden;background:#ffffff;color:#1f2937;">
  <div style="background:#005A43;padding:18px 24px;border-bottom:3px solid #FFB800;">
    <div style="color:#ffffff;font-size:17px;font-weight:800;letter-spacing:0.4px;">HỆ THỐNG MƯỢN PHÒNG HỌC &amp; PHÒNG MÁY TÍNH</div>
    <div style="color:#FFB800;font-size:12px;font-weight:700;margin-top:3px;">PHÒNG KHĐT-KT • ĐẠI HỌC KINH TẾ TP. HỒ CHÍ MINH (UEH)</div>
  </div>
  <div style="padding:24px;">
    <p style="margin:0 0 12px;font-size:15px;">Xin chào <strong>${escapeHtml(displayName)}</strong>,</p>
    <p style="margin:0 0 18px;font-size:14.5px;line-height:1.6;">
      Bạn đang thực hiện ${escapeHtml(actionText)} trên Hệ thống Mượn phòng học &amp; phòng máy tính. Vui lòng nhập mã xác thực 6 chữ số bên dưới để hoàn tất:
    </p>
    <div style="background:#f0fdfa;border:2px dashed #005A43;border-radius:10px;padding:18px 16px;text-align:center;margin:18px 0;">
      <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#0f766e;font-weight:700;margin-bottom:6px;">Mã xác thực OTP</div>
      <div style="font-family:Consolas,'Courier New',monospace;font-size:34px;font-weight:800;letter-spacing:10px;color:#005A43;padding-left:10px;">${escapeHtml(otpCode)}</div>
      <div style="font-size:12.5px;color:#475569;margin-top:8px;">Mã có hiệu lực trong <strong>${Number(expiresMinutes)} phút</strong></div>
    </div>
    <p style="margin:16px 0 8px;font-size:13.5px;color:#991b1b;background:#fef2f2;border-left:3px solid #dc2626;padding:10px 12px;border-radius:4px;">
      <strong>Lưu ý bảo mật:</strong> Tuyệt đối không chia sẻ mã xác thực này cho bất kỳ ai.
    </p>
    <p style="margin:12px 0 0;font-size:13px;color:#64748b;line-height:1.5;">
      Nếu bạn không thực hiện yêu cầu này, vui lòng bỏ qua email này.
    </p>
  </div>
</div>`.trim();

    return { subject, text, html };
}

async function sendOtpEmail({ to, fullName, otpCode, purpose = 'REGISTER', expiresMinutes = 10 }, mailerOverride = null) {
    const recipient = normalizeEmail(to);
    if (!singleAddress.test(recipient)) {
        return { ok: false, errorCode: 'INVALID_RECIPIENT', error: 'Địa chỉ email nhận mã không hợp lệ.' };
    }
    const { subject, text, html } = formatOtpEmail({ fullName, otpCode, purpose, expiresMinutes });

    if (typeof mailerOverride === 'function') {
        try {
            const res = await mailerOverride({ to: recipient, fullName, otpCode, purpose, expiresMinutes, subject, text, html });
            if (res && res.ok === false) {
                return {
                    ok: false,
                    errorCode: res.errorCode || 'MAIL_SEND_FAILED',
                    error: res.error || 'Không gửi được email mã xác thực lúc này. Vui lòng thử lại sau ít phút.'
                };
            }
            return { ok: true };
        } catch (err) {
            return {
                ok: false,
                errorCode: err?.code || 'MAIL_SEND_FAILED',
                error: 'Không gửi được email mã xác thực lúc này. Vui lòng thử lại sau ít phút.'
            };
        }
    }

    let mailer = mailerOverride;
    let shouldClose = false;
    if (!mailer) {
        if (!hasMailConfig()) {
            return {
                ok: false,
                errorCode: 'MAIL_NOT_CONFIGURED',
                error: 'Hệ thống chưa cấu hình máy chủ gửi email (EMAIL_WEBHOOK_URL hoặc SMTP). Vui lòng liên hệ Phòng KHĐT-KT.'
            };
        }
        try {
            mailer = createMailer();
            shouldClose = true;
        } catch {
            return {
                ok: false,
                errorCode: 'MAIL_NOT_CONFIGURED',
                error: 'Cấu hình máy chủ gửi email chưa hợp lệ. Vui lòng liên hệ Phòng KHĐT-KT.'
            };
        }
        if (!mailer) {
            return {
                ok: false,
                errorCode: 'MAIL_NOT_CONFIGURED',
                error: 'Hệ thống chưa cấu hình máy chủ gửi email (EMAIL_WEBHOOK_URL hoặc SMTP). Vui lòng liên hệ Phòng KHĐT-KT.'
            };
        }
    }

    let timer = null;
    try {
        if (mailer.mode === 'webhook') {
            await deliverViaWebhook(mailer, { recipient, subject, text, html });
            return { ok: true };
        }
        const sendPromise = mailer.transport.sendMail({
            from: mailer.from,
            to: { address: recipient },
            envelope: { from: mailer.envelopeFrom, to: [recipient] },
            subject,
            text,
            html
        });
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('SMTP timeout'), { code: 'MAIL_TIMEOUT' })), 15000);
            timer.unref?.();
        });
        const result = await Promise.race([sendPromise, timeoutPromise]);
        if (!result || !Array.isArray(result.accepted) || result.accepted.length !== 1) {
            return {
                ok: false,
                errorCode: 'RECIPIENT_REJECTED',
                error: 'Máy chủ email từ chối địa chỉ người nhận. Vui lòng kiểm tra lại email của bạn.'
            };
        }
        return { ok: true };
    } catch (err) {
        const errorCode = err?.name === 'TimeoutError'
            ? 'WEBHOOK_TIMEOUT'
            : (err?.code || 'MAIL_SEND_FAILED');
        return {
            ok: false,
            errorCode,
            error: 'Không gửi được email mã xác thực lúc này. Vui lòng kiểm tra địa chỉ email và thử lại sau ít phút.'
        };
    } finally {
        if (timer) clearTimeout(timer);
        if (shouldClose && typeof mailer?.close === 'function') {
            mailer.close();
        }
    }
}

module.exports = {
    startReviewEmailWorker,
    createMailer,
    hasMailConfig,
    sendOtpEmail,
    formatOtpEmail,
    emailPattern: singleAddress,
    normalizeEmail,
    isValidEmail,
    formatOrderEmail: bookings.formatOrderEmail
};
