const form = document.getElementById('registerForm');
const statusMessage = document.getElementById('register-status');
const submitButton = form.querySelector('button[type="submit"]');
const captchaImage = document.getElementById('captcha-image');
const captchaRefresh = document.getElementById('captcha-refresh');
const captchaIdInput = document.getElementById('captcha-id');
const captchaCodeInput = document.getElementById('captcha-code');

async function loadCaptcha() {
    captchaIdInput.value = '';
    captchaCodeInput.value = '';
    captchaImage.replaceChildren();
    try {
        const response = await fetch('/api/captcha');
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

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitButton.disabled) return;

    const password = form.elements.password.value;
    const confirmPassword = form.elements.confirmPassword.value;
    if (password !== confirmPassword) {
        statusMessage.textContent = 'Mật khẩu nhập lại không khớp.';
        form.elements.confirmPassword.focus();
        return;
    }

    submitButton.disabled = true;
    statusMessage.textContent = 'Đang đăng ký tài khoản…';

    try {
        const payload = {
            username: form.elements.username.value,
            fullName: form.elements.fullName.value,
            email: form.elements.email.value,
            phone: form.elements.phone.value,
            unit: form.elements.unit.value,
            password,
            captchaId: captchaIdInput.value,
            captchaCode: captchaCodeInput.value
        };
        const response = await fetch('/api/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) {
            statusMessage.textContent = data.error || 'Không thể đăng ký tài khoản.';
            await loadCaptcha();
            return;
        }
        statusMessage.textContent = data.message || 'Đăng ký tài khoản thành công. Đang chuyển đến trang đăng nhập…';
        setTimeout(() => location.assign('/login.html'), 1000);
    } catch {
        statusMessage.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
        await loadCaptcha();
    } finally {
        submitButton.disabled = false;
    }
});

loadCaptcha();
