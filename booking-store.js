const { randomBytes, randomUUID, scryptSync, timingSafeEqual } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const catalog = require('./hust-room-catalog.json');
const { canonicalizeEmail } = require('./email-verification');

const databasePath = process.env.BOOKING_DB_PATH || path.join(__dirname, 'data', 'room-bookings.sqlite');
if (databasePath !== ':memory:') {
    mkdirSync(path.dirname(databasePath), { recursive: true });
}
const db = new DatabaseSync(databasePath);

const orderSchema = `(
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    loai_dang_ky TEXT NOT NULL DEFAULT 'MOT_PHONG' CHECK (loai_dang_ky IN ('MOT_PHONG', 'NHIEU_PHONG')),
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    unit TEXT NOT NULL,
    purpose TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY', 'DA_HUY', 'TU_CHOI')),
    cancelled_by TEXT,
    vai_tro_nguoi_huy TEXT CHECK (vai_tro_nguoi_huy IS NULL OR vai_tro_nguoi_huy IN ('NGUOI_DANG_KY', 'QUAN_LY')),
    cancelled_at TEXT,
    cancellation_reason TEXT,
    cancel_requested_at TEXT,
    cancel_request_reason TEXT,
    cancel_reject_note TEXT,
    reviewed_by TEXT,
    reviewed_at TEXT,
    rejection_reason TEXT,
    approved_order_code TEXT REFERENCES DON_DANG_KY(code)
) STRICT`;

const orderDetailSchema = `(
    order_code TEXT NOT NULL REFERENCES DON_DANG_KY(code),
    room_code TEXT NOT NULL,
    use_date TEXT NOT NULL,
    slot_code TEXT NOT NULL,
    period_code TEXT NOT NULL REFERENCES TIET_HOC(code),
    PRIMARY KEY (order_code, room_code, use_date, slot_code, period_code),
    FOREIGN KEY (room_code, use_date, slot_code) REFERENCES LICH_PHONG(room_code, use_date, slot_code)
) STRICT`;

const emailOutboxSchema = `(
    id INTEGER PRIMARY KEY,
    order_code TEXT NOT NULL REFERENCES DON_DANG_KY(code),
    result TEXT NOT NULL CHECK (result IN ('CHO_DUYET', 'DA_DUYET', 'TU_CHOI', 'YEU_CAU_HUY', 'TU_CHOI_HUY', 'DA_HUY')),
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENDING', 'SENT', 'FAILED')),
    attempts INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    lease_until TEXT,
    sent_at TEXT,
    last_error TEXT,
    UNIQUE (order_code, result)
) STRICT`;

const emailVerificationCodeSchema = `(
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('REGISTER', 'RESET_PASSWORD')),
    code_hash TEXT NOT NULL,
    code_salt TEXT NOT NULL,
    payload_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
    expires_at TEXT NOT NULL,
    resend_available_at TEXT NOT NULL,
    resend_count INTEGER NOT NULL DEFAULT 0 CHECK (resend_count >= 0 AND resend_count <= 3),
    consumed_at TEXT,
    created_at TEXT NOT NULL,
    request_ip TEXT
) STRICT`;

