const step1Panel = document.getElementById('forgot-step-1');
const step2Panel = document.getElementById('forgot-step-2');
const stepIndicator1 = document.getElementById('forgot-step-indicator-1');
const stepIndicator2 = document.getElementById('forgot-step-indicator-2');

const form = document.getElementById('forgotPasswordForm');
const statusMessage = document.getElementById('forgot-status');
const submitButton = document.getElementById('forgot-step1-submit');
const captchaImage = document.getElementById('captcha-image');
const captchaRefresh = document.getElementById('captcha-refresh');
const captchaIdInput = document.getElementById('captcha-id');
const captchaCodeInput = document.getElementById('captcha-code');

const verifyForm = document.getElementById('forgotVerifyForm');
const targetEmailEl = document.getElementById('forgot-target-email');
const otpCodeInput = document.getElementById('forgot-otp-code');
const newPasswordInput = document.getElementById('newPassword');
const confirmPasswordInput = document.getElementById('confirmPassword');
const ttlCountdownEl = document.getElementById('forgot-ttl-countdown');
const resendQuotaEl = document.getElementById('forgot-resend-quota');
const verifySubmitBtn = document.getElementById('forgot-verify-submit');
const resendBtn = document.getElementById('forgot-resend-btn');
const backBtn = document.getElementById('forgot-back-btn');
const otpStatusMessage = document.getElementById('forgot-otp-status');
const successBox = document.getElementById('forgot-success-box');
const successText = document.getElementById('forgot-success-text');

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const step1Inputs = [form.elements.username, form.elements.email, captchaCodeInput];
const step2Inputs = [otpCodeInput, newPasswordInput, confirmPasswordInput];

let verificationId = '';
let expiresAtMs = 0;
let resendAvailableAtMs = 0;
let resendRemaining = 3;
let otpLocked = false;
let ttlTimerId = null;
let resendTimerId = null;
let redirectTimerId = null;

function setStatus(el, message, type = 'error') {
    el.textContent = message || '';
    el.classList.remove('status-error', 'status-success', 'status-info');
    if (message) {
        el.classList.add(type === 'success' ? 'status-success' : (type === 'info' ? 'status-info' : 'status-error'));
    }
}

function clearValidationErrors(fields) {
    for (const field of fields) {
        if (field) field.classList.remove('field-invalid');
    }
}

for (const field of step1Inputs) {
    if (!field) continue;
    field.addEventListener('input', () => {
        field.classList.remove('field-invalid');
        if (statusMessage.textContent) setStatus(statusMessage, '');
    });
}

for (const field of [newPasswordInput, confirmPasswordInput]) {
    if (!field) continue;
    field.addEventListener('input', () => {
        field.classList.remove('field-invalid');
        if (otpStatusMessage.textContent) setStatus(otpStatusMessage, '');
    });
}

otpCodeInput.addEventListener('input', () => {
    const digitsOnly = otpCodeInput.value.replace(/\D/g, '').slice(0, 6);
    if (otpCodeInput.value !== digitsOnly) {
        otpCodeInput.value = digitsOnly;
    }
    otpCodeInput.classList.remove('field-invalid');
    if (otpStatusMessage.textContent) setStatus(otpStatusMessage, '');
});

otpCodeInput.addEventListener('paste', event => {
    const pasted = (event.clipboardData || window.clipboardData)?.getData('text') || '';
    const digits = pasted.replace(/\D/g, '').slice(0, 6);
    if (digits) {
        event.preventDefault();
        otpCodeInput.value = digits;
        otpCodeInput.classList.remove('field-invalid');
    }
});

async function loadCaptcha() {
    captchaIdInput.value = '';
    captchaCodeInput.value = '';
    captchaImage.replaceChildren();
    try {
        const response = await fetch('/api/captcha', { cache: 'no-store' });
        if (!response.ok) throw new Error();
        const { captchaId, svg } = await response.json();
        captchaIdInput.value = captchaId;
        const img = document.createElement('img');
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        img.alt = 'Mã bảo vệ Captcha';
        img.width = 180;
        img.height = 54;
        captchaImage.append(img);
    } catch {
        captchaImage.textContent = 'Không tải được mã bảo vệ.';
    }
}

captchaRefresh.addEventListener('click', loadCaptcha);

function stopOtpTimers() {
    if (ttlTimerId) {
        clearInterval(ttlTimerId);
        ttlTimerId = null;
    }
    if (resendTimerId) {
        clearInterval(resendTimerId);
        resendTimerId = null;
    }
}

function formatMmSs(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
}

function renderTtlTick() {
    const remainingSec = Math.ceil((expiresAtMs - Date.now()) / 1000);
    if (remainingSec <= 0) {
        ttlCountdownEl.textContent = 'Mã OTP đã hết hạn — vui lòng bấm Gửi lại mã.';
        ttlCountdownEl.classList.add('is-expired');
        verifySubmitBtn.disabled = true;
        if (ttlTimerId) {
            clearInterval(ttlTimerId);
            ttlTimerId = null;
        }
        return;
    }
    ttlCountdownEl.textContent = `Mã có hiệu lực trong: ${formatMmSs(remainingSec)}`;
    ttlCountdownEl.classList.remove('is-expired');
    if (!otpLocked) {
        verifySubmitBtn.disabled = false;
    }
}

