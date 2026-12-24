# ET3260 — Website Đăng ký Mượn Phòng học, Phòng máy tính

Ứng dụng web phục vụ đồ án môn **Kỹ thuật phần mềm ứng dụng (ET3260)**, xây dựng trên **Node.js 24 (tích hợp `node:sqlite`)**, **Express 5.3.0**, **Nodemailer 10.6.1** và **read-excel-file 9.3.20** (không dùng framework frontend nặng). Quy trình nghiệp vụ bám sát mô hình **Phòng KHĐT-KT (UEH)** kết hợp danh mục **29 tòa nhà / 497 phòng học & phòng máy tính** và lịch mẫu HUST.

## Tính năng & Kiến trúc chính

- **Cơ sở dữ liệu SQLite 9 bảng (`STRICT`, bật `PRAGMA foreign_keys = ON`)**:
  `PHONG`, `CA_SU_DUNG`, `TIET_HOC`, `LICH_PHONG`, `DON_DANG_KY`, `CHI_TIET_DON_DANG_KY`, `NGUOI_DUNG`, `REVIEW_EMAIL_OUTBOX`, `EMAIL_VERIFICATION_CODES` (xem chi tiết sơ đồ ERD và Từ điển dữ liệu tại [docs/CAP_NHAT_BAO_CAO_CUOI_KY_9_BANG.md](docs/CAP_NHAT_BAO_CAO_CUOI_KY_9_BANG.md)).
- **Cấu trúc Ca → Tiết (3 ca / 15 tiết học)**:
  - `CA_SANG` (`06:45–11:50`, Tiết 1–6), `CA_CHIEU` (`12:30–17:35`, Tiết 7–12), `CA_TOI` (`17:45–20:15`, Tiết 13–15).
  - Hỗ trợ đặt chi tiết từng tiết hoặc cả ca, giao diện accordion xổ xuống từng tiết trên thẻ phòng, phân trang 24 phòng/lô, và vẫn tương thích ngược với file Excel nhập lịch theo Ca.
- **Lịch nền 29 ngày & Phân tầng 5 bậc ưu tiên xét duyệt**:
  - Tự động sinh lịch nền idempotent phủ 29 ngày (`hôm nay` → `+28 ngày` theo giờ `Asia/Ho_Chi_Minh`, 43.239 khung lịch), có short-circuit khởi động ~2 ms khi đã đủ dữ liệu.
  - Chế độ **`1 phòng`** (khung chuẩn `0–6 ngày`, hỗ trợ ngoại lệ đặt xa) và **`Nhiều phòng`** (`>= 2 phòng`, khung chuẩn `>= 7 ngày`, hỗ trợ ngoại lệ đặt gấp) với 5 bậc ưu tiên kết hợp hàng đợi FIFO khi xét duyệt.
- **Luồng Hủy đơn phân tầng & Yêu cầu hủy sau duyệt (`YEU_CAU_HUY`)**:
  - Người đăng ký được tự hủy đơn `CHO_DUYET` (giới hạn 3 lần/ngày, cooldown 60 giây giữa các lượt hủy-đặt mới) và gửi yêu cầu hủy phòng (`YEU_CAU_HUY`) cho đơn `DA_DUYET` để cán bộ xét duyệt.
- **Xác thực Email thật 3 lớp + OTP 6 số + Google OAuth 2.0**:
  - **Đăng ký 2 bước OTP** (`/api/register/request-otp`, `verify-otp`, `resend-otp`): lọc cú pháp + chặn 45 tên miền rác/mẫu + gợi ý sửa lỗi gõ nhầm (`@gmail.com`, `@sis.hust.edu.vn`, `@ueh.edu.vn`) + chuẩn hóa `canonical_email` cho Gmail (bảo toàn dấu chấm cho email trường) + kiểm tra DNS MX (timeout 3s, fail-open) + gửi OTP 6 số (hiệu lực 10 phút, sai tối đa 5 lần, gửi lại tối đa 3 lần, cooldown 60s). Khóa hoàn toàn `POST /api/register` cũ.
  - **Quên mật khẩu 2 bước OTP** (`/api/forgot-password/request-otp`, `verify-otp`, `resend-otp`): thu hồi toàn bộ phiên đăng nhập cũ khi đổi mật khẩu thành công. Khóa hoàn toàn `POST /api/forgot-password` cũ.
  - **Đăng ký / Đăng nhập bằng Google** (Google Identity Services / OAuth 2.0 ID Token, `GET /api/auth/config`, `POST /api/auth/google`, `POST /api/auth/google/complete`): tự động ẩn/hiện theo `GOOGLE_CLIENT_ID`.
  - **Khóa email khi đặt phòng**: `POST /api/bookings` bắt buộc `email_verified = 1` (`403`) và ép email lưu đơn/gửi thông báo luôn bằng email đã xác thực trong `NGUOI_DUNG` (ô Email hiển thị `readonly`).