db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS NGUOI_DUNG (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('applicant', 'staff')),
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        unit TEXT,
        created_at TEXT NOT NULL,
        email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
        email_verified_at TEXT,
        canonical_email TEXT,
        google_sub TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS PHONG (
        code TEXT PRIMARY KEY,
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        capacity INTEGER,
        room_type TEXT,
        demo INTEGER NOT NULL CHECK (demo IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS CA_SU_DUNG (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        CHECK (start_time < end_time)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS TIET_HOC (
        code TEXT PRIMARY KEY,
        slot_code TEXT NOT NULL REFERENCES CA_SU_DUNG(code),
        period_number INTEGER NOT NULL UNIQUE,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        CHECK (start_time < end_time)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS LICH_PHONG (
        room_code TEXT NOT NULL REFERENCES PHONG(code),
        use_date TEXT NOT NULL,
        slot_code TEXT NOT NULL REFERENCES CA_SU_DUNG(code),
        status TEXT NOT NULL CHECK (status IN ('TRONG', 'KHONG_KHA_DUNG', 'CO_LICH_CO_DINH')),
        note TEXT,
        PRIMARY KEY (room_code, use_date, slot_code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS DON_DANG_KY ${orderSchema};
    CREATE TABLE IF NOT EXISTS CHI_TIET_DON_DANG_KY ${orderDetailSchema};
    CREATE INDEX IF NOT EXISTS idx_phong_active_code ON PHONG(active, code);
    CREATE INDEX IF NOT EXISTS idx_lich_phong_date_room_slot ON LICH_PHONG(use_date, room_code, slot_code);
    CREATE INDEX IF NOT EXISTS idx_order_user ON DON_DANG_KY(user_id, submitted_at);
    CREATE INDEX IF NOT EXISTS idx_order_status_submitted ON DON_DANG_KY(status, submitted_at);
    CREATE INDEX IF NOT EXISTS idx_order_user_status ON DON_DANG_KY(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_order_frame ON CHI_TIET_DON_DANG_KY(room_code, use_date, slot_code);
    CREATE INDEX IF NOT EXISTS idx_chi_tiet_date_order ON CHI_TIET_DON_DANG_KY(use_date, order_code);
`);

const arrivalDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dateFromToday = offset => arrivalDate.format(new Date(Date.now() + offset * 86400000));

function toVietnamDateString(isoOrTimestamp) {
    if (!isoOrTimestamp) return dateFromToday(0);
    return arrivalDate.format(new Date(isoOrTimestamp));
}

function diffDaysVN(targetDateStr, baseDateStr = dateFromToday(0)) {
    const [y, m, d] = targetDateStr.split('-').map(Number);
    const [by, bm, bd] = baseDateStr.split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(by, bm - 1, bd)) / 86400000);
}
const diffDaysFromToday = diffDaysVN;

const MSG_SINGLE_FAR_WARNING = 'Khung sau 1 tuần ưu tiên xếp cho đơn nhiều phòng/lịch thi; đơn lẻ sẽ được xét sau và có thể bị điều chuyển.';
const MSG_SINGLE_ROOM_ONLY = 'Ở chế độ 1 phòng, bạn chỉ được chọn các tiết/ca trong cùng một phòng. Nếu cần mượn thêm phòng khác, vui lòng chuyển sang chế độ Nhiều phòng.';
const MSG_MULTI_ROOM_MIN = 'Chế độ nhiều phòng yêu cầu chọn ít nhất 2 phòng khác nhau. Vui lòng chọn thêm phòng khác hoặc chuyển sang chế độ 1 phòng.';

function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = operation();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

// Đồng bộ khung giờ chuẩn cho CA_SU_DUNG và 15 tiết trong TIET_HOC trước khi migration CHI_TIET_DON_DANG_KY.
const STANDARD_SLOTS = [
    ['CA_SANG', 'Ca sáng', '06:45', '11:50'],
    ['CA_CHIEU', 'Ca chiều', '12:30', '17:35'],
    ['CA_TOI', 'Ca tối', '17:45', '20:15']
];
const STANDARD_PERIODS = [
    ['T01', 'CA_SANG', 1, 'Tiết 1', '06:45', '07:30'],
    ['T02', 'CA_SANG', 2, 'Tiết 2', '07:35', '08:20'],
    ['T03', 'CA_SANG', 3, 'Tiết 3', '08:30', '09:15'],
    ['T04', 'CA_SANG', 4, 'Tiết 4', '09:20', '10:05'],
    ['T05', 'CA_SANG', 5, 'Tiết 5', '10:15', '11:00'],
    ['T06', 'CA_SANG', 6, 'Tiết 6', '11:05', '11:50'],
    ['T07', 'CA_CHIEU', 7, 'Tiết 7', '12:30', '13:15'],
    ['T08', 'CA_CHIEU', 8, 'Tiết 8', '13:20', '14:05'],
    ['T09', 'CA_CHIEU', 9, 'Tiết 9', '14:15', '15:00'],
    ['T10', 'CA_CHIEU', 10, 'Tiết 10', '15:05', '15:50'],
    ['T11', 'CA_CHIEU', 11, 'Tiết 11', '16:00', '16:45'],
    ['T12', 'CA_CHIEU', 12, 'Tiết 12', '16:50', '17:35'],
    ['T13', 'CA_TOI', 13, 'Tiết 13', '17:45', '18:30'],
    ['T14', 'CA_TOI', 14, 'Tiết 14', '18:35', '19:20'],
    ['T15', 'CA_TOI', 15, 'Tiết 15', '19:30', '20:15']
];

transaction(() => {
    const upsertSlot = db.prepare(`
        INSERT INTO CA_SU_DUNG (code, name, start_time, end_time) VALUES (?, ?, ?, ?)
        ON CONFLICT (code) DO UPDATE SET name = excluded.name, start_time = excluded.start_time, end_time = excluded.end_time
    `);
    for (const row of STANDARD_SLOTS) upsertSlot.run(...row);

    const upsertPeriod = db.prepare(`
        INSERT INTO TIET_HOC (code, slot_code, period_number, name, start_time, end_time) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (code) DO UPDATE SET
            slot_code = excluded.slot_code,
            period_number = excluded.period_number,
            name = excluded.name,
            start_time = excluded.start_time,
            end_time = excluded.end_time
    `);
    for (const row of STANDARD_PERIODS) upsertPeriod.run(...row);
});

// Nâng cấp bảng DON_DANG_KY, CHI_TIET_DON_DANG_KY cho CSDL cũ (hỗ trợ YEU_CAU_HUY, NHIEU_PHONG và TIET_HOC).
db.exec('PRAGMA foreign_keys = OFF');
try {
    transaction(() => {
        const orderTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'DON_DANG_KY'").get();
        let columns = db.prepare('PRAGMA table_info(DON_DANG_KY)').all();
        const needsOrderRebuild = !columns.some(c => c.name === 'reviewed_by')
            || (orderTable && !orderTable.sql.includes("'YEU_CAU_HUY'"));
        if (needsOrderRebuild) {
            const targetCols = new Set([
                'code', 'user_id', 'loai_dang_ky', 'full_name', 'phone', 'email', 'unit', 'purpose',
                'submitted_at', 'status', 'cancelled_by', 'vai_tro_nguoi_huy', 'cancelled_at',
                'cancellation_reason', 'cancel_requested_at', 'cancel_request_reason', 'cancel_reject_note',
                'reviewed_by', 'reviewed_at', 'rejection_reason', 'approved_order_code'
            ]);
            const preserved = columns.map(c => c.name).filter(name => targetCols.has(name)).join(', ');
            db.exec(`
                CREATE TABLE DON_DANG_KY_MIGRATION ${orderSchema};
                INSERT INTO DON_DANG_KY_MIGRATION (${preserved}) SELECT ${preserved} FROM DON_DANG_KY;
                DROP TABLE DON_DANG_KY;
                ALTER TABLE DON_DANG_KY_MIGRATION RENAME TO DON_DANG_KY;
                CREATE INDEX idx_order_user ON DON_DANG_KY(user_id, submitted_at);
                CREATE INDEX idx_order_status_submitted ON DON_DANG_KY(status, submitted_at);
                CREATE INDEX idx_order_user_status ON DON_DANG_KY(user_id, status);
            `);
            columns = db.prepare('PRAGMA table_info(DON_DANG_KY)').all();
        }
        if (!columns.some(column => column.name === 'cancellation_reason')) {
            db.exec('ALTER TABLE DON_DANG_KY ADD COLUMN cancellation_reason TEXT');
        }
        if (!columns.some(column => column.name === 'loai_dang_ky')) {
            db.exec("ALTER TABLE DON_DANG_KY ADD COLUMN loai_dang_ky TEXT NOT NULL DEFAULT 'MOT_PHONG' CHECK (loai_dang_ky IN ('MOT_PHONG', 'NHIEU_PHONG'))");
        }
        if (!columns.some(column => column.name === 'vai_tro_nguoi_huy')) {
            db.exec("ALTER TABLE DON_DANG_KY ADD COLUMN vai_tro_nguoi_huy TEXT CHECK (vai_tro_nguoi_huy IS NULL OR vai_tro_nguoi_huy IN ('NGUOI_DANG_KY', 'QUAN_LY'))");
        }
        if (!columns.some(column => column.name === 'cancel_requested_at')) {
            db.exec('ALTER TABLE DON_DANG_KY ADD COLUMN cancel_requested_at TEXT');
        }
        if (!columns.some(column => column.name === 'cancel_request_reason')) {
            db.exec('ALTER TABLE DON_DANG_KY ADD COLUMN cancel_request_reason TEXT');
        }
        if (!columns.some(column => column.name === 'cancel_reject_note')) {
            db.exec('ALTER TABLE DON_DANG_KY ADD COLUMN cancel_reject_note TEXT');
        }
        db.exec(`
            UPDATE DON_DANG_KY
            SET vai_tro_nguoi_huy = CASE WHEN reviewed_at IS NOT NULL THEN 'QUAN_LY' ELSE 'NGUOI_DANG_KY' END
            WHERE status = 'DA_HUY' AND vai_tro_nguoi_huy IS NULL;
        `);

        const detailCols = db.prepare('PRAGMA table_info(CHI_TIET_DON_DANG_KY)').all();
        const detailTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'CHI_TIET_DON_DANG_KY'").get();
        const needsDetailPeriodMigration = !detailCols.some(col => col.name === 'period_code')
            || (detailTable && /order_code\s+TEXT\s+PRIMARY\s+KEY/i.test(detailTable.sql));
        if (needsDetailPeriodMigration) {
            db.exec(`
                CREATE TABLE CHI_TIET_DON_DANG_KY_MIGRATION ${orderDetailSchema};
                INSERT OR IGNORE INTO CHI_TIET_DON_DANG_KY_MIGRATION (order_code, room_code, use_date, slot_code, period_code)
                SELECT c.order_code, c.room_code, c.use_date, c.slot_code, t.code
                FROM CHI_TIET_DON_DANG_KY c
                JOIN TIET_HOC t ON t.slot_code = c.slot_code;
                DROP TABLE CHI_TIET_DON_DANG_KY;
                ALTER TABLE CHI_TIET_DON_DANG_KY_MIGRATION RENAME TO CHI_TIET_DON_DANG_KY;
                CREATE INDEX IF NOT EXISTS idx_order_frame ON CHI_TIET_DON_DANG_KY(room_code, use_date, slot_code);
                CREATE INDEX IF NOT EXISTS idx_chi_tiet_date_order ON CHI_TIET_DON_DANG_KY(use_date, order_code);
                CREATE INDEX IF NOT EXISTS idx_chi_tiet_slot_period ON CHI_TIET_DON_DANG_KY(use_date, room_code, slot_code, period_code, order_code);
            `);
        } else {
            db.exec('CREATE INDEX IF NOT EXISTS idx_chi_tiet_slot_period ON CHI_TIET_DON_DANG_KY(use_date, room_code, slot_code, period_code, order_code);');
        }

        if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Không thể chuyển dữ liệu đơn đăng ký.');
    });
} finally {
    db.exec('PRAGMA foreign_keys = ON');
}

db.exec(`
    CREATE TABLE IF NOT EXISTS REVIEW_EMAIL_OUTBOX ${emailOutboxSchema};
    CREATE INDEX IF NOT EXISTS idx_review_email_status ON REVIEW_EMAIL_OUTBOX(status, id);
`);

// Nâng cấp CHECK trạng thái của REVIEW_EMAIL_OUTBOX để hỗ trợ đủ 6 sự kiện (bao gồm YEU_CAU_HUY, TU_CHOI_HUY).
db.exec('PRAGMA foreign_keys = OFF');
try {
    transaction(() => {
        const outbox = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'REVIEW_EMAIL_OUTBOX'").get();
        if (outbox && (!outbox.sql.includes("'DA_HUY'") || !outbox.sql.includes("'CHO_DUYET'") || !outbox.sql.includes("'YEU_CAU_HUY'"))) {
            db.exec(`
                CREATE TABLE REVIEW_EMAIL_OUTBOX_MIGRATION ${emailOutboxSchema};
                INSERT INTO REVIEW_EMAIL_OUTBOX_MIGRATION SELECT * FROM REVIEW_EMAIL_OUTBOX;
                DROP TABLE REVIEW_EMAIL_OUTBOX;
                ALTER TABLE REVIEW_EMAIL_OUTBOX_MIGRATION RENAME TO REVIEW_EMAIL_OUTBOX;
                CREATE INDEX idx_review_email_status ON REVIEW_EMAIL_OUTBOX(status, id);
            `);
            if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Không thể nâng cấp bảng hàng đợi email.');
        }
    });
} finally {
    db.exec('PRAGMA foreign_keys = ON');
}

function migrateUserAndVerificationSchema(targetDb, nowIso = new Date().toISOString()) {
    const userCols = targetDb.prepare('PRAGMA table_info(NGUOI_DUNG)').all();
    const hadEmailVerified = userCols.some(col => col.name === 'email_verified');
    const hadEmailVerifiedAt = userCols.some(col => col.name === 'email_verified_at');
    const hadCanonicalEmail = userCols.some(col => col.name === 'canonical_email');
    const hadGoogleSub = userCols.some(col => col.name === 'google_sub');

    if (!hadEmailVerified) {
        targetDb.exec('ALTER TABLE NGUOI_DUNG ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1))');
    }
    if (!hadEmailVerifiedAt) {
        targetDb.exec('ALTER TABLE NGUOI_DUNG ADD COLUMN email_verified_at TEXT');
    }
    if (!hadCanonicalEmail) {
        targetDb.exec('ALTER TABLE NGUOI_DUNG ADD COLUMN canonical_email TEXT');
    }
    if (!hadGoogleSub) {
        targetDb.exec('ALTER TABLE NGUOI_DUNG ADD COLUMN google_sub TEXT');
    }

    // Chỉ backfill email_verified = 1 ĐÚNG 1 LẦN khi nâng cấp từ DB cũ chưa có cột email_verified.
    let backfilledUsers = 0;
    if (!hadEmailVerified) {
        backfilledUsers = targetDb.prepare(`
            UPDATE NGUOI_DUNG
            SET email_verified = 1,
                email_verified_at = COALESCE(email_verified_at, created_at, ?)
            WHERE email_verified = 0
        `).run(nowIso).changes;
    }

    // Backfill canonical_email cho các dòng đang trống
    const missingCanonicalRows = targetDb.prepare(`
        SELECT username, email FROM NGUOI_DUNG WHERE canonical_email IS NULL OR TRIM(canonical_email) = ''
    `).all();
    if (missingCanonicalRows.length > 0) {
        const setCanonical = targetDb.prepare('UPDATE NGUOI_DUNG SET canonical_email = ? WHERE username = ?');
        for (const row of missingCanonicalRows) {
            setCanonical.run(canonicalizeEmail(row.email), row.username);
        }
    }

    const duplicateEmails = targetDb.prepare(`
        SELECT LOWER(TRIM(email)) AS normalized_email,
            GROUP_CONCAT(username, ', ') AS usernames,
            COUNT(*) AS cnt
        FROM NGUOI_DUNG
        GROUP BY LOWER(TRIM(email))
        HAVING cnt > 1
    `).all();

    let emailUniqueIndexCreated = false;
    if (duplicateEmails.length === 0) {
        targetDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_nguoi_dung_email_unique ON NGUOI_DUNG(LOWER(TRIM(email)))');
        emailUniqueIndexCreated = true;
    } else {
        const detail = duplicateEmails.map(row => `${row.normalized_email} (${row.usernames})`).join('; ');
        console.warn(`[booking-store] Phát hiện ${duplicateEmails.length} nhóm email trùng trong NGUOI_DUNG, tạm bỏ qua tạo UNIQUE INDEX: ${detail}`);
        targetDb.exec('CREATE INDEX IF NOT EXISTS idx_nguoi_dung_email_lookup ON NGUOI_DUNG(LOWER(TRIM(email)))');
    }

    const duplicateCanonicalEmails = targetDb.prepare(`
        SELECT canonical_email,
            GROUP_CONCAT(username, ', ') AS usernames,
            COUNT(*) AS cnt
        FROM NGUOI_DUNG
        WHERE canonical_email IS NOT NULL
        GROUP BY canonical_email
        HAVING cnt > 1
    `).all();

    let canonicalUniqueIndexCreated = false;
    if (duplicateCanonicalEmails.length === 0) {
        targetDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_nguoi_dung_canonical_email_unique ON NGUOI_DUNG(canonical_email) WHERE canonical_email IS NOT NULL');
        canonicalUniqueIndexCreated = true;
    } else {
        const detail = duplicateCanonicalEmails.map(row => `${row.canonical_email} (${row.usernames})`).join('; ');
        console.warn(`[booking-store] Phát hiện ${duplicateCanonicalEmails.length} nhóm canonical_email trùng trong NGUOI_DUNG, tạm bỏ qua tạo UNIQUE INDEX: ${detail}`);
        targetDb.exec('CREATE INDEX IF NOT EXISTS idx_nguoi_dung_canonical_email_lookup ON NGUOI_DUNG(canonical_email)');
    }

    targetDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_nguoi_dung_google_sub_unique ON NGUOI_DUNG(google_sub) WHERE google_sub IS NOT NULL');

    targetDb.exec(`
        CREATE TABLE IF NOT EXISTS EMAIL_VERIFICATION_CODES ${emailVerificationCodeSchema};
        CREATE INDEX IF NOT EXISTS idx_email_verif_lookup ON EMAIL_VERIFICATION_CODES(email, purpose, consumed_at, expires_at);
        CREATE INDEX IF NOT EXISTS idx_email_verif_ip_created ON EMAIL_VERIFICATION_CODES(request_ip, created_at);
    `);

    if (targetDb.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('Lỗi kiểm tra khóa ngoại sau khi nâng cấp schema xác thực email.');
    }

    return {
        addedEmailVerified: !hadEmailVerified,
        addedEmailVerifiedAt: !hadEmailVerifiedAt,
        addedCanonicalEmail: !hadCanonicalEmail,
        addedGoogleSub: !hadGoogleSub,
        backfilledUsers,
        duplicateEmails,
        emailUniqueIndexCreated,
        duplicateCanonicalEmails,
        canonicalUniqueIndexCreated
    };
}

const userSchemaMigrationResult = transaction(() => migrateUserAndVerificationSchema(db));

function hashPassword(password, saltHex = randomBytes(16).toString('hex')) {
    const derived = scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
    return { passwordHash: derived, passwordSalt: saltHex };
}

function verifyPassword(password, storedHashHex, saltHex) {
    if (typeof password !== 'string' || password.length > 128) return false;
    const derived = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
    const expected = Buffer.from(storedHashHex, 'hex');
    return derived.length === expected.length && timingSafeEqual(derived, expected);
}

transaction(() => {
    if (!db.prepare('PRAGMA table_info(LICH_PHONG)').all().some(column => column.name === 'note')) {
        db.exec('ALTER TABLE LICH_PHONG ADD COLUMN note TEXT');
    }

    const addUser = db.prepare(`
        INSERT OR IGNORE INTO NGUOI_DUNG
            (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at, email_verified, email_verified_at, canonical_email)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    const seededAt = new Date().toISOString();
    const demoUsersSeed = [
        ['demo01', 'Demo3260!', 'applicant', 'Nguyễn Văn An', 'demo01@ueh.edu.vn', '0901234561', 'Khoa Công nghệ thông tin'],
        ['demo02', 'Demo3260!', 'applicant', 'Trần Thị Bình', 'demo02@ueh.edu.vn', '0901234562', 'Lớp K48-KTPM'],
        ['canbo_demo', 'CanBo3260!', 'staff', 'Cán bộ Phòng KHĐT-KT', 'khdtkt@ueh.edu.vn', '02838295299', 'Phòng KHĐT-KT'],
        ['canbo02', 'CanBo3260!', 'staff', 'Chuyên viên Phòng KHĐT-KT 02', 'khdtkt02@ueh.edu.vn', '02838295288', 'Phòng KHĐT-KT']
    ];
    for (const [username, plainPassword, role, fullName, email, phone, unit] of demoUsersSeed) {
        const { passwordHash, passwordSalt } = hashPassword(plainPassword);
        const normEmail = email.trim().toLowerCase();
        addUser.run(username, passwordHash, passwordSalt, role, fullName, normEmail, phone, unit, seededAt, seededAt, canonicalizeEmail(normEmail));
    }

    const addRoom = db.prepare('INSERT OR IGNORE INTO PHONG VALUES (?, ?, ?, ?, ?)');
    const activateSeedRoom = db.prepare(`
        UPDATE PHONG
        SET active = 1,
            capacity = COALESCE(capacity, ?),
            room_type = COALESCE(room_type, ?)
        WHERE code = ? AND active = 0
    `);
    addRoom.run('D9-103', 1, 40, 'Phòng học', 1);
    addRoom.run('D9-104', 1, 50, 'Phòng học', 1);

    const floor2To5Rooms = [
        // Tầng 2
        ['D9-201', 50, 'Phòng học'],
        ['D9-202', 50, 'Phòng học'],
        ['D9-203', 60, 'Phòng học'],
        ['D9-204', 45, 'Phòng thực hành máy tính'],
        ['D9-205', 45, 'Phòng thực hành máy tính'],
        // Tầng 3
        ['D9-301', 50, 'Phòng học'],
        ['D9-302', 50, 'Phòng học'],
        ['D9-303', 60, 'Phòng học'],
        ['D9-304', 45, 'Phòng thực hành máy tính'],
        ['D9-305', 45, 'Phòng thực hành máy tính'],
        // Tầng 4
        ['D9-401', 40, 'Phòng học'],
        ['D9-402', 50, 'Phòng học'],
        ['D9-403', 50, 'Phòng học'],
        ['D9-404', 40, 'Phòng thực hành máy tính'],
        ['D9-405', 45, 'Phòng thực hành máy tính'],
        // Tầng 5
        ['D9-501', 60, 'Phòng học'],
        ['D9-502', 60, 'Phòng học'],
        ['D9-503', 50, 'Phòng học'],
        ['D9-504', 45, 'Phòng thực hành máy tính'],
        ['D9-505', 45, 'Phòng thực hành máy tính']
    ];
    for (const [code, capacity, roomType] of floor2To5Rooms) {
        addRoom.run(code, 1, capacity, roomType, 0);
        activateSeedRoom.run(capacity, roomType, code);
    }

    for (const group of catalog.groups) {
        if (group.name === 'Sân thể thao') continue;
        for (const { code } of group.entries) {
            addRoom.run(code, 0, null, null, 0);
        }
    }

    const addSlot = db.prepare(`
        INSERT INTO CA_SU_DUNG (code, name, start_time, end_time) VALUES (?, ?, ?, ?)
        ON CONFLICT (code) DO UPDATE SET name = excluded.name, start_time = excluded.start_time, end_time = excluded.end_time
    `);
    for (const row of STANDARD_SLOTS) addSlot.run(...row);

    const addFrame = db.prepare('INSERT OR IGNORE INTO LICH_PHONG (room_code, use_date, slot_code, status) VALUES (?, ?, ?, ?)');
    const addFrameWithNote = db.prepare('INSERT OR IGNORE INTO LICH_PHONG (room_code, use_date, slot_code, status, note) VALUES (?, ?, ?, ?, ?)');
    const tomorrow = dateFromToday(1);
    const nextDay = dateFromToday(2);
    addFrame.run('D9-103', tomorrow, 'CA_SANG', 'TRONG');
    addFrame.run('D9-103', tomorrow, 'CA_CHIEU', 'CO_LICH_CO_DINH');
    addFrame.run('D9-103', tomorrow, 'CA_TOI', 'KHONG_KHA_DUNG');
    addFrame.run('D9-104', tomorrow, 'CA_CHIEU', 'TRONG');
    addFrame.run('D9-103', nextDay, 'CA_SANG', 'TRONG');
    addFrame.run('D9-103', dateFromToday(-1), 'CA_SANG', 'TRONG');

    // Nạp sẵn lịch nền cho 20 phòng tầng 2–5 trong khung cố định 2026-12-10..2026-12-16
    const fixedDemoDates = [
        '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
        '2026-12-14', '2026-12-15', '2026-12-16'
    ];
    const seedSlots = ['CA_SANG', 'CA_CHIEU', 'CA_TOI'];

    for (let rIdx = 0; rIdx < floor2To5Rooms.length; rIdx++) {
        const [roomCode, , roomType] = floor2To5Rooms[rIdx];
        const isComputerLab = roomType.includes('máy tính');
        for (let dIdx = 0; dIdx < fixedDemoDates.length; dIdx++) {
            const useDate = fixedDemoDates[dIdx];
            for (let sIdx = 0; sIdx < seedSlots.length; sIdx++) {
                const slotCode = seedSlots[sIdx];
                const bucket = (rIdx * 7 + dIdx * 3 + sIdx) % 20;
                let status;
                let note;
                if (bucket === 19) {
                    status = 'KHONG_KHA_DUNG';
                    note = 'Bảo trì định kỳ thiết bị phòng';
                } else if (bucket >= 14) {
                    status = 'CO_LICH_CO_DINH';
                    note = 'Lịch giảng dạy chính khóa';
                } else {
                    status = 'TRONG';
                    note = isComputerLab ? 'Phòng máy mở đăng ký thực hành' : 'Mở đăng ký học bù';
                }
                addFrameWithNote.run(roomCode, useDate, slotCode, status, note);
            }
        }
    }
});

function stableHash(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function defaultRoomMeta(roomCode) {
    const h = stableHash(roomCode);
    const upper = roomCode.toUpperCase();
    const isLab = /(PM|LAB|MT)/.test(upper) || /(?:04|05)$/.test(upper) || (h % 4 === 0);
    if (isLab) {
        return {
            roomType: 'Phòng thực hành máy tính',
            capacity: h % 2 === 0 ? 45 : 40
        };
    }
    const lectureCapacities = [36, 40, 50, 55, 60, 80];
    return {
        roomType: 'Phòng học',
        capacity: lectureCapacities[h % lectureCapacities.length]
    };
}

const sampleCourses = [
    'Lịch giảng dạy chính khóa - ET3260 (Kỹ thuật phần mềm ứng dụng)',
    'Lịch giảng dạy chính khóa - IT3011 (Cấu trúc dữ liệu & Giải thuật)',
    'Lịch giảng dạy chính khóa - MI1114 (Giải tích I)',
    'Lịch giảng dạy chính khóa - EM1170 (Pháp luật đại cương)',
    'Lịch giảng dạy chính khóa - PH1110 (Vật lý đại cương I)',
    'Lịch giảng dạy chính khóa - SSH1111 (Triết học Mác - Lênin)'
];

// Bổ sung an toàn (idempotent) trạng thái hoạt động và lịch nền 29 ngày (hôm nay -> +28 ngày) cho TOÀN BỘ tòa nhà trong PHONG.
function seedAllBuildingsSchedule(daysAhead = 28) {
    const startDate = dateFromToday(0);
    const endDate = dateFromToday(daysAhead);
    const daysCount = daysAhead + 1;
    const slotCodes = ['CA_SANG', 'CA_CHIEU', 'CA_TOI'];

    // Kiểm tra nhanh bằng 2 truy vấn nhẹ (0ms): nếu toàn bộ phòng đã active và đủ khung lịch thì bỏ qua vòng lặp ngay lập tức.
    const roomSummary = db.prepare(`
        SELECT COUNT(*) AS totalRooms,
            SUM(CASE WHEN active = 0 OR capacity IS NULL OR room_type IS NULL THEN 1 ELSE 0 END) AS needsUpdate
        FROM PHONG
    `).get();
    const expectedFrames = roomSummary.totalRooms * daysCount * slotCodes.length;
    if (roomSummary.totalRooms > 0 && roomSummary.needsUpdate === 0) {
        const existingFrames = db.prepare(
            'SELECT COUNT(*) AS cnt FROM LICH_PHONG WHERE use_date BETWEEN ? AND ?'
        ).get(startDate, endDate).cnt;
        if (existingFrames >= expectedFrames) {
            return {
                skipped: true,
                roomsActivated: 0,
                framesInserted: 0,
                totalRooms: roomSummary.totalRooms,
                daysCount
            };
        }
    }

    return transaction(() => {
        const allRooms = db.prepare('SELECT code, active, capacity, room_type AS roomType FROM PHONG ORDER BY code').all();
        const activateAndFillRoom = db.prepare(`
            UPDATE PHONG
            SET active = 1,
                capacity = COALESCE(capacity, ?),
                room_type = COALESCE(room_type, ?)
            WHERE code = ?
        `);
        const insertFrameIgnore = db.prepare(`
            INSERT OR IGNORE INTO LICH_PHONG (room_code, use_date, slot_code, status, note)
            VALUES (?, ?, ?, ?, ?)
        `);

        const targetDates = [];
        for (let offset = 0; offset <= daysAhead; offset++) {
            targetDates.push(dateFromToday(offset));
        }

        let roomsActivated = 0;
        let framesInserted = 0;

        for (const room of allRooms) {
            const meta = defaultRoomMeta(room.code);
            const effectiveType = room.roomType || meta.roomType;
            if (room.active === 0 || room.capacity === null || room.roomType === null) {
                activateAndFillRoom.run(meta.capacity, meta.roomType, room.code);
                if (room.active === 0) roomsActivated++;
            }

            const isComputerLab = effectiveType.toLowerCase().includes('máy tính');
            for (const useDate of targetDates) {
                for (const slotCode of slotCodes) {
                    const h = stableHash(`${room.code}|${useDate}|${slotCode}`);
                    const bucket = h % 20;
                    let status;
                    let note;
                    if (bucket === 19) {
                        status = 'KHONG_KHA_DUNG';
                        note = 'Bảo trì định kỳ thiết bị phòng';
                    } else if (bucket >= 13) {
                        status = 'CO_LICH_CO_DINH';
                        note = sampleCourses[h % sampleCourses.length];
                    } else {
                        status = 'TRONG';
                        note = isComputerLab ? 'Phòng máy mở đăng ký thực hành' : 'Mở đăng ký sử dụng phòng';
                    }
                    const res = insertFrameIgnore.run(room.code, useDate, slotCode, status, note);
                    if (res.changes > 0) framesInserted++;
                }
            }
        }
        return { skipped: false, roomsActivated, framesInserted, totalRooms: allRooms.length, daysCount };
    });
}

seedAllBuildingsSchedule(28);

const roomDetails = db.prepare('SELECT code, active, capacity, room_type AS roomType, demo FROM PHONG');
const slotByCode = db.prepare(`
    SELECT code, name, start_time AS startTime, end_time AS endTime FROM CA_SU_DUNG WHERE code = ?
`);
const roomByCode = db.prepare('SELECT active, capacity, room_type AS roomType, demo FROM PHONG WHERE code = ?');
const activateRoom = db.prepare('UPDATE PHONG SET active = 1 WHERE code = ? AND active = 0');
const updateRoomMeta = db.prepare('UPDATE PHONG SET room_type = ?, capacity = ?, demo = 0 WHERE code = ?');
const frameStatus = db.prepare(`
    SELECT status, note FROM LICH_PHONG WHERE room_code = ? AND use_date = ? AND slot_code = ?
`);
const saveFrame = db.prepare(`
    INSERT INTO LICH_PHONG (room_code, use_date, slot_code, status, note) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (room_code, use_date, slot_code) DO UPDATE SET status = excluded.status, note = excluded.note
`);
const periods = db.prepare(`
    SELECT code, slot_code AS slotCode, period_number AS periodNumber, name, start_time AS startTime, end_time AS endTime
    FROM TIET_HOC
    ORDER BY period_number
`);
const periodByCode = db.prepare(`
    SELECT code, slot_code AS slotCode, period_number AS periodNumber, name, start_time AS startTime, end_time AS endTime
    FROM TIET_HOC
    WHERE code = ?
`);
const periodsCatalogList = periods.all();
const periodMapByCode = new Map(periodsCatalogList.map(p => [p.code, p]));
const periodsBySlotMap = new Map();
for (const p of periodsCatalogList) {
    const list = periodsBySlotMap.get(p.slotCode);
    if (list) list.push(p);
    else periodsBySlotMap.set(p.slotCode, [p]);
}

function summarizeSlotPeriods(slotCode, periodCodes, catalogList = periodsCatalogList) {
    const slotPeriods = catalogList.filter(p => p.slotCode === slotCode).sort((a, b) => a.periodNumber - b.periodNumber);
    const wantedSet = new Set(periodCodes || []);
    const matched = slotPeriods.filter(p => wantedSet.has(p.code));
    if (!matched.length) {
        return { label: '', shortLabel: '', timeRange: '', isWholeShift: false, startTime: '', endTime: '' };
    }
    const first = matched[0];
    const last = matched[matched.length - 1];
    const isWholeShift = slotPeriods.length > 0 && matched.length === slotPeriods.length;
    if (isWholeShift) {
        const timeRange = `${first.startTime}–${last.endTime}`;
        return {
            label: `Cả ca (Tiết ${first.periodNumber}–${last.periodNumber} • ${timeRange})`,
            shortLabel: `Cả ca (Tiết ${first.periodNumber}–${last.periodNumber})`,
            timeRange,
            isWholeShift: true,
            startTime: first.startTime,
            endTime: last.endTime
        };
    }

    const runs = [];
    for (const p of matched) {
        const prev = runs[runs.length - 1];
        if (prev && p.periodNumber === prev[prev.length - 1].periodNumber + 1) {
            prev.push(p);
        } else {
            runs.push([p]);
        }
    }
    const numberText = runs.map(run =>
        run.length === 1
            ? `${run[0].periodNumber}`
            : `${run[0].periodNumber}–${run[run.length - 1].periodNumber}`
    ).join(', ');
    const timeRange = runs.map(run => `${run[0].startTime}–${run[run.length - 1].endTime}`).join(', ');
    return {
        label: `Tiết ${numberText} (${timeRange})`,
        shortLabel: `Tiết ${numberText}`,
        timeRange,
        isWholeShift: false,
        startTime: first.startTime,
        endTime: last.endTime
    };
}

function groupOrderItems(items) {
    const groups = new Map();
    for (const item of items) {
        const key = `${item.roomCode}|${item.date}|${item.slotCode}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                roomCode: item.roomCode,
                date: item.date,
                slotCode: item.slotCode,
                slotName: item.slotName,
                slotStartTime: item.slotStartTime ?? item.startTime,
                slotEndTime: item.slotEndTime ?? item.endTime,
                periodCodes: []
            };
            groups.set(key, group);
        }
        if (item.periodCode) group.periodCodes.push(item.periodCode);
    }
    return [...groups.values()].map(group => {
        const summary = summarizeSlotPeriods(group.slotCode, group.periodCodes);
        return {
            ...group,
            periodLabel: summary.label,
            periodShortLabel: summary.shortLabel,
            timeRange: summary.timeRange || `${group.slotStartTime}–${group.slotEndTime}`,
            isWholeShift: summary.isWholeShift,
            startTime: summary.startTime || group.slotStartTime,
            endTime: summary.endTime || group.slotEndTime
        };
    });
}

const activeOrders = db.prepare(`
    SELECT d.code, d.user_id AS userId, d.full_name AS fullName, d.unit, d.purpose,
        d.submitted_at AS submittedAt, d.status, c.period_code AS periodCode
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.room_code = ? AND c.use_date = ? AND c.slot_code = ?
        AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
    ORDER BY d.submitted_at, d.code, c.period_code
`);
const activeOrdersByPeriod = db.prepare(`
    SELECT d.code, d.user_id AS userId, d.full_name AS fullName, d.unit, d.purpose,
        d.submitted_at AS submittedAt, d.status
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.room_code = ? AND c.use_date = ? AND c.slot_code = ? AND c.period_code = ?
        AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
    ORDER BY d.submitted_at, d.code
`);
const activePeriodOrdersOnDateStmt = db.prepare(`
    SELECT c.room_code AS roomCode, c.slot_code AS slotCode, c.period_code AS periodCode,
        d.code AS orderCode, d.user_id AS userId, d.status
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.use_date = ? AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
`);
const isReservedStatus = status => status === 'DA_DUYET' || status === 'YEU_CAU_HUY';
const orderItemsStmt = db.prepare(`
    SELECT c.room_code AS roomCode, c.use_date AS date, c.slot_code AS slotCode,
        c.period_code AS periodCode, t.period_number AS periodNumber, t.name AS periodName,
        s.name AS slotName, t.start_time AS startTime, t.end_time AS endTime,
        s.start_time AS slotStartTime, s.end_time AS slotEndTime
    FROM CHI_TIET_DON_DANG_KY c
    JOIN CA_SU_DUNG s ON s.code = c.slot_code
    JOIN TIET_HOC t ON t.code = c.period_code
    WHERE c.order_code = ?
    ORDER BY c.use_date, c.room_code, s.start_time, t.period_number
`);
const orderBaseSelect = `
    SELECT d.code, d.status, d.loai_dang_ky AS registrationType, d.user_id AS username,
        d.full_name AS fullName, d.phone, d.email, d.unit, d.purpose,
        d.submitted_at AS submittedAt, d.cancelled_by AS cancelledBy,
        d.vai_tro_nguoi_huy AS cancelledByRole, d.cancelled_at AS cancelledAt,
        d.cancellation_reason AS cancellationReason,
        d.cancel_requested_at AS cancelRequestedAt,
        d.cancel_request_reason AS cancelRequestReason,
        d.cancel_reject_note AS cancelRejectNote,
        d.reviewed_by AS reviewedBy, d.reviewed_at AS reviewedAt, d.rejection_reason AS rejectionReason,
        d.approved_order_code AS approvedOrderCode
    FROM DON_DANG_KY d
`;
function hydrateOrder(row) {
    if (!row) return null;
    const items = orderItemsStmt.all(row.code);
    const groupedItems = groupOrderItems(items);
    const firstGroup = groupedItems[0] ?? {};
    const hydrated = {
        ...row,
        roomCode: firstGroup.roomCode ?? '',
        date: firstGroup.date ?? '',
        slotCode: firstGroup.slotCode ?? '',
        slotName: firstGroup.slotName ?? '',
        startTime: firstGroup.startTime ?? '',
        endTime: firstGroup.endTime ?? '',
        periodCodes: firstGroup.periodCodes ?? [],
        periodLabel: firstGroup.periodLabel ?? '',
        groupedItems,
        items
    };
    return {
        ...hydrated,
        ...computeOrderPriority(hydrated)
    };
}
const ordersForUserRaw = db.prepare(orderBaseSelect + ' WHERE d.user_id = ? ORDER BY d.submitted_at DESC, d.code');
const orderForUserRaw = db.prepare(orderBaseSelect + ' WHERE d.user_id = ? AND d.code = ?');
const ordersForUser = {
    all: userId => ordersForUserRaw.all(userId).map(hydrateOrder)
};
const orderForUser = {
    get: (userId, code) => hydrateOrder(orderForUserRaw.get(userId, code))
};
const userPendingOrderStmt = db.prepare(`
    SELECT code, status
    FROM DON_DANG_KY
    WHERE user_id = ? AND status IN ('CHO_DUYET', 'YEU_CAU_HUY')
    ORDER BY submitted_at DESC, code DESC
    LIMIT 1
`);
// Tính theo lịch Việt Nam, rồi đổi về dạng ISO UTC đang lưu trong submitted_at.
const recordWindow = `
    WHERE d.submitted_at BETWEEN
        strftime('%Y-%m-%dT%H:%M:%fZ', $now, '+07:00', '-1 year', 'floor', '-07:00') AND $now
`;
const bookingRecordsRaw = db.prepare(`
    SELECT d.code, d.full_name AS fullName, d.submitted_at AS submittedAt, d.status,
        d.loai_dang_ky AS registrationType
    FROM DON_DANG_KY d
    ${recordWindow}
        AND ($code = '' OR d.code COLLATE NOCASE = $code)
        AND ($status = '' OR d.status = $status)
        AND (
            ($roomCode = '' AND $from = '' AND $to = '')
            OR EXISTS (
                SELECT 1 FROM CHI_TIET_DON_DANG_KY c
                WHERE c.order_code = d.code
                    AND ($roomCode = '' OR c.room_code COLLATE NOCASE = $roomCode)
                    AND ($from = '' OR c.use_date >= $from)
                    AND ($to = '' OR c.use_date <= $to)
            )
        )
    ORDER BY d.submitted_at DESC, d.code
`);
const bookingRecordByCodeRaw = db.prepare(orderBaseSelect + recordWindow + ' AND d.code COLLATE NOCASE = $code');
const emailLogsByOrder = db.prepare(`
    SELECT result, status, attempts, sent_at AS sentAt, last_error AS lastError
    FROM REVIEW_EMAIL_OUTBOX
    WHERE order_code = ?
    ORDER BY id
`);

function periodHasStarted(date, startTime, nowMs = Date.now()) {
    return Date.parse(`${date}T${startTime}:00+07:00`) <= nowMs;
}

const slotHasStarted = periodHasStarted;

function orderHasAnyStartedSlot(order) {
    const items = order.items?.length ? order.items : [{ date: order.date, startTime: order.startTime }];
    return items.some(item => item.date && item.startTime && periodHasStarted(item.date, item.startTime));
}

function listBookingRecords(filters) {
    return bookingRecordsRaw.all({ ...filters, now: new Date().toISOString() }).map(hydrateOrder);
}

function getBookingRecord(code) {
    const record = hydrateOrder(bookingRecordByCodeRaw.get({ code, now: new Date().toISOString() }));
    if (!record) return null;
    return {
        ...record,
        canCancel: record.status === 'DA_DUYET' && !orderHasAnyStartedSlot(record),
        emailLogs: emailLogsByOrder.all(record.code)
    };
}

const addOrder = db.prepare(`
    INSERT INTO DON_DANG_KY (code, user_id, loai_dang_ky, full_name, phone, email, unit, purpose, submitted_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CHO_DUYET')
`);
const maxOrderSeq = db.prepare(`
    SELECT MAX(CAST(SUBSTR(code, 3) AS INTEGER)) AS maxSeq
    FROM DON_DANG_KY
    WHERE SUBSTR(code, 1, 2) = 'DK'
        AND LENGTH(SUBSTR(code, 3)) >= 6
        AND SUBSTR(code, 3) NOT GLOB '*[^0-9]*'
`);
const addDetail = db.prepare('INSERT INTO CHI_TIET_DON_DANG_KY (order_code, room_code, use_date, slot_code, period_code) VALUES (?, ?, ?, ?, ?)');
const DAILY_CANCEL_LIMIT = 3;
const CANCEL_COOLDOWN_SECONDS = 60;

const cancelPendingOrder = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'DA_HUY', cancelled_by = ?, vai_tro_nguoi_huy = 'NGUOI_DANG_KY', cancelled_at = ?, cancellation_reason = ?
    WHERE user_id = ? AND code = ? AND status = 'CHO_DUYET'
`);
const dailySelfCancelCountStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM DON_DANG_KY
    WHERE user_id = ? AND status = 'DA_HUY' AND vai_tro_nguoi_huy = 'NGUOI_DANG_KY'
        AND cancelled_at BETWEEN ? AND ?
`);
const latestSelfCancelStmt = db.prepare(`
    SELECT cancelled_at AS cancelledAt
    FROM DON_DANG_KY
    WHERE user_id = ? AND status = 'DA_HUY' AND vai_tro_nguoi_huy = 'NGUOI_DANG_KY'
        AND cancelled_at IS NOT NULL
    ORDER BY cancelled_at DESC
    LIMIT 1
`);

function getCancelPolicyStatus(userId, nowMs = Date.now()) {
    if (!userId) {
        return {
            daily_cancel_used: 0,
            daily_cancel_limit: DAILY_CANCEL_LIMIT,
            cooldown_remaining_seconds: 0
        };
    }
    const todayVN = arrivalDate.format(new Date(nowMs));
    const dayStartIso = new Date(`${todayVN}T00:00:00+07:00`).toISOString();
    const dayEndIso = new Date(`${todayVN}T23:59:59.999+07:00`).toISOString();
    const used = dailySelfCancelCountStmt.get(userId, dayStartIso, dayEndIso)?.cnt ?? 0;

    let cooldownRemaining = 0;
    const latest = latestSelfCancelStmt.get(userId);
    if (latest?.cancelledAt) {
        const elapsedSeconds = (nowMs - Date.parse(latest.cancelledAt)) / 1000;
        if (elapsedSeconds >= 0 && elapsedSeconds < CANCEL_COOLDOWN_SECONDS) {
            cooldownRemaining = Math.ceil(CANCEL_COOLDOWN_SECONDS - elapsedSeconds);
        }
    }
    return {
        daily_cancel_used: used,
        daily_cancel_limit: DAILY_CANCEL_LIMIT,
        cooldown_remaining_seconds: cooldownRemaining
    };
}
const requestCancelStmt = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'YEU_CAU_HUY', cancel_requested_at = ?, cancel_request_reason = ?, cancel_reject_note = NULL
    WHERE user_id = ? AND code = ? AND status = 'DA_DUYET'
`);
const approveCancelRequestStmt = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'DA_HUY', cancelled_by = ?, vai_tro_nguoi_huy = 'QUAN_LY', cancelled_at = ?, cancellation_reason = ?
    WHERE code = ? AND status = 'YEU_CAU_HUY'
`);
const rejectCancelRequestStmt = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'DA_DUYET', cancel_reject_note = ?
    WHERE code = ? AND status = 'YEU_CAU_HUY'
`);
const cancelApprovedOrderStmt = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'DA_HUY', cancelled_by = ?, vai_tro_nguoi_huy = 'QUAN_LY', cancelled_at = ?, cancellation_reason = ?
    WHERE code = ? AND status = 'DA_DUYET'
`);
const frameOptions = db.prepare(`
    SELECT l.room_code AS roomCode, l.use_date AS date, l.slot_code AS slotCode, l.status
    FROM LICH_PHONG l JOIN PHONG p ON p.code = l.room_code
    WHERE p.active = 1 AND l.use_date >= ? ORDER BY l.use_date, l.room_code, l.slot_code
`);
const staffFramesQuery = db.prepare(`
    SELECT l.room_code AS roomCode, l.use_date AS date, l.slot_code AS slotCode,
        l.status AS baseStatus, l.note,
        p.capacity, p.room_type AS roomType, p.active,
        s.name AS slotName, s.start_time AS startTime, s.end_time AS endTime
    FROM LICH_PHONG l
    JOIN PHONG p ON p.code = l.room_code
    JOIN CA_SU_DUNG s ON s.code = l.slot_code
    WHERE ($date = '' AND l.use_date >= $today OR l.use_date = $date)
        AND ($slotCode = '' OR l.slot_code = $slotCode)
        AND ($roomCode = '' OR UPPER(l.room_code) LIKE '%' || UPPER($roomCode) || '%')
    ORDER BY l.use_date, l.room_code, s.start_time
`);
const slots = db.prepare('SELECT code, name, start_time AS startTime, end_time AS endTime FROM CA_SU_DUNG ORDER BY start_time');
const reviewQueueRaw = db.prepare(`
    ${orderBaseSelect}
    WHERE d.status IN ('CHO_DUYET', 'YEU_CAU_HUY')
    ORDER BY d.submitted_at, d.code
`);
const orderByCodeRaw = db.prepare(orderBaseSelect + ' WHERE d.code = ?');
const orderByCode = {
    get: code => hydrateOrder(orderByCodeRaw.get(code))
};
const overlappingPendingCodesStmt = db.prepare(`
    SELECT DISTINCT c2.order_code AS code
    FROM CHI_TIET_DON_DANG_KY c1
    JOIN CHI_TIET_DON_DANG_KY c2
        ON c2.room_code = c1.room_code
        AND c2.use_date = c1.use_date
        AND c2.slot_code = c1.slot_code
        AND c2.period_code = c1.period_code
    JOIN DON_DANG_KY d2 ON d2.code = c2.order_code
    WHERE c1.order_code = ? AND c2.order_code <> ? AND d2.status = 'CHO_DUYET'
    ORDER BY d2.submitted_at, d2.code
`);
const overlappingPendingPeriodRowsStmt = db.prepare(`
    SELECT c2.order_code AS code, c1.room_code AS roomCode, c1.use_date AS date,
        c1.slot_code AS slotCode, c1.period_code AS periodCode, s.name AS slotName
    FROM CHI_TIET_DON_DANG_KY c1
    JOIN CHI_TIET_DON_DANG_KY c2
        ON c2.room_code = c1.room_code
        AND c2.use_date = c1.use_date
        AND c2.slot_code = c1.slot_code
        AND c2.period_code = c1.period_code
    JOIN DON_DANG_KY d2 ON d2.code = c2.order_code
    JOIN CA_SU_DUNG s ON s.code = c1.slot_code
    WHERE c1.order_code = ? AND c2.order_code <> ? AND d2.status = 'CHO_DUYET'
    ORDER BY d2.submitted_at, d2.code, c1.use_date, c1.room_code, c1.period_code
`);
const setReview = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = ?, reviewed_by = ?, reviewed_at = ?, rejection_reason = ?
    WHERE code = ? AND status = 'CHO_DUYET'
`);
const rejectSingleConflictStmt = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = 'TU_CHOI', reviewed_by = 'HỆ THỐNG',
        reviewed_at = ?, rejection_reason = ?, approved_order_code = ?
    WHERE code = ? AND status = 'CHO_DUYET'
`);
const enqueueEmail = db.prepare(`
    INSERT INTO REVIEW_EMAIL_OUTBOX (order_code, result, recipient, subject, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (order_code, result) DO UPDATE SET
        recipient = excluded.recipient,
        subject = excluded.subject,
        body = excluded.body,
        created_at = excluded.created_at,
        status = 'PENDING',
        sent_at = NULL,
        last_error = NULL
`);
const claimEmail = db.prepare(`
    UPDATE REVIEW_EMAIL_OUTBOX
    SET status = 'SENDING', attempts = attempts + 1, claim_token = $token, lease_until = $lease
    WHERE id = (
        SELECT id FROM REVIEW_EMAIL_OUTBOX
        WHERE status = 'PENDING' OR (status = 'SENDING' AND lease_until <= $now)
        ORDER BY id LIMIT 1
    )
    RETURNING id, order_code AS orderCode, result, recipient, subject, body, claim_token AS token
`);
const finishEmail = db.prepare(`
    UPDATE REVIEW_EMAIL_OUTBOX
    SET status = $status, sent_at = $sentAt, last_error = $error, claim_token = NULL, lease_until = NULL
    WHERE id = $id AND status = 'SENDING' AND claim_token = $token
`);
const requeueFailedEmails = db.prepare("UPDATE REVIEW_EMAIL_OUTBOX SET status = 'PENDING' WHERE status = 'FAILED'");
const scheduleFrames = db.prepare(`
    SELECT l.room_code AS roomCode, l.slot_code AS slotCode, l.status, l.note,
        s.start_time AS startTime, s.end_time AS endTime,
        EXISTS (
            SELECT 1 FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
            WHERE c.room_code = l.room_code AND c.use_date = l.use_date AND c.slot_code = l.slot_code
                AND d.status IN ('DA_DUYET', 'YEU_CAU_HUY')
        ) AS reserved,
        EXISTS (
            SELECT 1 FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
            WHERE c.room_code = l.room_code AND c.use_date = l.use_date AND c.slot_code = l.slot_code
                AND d.status = 'CHO_DUYET'
        ) AS pending
    FROM LICH_PHONG l JOIN CA_SU_DUNG s ON s.code = l.slot_code
    WHERE l.use_date = ?
`);

const pendingWarning = 'Đã có đơn của người khác đang chờ duyệt cho khung này.';

const HIGH_PRIORITY_PHRASES = [
    'kiểm tra', 'học bù', 'giảng dạy', 'thực hành',
    'bảo vệ', 'đồ án', 'tuyển sinh', 'ôn thi', 'lớp học phần'
];
const HIGH_PRIORITY_SINGLE_WORD = /(^|[^\p{L}\p{N}])thi([^\p{L}\p{N}]|$)/u;
const MEDIUM_PRIORITY_PHRASES = [
    'hội thảo', 'seminar', 'tập huấn', 'nghiên cứu',
    'khoa', 'viện', 'bộ môn', 'họp', 'tọa đàm'
];

function getHotlineContact() {
    const staff = db.prepare("SELECT phone, email FROM NGUOI_DUNG WHERE username = 'canbo_demo'").get();
    return {
        hotlinePhone: staff?.phone || '02838295299',
        hotlineEmail: staff?.email || 'khdtkt@ueh.edu.vn'
    };
}

function getMultiRushWarning() {
    const { hotlinePhone, hotlineEmail } = getHotlineContact();
    return `Đơn đặt nhiều phòng gấp trong vòng 7 ngày (0–6 ngày) sẽ được xếp mức Đặt gấp — Ưu tiên thấp. Nếu cần xử lý khẩn, vui lòng liên hệ trực tiếp Phòng KHĐT-KT (${hotlinePhone} / ${hotlineEmail}).`;
}

function computeOrderPriority(order, previewBaseDate = null) {
    const items = Array.isArray(order.items) && order.items.length
        ? order.items
        : (order.roomCode ? [{ roomCode: order.roomCode, date: order.date }] : []);
    const distinctRooms = new Set(items.map(i => i.roomCode).filter(Boolean));
    const roomCount = distinctRooms.size || (order.roomCode ? 1 : 0);
    const isMultiRoom = order.registrationType === 'NHIEU_PHONG' || roomCount >= 2;

    const baseDate = previewBaseDate || (order.submittedAt ? toVietnamDateString(order.submittedAt) : dateFromToday(0));
    const dates = [...new Set(items.map(i => i.date).filter(Boolean))];
    const leadDaysList = dates.map(d => diffDaysVN(d, baseDate));
    const leadDaysMin = leadDaysList.length ? Math.min(...leadDaysList) : 0;
    const leadDaysMax = leadDaysList.length ? Math.max(...leadDaysList) : 0;

    const normalized = String(order.purpose || '').toLowerCase().normalize('NFC');
    const isAcademicHigh = HIGH_PRIORITY_SINGLE_WORD.test(normalized)
        || HIGH_PRIORITY_PHRASES.some(kw => normalized.includes(kw));

    if (isMultiRoom && leadDaysMin >= 7) {
        return {
            priorityTier: 5,
            priorityKey: 'MULTI_PLANNED',
            priorityLabel: 'Ưu tiên cao • Kế hoạch lớn',
            priorityShortLabel: 'Ưu tiên cao',
            priorityReason: `Đơn nhiều phòng (${roomCount} phòng) đặt trước ${leadDaysMin} ngày (≥ 7 ngày) — kế hoạch lớn được ưu tiên xét duyệt cao nhất.`,
            priorityWarning: null,
            isHighPriority: true,
            isMultiRoom: true,
            isRushMultiRoom: false,
            isFarSingleRoom: false,
            distinctRoomsCount: roomCount,
            leadDaysMin,
            leadDaysMax
        };
    }

    if (isMultiRoom && leadDaysMin < 7) {
        return {
            priorityTier: 1,
            priorityKey: 'MULTI_RUSH',
            priorityLabel: 'Đặt gấp • Ưu tiên thấp',
            priorityShortLabel: 'Đặt gấp',
            priorityReason: `Đơn nhiều phòng (${roomCount} phòng) có ngày sử dụng gần nhất cách ngày gửi ${Math.max(0, leadDaysMin)} ngày (< 7 ngày).`,
            priorityWarning: getMultiRushWarning(),
            isHighPriority: false,
            isMultiRoom: true,
            isRushMultiRoom: true,
            isFarSingleRoom: false,
            distinctRoomsCount: roomCount,
            leadDaysMin,
            leadDaysMax
        };
    }

    if (!isMultiRoom && leadDaysMax >= 7) {
        return {
            priorityTier: 2,
            priorityKey: 'SINGLE_FAR',
            priorityLabel: 'Ưu tiên thường • Đặt xa (xét sau)',
            priorityShortLabel: 'Đặt xa (xét sau)',
            priorityReason: `Đơn 1 phòng đặt xa (${leadDaysMax} ngày ≥ 7 ngày); xét sau đơn nhiều phòng và đơn gần ngày.`,
            priorityWarning: MSG_SINGLE_FAR_WARNING,
            isHighPriority: false,
            isMultiRoom: false,
            isRushMultiRoom: false,
            isFarSingleRoom: true,
            distinctRoomsCount: roomCount,
            leadDaysMin,
            leadDaysMax
        };
    }

    if (isAcademicHigh) {
        return {
            priorityTier: 4,
            priorityKey: 'SINGLE_NEAR_ACADEMIC',
            priorityLabel: 'Ưu tiên thường • Học bù/Thi cử',
            priorityShortLabel: 'Học bù/Thi cử',
            priorityReason: 'Đơn 1 phòng trong tuần (0–6 ngày) phục vụ đào tạo, học bù hoặc thi cử.',
            priorityWarning: null,
            isHighPriority: false,
            isMultiRoom: false,
            isRushMultiRoom: false,
            isFarSingleRoom: false,
            distinctRoomsCount: roomCount,
            leadDaysMin,
            leadDaysMax
        };
    }

    return {
        priorityTier: 3,
        priorityKey: 'SINGLE_NEAR_STANDARD',
        priorityLabel: 'Ưu tiên thường',
        priorityShortLabel: 'Ưu tiên thường',
        priorityReason: 'Đơn 1 phòng trong tuần (0–6 ngày) theo thứ tự gửi FIFO.',
        priorityWarning: null,
        isHighPriority: false,
        isMultiRoom: false,
        isRushMultiRoom: false,
        isFarSingleRoom: false,
        distinctRoomsCount: roomCount,
        leadDaysMin,
        leadDaysMax
    };
}

const classifyOrderPriority = computeOrderPriority;

function comparePriorityThenFifo(a, b) {
    const tierDiff = (b.priorityTier ?? 0) - (a.priorityTier ?? 0);
    if (tierDiff !== 0) return tierDiff;
    const timeDiff = Date.parse(a.submittedAt) - Date.parse(b.submittedAt);
    if (timeDiff !== 0) return timeDiff;
    return String(a.code).localeCompare(String(b.code), 'en', { numeric: true });
}

function listReviewQueue() {
    const enriched = reviewQueueRaw.all().map(raw => {
        const order = hydrateOrder(raw);
        const conflictCount = order.status === 'CHO_DUYET'
            ? overlappingPendingCodesStmt.all(order.code, order.code).length
            : 0;
        return {
            ...order,
            ...classifyOrderPriority(order),
            conflictCount,
            expired: orderHasAnyStartedSlot(order)
        };
    });

    const cancelReqs = enriched
        .filter(o => o.status === 'YEU_CAU_HUY')
        .sort((a, b) => Date.parse(a.cancelRequestedAt || a.submittedAt) - Date.parse(b.cancelRequestedAt || b.submittedAt));
    const pending = enriched
        .filter(o => o.status === 'CHO_DUYET')
        .sort(comparePriorityThenFifo);

    return [...cancelReqs, ...pending];
}

function getStaffRoomSchedule({ date = '', slotCode = '', roomCode = '' } = {}) {
    const frames = staffFramesQuery.all({ date, slotCode, roomCode, today: dateFromToday(0) });
    return frames.map(frame => {
        const orders = activeOrders.all(frame.roomCode, frame.date, frame.slotCode);
        const approved = orders.find(order => isReservedStatus(order.status)) ?? null;
        const pendingOrders = orders
            .filter(order => order.status === 'CHO_DUYET')
            .map(({ code, fullName, unit, submittedAt }) => ({ code, fullName, unit, submittedAt }));

        let displayStatus = 'Trống';
        if (approved || frame.baseStatus === 'CO_LICH_CO_DINH') {
            displayStatus = 'Đã có lịch';
        } else if (frame.baseStatus === 'KHONG_KHA_DUNG') {
            displayStatus = 'Không khả dụng';
        } else if (pendingOrders.length > 0) {
            displayStatus = 'Có yêu cầu chờ duyệt';
        }

        return {
            ...frame,
            displayStatus,
            expired: slotHasStarted(frame.date, frame.startTime),
            approvedOrder: approved
                ? { code: approved.code, fullName: approved.fullName, unit: approved.unit, purpose: approved.purpose }
                : null,
            pendingOrders
        };
    });
}

function importSchedule(rows, validationErrors) {
    return transaction(() => {
        const errors = [...validationErrors];
        const warnings = [];
        const changes = [];
        const roomsToActivate = new Set();
        const roomUpdates = new Map();
        const counts = { added: 0, updated: 0, unchanged: 0, roomsUpdated: 0 };
        let hasConflict = false;

        for (const { sheet, row, roomCode, date, slotCode, status, roomType, capacity, note } of rows) {
            const room = roomByCode.get(roomCode);
            const roomExists = Boolean(room);
            const slotExists = Boolean(slotByCode.get(slotCode));
            if (!roomExists) errors.push({ sheet, row, message: `Mã phòng ${roomCode} không tồn tại.` });
            if (!slotExists) errors.push({ sheet, row, message: `Mã ca ${slotCode} không tồn tại.` });
            if (!roomExists || !slotExists) continue;

            const key = [roomCode, date, slotCode];
            const orders = activeOrders.all(...key);
            const approvedRows = orders.filter(order => isReservedStatus(order.status));
            if (status !== 'TRONG' && approvedRows.length > 0) {
                const byCode = new Map();
                for (const rowOrder of approvedRows) {
                    const list = byCode.get(rowOrder.code) ?? [];
                    if (rowOrder.periodCode) list.push(rowOrder.periodCode);
                    byCode.set(rowOrder.code, list);
                }
                const conflictDetails = [...byCode.entries()].map(([orderCode, pCodes]) => {
                    const sum = summarizeSlotPeriods(slotCode, pCodes);
                    return sum.label ? `${orderCode} (${sum.label})` : orderCode;
                }).join(', ');
                errors.push({
                    sheet,
                    row,
                    message: `Khung đã có đơn được duyệt (${conflictDetails}). Không được ghi đè; chỉ được nhập TRONG hoặc hủy đơn đã duyệt trước.`
                });
                hasConflict = true;
                continue;
            }

            if (status !== 'TRONG') {
                const pendingCodes = new Set(orders.filter(order => order.status === 'CHO_DUYET').map(order => order.code));
                if (pendingCodes.size > 0) {
                    warnings.push({
                        sheet,
                        row,
                        message: `Khung ${roomCode} (${date}, ${slotCode}) đang có ${pendingCodes.size} đơn chờ duyệt; sau khi cập nhật trạng thái này, các đơn chờ sẽ không thể duyệt.`
                    });
                }
            } else if (room.active === 0) {
                roomsToActivate.add(roomCode);
            }

            if (roomType !== undefined || capacity !== undefined) {
                const meta = roomUpdates.get(roomCode) ?? {};
                if (roomType !== undefined) meta.roomType = roomType;
                if (capacity !== undefined) meta.capacity = capacity;
                roomUpdates.set(roomCode, meta);
            }

            const existing = frameStatus.get(...key);
            const nextNote = note === undefined ? existing?.note ?? null : note;
            if (existing?.status === status && existing.note === nextNote) {
                counts.unchanged++;
                continue;
            }
            counts[existing ? 'updated' : 'added']++;
            changes.push([...key, status, nextNote]);
        }

        if (errors.length) return { errors, hasConflict };

        for (const roomCode of roomsToActivate) activateRoom.run(roomCode);
        for (const [roomCode, meta] of roomUpdates) {
            const current = roomByCode.get(roomCode);
            const nextRoomType = meta.roomType !== undefined ? meta.roomType : current.roomType;
            const nextCapacity = meta.capacity !== undefined ? meta.capacity : current.capacity;
            if (nextRoomType !== current.roomType || nextCapacity !== current.capacity || current.demo === 1) {
                updateRoomMeta.run(nextRoomType, nextCapacity, roomCode);
                counts.roomsUpdated++;
            }
        }
        for (const values of changes) saveFrame.run(...values);
        return { counts, warnings };
    });
}

function getMinAdvanceDays() {
    const raw = Number(process.env.MIN_ADVANCE_DAYS || 0);
    return Number.isInteger(raw) && raw > 0 ? raw : 0;
}

function addWorkingDays(isoDate, workingDays) {
    if (workingDays <= 0) return isoDate;
    const cursor = new Date(`${isoDate}T00:00:00Z`);
    let added = 0;
    while (added < workingDays) {
        cursor.setUTCDate(cursor.getUTCDate() + 1);
        const dayOfWeek = cursor.getUTCDay();
        if (dayOfWeek !== 0 && dayOfWeek !== 6) {
            added++;
        }
    }
    return cursor.toISOString().slice(0, 10);
}

const activeOrdersFromDateStmt = db.prepare(`
    SELECT c.room_code AS roomCode, c.use_date AS date, c.slot_code AS slotCode,
        c.period_code AS periodCode, d.code AS orderCode, d.user_id AS userId, d.status
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.use_date >= ? AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
`);

function getDailyPeriodOrders(date) {
    const map = new Map();
    for (const row of activePeriodOrdersOnDateStmt.all(date)) {
        const key = `${row.roomCode}|${row.slotCode}|${row.periodCode}`;
        const list = map.get(key);
        if (list) list.push(row);
        else map.set(key, [row]);
    }
    return map;
}

function computeSlotPeriodSummary(roomActive, date, slot, frame, periodOrdersMap, nowMs = Date.now()) {
    const slotPeriods = periodsBySlotMap.get(slot.code) ?? [];
    const totalPeriods = slotPeriods.length;

    if (!frame) {
        const periodStatuses = slotPeriods.map(p => {
            const hasStarted = periodHasStarted(date, p.startTime, nowMs);
            return {
                code: p.code,
                name: p.name,
                periodNumber: p.periodNumber,
                startTime: p.startTime,
                endTime: p.endTime,
                hasStarted,
                status: 'Chưa mở lịch',
                pendingCount: 0,
                note: null,
                bookable: false,
                occupiedByApproved: false
            };
        });
        return {
            status: 'Chưa mở lịch',
            note: null,
            reserved: false,
            pending: false,
            expired: periodStatuses.every(p => p.hasStarted),
            hasStarted: periodStatuses.every(p => p.hasStarted),
            canBook: false,
            bookableWholeShift: false,
            totalPeriods,
            bookedPeriodsCount: 0,
            availablePeriodsCount: 0,
            pendingPeriodsCount: 0,
            periodStatuses
        };
    }

    let bookedCount = 0;
    let pendingFreeCount = 0;
    let availableCount = 0;
    let startedCount = 0;

    const periodStatuses = slotPeriods.map(p => {
        const hasStarted = periodHasStarted(date, p.startTime, nowMs);
        if (hasStarted) startedCount++;

        const orders = periodOrdersMap.get(`${frame.roomCode}|${slot.code}|${p.code}`) ?? [];
        const occupiedByApproved = orders.some(o => isReservedStatus(o.status));
        const pendingOrders = orders.filter(o => o.status === 'CHO_DUYET');
        const pendingCount = new Set(pendingOrders.map(o => o.orderCode)).size;

        let status;
        let bookable = false;
        let note = frame.note ?? null;

        if (frame.status === 'CO_LICH_CO_DINH') {
            status = 'Đã có lịch';
            note = frame.note || 'Lịch cố định';
        } else if (frame.status === 'KHONG_KHA_DUNG') {
            status = 'Không khả dụng';
            note = frame.note || 'Không khả dụng';
        } else if (occupiedByApproved) {
            status = 'Đã có lịch';
            note = 'Đã có đơn được duyệt';
            bookedCount++;
        } else if (pendingCount > 0) {
            status = 'Có yêu cầu chờ duyệt';
            note = `${pendingCount} đơn chờ duyệt`;
            bookable = Boolean(roomActive && !hasStarted);
            if (!hasStarted) {
                pendingFreeCount++;
                availableCount++;
            }
        } else {
            status = 'Trống';
            bookable = Boolean(roomActive && !hasStarted);
            if (!hasStarted) availableCount++;
        }

        return {
            code: p.code,
            name: p.name,
            periodNumber: p.periodNumber,
            startTime: p.startTime,
            endTime: p.endTime,
            hasStarted,
            status,
            pendingCount,
            note,
            bookable,
            occupiedByApproved: Boolean(occupiedByApproved || frame.status === 'CO_LICH_CO_DINH')
        };
    });

    let slotStatus;
    let bookableWholeShift = false;
    let hasStarted = false;
    let note = frame.note ?? null;

    if (frame.status === 'CO_LICH_CO_DINH') {
        slotStatus = 'Đã có lịch';
        note = frame.note || 'Lịch cố định';
    } else if (frame.status === 'KHONG_KHA_DUNG') {
        slotStatus = 'Không khả dụng';
        note = frame.note || 'Không khả dụng';
    } else if (bookedCount === totalPeriods) {
        slotStatus = 'Đã có lịch';
        note = 'Đã có đơn được duyệt cả ca';
    } else if (availableCount === 0) {
        slotStatus = 'Trống';
        hasStarted = true;
        note = 'Các tiết còn trống đã quá giờ bắt đầu';
    } else if (bookedCount === 0 && pendingFreeCount === 0 && startedCount === 0) {
        slotStatus = 'Trống';
        bookableWholeShift = Boolean(roomActive);
    } else if (bookedCount === 0 && pendingFreeCount > 0 && startedCount === 0) {
        slotStatus = 'Có yêu cầu chờ duyệt';
        bookableWholeShift = Boolean(roomActive);
        note = `${pendingFreeCount}/${totalPeriods} tiết đang có đơn chờ duyệt`;
    } else {
        slotStatus = `Còn trống ${availableCount}/${totalPeriods} tiết`;
        bookableWholeShift = false;
        note = pendingFreeCount > 0
            ? `Còn ${availableCount}/${totalPeriods} tiết có thể đặt (${pendingFreeCount} tiết đang có đơn chờ) — mở mũi tên để chọn tiết.`
            : `Còn ${availableCount}/${totalPeriods} tiết trống — mở mũi tên để chọn từng tiết.`;
    }

    return {
        status: slotStatus,
        note,
        reserved: Boolean(frame.status === 'CO_LICH_CO_DINH' || bookedCount === totalPeriods),
        pending: pendingFreeCount > 0,
        expired: hasStarted,
        hasStarted,
        canBook: bookableWholeShift,
        bookableWholeShift,
        totalPeriods,
        bookedPeriodsCount: bookedCount,
        availablePeriodsCount: availableCount,
        pendingPeriodsCount: pendingFreeCount,
        periodStatuses
    };
}

function getOptions(userId) {
    const slotList = slots.all();
    const slotStartByCode = new Map(slotList.map(slot => [slot.code, slot.startTime]));
    const today = dateFromToday(0);
    const minAdvanceDays = getMinAdvanceDays();
    const minAllowedDate = minAdvanceDays > 0 ? addWorkingDays(today, minAdvanceDays) : null;
    const blockingPendingOrder = userId ? (userPendingOrderStmt.get(userId) ?? null) : null;
    const cancelPolicy = getCancelPolicyStatus(userId);

    const ordersByFrame = new Map();
    for (const row of activeOrdersFromDateStmt.all(today)) {
        const key = `${row.roomCode}|${row.date}|${row.slotCode}`;
        const list = ordersByFrame.get(key);
        if (list) list.push(row);
        else ordersByFrame.set(key, [row]);
    }

    const lastPeriodStartedToday = periodHasStarted(today, '19:30');
    const singleNearDefaultDate = lastPeriodStartedToday ? dateFromToday(1) : today;
    const { hotlinePhone, hotlineEmail } = getHotlineContact();

    return {
        today,
        singleNearDefaultDate,
        singleNearMaxDate: dateFromToday(6),
        multiPlannedMinDate: dateFromToday(7),
        maxScheduleDate: dateFromToday(28),
        singleRoomMaxDate: dateFromToday(6),
        multiRoomMinDate: dateFromToday(7),
        hotlinePhone,
        hotlineEmail,
        minAdvanceDays,
        minAllowedDate,
        blockingPendingOrder,
        ...cancelPolicy,
        rooms: roomDetails.all().filter(room => room.active),
        slots: slotList,
        periods: periodsCatalogList,
        frames: frameOptions.all(today).map(frame => {
            const orders = ordersByFrame.get(`${frame.roomCode}|${frame.date}|${frame.slotCode}`) ?? [];
            const slotPeriods = periodsBySlotMap.get(frame.slotCode) ?? [];
            const reservedPeriods = new Set(orders.filter(o => isReservedStatus(o.status)).map(o => o.periodCode));
            const reserved = slotPeriods.length > 0 && reservedPeriods.size >= slotPeriods.length;
            const pending = orders.some(order => order.status === 'CHO_DUYET' && order.userId !== userId);
            const startTime = slotStartByCode.get(frame.slotCode);
            const expired = startTime ? periodHasStarted(frame.date, startTime) : false;
            const tooSoon = Boolean(minAllowedDate && frame.date < minAllowedDate);
            return { ...frame, reserved, expired, tooSoon, warning: pending ? pendingWarning : null };
        })
    };
}

function unavailableFrame({ roomCode, date, slotCode, periodCode }) {
    if (roomByCode.get(roomCode)?.active !== 1) return 'Phòng không hoạt động.';

    const slot = slotByCode.get(slotCode);
    if (!slot) return 'Ca sử dụng không hợp lệ.';

    let checkStartTime = slot.startTime;
    if (periodCode) {
        const period = periodMapByCode.get(periodCode);
        if (!period || period.slotCode !== slotCode) {
            return `Tiết ${periodCode} không thuộc ${slot.name}.`;
        }
        checkStartTime = period.startTime;
    }

    if (periodHasStarted(date, checkStartTime)) return 'Ca sử dụng đã bắt đầu.';

    const frame = frameStatus.get(roomCode, date, slotCode);
    if (!frame) return 'Khung phòng, ngày và ca này chưa mở.';
    if (frame.status === 'CO_LICH_CO_DINH') return 'Phòng đã có lịch cố định trong ca này.';
    if (frame.status !== 'TRONG') return 'Khung phòng này không khả dụng.';
    return null;
}

function expandRequestedItems(data) {
    const rawItems = Array.isArray(data.items) && data.items.length
        ? data.items
        : [{
            roomCode: data.roomCode,
            date: data.date,
            slotCode: data.slotCode,
            periodCode: data.periodCode,
            periodCodes: data.periodCodes
        }];

    const expanded = [];
    const uniqueMap = new Map();

    for (const raw of rawItems) {
        const slot = slotByCode.get(raw.slotCode);
        if (!slot) return { error: 'Ca sử dụng không hợp lệ.' };

        let targetPeriodCodes;
        if (Array.isArray(raw.periodCodes) && raw.periodCodes.length) {
            targetPeriodCodes = raw.periodCodes;
        } else if (typeof raw.periodCode === 'string' && raw.periodCode.trim()) {
            targetPeriodCodes = [raw.periodCode.trim()];
        } else {
            // Tương thích ngược: không truyền tiết -> bung sang toàn bộ tiết của ca
            targetPeriodCodes = (periodsBySlotMap.get(raw.slotCode) ?? []).map(p => p.code);
        }

        for (const rawPeriodCode of targetPeriodCodes) {
            const pCode = typeof rawPeriodCode === 'string' ? rawPeriodCode.trim().toUpperCase() : '';
            const period = periodMapByCode.get(pCode);
            if (!period || period.slotCode !== raw.slotCode) {
                return { error: `Mã tiết ${rawPeriodCode || '(trống)'} không hợp lệ hoặc không thuộc ${slot.name}.` };
            }
            const key = `${raw.roomCode}|${raw.date}|${raw.slotCode}|${period.code}`;
            if (!uniqueMap.has(key)) {
                const entry = {
                    roomCode: raw.roomCode,
                    date: raw.date,
                    slotCode: raw.slotCode,
                    periodCode: period.code,
                    periodName: period.name,
                    startTime: period.startTime,
                    endTime: period.endTime
                };
                uniqueMap.set(key, entry);
                expanded.push(entry);
            }
        }
    }

    return { items: expanded };
}

const MSG_EMAIL_NOT_VERIFIED = 'Tài khoản của bạn chưa xác thực email. Vui lòng hoàn tất xác thực email trước khi đăng ký mượn phòng.';
const verifiedEmailPattern = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/u;
const userAccountForOrderStmt = db.prepare(`
    SELECT username, role, email, email_verified AS emailVerified
    FROM NGUOI_DUNG
    WHERE username = ?
`);

function createOrder(userId, data) {
    return transaction(() => {
        const account = userAccountForOrderStmt.get(userId);
        if (!account) {
            return { status: 401, error: 'Tài khoản không tồn tại hoặc phiên đăng nhập đã hết hạn.' };
        }
        if (Number(account.emailVerified) !== 1) {
            return { status: 403, errorCode: 'EMAIL_NOT_VERIFIED', error: MSG_EMAIL_NOT_VERIFIED };
        }
        const verifiedEmail = typeof account.email === 'string' ? account.email.trim().toLowerCase() : '';
        if (!verifiedEmail || !verifiedEmailPattern.test(verifiedEmail)) {
            return { status: 400, error: 'Email gắn với tài khoản không hợp lệ. Vui lòng cập nhật hoặc liên hệ Phòng KHĐT-KT.' };
        }

        const { fullName, phone, unit, purpose } = data;
        const expandedResult = expandRequestedItems(data);
        if (expandedResult.error) return { status: 400, error: expandedResult.error };
        const items = expandedResult.items;

        if (!items.length) {
            return { status: 400, error: 'Vui lòng chọn ít nhất một khung phòng, ngày và tiết sử dụng.' };
        }
        if (items.length > 120) {
            return { status: 400, error: 'Mỗi đơn chỉ được đăng ký tối đa 120 tiết.' };
        }

        const today = dateFromToday(0);
        const minAdvanceDays = getMinAdvanceDays();
        const minAllowedDate = minAdvanceDays > 0 ? addWorkingDays(today, minAdvanceDays) : null;
        const pendingConflictPeriods = [];
        const distinctRooms = new Set(items.map(item => item.roomCode));
        const requestedMode = typeof data.bookingMode === 'string' ? data.bookingMode.trim().toUpperCase() : '';

        // Ngăn lách chế độ Nhiều phòng khi chỉ chọn 1 phòng; vẫn cho phép ngoại lệ ngày theo phân tầng 5 bậc
        if (distinctRooms.size === 1 && requestedMode === 'NHIEU_PHONG') {
            return { status: 400, error: MSG_MULTI_ROOM_MIN };
        }

        for (const item of items) {
            const error = unavailableFrame(item);
            if (error) {
                return { error: items.length > 1 && distinctRooms.size > 1 ? `${item.roomCode} (${item.date}, ${item.periodName}): ${error}` : error };
            }
            if (minAllowedDate && item.date < minAllowedDate) {
                return {
                    error: `Yêu cầu đăng ký phòng trực tuyến phải gửi trước ít nhất ${minAdvanceDays} ngày làm việc. Trường hợp phát sinh gấp, vui lòng liên hệ trực tiếp Phòng KHĐT-KT qua điện thoại hoặc email.`
                };
            }
            const orders = activeOrdersByPeriod.all(item.roomCode, item.date, item.slotCode, item.periodCode);
            if (orders.some(order => isReservedStatus(order.status))) {
                return {
                    error: `Khung ${item.roomCode} (${item.date.split('-').reverse().join('/')}, ${item.periodName}) đã có đơn được duyệt.`
                };
            }
            if (orders.some(order => order.userId === userId)) {
                return { error: 'Bạn đã có đơn chờ duyệt cho cùng phòng, ngày và ca.' };
            }
            if (orders.length > 0) {
                pendingConflictPeriods.push(`${item.roomCode} (${item.periodName})`);
            }
        }

        // Cơ chế chống spam 1: mỗi tài khoản chỉ được có tối đa 1 đơn đang chờ xử lý (CHO_DUYET hoặc YEU_CAU_HUY)
        const existingPending = userPendingOrderStmt.get(userId);
        if (existingPending) {
            const pendingLabel = existingPending.status === 'YEU_CAU_HUY' ? 'Chờ duyệt hủy' : 'Chờ duyệt';
            return {
                status: 409,
                error: `Bạn đang có đơn ${existingPending.code} ở trạng thái ${pendingLabel}. Vui lòng chờ cán bộ xét duyệt (Đã duyệt hoặc Từ chối) trước khi đăng ký lượt tiếp theo.`
            };
        }

        // Cơ chế chống spam 2: Cooldown 60 giây sau khi người đăng ký tự hủy đơn CHO_DUYET
        const cancelPolicy = getCancelPolicyStatus(userId);
        if (cancelPolicy.cooldown_remaining_seconds > 0) {
            return {
                status: 429,
                cooldown_remaining_seconds: cancelPolicy.cooldown_remaining_seconds,
                error: `Bạn vừa tự hủy một đơn đăng ký. Vui lòng đợi ${cancelPolicy.cooldown_remaining_seconds} giây nữa trước khi gửi yêu cầu đăng ký mới.`
            };
        }

        const nextSeq = Math.max(101, (maxOrderSeq.get()?.maxSeq ?? 100) + 1);
        const code = `DK${String(nextSeq).padStart(6, '0')}`;
        const registrationType = distinctRooms.size > 1 ? 'NHIEU_PHONG' : 'MOT_PHONG';
        // Ép email liên hệ luôn bằng email đã xác thực trong NGUOI_DUNG, bỏ qua mọi giá trị client gửi lên
        const normalizedEmail = verifiedEmail;
        addOrder.run(code, userId, registrationType, fullName, phone, normalizedEmail, unit, purpose, new Date().toISOString());
        for (const item of items) {
            addDetail.run(code, item.roomCode, item.date, item.slotCode, item.periodCode);
        }
        const order = queueReviewResult(orderForUser.get(userId, code), 'CHO_DUYET');
        const warning = pendingConflictPeriods.length > 0
            ? `${pendingWarning} (Trùng chờ duyệt: ${pendingConflictPeriods.slice(0, 6).join(', ')}${pendingConflictPeriods.length > 6 ? '…' : ''})`
            : null;
        return {
            order,
            warning,
            priorityTier: order.priorityTier,
            priorityKey: order.priorityKey,
            priorityLabel: order.priorityLabel,
            priorityReason: order.priorityReason,
            priorityWarning: order.priorityWarning,
            isHighPriority: order.isHighPriority,
            isRushMultiRoom: order.isRushMultiRoom,
            isFarSingleRoom: order.isFarSingleRoom,
            leadDaysMin: order.leadDaysMin,
            leadDaysMax: order.leadDaysMax
        };
    });
}

function cancelOrder(userId, code, reason = '') {
    return transaction(() => {
        const order = orderForUser.get(userId, code);
        if (!order) return { status: 404, error: 'Không tìm thấy đơn.' };
        if (order.status !== 'CHO_DUYET') {
            return { status: 409, error: 'Chỉ hủy được đơn đang chờ duyệt.' };
        }
        if (orderHasAnyStartedSlot(order)) {
            return { status: 409, error: 'Không thể tự hủy vì ca sử dụng đã bắt đầu.' };
        }

        const policyBefore = getCancelPolicyStatus(userId);
        if (policyBefore.daily_cancel_used >= DAILY_CANCEL_LIMIT) {
            return {
                status: 429,
                error: 'Bạn đã vượt quá số lần tự hủy đơn trong ngày (tối đa 3 lần). Vui lòng liên hệ Phòng KHĐT-KT nếu cần hỗ trợ.'
            };
        }

        const now = new Date().toISOString();
        const cancelReason = (typeof reason === 'string' && reason.trim())
            ? reason.trim().slice(0, 500)
            : 'Người đăng ký tự hủy yêu cầu đang chờ duyệt';
        const cancelledByName = order.fullName || userId;
        const changed = cancelPendingOrder.run(cancelledByName, now, cancelReason, userId, code);
        if (!changed.changes) return { status: 409, error: 'Chỉ hủy được đơn đang chờ duyệt.' };

        // Cấp 1: Không tạo email/webhook thông báo cho cán bộ khi người dùng tự hủy đơn CHO_DUYET
        const updatedOrder = orderForUser.get(userId, code);
        return {
            order: updatedOrder,
            ...getCancelPolicyStatus(userId)
        };
    });
}

function requestCancelApprovedOrder(userId, code, reason) {
    return transaction(() => {
        const order = orderForUser.get(userId, code);
        if (!order) return { status: 404, error: 'Không tìm thấy đơn.' };
        if (order.status !== 'DA_DUYET') {
            return { status: 409, error: 'Chỉ có thể gửi yêu cầu hủy đối với đơn đang ở trạng thái Đã duyệt.' };
        }
        if (orderHasAnyStartedSlot(order)) {
            return { status: 409, error: 'Không thể yêu cầu hủy vì ca sử dụng đã bắt đầu.' };
        }
        const now = new Date().toISOString();
        const changed = requestCancelStmt.run(now, reason, userId, code);
        if (!changed.changes) {
            return { status: 409, error: 'Đơn không còn ở trạng thái Đã duyệt.' };
        }
        const updated = queueReviewResult(orderForUser.get(userId, code), 'YEU_CAU_HUY');
        return { order: updated };
    });
}

function getReview(code) {
    const order = orderByCode.get(code);
    if (!order) return null;

    const items = order.items?.length ? order.items : [{ roomCode: order.roomCode, date: order.date, slotCode: order.slotCode, startTime: order.startTime }];
    let blockReason = null;
    let firstFrame = null;
    let approvedHit = null;
    let hasPending = false;

    for (const item of items) {
        const frame = frameStatus.get(item.roomCode, item.date, item.slotCode);
        if (!firstFrame) firstFrame = frame;
        const orders = item.periodCode
            ? activeOrdersByPeriod.all(item.roomCode, item.date, item.slotCode, item.periodCode)
            : activeOrders.all(item.roomCode, item.date, item.slotCode);
        const approved = orders.find(o => isReservedStatus(o.status) && o.code !== order.code) ?? null;
        if (orders.some(o => o.status === 'CHO_DUYET')) hasPending = true;
        if (!approvedHit && approved) approvedHit = approved;

        if (!blockReason && order.status === 'CHO_DUYET') {
            const unavail = unavailableFrame(item);
            if (unavail) {
                blockReason = items.length > 1 ? `${item.roomCode} (${item.date}, ${item.periodName || item.slotCode}): ${unavail}` : unavail;
            } else if (approved) {
                blockReason = `Khung ${item.roomCode} (${item.date}, ${item.periodName || item.slotCode}) đã có đơn được duyệt (${approved.code}).`;
            }
        }
    }

    let displayStatus = 'Trống';
    if (order.status === 'YEU_CAU_HUY') {
        displayStatus = 'Chờ duyệt hủy';
    } else if (approvedHit || firstFrame?.status === 'CO_LICH_CO_DINH') {
        displayStatus = 'Đã có lịch';
    } else if (firstFrame?.status === 'KHONG_KHA_DUNG') {
        displayStatus = 'Không khả dụng';
    } else if (!firstFrame) {
        displayStatus = 'Chưa mở lịch';
    } else if (hasPending) {
        displayStatus = 'Có yêu cầu chờ duyệt';
    }

    const overlapRows = order.status === 'CHO_DUYET'
        ? overlappingPendingPeriodRowsStmt.all(code, code)
        : [];
    const overlapByCode = new Map();
    for (const row of overlapRows) {
        const bySlot = overlapByCode.get(row.code) ?? new Map();
        const slotKey = `${row.roomCode}|${row.date}|${row.slotCode}|${row.slotName}`;
        const pList = bySlot.get(slotKey) ?? [];
        pList.push(row.periodCode);
        bySlot.set(slotKey, pList);
        overlapByCode.set(row.code, bySlot);
    }

    const conflictCodes = order.status === 'CHO_DUYET'
        ? overlappingPendingCodesStmt.all(code, code).map(r => r.code)
        : [];
    const conflicts = conflictCodes.map(c => {
        const conflictOrder = orderByCode.get(c);
        if (!conflictOrder) return null;
        const bySlot = overlapByCode.get(c);
        const parts = [];
        if (bySlot) {
            for (const [slotKey, pCodes] of bySlot.entries()) {
                const [roomCode, , slotCode, slotName] = slotKey.split('|');
                const sum = summarizeSlotPeriods(slotCode, pCodes);
                parts.push(`${roomCode} • ${slotName} • ${sum.label}`);
            }
        }
        return {
            ...conflictOrder,
            ...classifyOrderPriority(conflictOrder),
            overlapSummary: parts.join('; ')
        };
    }).filter(Boolean).sort(comparePriorityThenFifo);

    const canProcessCancel = order.status === 'YEU_CAU_HUY' && !orderHasAnyStartedSlot(order);

    return {
        order: { ...order, ...classifyOrderPriority(order) },
        conflicts,
        frameCheck: {
            baseStatus: firstFrame?.status ?? null,
            note: firstFrame?.note ?? null,
            displayStatus,
            approvedOrder: approvedHit
                ? { code: approvedHit.code, fullName: approvedHit.fullName, unit: approvedHit.unit }
                : null,
            canApprove: order.status === 'CHO_DUYET' && !blockReason,
            canProcessCancel,
            blockReason
        }
    };
}

function formatOrderEmail(order, eventType = order.status) {
    const labels = {
        CHO_DUYET: 'Chờ duyệt',
        DA_DUYET: 'Đã duyệt',
        TU_CHOI: 'Từ chối',
        YEU_CAU_HUY: 'Chờ duyệt hủy',
        TU_CHOI_HUY: 'Đã duyệt (Từ chối yêu cầu hủy)',
        DA_HUY: 'Đã hủy'
    };
    const label = labels[eventType] ?? eventType;
    const grouped = order.groupedItems?.length
        ? order.groupedItems
        : [{
            roomCode: order.roomCode,
            date: order.date,
            slotCode: order.slotCode,
            slotName: order.slotName,
            startTime: order.startTime,
            endTime: order.endTime,
            periodLabel: order.periodLabel || `${order.startTime}–${order.endTime}`
        }];

    let subject = `${label} đơn ${order.code}`;
    let heading = 'Kết quả xét duyệt yêu cầu sử dụng phòng';
    let extraNote = null;

    if (eventType === 'CHO_DUYET') {
        subject = `Xác nhận tiếp nhận đơn ${order.code}`;
        heading = 'Xác nhận tiếp nhận yêu cầu đăng ký sử dụng phòng';
        extraNote = 'Hệ thống đã tiếp nhận yêu cầu đăng ký của bạn. Yêu cầu đang chờ Phòng KHĐT-KT xét duyệt.';
    } else if (eventType === 'YEU_CAU_HUY') {
        subject = `Tiếp nhận yêu cầu hủy đơn ${order.code}`;
        heading = 'Xác nhận tiếp nhận yêu cầu hủy phòng đã duyệt';
        extraNote = 'Hệ thống đã tiếp nhận yêu cầu hủy phòng của bạn. Khung phòng sẽ được giữ nguyên cho đến khi Phòng KHĐT-KT phê duyệt hủy.';
    } else if (eventType === 'TU_CHOI_HUY') {
        subject = `Từ chối yêu cầu hủy đơn ${order.code}`;
        heading = 'Thông báo kết quả xử lý yêu cầu hủy phòng';
        extraNote = 'Phòng KHĐT-KT chưa chấp nhận yêu cầu hủy phòng của bạn. Đơn đăng ký vẫn giữ nguyên trạng thái Đã duyệt.';
    } else if (eventType === 'DA_HUY') {
        if (order.cancelledByRole === 'NGUOI_DANG_KY') {
            subject = `Xác nhận hủy đơn ${order.code}`;
            heading = 'Xác nhận người đăng ký đã hủy yêu cầu sử dụng phòng';
            extraNote = `Đơn đăng ký đã được người đăng ký (${order.cancelledBy ?? order.username}) tự hủy thành công.`;
        } else {
            subject = `Thông báo hủy đơn đã duyệt ${order.code}`;
            heading = 'Thông báo hủy yêu cầu sử dụng phòng từ Phòng KHĐT-KT';
            extraNote = `Đơn đăng ký đã được Phòng KHĐT-KT (${order.cancelledBy ?? 'QUAN_LY'}) chấp nhận hủy và giải phóng khung phòng.`;
        }
    }

    const regTypeText = order.registrationType === 'NHIEU_PHONG'
        ? `Nhiều phòng (${grouped.length} khung)`
        : 'Một phòng';
    const lines = [
        heading,
        '',
        `Mã đơn: ${order.code}`,
        `Loại đăng ký: ${regTypeText}`
    ];

    if (grouped.length === 1) {
        const g = grouped[0];
        const formattedDate = g.date.split('-').reverse().join('/');
        lines.push(
            `Phòng: ${g.roomCode}`,
            `Ngày sử dụng: ${formattedDate}`,
            `Ca & Tiết sử dụng: ${g.slotName} • ${g.periodLabel}`
        );
    } else {
        lines.push('Danh sách khung phòng đăng ký:');
        for (const [idx, g] of grouped.entries()) {
            lines.push(`  ${idx + 1}. ${g.roomCode} • ${g.date.split('-').reverse().join('/')} • ${g.slotName} • ${g.periodLabel}`);
        }
    }

    lines.push(`Trạng thái: ${label}`);
    if (eventType === 'CHO_DUYET' && order.priorityLabel) {
        lines.push(`Mức ưu tiên: ${order.priorityLabel}`);
        if (order.priorityWarning) {
            lines.push(`Lưu ý ưu tiên: ${order.priorityWarning}`);
        }
    }
    if (extraNote) {
        lines.push('', extraNote);
    }
    if (eventType === 'TU_CHOI' && order.rejectionReason) {
        lines.push('', 'Lý do từ chối:', order.rejectionReason);
    }
    if (eventType === 'YEU_CAU_HUY' && order.cancelRequestReason) {
        lines.push('', 'Lý do xin hủy:', order.cancelRequestReason);
    }
    if (eventType === 'TU_CHOI_HUY' && order.cancelRejectNote) {
        lines.push('', 'Phản hồi của Phòng KHĐT-KT:', order.cancelRejectNote);
    }
    if (eventType === 'DA_HUY' && order.cancellationReason) {
        lines.push('', 'Lý do hủy:', order.cancellationReason);
    }

    const createdAt = eventType === 'CHO_DUYET'
        ? order.submittedAt
        : (eventType === 'YEU_CAU_HUY'
            ? order.cancelRequestedAt
            : (eventType === 'DA_HUY' ? order.cancelledAt : (order.reviewedAt ?? new Date().toISOString())));

    return {
        subject,
        body: lines.join('\n'),
        createdAt: createdAt ?? new Date().toISOString()
    };
}

function queueReviewResult(order, eventType = order.status) {
    const { subject, body, createdAt } = formatOrderEmail(order, eventType);
    enqueueEmail.run(
        order.code,
        eventType,
        order.email.trim().toLowerCase(),
        subject,
        body,
        createdAt
    );
    return order;
}

function claimReviewEmail() {
    const now = Date.now();
    return claimEmail.get({
        token: randomUUID(), now: new Date(now).toISOString(), lease: new Date(now + 5 * 60 * 1000).toISOString()
    });
}

function settleReviewEmail(job, error = null) {
    return finishEmail.run({
        id: job.id, token: job.token, status: error ? 'FAILED' : 'SENT',
        sentAt: error ? null : new Date().toISOString(), error
    }).changes;
}

function retryFailedReviewEmails() {
    return requeueFailedEmails.run().changes;
}

function reviewOrder(staffId, code, decision, reason) {
    return transaction(() => {
        const order = orderByCode.get(code);
        if (!order) return { status: 404, error: 'Không tìm thấy đơn.' };
        const now = new Date().toISOString();

        // Xử lý yêu cầu hủy phòng đã duyệt (YEU_CAU_HUY)
        if (decision === 'approve_cancel' || decision === 'reject_cancel') {
            if (order.status !== 'YEU_CAU_HUY') {
                return { status: 409, error: 'Đơn này không ở trạng thái Chờ duyệt hủy.' };
            }
            if (decision === 'approve_cancel') {
                if (orderHasAnyStartedSlot(order)) {
                    return { status: 409, error: 'Không thể duyệt hủy vì ca sử dụng đã bắt đầu.' };
                }
                const finalReason = order.cancelRequestReason || reason || 'Người đăng ký yêu cầu hủy phòng.';
                const changed = approveCancelRequestStmt.run(staffId, now, finalReason, code);
                if (!changed.changes) return { status: 409, error: 'Đơn đã được cán bộ khác xử lý.' };
                return { order: queueReviewResult(orderByCode.get(code), 'DA_HUY'), rejectedConflicts: 0 };
            }
            const changed = rejectCancelRequestStmt.run(reason, code);
            if (!changed.changes) return { status: 409, error: 'Đơn đã được cán bộ khác xử lý.' };
            return { order: queueReviewResult(orderByCode.get(code), 'TU_CHOI_HUY'), rejectedConflicts: 0 };
        }

        if (order.status === 'DA_HUY' && order.cancelledByRole === 'NGUOI_DANG_KY') {
            return { status: 409, error: 'Người đăng ký đã tự hủy yêu cầu này trước đó.' };
        }
        if (order.status !== 'CHO_DUYET') return { status: 409, error: 'Đơn này đã kết thúc xử lý.' };

        if (decision === 'reject') {
            const rejectedSingle = setReview.run('TU_CHOI', staffId, now, reason, code);
            if (!rejectedSingle.changes) return { status: 409, error: 'Đơn này đã được cán bộ khác xử lý.' };
            return { order: queueReviewResult(orderByCode.get(code), 'TU_CHOI'), rejectedConflicts: 0 };
        }

        const items = order.items?.length ? order.items : [{ roomCode: order.roomCode, date: order.date, slotCode: order.slotCode, slotName: order.slotName, periodCode: order.periodCodes?.[0] }];
        for (const item of items) {
            const error = unavailableFrame(item);
            if (error) return { status: 409, error };
            const existingOnPeriod = item.periodCode
                ? activeOrdersByPeriod.all(item.roomCode, item.date, item.slotCode, item.periodCode)
                : activeOrders.all(item.roomCode, item.date, item.slotCode);
            if (existingOnPeriod.some(o => isReservedStatus(o.status))) {
                return { status: 409, error: `Khung ${item.roomCode} (${item.periodName || item.slotName}) đã có đơn được duyệt.` };
            }
        }

        const updated = setReview.run('DA_DUYET', staffId, now, null, code);
        if (!updated.changes) return { status: 409, error: 'Đơn này đã được cán bộ khác xử lý.' };

        // Chỉ tự động từ chối các đơn CHO_DUYET khác có ÍT NHẤT 1 TIẾT giao với đơn vừa duyệt
        const overlapRows = overlappingPendingPeriodRowsStmt.all(code, code);
        const overlapsByOrder = new Map();
        for (const row of overlapRows) {
            const bySlot = overlapsByOrder.get(row.code) ?? new Map();
            const slotKey = `${row.roomCode}|${row.date}|${row.slotCode}|${row.slotName}`;
            const pCodes = bySlot.get(slotKey) ?? [];
            pCodes.push(row.periodCode);
            bySlot.set(slotKey, pCodes);
            overlapsByOrder.set(row.code, bySlot);
        }

        const rejectedCodes = new Set();
        for (const [conflictCode, bySlot] of overlapsByOrder.entries()) {
            const segments = [];
            for (const [slotKey, pCodes] of bySlot.entries()) {
                const [roomCode, useDate, slotCode, slotName] = slotKey.split('|');
                const formattedDate = useDate.split('-').reverse().join('/');
                const sum = summarizeSlotPeriods(slotCode, pCodes);
                segments.push(`${roomCode} ngày ${formattedDate} • ${slotName} (${slotCode}) • ${sum.label}`);
            }
            const reasonForConflict = `Từ chối tự động do trùng khung ${segments.join('; ')} đã được cấp cho đơn ${code}.`;
            const changed = rejectSingleConflictStmt.run(now, reasonForConflict, code, conflictCode);
            if (changed.changes > 0) rejectedCodes.add(conflictCode);
        }

        const approvedOrder = queueReviewResult(orderByCode.get(code), 'DA_DUYET');
        for (const conflictCode of rejectedCodes) {
            queueReviewResult(orderByCode.get(conflictCode), 'TU_CHOI');
        }
        return { order: approvedOrder, rejectedConflicts: rejectedCodes.size };
    });
}

function cancelApprovedOrder(staffId, code, reason) {
    return transaction(() => {
        const order = orderByCode.get(code);
        if (!order) return { status: 404, error: 'Không tìm thấy đơn.' };
        if (order.status !== 'DA_DUYET') {
            const statusNames = {
                CHO_DUYET: 'Chờ duyệt',
                DA_DUYET: 'Đã duyệt',
                YEU_CAU_HUY: 'Chờ duyệt hủy',
                TU_CHOI: 'Từ chối',
                DA_HUY: 'Đã hủy'
            };
            const currentLabel = statusNames[order.status] ?? order.status;
            return {
                status: 409,
                error: `Đơn này hiện đang ở trạng thái ${currentLabel}, không thể thực hiện thao tác hủy đơn đã duyệt.`
            };
        }
        if (orderHasAnyStartedSlot(order)) {
            return { status: 409, error: 'Không thể hủy đơn vì ca sử dụng đã bắt đầu.' };
        }

        const now = new Date().toISOString();
        const changed = cancelApprovedOrderStmt.run(staffId, now, reason, code);
        if (!changed.changes) {
            return { status: 409, error: 'Đơn không còn ở trạng thái Đã duyệt.' };
        }
        const cancelledOrder = queueReviewResult(orderByCode.get(code), 'DA_HUY');
        return { order: cancelledOrder };
    });
}

const MSG_DUPLICATE_EMAIL = 'Email này đã được sử dụng cho một tài khoản khác. Vui lòng dùng địa chỉ email khác hoặc đăng nhập.';
const MSG_DUPLICATE_CANONICAL_EMAIL = 'Địa chỉ email này (hoặc bí danh dấu chấm/dấu + cùng hộp thư) đã được sử dụng cho một tài khoản khác.';

const userAuthStmt = db.prepare(`
    SELECT username, password_hash AS passwordHash, password_salt AS passwordSalt,
        role, full_name AS fullName, email, phone, unit,
        email_verified AS emailVerified, email_verified_at AS emailVerifiedAt,
        canonical_email AS canonicalEmail, google_sub AS googleSub
    FROM NGUOI_DUNG
    WHERE username = ?
`);
const userProfileStmt = db.prepare(`
    SELECT username, role, full_name AS fullName, email, phone, unit,
        email_verified AS emailVerified, email_verified_at AS emailVerifiedAt,
        canonical_email AS canonicalEmail, google_sub AS googleSub
    FROM NGUOI_DUNG
    WHERE username = ?
`);
const userByEmailStmt = db.prepare(`
    SELECT username FROM NGUOI_DUNG WHERE LOWER(TRIM(email)) = ?
`);
const userByCanonicalEmailStmt = db.prepare(`
    SELECT username FROM NGUOI_DUNG WHERE canonical_email = ?
`);
const userByGoogleSubStmt = db.prepare(`
    SELECT username, role, full_name AS fullName, email, phone, unit,
        email_verified AS emailVerified, email_verified_at AS emailVerifiedAt,
        canonical_email AS canonicalEmail, google_sub AS googleSub
    FROM NGUOI_DUNG
    WHERE google_sub = ?
`);
const userByCanonicalOrEmailStmt = db.prepare(`
    SELECT username, role, full_name AS fullName, email, phone, unit,
        email_verified AS emailVerified, email_verified_at AS emailVerifiedAt,
        canonical_email AS canonicalEmail, google_sub AS googleSub
    FROM NGUOI_DUNG
    WHERE canonical_email = ? OR LOWER(TRIM(email)) = ?
    LIMIT 1
`);
const linkGoogleSubStmt = db.prepare(`
    UPDATE NGUOI_DUNG
    SET google_sub = ?,
        email_verified = 1,
        email_verified_at = COALESCE(email_verified_at, ?)
    WHERE username = ?
`);
const insertUserStmt = db.prepare(`
    INSERT INTO NGUOI_DUNG
        (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at, email_verified, email_verified_at, canonical_email, google_sub)
    VALUES (?, ?, ?, 'applicant', ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const updateUserPasswordStmt = db.prepare(`
    UPDATE NGUOI_DUNG
    SET password_hash = ?, password_salt = ?
    WHERE username = ?
`);

function formatUserProfile(row) {
    if (!row) return null;
    return {
        username: row.username,
        role: row.role,
        fullName: row.fullName,
        email: row.email,
        phone: row.phone,
        unit: row.unit,
        emailVerified: Boolean(row.emailVerified),
        emailVerifiedAt: row.emailVerifiedAt || null
    };
}

function getUserByUsername(username) {
    if (typeof username !== 'string' || !username.trim()) return null;
    return formatUserProfile(userProfileStmt.get(username.trim().toLowerCase()));
}

function authenticateUser(username, password) {
    if (typeof username !== 'string' || !username.trim()) return null;
    const record = userAuthStmt.get(username.trim().toLowerCase());
    if (!record) return null;
    if (!verifyPassword(password, record.passwordHash, record.passwordSalt)) return null;
    return formatUserProfile(record);
}

function registerUser({ username, password, fullName, email, phone = null, unit = null, emailVerified = 0 }) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const normalizedEmail = email.trim().toLowerCase();
        const canonicalEmail = canonicalizeEmail(normalizedEmail);
        if (userProfileStmt.get(normalizedUsername)) {
            return { status: 409, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.' };
        }
        if (userByEmailStmt.get(normalizedEmail)) {
            return { status: 409, error: MSG_DUPLICATE_EMAIL };
        }
        if (userByCanonicalEmailStmt.get(canonicalEmail)) {
            return { status: 409, error: MSG_DUPLICATE_CANONICAL_EMAIL };
        }
        const { passwordHash, passwordSalt } = hashPassword(password);
        const nowIso = new Date().toISOString();
        const verifiedFlag = emailVerified ? 1 : 0;
        const verifiedAt = verifiedFlag ? nowIso : null;
        try {
            insertUserStmt.run(
                normalizedUsername,
                passwordHash,
                passwordSalt,
                fullName.trim(),
                normalizedEmail,
                phone ? phone.trim() : null,
                unit ? unit.trim() : null,
                nowIso,
                verifiedFlag,
                verifiedAt,
                canonicalEmail,
                null
            );
        } catch (err) {
            if (err && /UNIQUE constraint failed/i.test(String(err.message || ''))) {
                if (/canonical_email/i.test(String(err.message || ''))) {
                    return { status: 409, error: MSG_DUPLICATE_CANONICAL_EMAIL };
                }
                if (/email/i.test(String(err.message || ''))) {
                    return { status: 409, error: MSG_DUPLICATE_EMAIL };
                }
                return { status: 409, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.' };
            }
            throw err;
        }
        return { user: formatUserProfile(userProfileStmt.get(normalizedUsername)) };
    });
}

function resetUserPassword({ username, email, newPassword }) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const normalizedEmail = email.trim().toLowerCase();
        const existing = userProfileStmt.get(normalizedUsername);
        if (!existing || existing.email.trim().toLowerCase() !== normalizedEmail) {
            return { status: 400, error: 'Tên đăng nhập và email không khớp với tài khoản đã đăng ký.' };
        }
        const { passwordHash, passwordSalt } = hashPassword(newPassword);
        updateUserPasswordStmt.run(passwordHash, passwordSalt, normalizedUsername);
        return { user: formatUserProfile(userProfileStmt.get(normalizedUsername)) };
    });
}

const purgeEmailVerificationsStmt = db.prepare(`
    DELETE FROM EMAIL_VERIFICATION_CODES
    WHERE (consumed_at IS NOT NULL AND consumed_at < ?)
       OR expires_at < ?
`);
const getVerificationByIdStmt = db.prepare(`
    SELECT id, email, purpose, code_hash AS codeHash, code_salt AS codeSalt,
        payload_json AS payloadJson, attempts, max_attempts AS maxAttempts,
        expires_at AS expiresAt, resend_available_at AS resendAvailableAt,
        resend_count AS resendCount, consumed_at AS consumedAt,
        created_at AS createdAt, request_ip AS requestIp
    FROM EMAIL_VERIFICATION_CODES
    WHERE id = ?
`);
const consumeActiveVerificationsStmt = db.prepare(`
    UPDATE EMAIL_VERIFICATION_CODES
    SET consumed_at = ?
    WHERE email = ? AND purpose = ? AND consumed_at IS NULL
`);
const insertEmailVerificationStmt = db.prepare(`
    INSERT INTO EMAIL_VERIFICATION_CODES
        (id, email, purpose, code_hash, code_salt, payload_json, attempts, max_attempts, expires_at, resend_available_at, resend_count, consumed_at, created_at, request_ip)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, NULL, ?, ?)
`);
const deleteVerificationByIdStmt = db.prepare('DELETE FROM EMAIL_VERIFICATION_CODES WHERE id = ?');
const incrementVerificationAttemptsStmt = db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET attempts = attempts + 1 WHERE id = ?');
const consumeVerificationByIdStmt = db.prepare('UPDATE EMAIL_VERIFICATION_CODES SET consumed_at = ? WHERE id = ?');
const rotateVerificationOtpStmt = db.prepare(`
    UPDATE EMAIL_VERIFICATION_CODES
    SET code_hash = ?,
        code_salt = ?,
        attempts = 0,
        resend_count = resend_count + 1,
        expires_at = ?,
        resend_available_at = ?
    WHERE id = ?
`);
const recentEmailOtpsByPurposeStmt = db.prepare(`
    SELECT id, email, resend_available_at AS resendAvailableAt, expires_at AS expiresAt, consumed_at AS consumedAt
    FROM EMAIL_VERIFICATION_CODES
    WHERE purpose = ? AND created_at >= ?
    ORDER BY created_at DESC
`);
const activeEmailOtpsByPurposeStmt = db.prepare(`
    SELECT id, email, resend_available_at AS resendAvailableAt, expires_at AS expiresAt
    FROM EMAIL_VERIFICATION_CODES
    WHERE purpose = ? AND consumed_at IS NULL
    ORDER BY created_at DESC
`);

function purgeExpiredEmailVerifications(olderThanHours = 24) {
    const cutoffIso = new Date(Date.now() - olderThanHours * 3600 * 1000).toISOString();
    return purgeEmailVerificationsStmt.run(cutoffIso, cutoffIso).changes;
}

purgeExpiredEmailVerifications(24);

function findUserConflict({ username, email }) {
    if (typeof username === 'string' && username.trim()) {
        const normalizedUsername = username.trim().toLowerCase();
        if (userProfileStmt.get(normalizedUsername)) {
            return { conflict: 'USERNAME', error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.' };
        }
    }
    if (typeof email === 'string' && email.trim()) {
        const normalizedEmail = email.trim().toLowerCase();
        if (userByEmailStmt.get(normalizedEmail)) {
            return { conflict: 'EMAIL', error: MSG_DUPLICATE_EMAIL };
        }
        const canonical = canonicalizeEmail(normalizedEmail);
        if (userByCanonicalEmailStmt.get(canonical)) {
            return { conflict: 'CANONICAL_EMAIL', error: MSG_DUPLICATE_CANONICAL_EMAIL };
        }
    }
    return null;
}

function findUserByGoogle({ googleSub, canonicalEmail, email }) {
    if (typeof googleSub === 'string' && googleSub.trim()) {
        const bySub = userByGoogleSubStmt.get(googleSub.trim());
        if (bySub) {
            return { ...formatUserProfile(bySub), googleSub: bySub.googleSub || null };
        }
    }
    const normEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const canon = canonicalEmail || (normEmail ? canonicalizeEmail(normEmail) : '');
    if (canon || normEmail) {
        const byEmail = userByCanonicalOrEmailStmt.get(canon, normEmail || canon);
        if (byEmail) {
            return { ...formatUserProfile(byEmail), googleSub: byEmail.googleSub || null };
        }
    }
    return null;
}

function linkGoogleSubToUser({ username, googleSub, nowIso = new Date().toISOString() }) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const existing = userProfileStmt.get(normalizedUsername);
        if (!existing) {
            return { ok: false, status: 404, error: 'Không tìm thấy tài khoản.' };
        }
        if (existing.googleSub && existing.googleSub !== googleSub) {
            return { ok: false, status: 409, error: 'Tài khoản này đã được liên kết với một tài khoản Google khác.' };
        }
        const subOwner = userByGoogleSubStmt.get(googleSub);
        if (subOwner && subOwner.username !== normalizedUsername) {
            return { ok: false, status: 409, error: 'Tài khoản Google này đã được liên kết với một tài khoản khác.' };
        }
        linkGoogleSubStmt.run(googleSub, nowIso, normalizedUsername);
        return { ok: true, user: formatUserProfile(userProfileStmt.get(normalizedUsername)) };
    });
}

function createGoogleVerifiedUser({
    username,
    password,
    fullName,
    email,
    phone = null,
    unit = null,
    googleSub,
    nowIso = new Date().toISOString()
}) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const normalizedEmail = email.trim().toLowerCase();
        const canonicalEmail = canonicalizeEmail(normalizedEmail);
        const conflict = findUserConflict({ username: normalizedUsername, email: normalizedEmail });
        if (conflict) {
            return { ok: false, status: 409, error: conflict.error };
        }
        if (userByGoogleSubStmt.get(googleSub)) {
            return { ok: false, status: 409, error: 'Tài khoản Google này đã được đăng ký trước đó. Vui lòng đăng nhập.' };
        }
        const { passwordHash, passwordSalt } = hashPassword(password);
        try {
            insertUserStmt.run(
                normalizedUsername,
                passwordHash,
                passwordSalt,
                fullName.trim(),
                normalizedEmail,
                phone ? phone.trim() : null,
                unit ? unit.trim() : null,
                nowIso,
                1,
                nowIso,
                canonicalEmail,
                googleSub
            );
        } catch (err) {
            if (err && /UNIQUE constraint failed/i.test(String(err.message || ''))) {
                if (/canonical_email/i.test(String(err.message || ''))) {
                    return { ok: false, status: 409, error: MSG_DUPLICATE_CANONICAL_EMAIL };
                }
                if (/google_sub/i.test(String(err.message || ''))) {
                    return { ok: false, status: 409, error: 'Tài khoản Google này đã được đăng ký trước đó.' };
                }
                if (/email/i.test(String(err.message || ''))) {
                    return { ok: false, status: 409, error: MSG_DUPLICATE_EMAIL };
                }
                return { ok: false, status: 409, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.' };
            }
            throw err;
        }
        return { ok: true, status: 201, user: formatUserProfile(userProfileStmt.get(normalizedUsername)) };
    });
}

