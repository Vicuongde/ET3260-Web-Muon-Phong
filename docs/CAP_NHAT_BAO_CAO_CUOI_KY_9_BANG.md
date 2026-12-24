# Cập nhật Báo cáo Cuối kỳ — Mô hình Dữ liệu 9 Bảng & Tổng hợp Nâng cấp Hệ thống (ET3260)

Tài liệu này tổng hợp chính xác cấu trúc Cơ sở dữ liệu SQLite (`STRICT`, `PRAGMA foreign_keys = ON`) hiện hành từ mã nguồn `booking-store.js` (đối chiếu trực tiếp bằng `PRAGMA table_info`, `PRAGMA foreign_key_list` và `PRAGMA index_list`), kèm sơ đồ ERD chuẩn ký pháp **Crow's Foot**, từ điển dữ liệu 9 bảng, các điểm đã sửa so với ERD giữa kỳ và bảng tổng hợp nâng cấp nghiệp vụ/bảo mật qua các giai đoạn (Phase 1–12.5).

---

## 1. Sơ đồ ERD 9 Bảng (Mermaid `erDiagram` — Ký pháp Crow's Foot)

```mermaid
erDiagram
    PHONG ||--o{ LICH_PHONG : "co_lich_nen"
    CA_SU_DUNG ||--o{ LICH_PHONG : "chia_khung_ca"
    CA_SU_DUNG ||--o{ TIET_HOC : "gom_cac_tiet"
    LICH_PHONG ||--o{ CHI_TIET_DON_DANG_KY : "duoc_dat_trong"
    TIET_HOC ||--o{ CHI_TIET_DON_DANG_KY : "chi_dinh_tiet"
    DON_DANG_KY ||--|{ CHI_TIET_DON_DANG_KY : "gom_chi_tiet"
    DON_DANG_KY ||--o{ REVIEW_EMAIL_OUTBOX : "sinh_thong_bao"
    NGUOI_DUNG ||--o{ DON_DANG_KY : "gui_don"
    DON_DANG_KY |o--o{ DON_DANG_KY : "tu_choi_trung_voi"

    PHONG {
        TEXT code PK
        INTEGER active
        INTEGER capacity
        TEXT room_type
        INTEGER demo
    }

    CA_SU_DUNG {
        TEXT code PK
        TEXT name
        TEXT start_time
        TEXT end_time
    }

    TIET_HOC {
        TEXT code PK
        TEXT slot_code FK
        INTEGER period_number UK
        TEXT name
        TEXT start_time
        TEXT end_time
    }

    LICH_PHONG {
        TEXT room_code PK,FK
        TEXT use_date PK
        TEXT slot_code PK,FK
        TEXT status
        TEXT note
    }

    NGUOI_DUNG {
        TEXT username PK
        TEXT password_hash
        TEXT password_salt
        TEXT role
        TEXT full_name
        TEXT email UK
        TEXT phone
        TEXT unit
        TEXT created_at
        INTEGER email_verified
        TEXT email_verified_at
        TEXT canonical_email UK
        TEXT google_sub UK
    }

    DON_DANG_KY {
        TEXT code PK
        TEXT user_id FK
        TEXT loai_dang_ky
        TEXT full_name
        TEXT phone
        TEXT email
        TEXT unit
        TEXT purpose
        TEXT submitted_at
        TEXT status
        TEXT cancelled_by
        TEXT vai_tro_nguoi_huy
        TEXT cancelled_at
        TEXT cancellation_reason
        TEXT cancel_requested_at
        TEXT cancel_request_reason
        TEXT cancel_reject_note
        TEXT reviewed_by
        TEXT reviewed_at
        TEXT rejection_reason
        TEXT approved_order_code FK
    }

    CHI_TIET_DON_DANG_KY {
        TEXT order_code PK,FK
        TEXT room_code PK,FK
        TEXT use_date PK,FK
        TEXT slot_code PK,FK
        TEXT period_code PK,FK
    }

    REVIEW_EMAIL_OUTBOX {
        INTEGER id PK
        TEXT order_code FK
        TEXT result
        TEXT recipient
        TEXT subject
        TEXT body
        TEXT created_at
        TEXT status
        INTEGER attempts
        TEXT claim_token
        TEXT lease_until
        TEXT sent_at
        TEXT last_error
    }

    EMAIL_VERIFICATION_CODES {
        TEXT id PK
        TEXT email
        TEXT purpose
        TEXT code_hash
        TEXT code_salt
        TEXT payload_json
        INTEGER attempts
        INTEGER max_attempts
        TEXT expires_at
        TEXT resend_available_at
        INTEGER resend_count
        TEXT consumed_at
        TEXT created_at
        TEXT request_ip
    }
```

