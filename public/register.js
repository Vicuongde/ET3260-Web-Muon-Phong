const stepperEl = document.getElementById('register-stepper');
const step1Panel = document.getElementById('register-step-1');
const step2Panel = document.getElementById('register-step-2');
const stepIndicator1 = document.getElementById('step-indicator-1');
const stepIndicator2 = document.getElementById('step-indicator-2');

const googleSection = document.getElementById('google-register-section');
const googleBtnContainer = document.getElementById('google-register-btn');
const googleStatus = document.getElementById('google-register-status');
const googleDividerText = document.getElementById('google-register-divider-text');
const googleCompletePanel = document.getElementById('register-google-complete');
const googleCompleteForm = document.getElementById('googleCompleteForm');
const googleCompleteSubmit = document.getElementById('google-complete-submit');
const googleCompleteBack = document.getElementById('google-complete-back');
const googleCompleteStatus = document.getElementById('google-complete-status');

const form = document.getElementById('registerForm');
const emailDomainBadge = document.getElementById('email-domain-badge');
const emailTypoFixWrap = document.getElementById('email-typo-fix-wrap');
const emailTypoFixBtn = document.getElementById('email-typo-fix-btn');
const emailHelperNote = document.getElementById('email-helper-note');
const statusMessage = document.getElementById('register-status');
const submitButton = document.getElementById('register-step1-submit');
const captchaImage = document.getElementById('captcha-image');
const captchaRefresh = document.getElementById('captcha-refresh');
const captchaIdInput = document.getElementById('captcha-id');
const captchaCodeInput = document.getElementById('captcha-code');

const otpForm = document.getElementById('otpVerifyForm');
const otpTargetEmail = document.getElementById('otp-target-email');
const otpCodeInput = document.getElementById('otp-code');
const otpTtlCountdown = document.getElementById('otp-ttl-countdown');
const otpResendQuota = document.getElementById('otp-resend-quota');
const otpVerifySubmit = document.getElementById('otp-verify-submit');
const otpResendBtn = document.getElementById('otp-resend-btn');
const otpBackBtn = document.getElementById('otp-back-btn');
const otpStatusMessage = document.getElementById('otp-status');
const successBox = document.getElementById('register-success-box');
const successText = document.getElementById('register-success-text');

const usernamePattern = /^[a-z0-9_]{4,32}$/i;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?[\d ().-]+$/;

const step1Inputs = [
    form.elements.username,
    form.elements.fullName,
    form.elements.email,
    form.elements.phone,
    form.elements.unit,
    form.elements.password,
    form.elements.confirmPassword,
    captchaCodeInput
];

let verificationId = '';
let googleSignupToken = '';
let suggestedEmailValue = '';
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

function updateEmailDomainBadge(rawValue) {
    if (!emailDomainBadge) return;
    const value = String(rawValue || '').trim().toLowerCase();
    const atIdx = value.indexOf('@');
    const domain = atIdx > 0 ? value.slice(atIdx + 1) : '';
    emailDomainBadge.className = 'email-domain-badge';
    if (domain === 'sis.hust.edu.vn') {
        emailDomainBadge.textContent = 'Email sinh viên HUST';
        emailDomainBadge.classList.add('domain-badge-hust');
        emailDomainBadge.hidden = false;
    } else if (domain === 'ueh.edu.vn') {
        emailDomainBadge.textContent = 'Email UEH';
        emailDomainBadge.classList.add('domain-badge-ueh');
        emailDomainBadge.hidden = false;
    } else if (domain === 'gmail.com' || domain === 'googlemail.com') {
        emailDomainBadge.textContent = 'Email Gmail';
        emailDomainBadge.classList.add('domain-badge-gmail');
        emailDomainBadge.hidden = false;
    } else {
        emailDomainBadge.textContent = '';
        emailDomainBadge.hidden = true;
    }
}

function showEmailTypoFix(suggested) {
    suggestedEmailValue = suggested || '';
    if (!emailTypoFixWrap || !emailTypoFixBtn) return;
    if (suggestedEmailValue) {
        emailTypoFixBtn.textContent = `Sửa thành ${suggestedEmailValue}`;
        emailTypoFixWrap.hidden = false;
    } else {
        emailTypoFixBtn.textContent = '';
        emailTypoFixWrap.hidden = true;
    }
}

