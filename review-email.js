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

function textToHtml(text) {
    const escaped = String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    return `<div style="font-family:Segoe UI,Arial,sans-serif;line-height:1.6;color:#222;">${escaped.replace(/\n/g, '<br>')}</div>`;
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

async function deliverViaWebhook(mailer, { recipient, subject, text }) {
    const response = await fetch(mailer.webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
            to: recipient,
            subject,
            text,
            html: textToHtml(text),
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

module.exports = {
    startReviewEmailWorker,
    emailPattern: singleAddress,
    normalizeEmail,
    isValidEmail,
    formatOrderEmail: bookings.formatOrderEmail
};