> **Ghi chú thiết kế bảng độc lập `EMAIL_VERIFICATION_CODES`:**
> Bảng `EMAIL_VERIFICATION_CODES` cố ý **không đặt khóa ngoại cứng (`FOREIGN KEY`)** sang `NGUOI_DUNG`, vì ở luồng đăng ký mới (`purpose = 'REGISTER'`), bản ghi người dùng trong `NGUOI_DUNG` **chưa được tạo** cho đến khi người dùng nhập đúng mã OTP 6 chữ số. Khi xác thực thành công, hệ thống thực hiện trong cùng một giao dịch `BEGIN IMMEDIATE`: tạo bản ghi vào `NGUOI_DUNG` (`email_verified = 1`) và đánh dấu `consumed_at` trên `EMAIL_VERIFICATION_CODES`.

---

## 2. Từ điển Dữ liệu Đầy đủ 9 Bảng

### 2.1. Bảng `PHONG` (Danh mục phòng học, phòng máy tính)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `code` | `TEXT` | `PRIMARY KEY` | Mã phòng duy nhất (ví dụ `D9-201`, `C7-305`). |
| `active` | `INTEGER` | `NOT NULL`, `CHECK (active IN (0, 1))` | Trạng thái hoạt động (`1`: đang hoạt động, `0`: tạm ngưng). |
| `capacity` | `INTEGER` | `NULL` | Sức chứa (số chỗ ngồi). |
| `room_type` | `TEXT` | `NULL` | Loại phòng (`Phòng học`, `Phòng thực hành máy tính`). |
| `demo` | `INTEGER` | `NOT NULL`, `CHECK (demo IN (0, 1))` | Cờ đánh dấu phòng mẫu nền ban đầu. |

- **Chỉ mục:** `idx_phong_active_code ON PHONG(active, code)`.

### 2.2. Bảng `CA_SU_DUNG` (3 ca sử dụng chuẩn)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `code` | `TEXT` | `PRIMARY KEY` | Mã ca (`CA_SANG`, `CA_CHIEU`, `CA_TOI`). |
| `name` | `TEXT` | `NOT NULL` | Tên ca (`Ca sáng`, `Ca chiều`, `Ca tối`). |
| `start_time` | `TEXT` | `NOT NULL`, `CHECK (start_time < end_time)` | Giờ bắt đầu (`06:45`, `12:30`, `17:45`). |
| `end_time` | `TEXT` | `NOT NULL` | Giờ kết thúc (`11:50`, `17:35`, `20:15`). |

### 2.3. Bảng `TIET_HOC` (15 tiết học chi tiết `T01`–`T15`)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `code` | `TEXT` | `PRIMARY KEY` | Mã tiết (`T01`..`T15`). |
| `slot_code` | `TEXT` | `NOT NULL`, `FK → CA_SU_DUNG(code)` | Ca chứa tiết học (`CA_SANG`: T01–T06; `CA_CHIEU`: T07–T12; `CA_TOI`: T13–T15). |
| `period_number` | `INTEGER` | `NOT NULL`, `UNIQUE` | Số thứ tự tiết (`1`..`15`). |
| `name` | `TEXT` | `NOT NULL` | Tên hiển thị (`Tiết 1`..`Tiết 15`). |
| `start_time` | `TEXT` | `NOT NULL`, `CHECK (start_time < end_time)` | Giờ bắt đầu tiết (`HH:mm`). |
| `end_time` | `TEXT` | `NOT NULL` | Giờ kết thúc tiết (`HH:mm`). |