- **Bảo mật & Thông báo Email**:
  - Captcha SVG nội bộ (dùng 1 lần), Rate Limiting theo IP/email, khóa mật khẩu bằng `scryptSync` + salt riêng + `timingSafeEqual`, và hàng đợi Outbox 6 sự kiện hỗ trợ cả **SMTP** (local) lẫn **HTTPS Webhook (`EMAIL_WEBHOOK_URL`)** để vượt chặn cổng SMTP 587 trên Render Free Tier.

## Cài đặt & Khởi động trên localhost

Yêu cầu **Node.js 24.x** và **npm** (đã kiểm thử trên Node.js `24.15.0`, npm `11.12.1`).

```powershell
git clone https://github.com/Vicuongde/ET3260-Web-Muon-Phong.git
cd ET3260-Web-Muon-Phong
npm install
npm test
npm start
```

Mở [http://localhost:3000](http://localhost:3000/). Lần đầu khởi động, ứng dụng tự tạo `data/room-bookings.sqlite`, nạp 497 phòng/29 tòa nhà, 15 tiết học, lịch nền 29 ngày và 4 tài khoản demo.

## Cấu hình biến môi trường (`.env`)

Sao chép tệp mẫu [`.env.smtp.example`](.env.smtp.example) thành `.env` (tệp `.env` đã bị loại trừ trong `.gitignore`):

```powershell
Copy-Item .env.smtp.example .env
```

`npm start` (`node --env-file-if-exists=.env server.js`) và `npm run email:retry` tự động nạp `.env` nếu tồn tại:

| Biến môi trường | Mục đích |
| --- | --- |
| `PORT` | Cổng chạy server (mặc định `3000`). |
| `BOOKING_DB_PATH` | Đường dẫn tệp SQLite riêng (mặc định `data/room-bookings.sqlite`). |
| `MIN_ADVANCE_DAYS` | Số ngày làm việc tối thiểu đặt trước (mặc định `0` để demo; đặt `3` nếu bật quy tắc 3 ngày làm việc). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Gửi email thật qua SMTP (Gmail App Password hoặc Mailpit cục bộ). |
| `EMAIL_WEBHOOK_URL` | Gửi email qua HTTPS Webhook (khuyến nghị khi deploy Render Free Tier). |
| `EMAIL_CHECK_MX` | Kiểm tra bản ghi DNS MX khi đăng ký OTP (mặc định `true`; đặt `false` khi chạy offline). |
| `GOOGLE_CLIENT_ID` | Kích hoạt nút Đăng ký / Đăng nhập bằng Google (để trống để tự động ẩn). |
| `GOOGLE_SIGNUP_SECRET` | Khóa ký `googleSignupToken` (khuyến nghị đặt chuỗi ngẫu nhiên dài khi chạy production). |
| `REGISTER_ALLOWED_DOMAINS` | Giới hạn danh sách tên miền email được phép đăng ký mới (ví dụ `sis.hust.edu.vn,ueh.edu.vn,gmail.com,googlemail.com`; để trống để mở mọi email hợp lệ có DNS MX). |

## Tài khoản demo mặc định

Cả 4 tài khoản đều được seed sẵn với `email_verified = 1`:

| Vai trò | Tài khoản | Mật khẩu demo |
| --- | --- | --- |
| Người đăng ký | `demo01`, `demo02` | `Demo3260!` |
| Cán bộ Phòng KHĐT-KT | `canbo_demo`, `canbo02` | `CanBo3260!` |

## Kiểm thử tự động

Bộ kiểm thử tích hợp gồm **14 test case** chạy hoàn toàn trên SQLite `:memory:` với mock mailer/MX/Google verifier (không gửi email thật, không ảnh hưởng dữ liệu local):

```powershell
npm test
```

## Tài liệu báo cáo

- Sơ đồ ERD 9 bảng (Mermaid Crow's Foot), Từ điển dữ liệu và tổng hợp nâng cấp Phase 1–12.5: [docs/CAP_NHAT_BAO_CAO_CUOI_KY_9_BANG.md](docs/CAP_NHAT_BAO_CAO_CUOI_KY_9_BANG.md).
