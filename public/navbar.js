(() => {
    const STORAGE_KEY = 'et3260_nav_session';
    const MOBILE_BREAKPOINT = 768;

    const ICON_MENU = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
    const ICON_CLOSE = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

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

    function createNavLink(label, href, onNavigate) {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = label;
        if (isCurrentPath(href)) {
            link.setAttribute('aria-current', 'page');
            link.classList.add('is-active');
        }
        if (typeof onNavigate === 'function') {
            link.addEventListener('click', onNavigate);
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

    function syncNavbarHeight() {
        const navbar = document.querySelector('.navbar');
        if (!navbar) return;
        const height = Math.ceil(navbar.getBoundingClientRect().height);
        if (height > 0) {
            document.documentElement.style.setProperty('--navbar-height', `${height}px`);
        }
    }

    let mobileControlsBound = false;
    let closeMobileMenuFn = null;

    function ensureMobileToggle(navbar, menuEl) {
        if (!navbar || !menuEl) return;
        navbar.classList.add('nav-js-ready');
        if (!menuEl.id) menuEl.id = 'primary-nav-menu';

        let toggleBtn = navbar.querySelector('.nav-toggle');
        if (!toggleBtn) {
            toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'nav-toggle';
            toggleBtn.setAttribute('aria-label', 'Mở menu điều hướng');
            toggleBtn.setAttribute('aria-expanded', 'false');
            toggleBtn.setAttribute('aria-controls', menuEl.id);
            toggleBtn.innerHTML = ICON_MENU;
            navbar.insertBefore(toggleBtn, menuEl);
        }

        const setMenuOpen = open => {
            const next = Boolean(open);
            navbar.classList.toggle('is-open', next);
            menuEl.classList.toggle('is-open', next);
            toggleBtn.setAttribute('aria-expanded', String(next));
            toggleBtn.setAttribute('aria-label', next ? 'Đóng menu điều hướng' : 'Mở menu điều hướng');
            toggleBtn.innerHTML = next ? ICON_CLOSE : ICON_MENU;
            syncNavbarHeight();
        };

        closeMobileMenuFn = () => {
            if (navbar.classList.contains('is-open')) {
                setMenuOpen(false);
            }
        };

        if (!mobileControlsBound) {
            mobileControlsBound = true;
            toggleBtn.addEventListener('click', event => {
                event.stopPropagation();
                setMenuOpen(!navbar.classList.contains('is-open'));
            });
            document.addEventListener('click', event => {
                if (navbar.classList.contains('is-open') && !navbar.contains(event.target)) {
                    setMenuOpen(false);
                }
            });
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape' && navbar.classList.contains('is-open')) {
                    setMenuOpen(false);
                    toggleBtn.focus();
                }
            });
            window.addEventListener('resize', () => {
                if (window.innerWidth > MOBILE_BREAKPOINT && navbar.classList.contains('is-open')) {
                    setMenuOpen(false);
                }
                syncNavbarHeight();
            });
            if (typeof ResizeObserver === 'function') {
                const observer = new ResizeObserver(syncNavbarHeight);
                observer.observe(navbar);
            }
            if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(syncNavbarHeight).catch(() => {});
            }
        }
    }

    function renderMenu(menuEl, user) {
        const navbar = menuEl.closest('.navbar');
        ensureMobileToggle(navbar, menuEl);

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
            menuEl.append(createNavLink(label, href, () => closeMobileMenuFn?.()));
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
        syncNavbarHeight();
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