### 2.4. Bảng `LICH_PHONG` (Lịch nền theo phòng–ngày–ca)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `room_code` | `TEXT` | `PK`, `NOT NULL`, `FK → PHONG(code)` | Mã phòng. |
| `use_date` | `TEXT` | `PK`, `NOT NULL` | Ngày sử dụng (`YYYY-MM-DD`, giờ `Asia/Ho_Chi_Minh`). |
| `slot_code` | `TEXT` | `PK`, `NOT NULL`, `FK → CA_SU_DUNG(code)` | Mã ca sử dụng. |
| `status` | `TEXT` | `NOT NULL`, `CHECK (status IN ('TRONG', 'KHONG_KHA_DUNG', 'CO_LICH_CO_DINH'))` | Trạng thái nền của ca. |
| `note` | `TEXT` | `NULL` | Ghi chú lịch cố định / bảo trì / mở đăng ký. |

- **Khóa chính tổ hợp:** `PRIMARY KEY (room_code, use_date, slot_code)`.
- **Chỉ mục:** `idx_lich_phong_date_room_slot ON LICH_PHONG(use_date, room_code, slot_code)`.

### 2.5. Bảng `NGUOI_DUNG` (Tài khoản người đăng ký & cán bộ quản lý)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `username` | `TEXT` | `PRIMARY KEY` | Tên đăng nhập chữ thường (`4–32` ký tự `[a-z0-9_]`). |
| `password_hash` | `TEXT` | `NOT NULL` | Chuỗi băm mật khẩu (`scryptSync`, 64 byte hex). |
| `password_salt` | `TEXT` | `NOT NULL` | Salt ngẫu nhiên riêng từng tài khoản (16 byte hex). |
| `role` | `TEXT` | `NOT NULL`, `CHECK (role IN ('applicant', 'staff'))` | Vai trò (`applicant`: Người đăng ký, `staff`: Cán bộ Phòng KHĐT-KT). |
| `full_name` | `TEXT` | `NOT NULL` | Họ và tên hiển thị. |
| `email` | `TEXT` | `NOT NULL`, `UNIQUE (LOWER(TRIM(email)))` | Địa chỉ email gốc đã chuẩn hóa chữ thường. |
| `phone` | `TEXT` | `NULL` | Số điện thoại liên hệ. |
| `unit` | `TEXT` | `NULL` | Đơn vị công tác hoặc lớp. |
| `created_at` | `TEXT` | `NOT NULL` | Thời điểm tạo tài khoản (ISO-8601). |
| `email_verified` | `INTEGER` | `NOT NULL DEFAULT 0`, `CHECK (email_verified IN (0, 1))` | Trạng thái xác thực email (`1`: đã xác thực, bắt buộc khi đặt phòng). |
| `email_verified_at` | `TEXT` | `NULL` | Thời điểm xác thực email thành công. |
| `canonical_email` | `TEXT` | `NULL`, `UNIQUE WHERE NOT NULL` | Email chuẩn hóa chống bí danh dấu chấm/`+tag` cho Gmail; giữ nguyên dấu chấm cho email trường (`@sis.hust.edu.vn`, `@ueh.edu.vn`). |
| `google_sub` | `TEXT` | `NULL`, `UNIQUE WHERE NOT NULL` | Định danh duy nhất (`sub`) từ Google OAuth 2.0 ID Token khi đăng nhập/liên kết bằng Google. |

- **Chỉ mục duy nhất:**
  - `idx_nguoi_dung_email_unique ON NGUOI_DUNG(LOWER(TRIM(email)))`
  - `idx_nguoi_dung_canonical_email_unique ON NGUOI_DUNG(canonical_email) WHERE canonical_email IS NOT NULL`
  - `idx_nguoi_dung_google_sub_unique ON NGUOI_DUNG(google_sub) WHERE google_sub IS NOT NULL`