function getVerificationById(id, purpose = null) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const row = getVerificationByIdStmt.get(id.trim());
    if (!row) return null;
    if (purpose && row.purpose !== purpose) return null;
    return row;
}

function deleteVerificationById(id) {
    if (typeof id !== 'string' || !id.trim()) return 0;
    return deleteVerificationByIdStmt.run(id.trim()).changes;
}

function getRecentOtpRequestStats({ email, purpose = 'REGISTER', windowStartIso }) {
    const targetCanonical = canonicalizeEmail(email);
    const recentRows = recentEmailOtpsByPurposeStmt.all(purpose, windowStartIso);
    const count = recentRows.filter(r => canonicalizeEmail(r.email) === targetCanonical).length;
    const activeRows = activeEmailOtpsByPurposeStmt.all(purpose);
    const latestActive = activeRows.find(r => canonicalizeEmail(r.email) === targetCanonical) ?? null;
    return { count, latestActive };
}

function createRegisterVerification({
    email,
    username,
    password,
    fullName,
    phone = null,
    unit = null,
    requestIp = null,
    otpHash,
    otpSalt,
    expiresAt,
    resendAvailableAt,
    maxAttempts = 5,
    nowIso = new Date().toISOString()
}) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const normalizedEmail = email.trim().toLowerCase();
        const conflict = findUserConflict({ username: normalizedUsername, email: normalizedEmail });
        if (conflict) {
            return { ok: false, status: 409, conflict: conflict.conflict, error: conflict.error };
        }

        const { passwordHash, passwordSalt } = hashPassword(password);
        const payloadJson = JSON.stringify({
            username: normalizedUsername,
            passwordHash,
            passwordSalt,
            fullName: fullName.trim(),
            phone: phone ? phone.trim() : null,
            unit: unit ? unit.trim() : null,
            role: 'applicant'
        });

        consumeActiveVerificationsStmt.run(nowIso, normalizedEmail, 'REGISTER');
        const id = randomUUID();
        insertEmailVerificationStmt.run(
            id,
            normalizedEmail,
            'REGISTER',
            otpHash,
            otpSalt,
            payloadJson,
            maxAttempts,
            expiresAt,
            resendAvailableAt,
            nowIso,
            requestIp ? String(requestIp).slice(0, 64) : null
        );
        return { ok: true, id, email: normalizedEmail, expiresAt, resendAvailableAt };
    });
}

