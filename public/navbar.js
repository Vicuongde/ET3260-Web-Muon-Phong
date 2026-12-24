(() => {
    const STORAGE_KEY = 'et3260_nav_session';

    function readCachedSession() {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    function writeCachedSession(user) {
        try {
            if (user) {
                sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
                    username: user.username,
                    role: user.role,
                    fullName: user.fullName || user.username
                }));
            } else {
                sessionStorage.removeItem(STORAGE_KEY);
            }
        } catch {
            // Bỏ qua nếu trình duyệt chặn sessionStorage.
        }
    }

    function isCurrentPath(href) {
        const url = new URL(href, location.origin);
        const currentPath = location.pathname === '/index.html' ? '/' : location.pathname;
        const targetPath = url.pathname === '/index.html' ? '/' : url.pathname;
        return currentPath === targetPath;
    }

    function createNavLink(label, href) {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = label;
        if (isCurrentPath(href)) {
            link.setAttribute('aria-current', 'page');
            link.classList.add('is-active');
        }
        return link;
    }

    async function handleLogout(button) {
        button.disabled = true;
        try {
            await fetch('/api/session', { method: 'DELETE' });
        } finally {
            writeCachedSession(null);
            location.assign('/login.html');
        }
    }

    function renderMenu(menuEl, user) {
        menuEl.replaceChildren();
        const isStaff = user && (user.role === 'staff' || user.role === 'QUAN_LY');
        const isApplicant = user && !isStaff;

        let links;
        if (isStaff) {
            links = [
                ['Trang chủ', '/'],
                ['Xét duyệt', '/review.html'],
                ['Nhập lịch phòng', '/schedule-import.html'],
                ['Tra cứu hồ sơ', '/booking-records.html'],
                ['Tra cứu phòng', '/search-room.html']
            ];
        } else if (isApplicant) {
            links = [
                ['Trang chủ', '/'],
                ['Tra cứu phòng & Đăng ký', '/search-room.html'],
                ['Đơn của tôi', '/booking.html']
            ];
        } else {
            links = [
                ['Trang chủ', '/'],
                ['Tra cứu phòng & Đăng ký', '/search-room.html'],
                ['Đăng nhập', '/login.html']
            ];
        }

        for (const [label, href] of links) {
            menuEl.append(createNavLink(label, href));
        }

        if (user) {
            const userBox = document.createElement('span');
            userBox.className = 'nav-user-group';

            const badge = document.createElement('span');
            badge.className = 'nav-user-name';
            const displayName = user.fullName || user.username;
            badge.textContent = isStaff && user.username
                ? `P. KHĐT-KT (${user.username})`
                : displayName;
            badge.title = isStaff && user.username && displayName !== user.username
                ? `${displayName} (${user.username})`
                : displayName;

            const logoutBtn = document.createElement('button');
            logoutBtn.type = 'button';
            logoutBtn.className = 'nav-logout-btn';
            logoutBtn.textContent = 'Đăng xuất';
            logoutBtn.addEventListener('click', () => handleLogout(logoutBtn));

            userBox.append(badge, logoutBtn);
            menuEl.append(userBox);
        }

        menuEl.dataset.navReady = 'true';
    }

    async function syncNavbar() {
        const menuEl = document.querySelector('.navbar .menu[data-auth-menu]');
        if (!menuEl) return;

        const cached = readCachedSession();
        if (cached) {
            renderMenu(menuEl, cached);
        }

        try {
            const response = await fetch('/api/session', { cache: 'no-store' });
            if (response.ok) {
                const user = await response.json();
                writeCachedSession(user);
                renderMenu(menuEl, user);
            } else {
                writeCachedSession(null);
                renderMenu(menuEl, null);
            }
        } catch {
            if (!cached) {
                renderMenu(menuEl, null);
            }
        }
    }

    window.addEventListener('hashchange', () => {
        const menuEl = document.querySelector('.navbar .menu[data-auth-menu]');
        if (menuEl && menuEl.dataset.navReady === 'true') {
            renderMenu(menuEl, readCachedSession());
        }
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', syncNavbar);
    } else {
        syncNavbar();
    }
})();