### 2.6. Bảng `DON_DANG_KY` (Đơn đăng ký sử dụng phòng)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `code` | `TEXT` | `PRIMARY KEY` | Mã đơn tuần tự (`DK000101`, `DK000102`...). |
| `user_id` | `TEXT` | `NOT NULL` *(tham chiếu logic `NGUOI_DUNG.username`)* | Tài khoản gửi đơn. |
| `loai_dang_ky` | `TEXT` | `NOT NULL DEFAULT 'MOT_PHONG'`, `CHECK (IN ('MOT_PHONG', 'NHIEU_PHONG'))` | Đăng ký 1 phòng hay nhiều phòng (`>= 2` phòng). |
| `full_name` | `TEXT` | `NOT NULL` | Họ tên người liên hệ. |
| `phone` | `TEXT` | `NOT NULL` | Số điện thoại liên hệ. |
| `email` | `TEXT` | `NOT NULL` | Email liên hệ (luôn ép bằng `NGUOI_DUNG.email` đã xác thực). |
| `unit` | `TEXT` | `NOT NULL` | Đơn vị hoặc lớp. |
| `purpose` | `TEXT` | `NOT NULL` | Mục đích sử dụng phòng. |
| `submitted_at` | `TEXT` | `NOT NULL` | Thời điểm gửi đơn (ISO-8601, dùng làm mốc FIFO & neo `leadDays`). |
| `status` | `TEXT` | `NOT NULL`, `CHECK (IN ('CHO_DUYET', 'DA_DUYET', 'YEU_CAU_HUY', 'DA_HUY', 'TU_CHOI'))` | Trạng thái xử lý đơn. |
| `cancelled_by` | `TEXT` | `NULL` | Người thực hiện hủy đơn. |
| `vai_tro_nguoi_huy` | `TEXT` | `NULL`, `CHECK (IS NULL OR IN ('NGUOI_DANG_KY', 'QUAN_LY'))` | Vai trò người hủy. |
| `cancelled_at` | `TEXT` | `NULL` | Thời điểm hủy đơn. |
| `cancellation_reason` | `TEXT` | `NULL` | Lý do hủy đơn. |
| `cancel_requested_at` | `TEXT` | `NULL` | Thời điểm người dùng gửi yêu cầu hủy đơn đã duyệt. |
| `cancel_request_reason` | `TEXT` | `NULL` | Lý do xin hủy phòng đã duyệt. |
| `cancel_reject_note` | `TEXT` | `NULL` | Ghi chú của cán bộ khi từ chối yêu cầu hủy. |
| `reviewed_by` | `TEXT` | `NULL` | Cán bộ xét duyệt (hoặc `'HỆ THỐNG'` khi tự động từ chối trùng). |
| `reviewed_at` | `TEXT` | `NULL` | Thời điểm xét duyệt (được giữ nguyên vết ngay cả khi bị hủy sau duyệt). |
| `rejection_reason` | `TEXT` | `NULL` | Lý do từ chối. |
| `approved_order_code` | `TEXT` | `NULL`, `FK → DON_DANG_KY(code)` | Mã đơn thắng cuộc gây từ chối tự động do trùng tiết. |

- **Chỉ mục:** `idx_order_user`, `idx_order_status_submitted`, `idx_order_user_status`.

### 2.7. Bảng `CHI_TIET_DON_DANG_KY` (Chi tiết từng tiết/phòng của đơn)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `order_code` | `TEXT` | `PK`, `NOT NULL`, `FK → DON_DANG_KY(code)` | Mã đơn đăng ký. |
| `room_code` | `TEXT` | `PK`, `NOT NULL`, `FK → LICH_PHONG` | Mã phòng. |
| `use_date` | `TEXT` | `PK`, `NOT NULL`, `FK → LICH_PHONG` | Ngày sử dụng. |
| `slot_code` | `TEXT` | `PK`, `NOT NULL`, `FK → LICH_PHONG` | Mã ca sử dụng. |
| `period_code` | `TEXT` | `PK`, `NOT NULL`, `FK → TIET_HOC(code)` | Mã tiết học (`T01`..`T15`). |