if (emailTypoFixBtn) {
    emailTypoFixBtn.addEventListener('click', () => {
        if (!suggestedEmailValue) return;
        form.elements.email.value = suggestedEmailValue;
        form.elements.email.classList.remove('field-invalid');
        updateEmailDomainBadge(suggestedEmailValue);
        showEmailTypoFix('');
        setStatus(statusMessage, '');
        form.elements.email.focus();
    });
}

for (const field of step1Inputs) {
    if (!field) continue;
    field.addEventListener('input', () => {
        field.classList.remove('field-invalid');
        if (field === form.elements.email) {
            updateEmailDomainBadge(field.value);
            showEmailTypoFix('');
        }
        if (statusMessage.textContent) setStatus(statusMessage, '');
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
        otpTtlCountdown.textContent = 'Mã OTP đã hết hạn — vui lòng bấm Gửi lại mã.';
        otpTtlCountdown.classList.add('is-expired');
        otpVerifySubmit.disabled = true;
        if (ttlTimerId) {
            clearInterval(ttlTimerId);
            ttlTimerId = null;
        }
        return;
    }
    otpTtlCountdown.textContent = `Mã có hiệu lực trong: ${formatMmSs(remainingSec)}`;
    otpTtlCountdown.classList.remove('is-expired');
    if (!otpLocked) {
        otpVerifySubmit.disabled = false;
    }
}

function renderResendTick() {
    otpResendQuota.textContent = `Còn ${resendRemaining}/3 lượt gửi lại`;
    if (resendRemaining <= 0) {
        otpResendBtn.disabled = true;
        otpResendBtn.textContent = 'Đã hết lượt gửi lại (0/3)';
        if (resendTimerId) {
            clearInterval(resendTimerId);
            resendTimerId = null;
        }
        return;
    }
    const waitSec = Math.ceil((resendAvailableAtMs - Date.now()) / 1000);
    if (waitSec > 0) {
        otpResendBtn.disabled = true;
        otpResendBtn.textContent = `Gửi lại mã (${waitSec}s)`;
    } else {
        otpResendBtn.disabled = false;
        otpResendBtn.textContent = `Gửi lại mã (còn ${resendRemaining}/3 lượt)`;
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

function validateStep1Form() {
    clearValidationErrors(step1Inputs);
    const username = form.elements.username.value.trim();
    const fullName = form.elements.fullName.value.trim();
    const email = form.elements.email.value.trim();
    const phone = form.elements.phone.value.trim();
    const password = form.elements.password.value;
    const confirmPassword = form.elements.confirmPassword.value;
    const captchaCode = captchaCodeInput.value.trim();

    const checks = [
        [form.elements.username, !username, 'Vui lòng nhập tên đăng nhập.'],
        [form.elements.username, !usernamePattern.test(username), 'Tên đăng nhập phải từ 4–32 ký tự, chỉ gồm chữ cái, số và dấu gạch dưới (_).'],
        [form.elements.fullName, !fullName, 'Vui lòng nhập họ và tên.'],
        [form.elements.email, !email || !emailPattern.test(email), 'Vui lòng nhập địa chỉ email hợp lệ.'],
        [form.elements.phone, Boolean(phone) && (!phonePattern.test(phone) || !/^\d{7,16}$/.test(phone.replace(/\D/g, ''))), 'Số điện thoại không hợp lệ.'],
        [form.elements.password, !password, 'Vui lòng nhập mật khẩu.'],
        [form.elements.password, password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password), 'Mật khẩu phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.'],
        [form.elements.confirmPassword, !confirmPassword, 'Vui lòng nhập lại mật khẩu để xác nhận.'],
        [form.elements.confirmPassword, password !== confirmPassword, 'Mật khẩu nhập lại không khớp.'],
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

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    if (!validateStep1Form()) return;

    submitButton.disabled = true;
    const originalText = submitButton.textContent;
    submitButton.textContent = 'Đang kiểm tra & gửi mã...';
    setStatus(statusMessage, 'Đang kiểm tra email và gửi mã xác thực 6 chữ số…', 'info');

    let calledApi = false;
    try {
        calledApi = true;
        const payload = {
            username: form.elements.username.value.trim(),
            fullName: form.elements.fullName.value.trim(),
            email: form.elements.email.value.trim(),
            phone: form.elements.phone.value.trim(),
            unit: form.elements.unit.value.trim(),
            password: form.elements.password.value,
            captchaId: captchaIdInput.value,
            captchaCode: captchaCodeInput.value.trim()
        };
        const response = await fetch('/api/register/request-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) {
            if (data.errorCode === 'EMAIL_TYPO' && data.suggestedEmail) {
                form.elements.email.classList.add('field-invalid');
                showEmailTypoFix(data.suggestedEmail);
            } else {
                showEmailTypoFix('');
            }
            setStatus(statusMessage, data.error || 'Không thể gửi mã xác thực email.', 'error');
            await loadCaptcha();
            return;
        }
        showEmailTypoFix('');

        verificationId = data.verificationId;
        expiresAtMs = Date.parse(data.expiresAt) || (Date.now() + (data.expiresInSeconds || 600) * 1000);
        resendAvailableAtMs = Date.parse(data.resendAvailableAt) || (Date.now() + (data.resendCooldownSeconds || 60) * 1000);
        resendRemaining = typeof data.resendRemaining === 'number' ? data.resendRemaining : 3;
        otpLocked = false;

        otpTargetEmail.textContent = data.email || payload.email;
        otpCodeInput.value = '';
        otpForm.hidden = false;
        successBox.hidden = true;
        setStatus(statusMessage, '');
        setStatus(otpStatusMessage, data.message || 'Mã OTP đã được gửi tới email của bạn.', 'info');

        showStep(2);
        startOtpTimers();
        otpCodeInput.focus();
    } catch {
        setStatus(statusMessage, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
        if (calledApi) await loadCaptcha();
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalText;
    }
});

otpForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (otpVerifySubmit.disabled) return;

    const code = otpCodeInput.value.trim();
    if (!/^\d{6}$/.test(code)) {
        otpCodeInput.classList.add('field-invalid');
        setStatus(otpStatusMessage, 'Vui lòng nhập đúng mã OTP gồm 6 chữ số.', 'error');
        otpCodeInput.focus();
        return;
    }

    otpVerifySubmit.disabled = true;
    const originalText = otpVerifySubmit.textContent;
    otpVerifySubmit.textContent = 'Đang xác thực...';
    setStatus(otpStatusMessage, 'Đang xác thực mã OTP…', 'info');

    try {
        const response = await fetch('/api/register/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ verificationId, otpCode: code })
        });
        const data = await response.json();
        if (!response.ok) {
            if (data.locked) {
                otpLocked = true;
                otpVerifySubmit.disabled = true;
            }
            otpCodeInput.classList.add('field-invalid');
            setStatus(otpStatusMessage, data.error || 'Mã OTP không hợp lệ.', 'error');
            otpCodeInput.focus();
            return;
        }

        stopOtpTimers();
        otpForm.hidden = true;
        successText.textContent = data.message || 'Xác thực email và đăng ký tài khoản thành công!';
        successBox.hidden = false;
        redirectTimerId = setTimeout(() => {
            location.assign('/login.html');
        }, 2000);
    } catch {
        setStatus(otpStatusMessage, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
    } finally {
        otpVerifySubmit.textContent = originalText;
        if (!otpLocked && expiresAtMs > Date.now() && !otpForm.hidden) {
            otpVerifySubmit.disabled = false;
        }
    }
});

otpResendBtn.addEventListener('click', async () => {
    if (otpResendBtn.disabled || !verificationId) return;

    otpResendBtn.disabled = true;
    otpResendBtn.textContent = 'Đang gửi lại mã...';
    setStatus(otpStatusMessage, 'Đang gửi lại mã xác thực mới…', 'info');

    try {
        const response = await fetch('/api/register/resend-otp', {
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

otpBackBtn.addEventListener('click', async () => {
    stopOtpTimers();
    if (redirectTimerId) {
        clearTimeout(redirectTimerId);
        redirectTimerId = null;
    }
    verificationId = '';
    otpLocked = false;
    setStatus(otpStatusMessage, '');
    setStatus(statusMessage, '');
    showStep(1);
    await loadCaptcha();
    form.elements.email.focus();
});

function openGoogleCompletePanel(token, profile) {
    googleSignupToken = token;
    if (googleSection) googleSection.hidden = true;
    if (stepperEl) stepperEl.hidden = true;
    step1Panel.hidden = true;
    step2Panel.hidden = true;
    if (googleCompletePanel) googleCompletePanel.hidden = false;
    googleCompleteForm.elements.email.value = profile?.email || '';
    googleCompleteForm.elements.fullName.value = profile?.fullName || '';
    googleCompleteForm.elements.username.value = '';
    googleCompleteForm.elements.phone.value = '';
    googleCompleteForm.elements.unit.value = '';
    googleCompleteForm.elements.password.value = '';
    googleCompleteForm.elements.confirmPassword.value = '';
    setStatus(googleCompleteStatus, '');
    googleCompleteForm.elements.username.focus();
}

function closeGoogleCompletePanel() {
    googleSignupToken = '';
    if (googleCompletePanel) googleCompletePanel.hidden = true;
    if (stepperEl) stepperEl.hidden = false;
    if (googleSection && googleSection.dataset.enabled === 'true') {
        googleSection.hidden = false;
    }
    showStep(1);
    loadCaptcha();
}

if (googleCompleteBack) {
    googleCompleteBack.addEventListener('click', closeGoogleCompletePanel);
}

if (googleCompleteForm) {
    const gcInputs = [
        googleCompleteForm.elements.username,
        googleCompleteForm.elements.fullName,
        googleCompleteForm.elements.phone,
        googleCompleteForm.elements.unit,
        googleCompleteForm.elements.password,
        googleCompleteForm.elements.confirmPassword
    ];
    for (const f of gcInputs) {
        if (!f) continue;
        f.addEventListener('input', () => {
            f.classList.remove('field-invalid');
            if (googleCompleteStatus.textContent) setStatus(googleCompleteStatus, '');
        });
    }

    googleCompleteForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (googleCompleteSubmit.disabled) return;
        clearValidationErrors(gcInputs);

        const username = googleCompleteForm.elements.username.value.trim();
        const fullName = googleCompleteForm.elements.fullName.value.trim();
        const phone = googleCompleteForm.elements.phone.value.trim();
        const password = googleCompleteForm.elements.password.value;
        const confirmPassword = googleCompleteForm.elements.confirmPassword.value;
        const checks = [
            [googleCompleteForm.elements.username, !username || !usernamePattern.test(username), 'Tên đăng nhập phải từ 4–32 ký tự, chỉ gồm chữ cái, số và dấu gạch dưới (_).'],
            [googleCompleteForm.elements.fullName, !fullName, 'Vui lòng nhập họ và tên.'],
            [googleCompleteForm.elements.phone, Boolean(phone) && (!phonePattern.test(phone) || !/^\d{7,16}$/.test(phone.replace(/\D/g, ''))), 'Số điện thoại không hợp lệ.'],
            [googleCompleteForm.elements.password, !password || password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password), 'Mật khẩu phải từ 8 ký tự trở lên, gồm chữ hoa, chữ thường và chữ số.'],
            [googleCompleteForm.elements.confirmPassword, password !== confirmPassword, 'Mật khẩu nhập lại không khớp.']
        ];
        for (const [field, invalid, msg] of checks) {
            if (invalid) {
                field.classList.add('field-invalid');
                setStatus(googleCompleteStatus, msg, 'error');
                field.focus();
                return;
            }
        }

        googleCompleteSubmit.disabled = true;
        const origText = googleCompleteSubmit.textContent;
        googleCompleteSubmit.textContent = 'Đang tạo tài khoản...';
        setStatus(googleCompleteStatus, 'Đang hoàn tất đăng ký bằng Google…', 'info');

        try {
            const response = await fetch('/api/auth/google/complete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    googleSignupToken,
                    username,
                    fullName,
                    phone,
                    unit: googleCompleteForm.elements.unit.value.trim(),
                    password,
                    confirmPassword
                })
            });
            const data = await response.json();
            if (!response.ok) {
                setStatus(googleCompleteStatus, data.error || 'Không thể hoàn tất đăng ký bằng Google.', 'error');
                return;
            }
            try {
                sessionStorage.setItem('et3260_nav_session', JSON.stringify({
                    username: data.user.username,
                    role: data.user.role,
                    fullName: data.user.fullName || data.user.username
                }));
            } catch { /* ignore */ }
            setStatus(googleCompleteStatus, data.message || 'Đăng ký thành công! Đang chuyển hướng…', 'success');
            setTimeout(() => location.assign('/search-room.html'), 1000);
        } catch {
            setStatus(googleCompleteStatus, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
        } finally {
            googleCompleteSubmit.disabled = false;
            googleCompleteSubmit.textContent = origText;
        }
    });
}

async function handleGoogleCredential(response) {
    if (!response?.credential) return;
    setStatus(googleStatus, 'Đang xác thực tài khoản Google…', 'info');
    try {
        const res = await fetch('/api/auth/google', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential: response.credential })
        });
        const data = await res.json();
        if (!res.ok) {
            setStatus(googleStatus, data.error || 'Không thể xác thực bằng Google.', 'error');
            return;
        }
        if (data.mode === 'LOGIN' && data.user) {
            try {
                sessionStorage.setItem('et3260_nav_session', JSON.stringify({
                    username: data.user.username,
                    role: data.user.role,
                    fullName: data.user.fullName || data.user.username
                }));
            } catch { /* ignore */ }
            const target = data.user.role === 'staff' ? '/review.html' : '/search-room.html';
            location.assign(target);
            return;
        }
        if (data.mode === 'COMPLETE_SIGNUP' && data.googleSignupToken) {
            setStatus(googleStatus, '');
            openGoogleCompletePanel(data.googleSignupToken, data.profile);
        }
    } catch {
        setStatus(googleStatus, 'Không kết nối được máy chủ. Vui lòng thử lại.', 'error');
    }
}