function verifyAndCreateRegisteredUser({ verificationId, otpCode, verifyFn, nowIso = new Date().toISOString() }) {
    return transaction(() => {
        const row = getVerificationById(verificationId, 'REGISTER');
        if (!row) {
            return {
                ok: false,
                status: 404,
                errorCode: 'NOT_FOUND',
                error: 'Phiên xác thực không tồn tại. Vui lòng đăng ký lại.'
            };
        }
        if (row.consumedAt) {
            return {
                ok: false,
                status: 400,
                errorCode: 'ALREADY_USED',
                error: 'Phiên xác thực này đã được sử dụng hoặc đã bị thay thế bằng mã mới. Vui lòng kiểm tra email mới nhất hoặc đăng ký lại.'
            };
        }
        if (Date.parse(row.expiresAt) <= Date.parse(nowIso)) {
            return {
                ok: false,
                status: 400,
                errorCode: 'EXPIRED',
                error: 'Mã OTP đã hết hạn (quá 10 phút). Vui lòng bấm Gửi lại mã hoặc đăng ký lại.'
            };
        }
        if (row.attempts >= row.maxAttempts) {
            return {
                ok: false,
                status: 429,
                errorCode: 'MAX_ATTEMPTS',
                remainingAttempts: 0,
                locked: true,
                error: 'Bạn đã nhập sai mã OTP quá 5 lần. Phiên này đã bị khóa, vui lòng bấm Gửi lại mã hoặc sửa thông tin để đăng ký lại.'
            };
        }

        const matched = verifyFn(otpCode, row.codeHash, row.codeSalt);
        if (!matched) {
            incrementVerificationAttemptsStmt.run(row.id);
            const nextAttempts = row.attempts + 1;
            const remaining = Math.max(0, row.maxAttempts - nextAttempts);
            if (remaining === 0) {
                return {
                    ok: false,
                    status: 400,
                    errorCode: 'MAX_ATTEMPTS',
                    remainingAttempts: 0,
                    locked: true,
                    error: 'Bạn đã nhập sai mã OTP quá 5 lần. Phiên này đã bị khóa, vui lòng bấm Gửi lại mã hoặc sửa thông tin để đăng ký lại.'
                };
            }
            return {
                ok: false,
                status: 400,
                errorCode: 'INVALID_OTP',
                remainingAttempts: remaining,
                locked: false,
                error: `Mã OTP không chính xác. Bạn còn ${remaining} lần thử.`
            };
        }

        let payload;
        try {
            payload = JSON.parse(row.payloadJson || '{}');
        } catch {
            consumeVerificationByIdStmt.run(nowIso, row.id);
            return {
                ok: false,
                status: 400,
                errorCode: 'INVALID_PAYLOAD',
                error: 'Dữ liệu phiên đăng ký không hợp lệ. Vui lòng đăng ký lại.'
            };
        }

        const conflict = findUserConflict({ username: payload.username, email: row.email });
        if (conflict) {
            consumeVerificationByIdStmt.run(nowIso, row.id);
            return {
                ok: false,
                status: 409,
                errorCode: 'CONFLICT',
                error: conflict.error
            };
        }

        try {
            insertUserStmt.run(
                payload.username,
                payload.passwordHash,
                payload.passwordSalt,
                payload.fullName,
                row.email,
                payload.phone || null,
                payload.unit || null,
                nowIso,
                1,
                nowIso,
                canonicalizeEmail(row.email),
                null
            );
        } catch (err) {
            if (err && /UNIQUE constraint failed/i.test(String(err.message || ''))) {
                consumeVerificationByIdStmt.run(nowIso, row.id);
                return {
                    ok: false,
                    status: 409,
                    errorCode: 'CONFLICT',
                    error: /canonical_email/i.test(String(err.message || ''))
                        ? MSG_DUPLICATE_CANONICAL_EMAIL
                        : (/email/i.test(String(err.message || ''))
                            ? MSG_DUPLICATE_EMAIL
                            : 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.')
                };
            }
            throw err;
        }

        consumeVerificationByIdStmt.run(nowIso, row.id);
        return {
            ok: true,
            status: 201,
            user: formatUserProfile(userProfileStmt.get(payload.username))
        };
    });
}

const updateUserPasswordAndVerifyStmt = db.prepare(`
    UPDATE NGUOI_DUNG
    SET password_hash = ?,
        password_salt = ?,
        email_verified = 1,
        email_verified_at = COALESCE(email_verified_at, ?)
    WHERE username = ?
`);

function findUserForPasswordReset({ username, email }) {
    if (typeof username !== 'string' || !username.trim() || typeof email !== 'string' || !email.trim()) {
        return null;
    }
    const normalizedUsername = username.trim().toLowerCase();
    const normalizedEmail = email.trim().toLowerCase();
    const existing = userProfileStmt.get(normalizedUsername);
    if (!existing || existing.email.trim().toLowerCase() !== normalizedEmail) {
        return null;
    }
    return formatUserProfile(existing);
}

function createResetPasswordVerification({
    username,
    email,
    requestIp = null,
    otpHash,
    otpSalt,
    expiresAt,
    resendAvailableAt,
    maxAttempts = 5,
    nowIso = new Date().toISOString()
}) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        const normalizedEmail = email.trim().toLowerCase();
        consumeActiveVerificationsStmt.run(nowIso, normalizedEmail, 'RESET_PASSWORD');
        const id = randomUUID();
        insertEmailVerificationStmt.run(
            id,
            normalizedEmail,
            'RESET_PASSWORD',
            otpHash,
            otpSalt,
            JSON.stringify({ username: normalizedUsername }),
            maxAttempts,
            expiresAt,
            resendAvailableAt,
            nowIso,
            requestIp ? String(requestIp).slice(0, 64) : null
        );
        return { ok: true, id, email: normalizedEmail, expiresAt, resendAvailableAt };
    });
}