- **Khóa chính tổ hợp:** `PRIMARY KEY (order_code, room_code, use_date, slot_code, period_code)`.
- **Khóa ngoại tổ hợp:** `FOREIGN KEY (room_code, use_date, slot_code) REFERENCES LICH_PHONG(room_code, use_date, slot_code)`.
- **Chỉ mục:** `idx_order_frame`, `idx_chi_tiet_date_order`, `idx_chi_tiet_slot_period`.

### 2.8. Bảng `REVIEW_EMAIL_OUTBOX` (Hàng đợi gửi email thông báo bền vững)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `id` | `INTEGER` | `PRIMARY KEY` | ID tự tăng. |
| `order_code` | `TEXT` | `NOT NULL`, `FK → DON_DANG_KY(code)`, `UNIQUE(order_code, result)` | Mã đơn liên quan. |
| `result` | `TEXT` | `NOT NULL`, `CHECK (IN ('CHO_DUYET', 'DA_DUYET', 'TU_CHOI', 'YEU_CAU_HUY', 'TU_CHOI_HUY', 'DA_HUY'))` | Loại sự kiện thông báo. |
| `recipient` | `TEXT` | `NOT NULL` | Email người nhận. |
| `subject` | `TEXT` | `NOT NULL` | Tiêu đề email. |
| `body` | `TEXT` | `NOT NULL` | Nội dung email tiếng Việt. |
| `created_at` | `TEXT` | `NOT NULL` | Thời điểm đưa vào hàng đợi. |
| `status` | `TEXT` | `NOT NULL DEFAULT 'PENDING'`, `CHECK (IN ('PENDING', 'SENDING', 'SENT', 'FAILED'))` | Trạng thái gửi. |
| `attempts` | `INTEGER` | `NOT NULL DEFAULT 0` | Số lần đã thử gửi. |
| `claim_token` | `TEXT` | `NULL` | Token lease chống worker gửi trùng. |
| `lease_until` | `TEXT` | `NULL` | Thời hạn giữ lease xử lý. |
| `sent_at` | `TEXT` | `NULL` | Thời điểm gửi thành công. |
| `last_error` | `TEXT` | `NULL` | Mã lỗi lần gửi gần nhất (nếu thất bại). |

- **Chỉ mục:** `idx_review_email_status ON REVIEW_EMAIL_OUTBOX(status, id)`.

### 2.9. Bảng `EMAIL_VERIFICATION_CODES` (Phiên xác thực OTP 6 chữ số)
| Tên cột | Kiểu | Ràng buộc | Mô tả |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | UUID định danh phiên xác thực (`verificationId`). |
| `email` | `TEXT` | `NOT NULL` | Email nhận mã OTP (chữ thường, đã trim). |
| `purpose` | `TEXT` | `NOT NULL`, `CHECK (purpose IN ('REGISTER', 'RESET_PASSWORD'))` | Mục đích phiên (cách ly tuyệt đối giữa Đăng ký và Quên mật khẩu). |
| `code_hash` | `TEXT` | `NOT NULL` | Mã băm OTP (`scryptSync`, 32 byte hex). |
| `code_salt` | `TEXT` | `NOT NULL` | Salt riêng của mã OTP (16 byte hex). |
| `payload_json` | `TEXT` | `NULL` | Dữ liệu tạm (`REGISTER`: hồ sơ + `passwordHash`/`passwordSalt`, **không lưu mật khẩu thô**; `RESET_PASSWORD`: chỉ lưu `{ username }`). |
| `attempts` | `INTEGER` | `NOT NULL DEFAULT 0`, `CHECK (attempts >= 0)` | Số lần nhập sai hiện tại (commit bền trong transaction). |
| `max_attempts` | `INTEGER` | `NOT NULL DEFAULT 5`, `CHECK (max_attempts > 0)` | Giới hạn nhập sai tối đa (`5` lần). |
| `expires_at` | `TEXT` | `NOT NULL` | Thời điểm hết hạn OTP (`+10 phút`). |
| `resend_available_at` | `TEXT` | `NOT NULL` | Mốc hết cooldown gửi lại mã (`+60 giây`). |
| `resend_count` | `INTEGER` | `NOT NULL DEFAULT 0`, `CHECK (resend_count >= 0 AND resend_count <= 3)` | Số lần đã gửi lại mã (tối đa `3` lần). |
| `consumed_at` | `TEXT` | `NULL` | Thời điểm tiêu thụ / vô hiệu hóa phiên. |
| `created_at` | `TEXT` | `NOT NULL` | Thời điểm khởi tạo phiên. |
| `request_ip` | `TEXT` | `NULL` | Địa chỉ IP yêu cầu mã (phục vụ kiểm soát lạm dụng). |

