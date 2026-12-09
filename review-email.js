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

function createSmtp() {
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
    return {
        from: sender.headerFrom,
        envelopeFrom: sender.envelopeFrom,
        transport: nodemailer.createTransport({
            host, port, secure, auth, requireTLS: !secure && flag('SMTP_REQUIRE_TLS', Boolean(auth)),
            connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 20000
        })
    };
}

async function deliver(smtp, job) {
    const recipient = normalizeEmail(job.recipient);
    if (!singleAddress.test(recipient)) throw Object.assign(new Error('Địa chỉ nhận không hợp lệ.'), { code: 'INVALID_RECIPIENT' });
    const id = createHash('sha256').update(`${job.orderCode}/${job.result}`).digest('hex');
    const subject = job.subject || `Thông báo đơn ${job.orderCode}`;
    const text = job.body || '';
    const result = await smtp.transport.sendMail({
        from: smtp.from,
        to: { address: recipient },
        envelope: { from: smtp.envelopeFrom, to: [recipient] },
        subject,
        text,
        messageId: `<${id}@et3260.local>`
    });
    if (result.accepted.length !== 1) throw Object.assign(new Error('SMTP không nhận thư.'), { code: 'RECIPIENT_REJECTED' });
}

async function drain(smtp) {
    const counts = { sent: 0, failed: 0 };
    let job;
    while ((job = bookings.claimReviewEmail())) {
        let failure = null;
        try {
            await deliver(smtp, job);
        } catch (error) {
            failure = [error.code, error.errno, error.responseCode].filter(Boolean).join(' ') || 'SMTP_ERROR';
        }
        if (bookings.settleReviewEmail(job, failure)) counts[failure ? 'failed' : 'sent']++;
    }
    return counts;
}

function startReviewEmailWorker() {
    let smtp;
    try {
        smtp = createSmtp();
    } catch (error) {
        console.error('Cấu hình email xét duyệt:', error.message);
        return;
    }
    if (!smtp) return;

    let running = false;
    async function tick() {
        if (running) return;
        running = true;
        try {
            await drain(smtp);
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
    const smtp = createSmtp();
    if (!smtp) throw new Error('Hãy cấu hình SMTP_HOST và SMTP_FROM trước khi thử lại.');
    try {
        const requeued = bookings.retryFailedReviewEmails();
        const { sent, failed } = await drain(smtp);
        console.log(`Đưa lại vào hàng đợi ${requeued} email lỗi. Lượt này gửi ${sent}, lỗi ${failed}.`);
        if (failed) process.exitCode = 1;
    } finally {
        smtp.transport.close();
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