function verifyAndResetPassword({ verificationId, otpCode, newPassword, verifyFn, nowIso = new Date().toISOString() }) {
    return transaction(() => {
        const row = getVerificationById(verificationId, 'RESET_PASSWORD');
        if (!row) {
            return {
                ok: false,
                status: 404,
                errorCode: 'NOT_FOUND',
                error: 'Phiên xác thực đặt lại mật khẩu không tồn tại. Vui lòng thực hiện lại.'
            };
        }
        if (row.consumedAt) {
            return {
                ok: false,
                status: 400,
                errorCode: 'ALREADY_USED',
                error: 'Phiên xác thực này đã được sử dụng hoặc đã bị thay thế bằng mã mới. Vui lòng kiểm tra email mới nhất hoặc yêu cầu lại.'
            };
        }
        if (Date.parse(row.expiresAt) <= Date.parse(nowIso)) {
            return {
                ok: false,
                status: 400,
                errorCode: 'EXPIRED',
                error: 'Mã OTP đã hết hạn (quá 10 phút). Vui lòng bấm Gửi lại mã hoặc yêu cầu lại.'
            };
        }
        if (row.attempts >= row.maxAttempts) {
            return {
                ok: false,
                status: 429,
                errorCode: 'MAX_ATTEMPTS',
                remainingAttempts: 0,
                locked: true,
                error: 'Bạn đã nhập sai mã OTP quá 5 lần. Phiên này đã bị khóa, vui lòng bấm Gửi lại mã hoặc quay lại yêu cầu mới.'
            };
        }

        const matched = verifyFn(otpCode, row.codeHash, row.codeSalt);
        if (!matched) {
            incrementVerificationAttemptsStmt.run(row.id);
            const nextAttempts = row.attempts + 1;
            const remaining = Math.max(0, row.maxAttempts - nextAttempts);
            if (remaining === 0) {
                return {
                    ok: false,
                    status: 400,
                    errorCode: 'MAX_ATTEMPTS',
                    remainingAttempts: 0,
                    locked: true,
                    error: 'Bạn đã nhập sai mã OTP quá 5 lần. Phiên này đã bị khóa, vui lòng bấm Gửi lại mã hoặc quay lại yêu cầu mới.'
                };
            }
            return {
                ok: false,
                status: 400,
                errorCode: 'INVALID_OTP',
                remainingAttempts: remaining,
                locked: false,
                error: `Mã OTP không chính xác. Bạn còn ${remaining} lần thử.`
            };
        }

        let payload;
        try {
            payload = JSON.parse(row.payloadJson || '{}');
        } catch {
            consumeVerificationByIdStmt.run(nowIso, row.id);
            return {
                ok: false,
                status: 400,
                errorCode: 'INVALID_PAYLOAD',
                error: 'Dữ liệu phiên đặt lại mật khẩu không hợp lệ. Vui lòng thực hiện lại.'
            };
        }

        const existing = findUserForPasswordReset({ username: payload.username, email: row.email });
        if (!existing) {
            consumeVerificationByIdStmt.run(nowIso, row.id);
            return {
                ok: false,
                status: 400,
                errorCode: 'ACCOUNT_CHANGED',
                error: 'Thông tin tài khoản đã thay đổi. Vui lòng thực hiện lại yêu cầu đặt lại mật khẩu.'
            };
        }

        const { passwordHash, passwordSalt } = hashPassword(newPassword);
        updateUserPasswordAndVerifyStmt.run(passwordHash, passwordSalt, nowIso, existing.username);
        consumeVerificationByIdStmt.run(nowIso, row.id);
        return {
            ok: true,
            status: 200,
            username: existing.username,
            email: row.email,
            message: 'Đặt lại mật khẩu thành công. Toàn bộ phiên đăng nhập cũ đã được đăng xuất, vui lòng đăng nhập bằng mật khẩu mới.'
        };
    });
}