- **Chỉ mục:** `idx_email_verif_lookup`, `idx_email_verif_ip_created`.

---

## 3. Bốn lỗi đã khắc phục so với ERD Giữa kỳ

| STT | Hạn chế ở ERD Giữa kỳ | Cách khắc phục ở Bản Cuối kỳ |
| --- | --- | --- |
| 1 | Đường nối `PHONG` / `CA_SU_DUNG` đi thẳng vào `CHI_TIET_DON_DANG_KY` gây dư thừa đường dẫn quan hệ. | `CHI_TIET_DON_DANG_KY` tham chiếu khóa ngoại tổ hợp `(room_code, use_date, slot_code)` trực tiếp vào `LICH_PHONG` và `period_code` vào `TIET_HOC`. |
| 2 | Thiếu khóa chính tổ hợp cho `LICH_PHONG` và `CHI_TIET_DON_DANG_KY`. | Thiết lập khóa chính tự nhiên `PRIMARY KEY (room_code, use_date, slot_code)` cho `LICH_PHONG` và `PRIMARY KEY (order_code, room_code, use_date, slot_code, period_code)` cho `CHI_TIET_DON_DANG_KY`. |
| 3 | Quan hệ giữa `DON_DANG_KY` và `CHI_TIET_DON_DANG_KY` ở bản cũ giới hạn `1–1` (chỉ 1 ca/đơn). | Mở rộng thành quan hệ **`1–N`** hỗ trợ đặt nhiều tiết, nhiều ca và nhiều phòng (`NHIEU_PHONG`) trong cùng một đơn. |
| 4 | Trộn ký pháp Chen (hình thoi) và Crow's Foot; thiếu cột phân vai trò hủy & trạng thái chờ duyệt hủy. | Thống nhất hoàn toàn ký pháp **Crow's Foot** (Mermaid `erDiagram`); bổ sung `vai_tro_nguoi_huy`, trạng thái `YEU_CAU_HUY`, các cột xác thực email/Google và bảng `TIET_HOC`, `NGUOI_DUNG`, `REVIEW_EMAIL_OUTBOX`, `EMAIL_VERIFICATION_CODES`. |

---

## 4. Bảng tổng hợp Nâng cấp Nghiệp vụ & Bảo mật (Phase 1–12.5)