function loadGoogleIdentityScript(clientId) {
    if (!googleSection || !googleBtnContainer || !clientId) return;
    googleSection.dataset.enabled = 'true';
    googleSection.hidden = false;

    const renderBtn = () => {
        if (!window.google?.accounts?.id) return;
        window.google.accounts.id.initialize({
            client_id: clientId,
            callback: handleGoogleCredential
        });
        googleBtnContainer.replaceChildren();
        window.google.accounts.id.renderButton(googleBtnContainer, {
            theme: 'outline',
            size: 'large',
            text: 'signup_with',
            shape: 'rectangular',
            locale: 'vi',
            width: 320
        });
    };

    if (window.google?.accounts?.id) {
        renderBtn();
        return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = renderBtn;
    script.onerror = () => {
        googleSection.hidden = true;
    };
    document.head.append(script);
}

async function initAuthConfig() {
    try {
        const pendingRaw = sessionStorage.getItem('et3260_google_signup');
        if (pendingRaw) {
            sessionStorage.removeItem('et3260_google_signup');
            const pending = JSON.parse(pendingRaw);
            if (pending?.googleSignupToken) {
                openGoogleCompletePanel(pending.googleSignupToken, pending.profile);
            }
        }
    } catch { /* ignore */ }

    try {
        const res = await fetch('/api/auth/config', { cache: 'no-store' });
        if (!res.ok) return;
        const cfg = await res.json();
        if (cfg.domainRestrictionEnabled && Array.isArray(cfg.allowedEmailDomains) && cfg.allowedEmailDomains.length) {
            const listText = cfg.allowedEmailDomains.map(d => `@${d}`).join(', ');
            if (emailHelperNote) {
                emailHelperNote.textContent = `Hệ thống chỉ chấp nhận các tên miền: ${listText}. Tài khoản chỉ được tạo sau khi bạn mở hộp thư và nhập đúng mã OTP 6 số.`;
            }
            if (googleDividerText) {
                googleDividerText.textContent = `hoặc đăng ký bằng email (${listText}) qua OTP`;
            }
            form.elements.email.placeholder = `Ví dụ: ten@${cfg.allowedEmailDomains[0]}`;
        }
        if (cfg.googleAuthEnabled && cfg.googleClientId) {
            loadGoogleIdentityScript(cfg.googleClientId);
        }
    } catch {
        // Giữ nguyên giao diện OTP mặc định khi không tải được cấu hình
    }
}

loadCaptcha();
initAuthConfig();