function rotateVerificationOtp({
    verificationId,
    purpose = 'REGISTER',
    otpHash,
    otpSalt,
    expiresAt,
    resendAvailableAt,
    nowIso = new Date().toISOString(),
    maxResends = 3
}) {
    return transaction(() => {
        const row = getVerificationById(verificationId, purpose);
        if (!row) {
            return {
                ok: false,
                status: 404,
                errorCode: 'NOT_FOUND',
                error: 'Phiên xác thực không tồn tại. Vui lòng đăng ký lại.'
            };
        }
        if (row.consumedAt) {
            return {
                ok: false,
                status: 400,
                errorCode: 'ALREADY_USED',
                error: 'Phiên xác thực này đã kết thúc. Vui lòng đăng ký lại.'
            };
        }
        if (row.resendCount >= maxResends) {
            return {
                ok: false,
                status: 429,
                errorCode: 'MAX_RESENDS',
                error: `Bạn đã dùng hết số lần gửi lại mã OTP (tối đa ${maxResends} lần). Vui lòng quay lại sửa thông tin để tạo phiên đăng ký mới.`
            };
        }
        const cooldownMs = Date.parse(row.resendAvailableAt) - Date.parse(nowIso);
        if (cooldownMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
            return {
                ok: false,
                status: 429,
                errorCode: 'COOLDOWN',
                retryAfterSeconds,
                error: `Vui lòng đợi ${retryAfterSeconds} giây nữa trước khi gửi lại mã OTP.`
            };
        }

        if (purpose === 'REGISTER' && row.payloadJson) {
            try {
                const payload = JSON.parse(row.payloadJson);
                const conflict = findUserConflict({ username: payload.username, email: row.email });
                if (conflict) {
                    consumeVerificationByIdStmt.run(nowIso, row.id);
                    return { ok: false, status: 409, errorCode: 'CONFLICT', error: conflict.error };
                }
            } catch {
                // Bỏ qua nếu payload không phải JSON hợp lệ
            }
        } else if (purpose === 'RESET_PASSWORD' && row.payloadJson) {
            try {
                const payload = JSON.parse(row.payloadJson);
                if (!findUserForPasswordReset({ username: payload.username, email: row.email })) {
                    consumeVerificationByIdStmt.run(nowIso, row.id);
                    return {
                        ok: false,
                        status: 400,
                        errorCode: 'ACCOUNT_CHANGED',
                        error: 'Thông tin tài khoản đã thay đổi. Vui lòng thực hiện lại yêu cầu đặt lại mật khẩu.'
                    };
                }
            } catch {
                // Bỏ qua nếu payload không phải JSON hợp lệ
            }
        }

        rotateVerificationOtpStmt.run(otpHash, otpSalt, expiresAt, resendAvailableAt, row.id);
        const nextResendCount = row.resendCount + 1;
        return {
            ok: true,
            resendCount: nextResendCount,
            resendRemaining: Math.max(0, maxResends - nextResendCount),
            expiresAt,
            resendAvailableAt
        };
    });
}

