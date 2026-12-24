const form = document.getElementById('loginForm');
const loginStatus = document.getElementById('login-status');
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async event => {
    event.preventDefault();
    submitButton.disabled = true;
    loginStatus.textContent = '';

    try {
        const response = await fetch('/api/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: form.elements.username.value,
                password: form.elements.password.value
            })
        });
        const data = await response.json();
        if (!response.ok) {
            loginStatus.textContent = data.error;
            return;
        }

        try {
            sessionStorage.setItem('et3260_nav_session', JSON.stringify({
                username: data.username,
                role: data.role,
                fullName: data.fullName || data.username
            }));
        } catch {
            // Bỏ qua nếu trình duyệt chặn sessionStorage.
        }

        if (data.role === 'staff') {
            location.assign('/review.html');
            return;
        }

        const showHistory = new URLSearchParams(location.search).get('next') === 'orders';
        location.assign(showHistory ? '/booking.html#my-requests' : '/booking.html');
    } catch {
        loginStatus.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
    } finally {
        submitButton.disabled = false;
    }
});

const googleLoginSection = document.getElementById('google-login-section');
const googleLoginBtn = document.getElementById('google-login-btn');

async function handleGoogleLoginCredential(response) {
    if (!response?.credential) return;
    loginStatus.textContent = 'Đang xác thực tài khoản Google…';
    try {
        const res = await fetch('/api/auth/google', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential: response.credential })
        });
        const data = await res.json();
        if (!res.ok) {
            loginStatus.textContent = data.error || 'Không thể đăng nhập bằng Google.';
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
            location.assign(data.user.role === 'staff' ? '/review.html' : '/search-room.html');
            return;
        }
        if (data.mode === 'COMPLETE_SIGNUP' && data.googleSignupToken) {
            try {
                sessionStorage.setItem('et3260_google_signup', JSON.stringify({
                    googleSignupToken: data.googleSignupToken,
                    profile: data.profile
                }));
            } catch { /* ignore */ }
            location.assign('/register.html');
        }
    } catch {
        loginStatus.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
    }
}

async function initGoogleLogin() {
    if (!googleLoginSection || !googleLoginBtn) return;
    try {
        const res = await fetch('/api/auth/config', { cache: 'no-store' });
        if (!res.ok) return;
        const cfg = await res.json();
        if (!cfg.googleAuthEnabled || !cfg.googleClientId) return;

        googleLoginSection.hidden = false;
        const renderBtn = () => {
            if (!window.google?.accounts?.id) return;
            window.google.accounts.id.initialize({
                client_id: cfg.googleClientId,
                callback: handleGoogleLoginCredential
            });
            googleLoginBtn.replaceChildren();
            window.google.accounts.id.renderButton(googleLoginBtn, {
                theme: 'outline',
                size: 'large',
                text: 'signin_with',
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
            googleLoginSection.hidden = true;
        };
        document.head.append(script);
    } catch {
        // Giữ nguyên form đăng nhập mặc định
    }
}

initGoogleLogin();
