const { randomBytes, randomUUID, scryptSync, timingSafeEqual } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const catalog = require('./hust-room-catalog.json');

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
    PRIMARY KEY (order_code, room_code, use_date, slot_code),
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
        created_at TEXT NOT NULL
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

// Nâng cấp bảng DON_DANG_KY, CHI_TIET_DON_DANG_KY cho CSDL cũ (hỗ trợ YEU_CAU_HUY và NHIEU_PHONG).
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

        const detailTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'CHI_TIET_DON_DANG_KY'").get();
        if (detailTable && /order_code\s+TEXT\s+PRIMARY\s+KEY/i.test(detailTable.sql)) {
            db.exec(`
                CREATE TABLE CHI_TIET_DON_DANG_KY_MIGRATION ${orderDetailSchema};
                INSERT INTO CHI_TIET_DON_DANG_KY_MIGRATION (order_code, room_code, use_date, slot_code)
                SELECT order_code, room_code, use_date, slot_code FROM CHI_TIET_DON_DANG_KY;
                DROP TABLE CHI_TIET_DON_DANG_KY;
                ALTER TABLE CHI_TIET_DON_DANG_KY_MIGRATION RENAME TO CHI_TIET_DON_DANG_KY;
                CREATE INDEX idx_order_frame ON CHI_TIET_DON_DANG_KY(room_code, use_date, slot_code);
                CREATE INDEX idx_chi_tiet_date_order ON CHI_TIET_DON_DANG_KY(use_date, order_code);
            `);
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
            (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        addUser.run(username, passwordHash, passwordSalt, role, fullName, email, phone, unit, seededAt);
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

    const addSlot = db.prepare('INSERT OR IGNORE INTO CA_SU_DUNG VALUES (?, ?, ?, ?)');
    addSlot.run('CA_SANG', 'Ca sáng', '08:00', '10:00');
    addSlot.run('CA_CHIEU', 'Ca chiều', '13:30', '15:30');
    addSlot.run('CA_TOI', 'Ca tối', '18:00', '20:00');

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

// Bổ sung an toàn (idempotent) trạng thái hoạt động và lịch nền 15 ngày (hôm nay -> +14 ngày) cho TOÀN BỘ tòa nhà trong PHONG.
function seedAllBuildingsSchedule(daysAhead = 14) {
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

seedAllBuildingsSchedule(14);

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
const activeOrders = db.prepare(`
    SELECT d.code, d.user_id AS userId, d.full_name AS fullName, d.unit, d.purpose,
        d.submitted_at AS submittedAt, d.status
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.room_code = ? AND c.use_date = ? AND c.slot_code = ?
        AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
    ORDER BY d.submitted_at, d.code
`);
const isReservedStatus = status => status === 'DA_DUYET' || status === 'YEU_CAU_HUY';
const orderItemsStmt = db.prepare(`
    SELECT c.room_code AS roomCode, c.use_date AS date, c.slot_code AS slotCode,
        s.name AS slotName, s.start_time AS startTime, s.end_time AS endTime
    FROM CHI_TIET_DON_DANG_KY c
    JOIN CA_SU_DUNG s ON s.code = c.slot_code
    WHERE c.order_code = ?
    ORDER BY c.use_date, c.room_code, s.start_time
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
    const first = items[0] ?? {};
    return {
        ...row,
        roomCode: first.roomCode ?? '',
        date: first.date ?? '',
        slotCode: first.slotCode ?? '',
        slotName: first.slotName ?? '',
        startTime: first.startTime ?? '',
        endTime: first.endTime ?? '',
        items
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

function slotHasStarted(date, startTime) {
    return Date.parse(`${date}T${startTime}:00+07:00`) <= Date.now();
}

function orderHasAnyStartedSlot(order) {
    const items = order.items?.length ? order.items : [{ date: order.date, startTime: order.startTime }];
    return items.some(item => item.date && item.startTime && slotHasStarted(item.date, item.startTime));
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
const addDetail = db.prepare('INSERT INTO CHI_TIET_DON_DANG_KY (order_code, room_code, use_date, slot_code) VALUES (?, ?, ?, ?)');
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
        ON c2.room_code = c1.room_code AND c2.use_date = c1.use_date AND c2.slot_code = c1.slot_code
    JOIN DON_DANG_KY d2 ON d2.code = c2.order_code
    WHERE c1.order_code = ? AND c2.order_code <> ? AND d2.status = 'CHO_DUYET'
    ORDER BY d2.submitted_at, d2.code
`);
const setReview = db.prepare(`
    UPDATE DON_DANG_KY
    SET status = ?, reviewed_by = ?, reviewed_at = ?, rejection_reason = ?
    WHERE code = ? AND status = 'CHO_DUYET'
`);
const rejectConflicts = db.prepare(`
    UPDATE DON_DANG_KY SET status = 'TU_CHOI', reviewed_by = 'HỆ THỐNG',
        reviewed_at = ?, rejection_reason = ?, approved_order_code = ?
    WHERE status = 'CHO_DUYET' AND code <> ? AND code IN (
        SELECT order_code FROM CHI_TIET_DON_DANG_KY WHERE room_code = ? AND use_date = ? AND slot_code = ?
    )
    RETURNING code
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

function listReviewQueue() {
    return reviewQueueRaw.all().map(raw => {
        const order = hydrateOrder(raw);
        const conflictCount = order.status === 'CHO_DUYET'
            ? overlappingPendingCodesStmt.all(order.code, order.code).length
            : 0;
        return {
            ...order,
            conflictCount,
            expired: orderHasAnyStartedSlot(order)
        };
    });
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
            const approved = orders.find(order => isReservedStatus(order.status));
            if (status !== 'TRONG' && approved) {
                errors.push({
                    sheet,
                    row,
                    message: `Khung đã có đơn được duyệt (${approved.code}). Không được ghi đè; chỉ được nhập TRONG hoặc hủy đơn đã duyệt trước.`
                });
                hasConflict = true;
                continue;
            }

            if (status !== 'TRONG') {
                const pendingCount = orders.filter(order => order.status === 'CHO_DUYET').length;
                if (pendingCount > 0) {
                    warnings.push({
                        sheet,
                        row,
                        message: `Khung ${roomCode} (${date}, ${slotCode}) đang có ${pendingCount} đơn chờ duyệt; sau khi cập nhật trạng thái này, các đơn chờ sẽ không thể duyệt.`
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
        d.user_id AS userId, d.status
    FROM CHI_TIET_DON_DANG_KY c JOIN DON_DANG_KY d ON d.code = c.order_code
    WHERE c.use_date >= ? AND d.status IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY')
`);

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

    return {
        minAdvanceDays,
        minAllowedDate,
        blockingPendingOrder,
        ...cancelPolicy,
        rooms: roomDetails.all().filter(room => room.active),
        slots: slotList,
        frames: frameOptions.all(today).map(frame => {
            const orders = ordersByFrame.get(`${frame.roomCode}|${frame.date}|${frame.slotCode}`) ?? [];
            const reserved = orders.some(order => isReservedStatus(order.status));
            const pending = orders.some(order => order.status === 'CHO_DUYET' && order.userId !== userId);
            const startTime = slotStartByCode.get(frame.slotCode);
            const expired = startTime ? slotHasStarted(frame.date, startTime) : false;
            const tooSoon = Boolean(minAllowedDate && frame.date < minAllowedDate);
            return { ...frame, reserved, expired, tooSoon, warning: pending ? pendingWarning : null };
        })
    };
}

function unavailableFrame({ roomCode, date, slotCode }) {
    if (roomByCode.get(roomCode)?.active !== 1) return 'Phòng không hoạt động.';

    const slot = slotByCode.get(slotCode);
    if (!slot) return 'Ca sử dụng không hợp lệ.';
    if (slotHasStarted(date, slot.startTime)) return 'Ca sử dụng đã bắt đầu.';

    const frame = frameStatus.get(roomCode, date, slotCode);
    if (!frame) return 'Khung phòng, ngày và ca này chưa mở.';
    if (frame.status === 'CO_LICH_CO_DINH') return 'Phòng đã có lịch cố định trong ca này.';
    if (frame.status !== 'TRONG') return 'Khung phòng này không khả dụng.';
    return null;
}

function createOrder(userId, data) {
    return transaction(() => {
        const { fullName, phone, email, unit, purpose } = data;
        const rawItems = Array.isArray(data.items) && data.items.length
            ? data.items
            : [{ roomCode: data.roomCode, date: data.date, slotCode: data.slotCode }];

        // Loại bỏ khung trùng lặp trong cùng 1 yêu cầu
        const uniqueMap = new Map();
        for (const item of rawItems) {
            const key = `${item.roomCode}|${item.date}|${item.slotCode}`;
            if (!uniqueMap.has(key)) uniqueMap.set(key, item);
        }
        const items = [...uniqueMap.values()];
        if (!items.length) {
            return { error: 'Vui lòng chọn ít nhất một khung phòng, ngày và ca sử dụng.' };
        }
        if (items.length > 20) {
            return { error: 'Mỗi đơn chỉ được đăng ký tối đa 20 khung phòng/ca.' };
        }

        const minAdvanceDays = getMinAdvanceDays();
        const minAllowedDate = minAdvanceDays > 0 ? addWorkingDays(dateFromToday(0), minAdvanceDays) : null;
        let hasOtherPending = false;

        for (const item of items) {
            const error = unavailableFrame(item);
            if (error) {
                return { error: items.length > 1 ? `${item.roomCode} (${item.date}, ${item.slotCode}): ${error}` : error };
            }
            if (minAllowedDate && item.date < minAllowedDate) {
                return {
                    error: `Yêu cầu đăng ký phòng trực tuyến phải gửi trước ít nhất ${minAdvanceDays} ngày làm việc. Trường hợp phát sinh gấp, vui lòng liên hệ trực tiếp Phòng KHĐT-KT qua điện thoại hoặc email.`
                };
            }
            const orders = activeOrders.all(item.roomCode, item.date, item.slotCode);
            if (orders.some(order => isReservedStatus(order.status))) {
                return {
                    error: items.length > 1
                        ? `Khung ${item.roomCode} (${item.date}, ${item.slotCode}) đã có đơn được duyệt.`
                        : 'Khung này đã có đơn được duyệt.'
                };
            }
            if (orders.some(order => order.userId === userId)) {
                return { error: 'Bạn đã có đơn chờ duyệt cho cùng phòng, ngày và ca.' };
            }
            if (orders.length > 0) hasOtherPending = true;
        }

        // Cơ chế chống spam 1: mỗi tài khoản chỉ được có tối đa 1 đơn đang chờ xử lý (CHO_DUYET hoặc YEU_CAU_HUY)
        const existingPending = userPendingOrderStmt.get(userId);
        if (existingPending) {
            const pendingLabel = existingPending.status === 'YEU_CAU_HUY' ? 'Chờ duyệt hủy' : 'Chờ duyệt';
            return {
                status: 409,
                error: `Bạn đang có đơn ${existingPending.code} ở trạng thái ${pendingLabel}. Vui lòng chờ cán bộ xét duyệt (Đã duyệt hoặc Từ chối) trước khi đăng ký lượt tiếp theo để tránh spam.`
            };
        }

        // Cơ chế chống spam 2: Cooldown 60 giây sau khi người đăng ký tự hủy đơn CHO_DUYET
        const cancelPolicy = getCancelPolicyStatus(userId);
        if (cancelPolicy.cooldown_remaining_seconds > 0) {
            return {
                status: 429,
                cooldown_remaining_seconds: cancelPolicy.cooldown_remaining_seconds,
                error: `Bạn vừa tự hủy một đơn đăng ký. Vui lòng đợi ${cancelPolicy.cooldown_remaining_seconds} giây nữa trước khi gửi yêu cầu đăng ký mới để tránh spam.`
            };
        }

        const nextSeq = Math.max(101, (maxOrderSeq.get()?.maxSeq ?? 100) + 1);
        const code = `DK${String(nextSeq).padStart(6, '0')}`;
        const registrationType = items.length > 1 ? 'NHIEU_PHONG' : 'MOT_PHONG';
        const normalizedEmail = email.trim().toLowerCase();
        addOrder.run(code, userId, registrationType, fullName, phone, normalizedEmail, unit, purpose, new Date().toISOString());
        for (const item of items) {
            addDetail.run(code, item.roomCode, item.date, item.slotCode);
        }
        const order = queueReviewResult(orderForUser.get(userId, code), 'CHO_DUYET');
        return {
            order,
            warning: hasOtherPending ? pendingWarning : null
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
        const orders = activeOrders.all(item.roomCode, item.date, item.slotCode);
        const approved = orders.find(o => isReservedStatus(o.status) && o.code !== order.code) ?? null;
        if (orders.some(o => o.status === 'CHO_DUYET')) hasPending = true;
        if (!approvedHit && approved) approvedHit = approved;

        if (!blockReason && order.status === 'CHO_DUYET') {
            const unavail = unavailableFrame(item);
            if (unavail) {
                blockReason = items.length > 1 ? `${item.roomCode} (${item.date}, ${item.slotCode}): ${unavail}` : unavail;
            } else if (approved) {
                blockReason = `Khung ${item.roomCode} (${item.date}, ${item.slotCode}) đã có đơn được duyệt (${approved.code}).`;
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

    const conflictCodes = order.status === 'CHO_DUYET'
        ? overlappingPendingCodesStmt.all(code, code).map(r => r.code)
        : [];
    const conflicts = conflictCodes.map(c => orderByCode.get(c)).filter(Boolean);

    const canProcessCancel = order.status === 'YEU_CAU_HUY' && !orderHasAnyStartedSlot(order);

    return {
        order,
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
    const items = order.items?.length
        ? order.items
        : [{ roomCode: order.roomCode, date: order.date, slotName: order.slotName, startTime: order.startTime, endTime: order.endTime }];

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

    const lines = [
        heading,
        '',
        `Mã đơn: ${order.code}`,
        `Loại đăng ký: ${items.length > 1 ? `Nhiều phòng / nhiều ca (${items.length} khung)` : 'Một phòng'}`
    ];

    if (items.length === 1) {
        const item = items[0];
        lines.push(
            `Phòng: ${item.roomCode}`,
            `Ngày sử dụng: ${item.date.split('-').reverse().join('/')}`,
            `Ca sử dụng: ${item.slotName} (${item.startTime}–${item.endTime})`
        );
    } else {
        lines.push('Danh sách khung phòng đăng ký:');
        for (const [idx, item] of items.entries()) {
            lines.push(`  ${idx + 1}. ${item.roomCode} · ${item.date.split('-').reverse().join('/')} · ${item.slotName} (${item.startTime}–${item.endTime})`);
        }
    }

    lines.push(`Trạng thái: ${label}`);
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

        const items = order.items?.length ? order.items : [{ roomCode: order.roomCode, date: order.date, slotCode: order.slotCode, slotName: order.slotName }];
        for (const item of items) {
            const error = unavailableFrame(item);
            if (error) return { status: 409, error };
            if (activeOrders.all(item.roomCode, item.date, item.slotCode).some(o => isReservedStatus(o.status))) {
                return { status: 409, error: 'Khung này đã có đơn được duyệt.' };
            }
        }

        const updated = setReview.run('DA_DUYET', staffId, now, null, code);
        if (!updated.changes) return { status: 409, error: 'Đơn này đã được cán bộ khác xử lý.' };

        const rejectedCodes = new Set();
        for (const item of items) {
            const formattedDate = item.date.split('-').reverse().join('/');
            const reasonForConflicts = `Từ chối tự động do trùng lịch phòng ${item.roomCode}, ngày ${formattedDate}, ${item.slotName} (${item.slotCode}) với đơn ${code} đã được duyệt.`;
            const rejected = rejectConflicts.all(now, reasonForConflicts, code, code, item.roomCode, item.date, item.slotCode);
            for (const conflict of rejected) rejectedCodes.add(conflict.code);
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

const userAuthStmt = db.prepare(`
    SELECT username, password_hash AS passwordHash, password_salt AS passwordSalt,
        role, full_name AS fullName, email, phone, unit
    FROM NGUOI_DUNG
    WHERE username = ?
`);
const userProfileStmt = db.prepare(`
    SELECT username, role, full_name AS fullName, email, phone, unit
    FROM NGUOI_DUNG
    WHERE username = ?
`);
const insertUserStmt = db.prepare(`
    INSERT INTO NGUOI_DUNG
        (username, password_hash, password_salt, role, full_name, email, phone, unit, created_at)
    VALUES (?, ?, ?, 'applicant', ?, ?, ?, ?, ?)
`);
const updateUserPasswordStmt = db.prepare(`
    UPDATE NGUOI_DUNG
    SET password_hash = ?, password_salt = ?
    WHERE username = ?
`);

function getUserByUsername(username) {
    if (typeof username !== 'string' || !username.trim()) return null;
    return userProfileStmt.get(username.trim().toLowerCase()) ?? null;
}

function authenticateUser(username, password) {
    if (typeof username !== 'string' || !username.trim()) return null;
    const record = userAuthStmt.get(username.trim().toLowerCase());
    if (!record) return null;
    if (!verifyPassword(password, record.passwordHash, record.passwordSalt)) return null;
    return {
        username: record.username,
        role: record.role,
        fullName: record.fullName,
        email: record.email,
        phone: record.phone,
        unit: record.unit
    };
}

function registerUser({ username, password, fullName, email, phone = null, unit = null }) {
    return transaction(() => {
        const normalizedUsername = username.trim().toLowerCase();
        if (userProfileStmt.get(normalizedUsername)) {
            return { status: 409, error: 'Tên đăng nhập đã tồn tại. Vui lòng chọn tên khác.' };
        }
        const { passwordHash, passwordSalt } = hashPassword(password);
        const normalizedEmail = email.trim().toLowerCase();
        insertUserStmt.run(
            normalizedUsername,
            passwordHash,
            passwordSalt,
            fullName.trim(),
            normalizedEmail,
            phone ? phone.trim() : null,
            unit ? unit.trim() : null,
            new Date().toISOString()
        );
        return { user: userProfileStmt.get(normalizedUsername) };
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
        return { user: userProfileStmt.get(normalizedUsername) };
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
    roomDetails, getOptions, createOrder, ordersForUser, orderForUser, cancelOrder,
    requestCancelApprovedOrder, getCancelPolicyStatus, _shiftCancelledAtForTest,
    listReviewQueue, getReview, reviewOrder, cancelApprovedOrder, getStaffRoomSchedule,
    slots, slotByCode, scheduleFrames, importSchedule,
    listBookingRecords, getBookingRecord, claimReviewEmail, settleReviewEmail, retryFailedReviewEmails,
    formatOrderEmail, getMinAdvanceDays, addWorkingDays,
    getUserByUsername, authenticateUser, registerUser, resetUserPassword,
    seedAllBuildingsSchedule, dateFromToday, getRoomsWithBuildings
};