function getRoomsWithBuildings() {
    const codeToBuilding = new Map();
    for (const group of catalog.groups) {
        if (group.name === 'Sân thể thao') continue;
        for (const entry of group.entries) {
            codeToBuilding.set(entry.code, group.name);
        }
    }
    return roomDetails.all()
        .map(room => ({
            ...room,
            building: codeToBuilding.get(room.code) || (room.code.includes('-') ? room.code.split('-')[0] : room.code)
        }))
        .sort((a, b) => a.building.localeCompare(b.building, 'vi', { numeric: true })
            || a.code.localeCompare(b.code, 'vi', { numeric: true }));
}

function _shiftCancelledAtForTest(code, secondsAgo) {
    const shifted = new Date(Date.now() - secondsAgo * 1000).toISOString();
    return db.prepare('UPDATE DON_DANG_KY SET cancelled_at = ? WHERE code = ?').run(shifted, code).changes;
}

module.exports = {
    _db: db,
    migrateUserAndVerificationSchema,
    userSchemaMigrationResult,
    MSG_DUPLICATE_EMAIL,
    MSG_DUPLICATE_CANONICAL_EMAIL,
    MSG_EMAIL_NOT_VERIFIED,
    roomDetails, getOptions, createOrder, ordersForUser, orderForUser, cancelOrder,
    requestCancelApprovedOrder, getCancelPolicyStatus, _shiftCancelledAtForTest,
    listReviewQueue, getReview, reviewOrder, cancelApprovedOrder, getStaffRoomSchedule,
    slots, slotByCode, periods, periodByCode, periodsBySlotMap, summarizeSlotPeriods,
    periodHasStarted, getDailyPeriodOrders, computeSlotPeriodSummary,
    scheduleFrames, importSchedule,
    listBookingRecords, getBookingRecord, claimReviewEmail, settleReviewEmail, retryFailedReviewEmails,
    formatOrderEmail, getMinAdvanceDays, addWorkingDays,
    getUserByUsername, authenticateUser, registerUser, resetUserPassword,
    purgeExpiredEmailVerifications, findUserConflict, getVerificationById, deleteVerificationById,
    getRecentOtpRequestStats, createRegisterVerification, verifyAndCreateRegisteredUser, rotateVerificationOtp,
    findUserForPasswordReset, createResetPasswordVerification, verifyAndResetPassword,
    findUserByGoogle, linkGoogleSubToUser, createGoogleVerifiedUser,
    seedAllBuildingsSchedule, dateFromToday, toVietnamDateString, diffDaysVN, diffDaysFromToday,
    getRoomsWithBuildings, getHotlineContact, getMultiRushWarning,
    computeOrderPriority, classifyOrderPriority,
    MSG_SINGLE_FAR_WARNING, MSG_SINGLE_ROOM_ONLY, MSG_MULTI_ROOM_MIN
};