| Nhóm hạng mục | Nội dung nâng cấp đã hoàn thiện |
| --- | --- |
| **Kiến trúc Ca → Tiết & Excel** | Bổ sung bảng `TIET_HOC` (15 tiết `T01`–`T15`), cho phép đặt chi tiết từng tiết hoặc cả ca, giao diện accordion xổ xuống từng tiết trên thẻ phòng; giữ nguyên `LICH_PHONG` ở cấp Ca để tương thích 100% với tính năng Import/Export mẫu Excel theo Ca và atomic rollback khi xung đột đơn `DA_DUYET`. |
| **Mốc thời gian & 5 bậc ưu tiên** | Linh hoạt hóa `MIN_ADVANCE_DAYS` (mặc định `0` cho demo, có thể đặt `3` ngày làm việc); bổ sung toggle `1 phòng` (`0–6` ngày) và `Nhiều phòng` (`>= 7` ngày) kèm ngoại lệ mềm, lịch nền 29 ngày và hệ thống phân tầng **5 bậc ưu tiên** (neo `leadDays` theo `submitted_at`) kết hợp hàng đợi FIFO khi cán bộ xét duyệt. |
| **Hủy đơn phân tầng & Chống spam** | Cấp 1: tự hủy đơn `CHO_DUYET` (giới hạn 3 lần/ngày, cooldown 60s, không gửi email rác cho cán bộ). Cấp 2: luồng `YEU_CAU_HUY` trực tiếp trên web cho đơn `DA_DUYET` để cán bộ duyệt/từ chối hủy. Ràng buộc mỗi tài khoản tối đa 1 đơn đang chờ xử lý. |
| **Xác thực Email thật 3 lớp & OTP 6 số** | Lớp 1: cú pháp + chặn 45 domain rác/mẫu + gợi ý sửa lỗi gõ nhầm (`@gmail.com`, `@sis.hust.edu.vn`, `@ueh.edu.vn`) + allowlist tùy chọn `REGISTER_ALLOWED_DOMAINS` + chuẩn hóa `canonical_email` (bảo toàn dấu `.` cho email trường). Lớp 2: tra DNS MX (timeout 3s, fail-open). Lớp 3: OTP 6 số cho cả **Đăng ký** và **Quên mật khẩu** (hiệu lực 10 phút, khóa sau 5 lần sai, tối đa 3 lần gửi lại/60s, thu hồi toàn bộ phiên cũ khi đổi mật khẩu). Khóa `POST /api/register` & `POST /api/forgot-password` cũ; ép `email_verified = 1` và khóa `readonly` email khi đặt phòng. |
| **Google OAuth 2.0 (ID Token)** | Tích hợp Đăng ký / Đăng nhập bằng Google qua HTTPS cổng 443 (`GOOGLE_CLIENT_ID`), dùng `fetch` và `node:crypto` tích hợp sẵn của Node.js 24 (không cài thêm thư viện npm), tự động ẩn khi chưa cấu hình, liên kết an toàn với tài khoản cũ qua `canonical_email` và `google_sub`. |
| **An toàn vận hành & Cloud** | Captcha SVG nội bộ dùng 1 lần, Rate Limiting theo IP & email, khóa tranh chấp đồng thời 2 cán bộ duyệt cùng lúc (`BEGIN IMMEDIATE` + `busy_timeout`), cơ chế gửi mail qua **HTTPS Webhook (`EMAIL_WEBHOOK_URL`)** vượt chặn cổng SMTP 587 trên Render Free Tier. |

---

## 5. Số liệu Thực nghiệm (Khởi động sạch `:memory:` & Kiểm thử tự động)

Đo trực tiếp trên môi trường Node.js `24.15.0` (SQLite `:memory:`, ngày đo `2026-12-24` theo giờ `Asia/Ho_Chi_Minh`):

- **Số bảng CSDL:** `9` bảng, `14` chỉ mục (index) tùy chỉnh, `PRAGMA foreign_key_check` = **`0` lỗi**.
- **Quy mô danh mục:** `29` tòa nhà / `497` phòng hoạt động; `3` ca / `15` tiết học.
- **Lịch nền 29 ngày (`2026-12-24` → `2027-01-21`):** `43.239` khung lịch (`497 × 29 × 3`), tổng cộng `43.660` dòng trong `LICH_PHONG` (bao gồm các ngày demo cố định).
- **Hiệu năng đo thực tế:**
  - `seedAllBuildingsSchedule(28)` lần 2 (short-circuit khi đã đủ dữ liệu): **`2.08 ms`**.
  - Truy vấn `GET /api/rooms?date=2026-12-24&includeSlots=1` (trả đầy đủ 497 phòng × 3 ca × 15 tiết): **`51.39 ms`**.
- **Kiểm thử tự động (`npm test`):** **`14/14` kịch bản PASS (0 lỗi)** trong ~8.3 giây; kiểm tra cú pháp **`17/17` tệp `.js` OK**.
