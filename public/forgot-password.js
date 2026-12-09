const form = document.getElementById('forgotPasswordForm');
const statusMessage = document.getElementById('forgot-status');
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

    const newPassword = form.elements.newPassword.value;
    const confirmPassword = form.elements.confirmPassword.value;
    if (newPassword !== confirmPassword) {
        statusMessage.textContent = 'Mật khẩu nhập lại không khớp.';
        form.elements.confirmPassword.focus();
        return;
    }

    submitButton.disabled = true;
    statusMessage.textContent = 'Đang xử lý đặt lại mật khẩu…';

    try {
        const payload = {
            username: form.elements.username.value,
            email: form.elements.email.value,
            newPassword,
            captchaId: captchaIdInput.value,
            captchaCode: captchaCodeInput.value
        };
        const response = await fetch('/api/forgot-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) {
            statusMessage.textContent = data.error || 'Không thể đặt lại mật khẩu.';
            await loadCaptcha();
            return;
        }
        statusMessage.textContent = data.message || 'Đặt lại mật khẩu thành công. Đang chuyển về trang đăng nhập…';
        setTimeout(() => location.assign('/login.html'), 1000);
    } catch {
        statusMessage.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
        await loadCaptcha();
    } finally {
        submitButton.disabled = false;
    }
});

loadCaptcha();
