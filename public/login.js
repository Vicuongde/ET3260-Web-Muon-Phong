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