function renderResendTick() {
    resendQuotaEl.textContent = `Còn ${resendRemaining}/3 lượt gửi lại`;
    if (resendRemaining <= 0) {
        resendBtn.disabled = true;
        resendBtn.textContent = 'Đã hết lượt gửi lại (0/3)';
        if (resendTimerId) {
            clearInterval(resendTimerId);
            resendTimerId = null;
        }
        return;
    }
    const waitSec = Math.ceil((resendAvailableAtMs - Date.now()) / 1000);
    if (waitSec > 0) {
        resendBtn.disabled = true;
        resendBtn.textContent = `Gửi lại mã (${waitSec}s)`;
    } else {
        resendBtn.disabled = false;
        resendBtn.textContent = `Gửi lại mã (còn ${resendRemaining}/3 lượt)`;
        if (resendTimerId) {
            clearInterval(resendTimerId);
            resendTimerId = null;
        }
    }
}

function startOtpTimers() {
    stopOtpTimers();
    renderTtlTick();
    renderResendTick();
    ttlTimerId = setInterval(renderTtlTick, 1000);
    resendTimerId = setInterval(renderResendTick, 1000);
}

function showStep(stepNumber) {
    const isStep2 = stepNumber === 2;
    step1Panel.hidden = isStep2;
    step2Panel.hidden = !isStep2;
    stepIndicator1.classList.toggle('is-active', !isStep2);
    stepIndicator1.classList.toggle('is-completed', isStep2);
    stepIndicator2.classList.toggle('is-active', isStep2);
    if (isStep2) {
        stepIndicator1.removeAttribute('aria-current');
        stepIndicator2.setAttribute('aria-current', 'step');
    } else {
        stepIndicator2.removeAttribute('aria-current');
        stepIndicator1.setAttribute('aria-current', 'step');
    }
}

function validateStep1() {
    clearValidationErrors(step1Inputs);
    const username = form.elements.username.value.trim();
    const email = form.elements.email.value.trim();
    const captchaCode = captchaCodeInput.value.trim();
    const checks = [
        [form.elements.username, !username, 'Vui lòng nhập tên đăng nhập.'],
        [form.elements.email, !email || !emailPattern.test(email), 'Vui lòng nhập địa chỉ email hợp lệ.'],
        [captchaCodeInput, !captchaCode, 'Vui lòng nhập mã bảo vệ (5 ký tự trong ảnh).']
    ];
    for (const [field, invalid, msg] of checks) {
        if (invalid) {
            field.classList.add('field-invalid');
            setStatus(statusMessage, msg, 'error');
            field.focus();
            return false;
        }
    }
    return true;
}

function validateStep2() {
    clearValidationErrors(step2Inputs);
    const code = otpCodeInput.value.trim();
    const newPassword = newPasswordInput.value;
    const confirmPassword = confirmPasswordInput.value;
    const checks = [
        [otpCodeInput, !/^\d{6}$/.test(code), 'Vui lòng nhập đúng mã OTP gồm 6 chữ số.'],
        [newPasswordInput, !newPassword, 'Vui lòng nhập mật khẩu mới.'],
        [newPasswordInput, newPassword.length < 8 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/\d/.test(newPassword), 'Mật khẩu mới phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.'],
        [confirmPasswordInput, !confirmPassword, 'Vui lòng nhập lại mật khẩu mới để xác nhận.'],
        [confirmPasswordInput, newPassword !== confirmPassword, 'Mật khẩu nhập lại không khớp.']
    ];
    for (const [field, invalid, msg] of checks) {
        if (invalid) {
            field.classList.add('field-invalid');
            setStatus(otpStatusMessage, msg, 'error');
            field.focus();
            return false;
        }
    }
    return true;
}

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    if (!validateStep1()) return;

    submitButton.disabled = true;
    const originalText = submitButton.textContent;
    submitButton.textContent = 'Đang kiểm tra & gửi mã...';
    setStatus(statusMessage, 'Đang xác minh tài khoản và gửi mã OTP 6 chữ số…', 'info');

    try {
        const payload = {
            username: form.elements.username.value.trim(),
            email: form.elements.email.value.trim(),
            captchaId: captchaIdInput.value,
            captchaCode: captchaCodeInput.value.trim()
        };
        const response = await fetch('/api/forgot-password/request-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        await loadCaptcha();

        if (!response.ok) {
            setStatus(statusMessage, data.error || 'Không thể gửi mã xác thực đặt lại mật khẩu.', 'error');
            return;
        }

        verificationId = data.verificationId;
        expiresAtMs = Date.parse(data.expiresAt) || (Date.now() + (data.expiresInSeconds || 600) * 1000);
        resendAvailableAtMs = Date.parse(data.resendAvailableAt) || (Date.now() + (data.resendCooldownSeconds || 60) * 1000);
        resendRemaining = typeof data.resendRemaining === 'number' ? data.resendRemaining : 3;
        otpLocked = false;

        targetEmailEl.textContent = data.maskedEmail || data.email || payload.email;
        otpCodeInput.value = '';
        newPasswordInput.value = '';
        confirmPasswordInput.value = '';
        verifyForm.hidden = false;
        successBox.hidden = true;
        setStatus(statusMessage, '');
        setStatus(otpStatusMessage, data.message || 'Mã OTP đã được gửi tới email của bạn.', 'info');

        showStep(2);
        startOtpTimers();
        otpCodeInput.focus();
    } catch {
        setStatus(statusMessage, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
        await loadCaptcha();
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalText;
    }
});

verifyForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (verifySubmitBtn.disabled) return;
    if (!validateStep2()) return;

    verifySubmitBtn.disabled = true;
    const originalText = verifySubmitBtn.textContent;
    verifySubmitBtn.textContent = 'Đang xác thực & đổi mật khẩu...';
    setStatus(otpStatusMessage, 'Đang xử lý đặt lại mật khẩu…', 'info');

    try {
        const response = await fetch('/api/forgot-password/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                verificationId,
                otpCode: otpCodeInput.value.trim(),
                newPassword: newPasswordInput.value,
                confirmPassword: confirmPasswordInput.value
            })
        });
        const data = await response.json();
        if (!response.ok) {
            if (data.locked) {
                otpLocked = true;
                verifySubmitBtn.disabled = true;
            }
            otpCodeInput.classList.add('field-invalid');
            setStatus(otpStatusMessage, data.error || 'Không thể đặt lại mật khẩu.', 'error');
            otpCodeInput.focus();
            return;
        }

        stopOtpTimers();
        try {
            sessionStorage.removeItem('et3260_nav_session');
        } catch {
            // Bỏ qua nếu trình duyệt chặn sessionStorage
        }
        verifyForm.hidden = true;
        successText.textContent = data.message || 'Đặt lại mật khẩu thành công. Toàn bộ phiên đăng nhập cũ đã được đăng xuất.';
        successBox.hidden = false;
        redirectTimerId = setTimeout(() => {
            location.assign('/login.html');
        }, 2000);
    } catch {
        setStatus(otpStatusMessage, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
    } finally {
        verifySubmitBtn.textContent = originalText;
        if (!otpLocked && expiresAtMs > Date.now() && !verifyForm.hidden) {
            verifySubmitBtn.disabled = false;
        }
    }
});

resendBtn.addEventListener('click', async () => {
    if (resendBtn.disabled || !verificationId) return;

    resendBtn.disabled = true;
    resendBtn.textContent = 'Đang gửi lại mã...';
    setStatus(otpStatusMessage, 'Đang gửi lại mã xác thực mới…', 'info');

    try {
        const response = await fetch('/api/forgot-password/resend-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ verificationId })
        });
        const data = await response.json();
        if (!response.ok) {
            if (data.retryAfterSeconds) {
                resendAvailableAtMs = Date.now() + data.retryAfterSeconds * 1000;
            }
            if (data.errorCode === 'MAX_RESENDS') {
                resendRemaining = 0;
            }
            setStatus(otpStatusMessage, data.error || 'Không thể gửi lại mã OTP.', 'error');
            startOtpTimers();
            return;
        }

        expiresAtMs = Date.parse(data.expiresAt) || (Date.now() + (data.expiresInSeconds || 600) * 1000);
        resendAvailableAtMs = Date.parse(data.resendAvailableAt) || (Date.now() + (data.resendCooldownSeconds || 60) * 1000);
        resendRemaining = typeof data.resendRemaining === 'number' ? data.resendRemaining : Math.max(0, resendRemaining - 1);
        otpLocked = false;
        otpCodeInput.value = '';
        otpCodeInput.classList.remove('field-invalid');
        setStatus(otpStatusMessage, data.message || 'Đã gửi lại mã OTP mới.', 'success');
        startOtpTimers();
        otpCodeInput.focus();
    } catch {
        setStatus(otpStatusMessage, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
        startOtpTimers();
    }
});

backBtn.addEventListener('click', async () => {
    stopOtpTimers();
    if (redirectTimerId) {
        clearTimeout(redirectTimerId);
        redirectTimerId = null;
    }
    verificationId = '';
    otpLocked = false;
    otpCodeInput.value = '';
    newPasswordInput.value = '';
    confirmPasswordInput.value = '';
    setStatus(otpStatusMessage, '');
    setStatus(statusMessage, '');
    showStep(1);
    await loadCaptcha();
    form.elements.email.focus();
});

loadCaptcha();
