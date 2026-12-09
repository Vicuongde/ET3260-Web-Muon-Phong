const { createHash, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const TTL_MS = 5 * 60 * 1000;
const MAX_STORE_SIZE = 2000;
const COLORS = ['#005A58', '#1D4E89', '#8A3033', '#3D5A00', '#5B2C6F'];

const store = new Map();

function hashAnswer(text) {
    return createHash('sha256').update(text.trim().toUpperCase()).digest();
}

function pruneExpired(now = Date.now()) {
    for (const [id, entry] of store) {
        if (entry.expiresAt <= now) store.delete(id);
    }
    while (store.size >= MAX_STORE_SIZE) {
        const oldestKey = store.keys().next().value;
        if (!oldestKey) break;
        store.delete(oldestKey);
    }
}

function generateCode() {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
        code += ALPHABET[randomInt(0, ALPHABET.length)];
    }
    return code;
}

function buildSvg(code) {
    const width = 180;
    const height = 54;
    const lines = [];
    for (let i = 0; i < 4; i++) {
        const x1 = randomInt(0, 40);
        const y1 = randomInt(6, height - 6);
        const x2 = randomInt(width - 40, width);
        const y2 = randomInt(6, height - 6);
        const color = COLORS[randomInt(0, COLORS.length)];
        lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.4" stroke-opacity="0.35"/>`);
    }

    const chars = [...code].map((ch, index) => {
        const x = 22 + index * 30 + randomInt(-3, 4);
        const y = 36 + randomInt(-4, 5);
        const angle = randomInt(-16, 17);
        const color = COLORS[randomInt(0, COLORS.length)];
        return `<text x="${x}" y="${y}" fill="${color}" font-family="Consolas, 'Courier New', monospace" font-size="28" font-weight="700" transform="rotate(${angle} ${x} ${y})">${ch}</text>`;
    });

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
        + `<rect width="100%" height="100%" rx="6" fill="#f0f5f5" stroke="#c8d8d8"/>`
        + lines.join('')
        + chars.join('')
        + `</svg>`;
}

function createCaptcha() {
    const now = Date.now();
    pruneExpired(now);
    const code = generateCode();
    const captchaId = randomBytes(16).toString('hex');
    store.set(captchaId, {
        hash: hashAnswer(code),
        expiresAt: now + TTL_MS
    });
    return {
        captchaId,
        svg: buildSvg(code)
    };
}

function verifyCaptcha(captchaId, captchaCode) {
    const now = Date.now();
    pruneExpired(now);
    if (typeof captchaId !== 'string' || !captchaId.trim()) return false;
    const entry = store.get(captchaId);
    // Mỗi captchaId chỉ dùng một lần dù đúng hay sai để chống replay attack.
    store.delete(captchaId);
    if (!entry || entry.expiresAt <= now) return false;
    if (typeof captchaCode !== 'string' || !captchaCode.trim()) return false;
    const actual = hashAnswer(captchaCode);
    return actual.length === entry.hash.length && timingSafeEqual(actual, entry.hash);
}

module.exports = { createCaptcha, verifyCaptcha };
