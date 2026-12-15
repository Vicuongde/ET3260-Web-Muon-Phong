const form = document.getElementById('import-form');
const fileInput = document.getElementById('import-file');
const dashboard = document.getElementById('import-dashboard');
const access = document.getElementById('import-access');
const login = document.getElementById('import-login');
const summary = document.getElementById('import-status');
const errors = document.getElementById('import-errors');
const templateBuilding = document.getElementById('template-building');
const templateDownloadLink = document.getElementById('template-download-link');
const submit = form.querySelector('button[type="submit"]');
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function showLogin(message) {
    access.textContent = message;
    login.hidden = false;
    dashboard.hidden = true;
}

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const file = fileInput.files[0];
    errors.replaceChildren();
    errors.hidden = true;
    if (!file?.name.toLowerCase().endsWith('.xlsx')) {
        summary.textContent = 'Hãy chọn tệp có đuôi .xlsx.';
        return;
    }

    submit.disabled = true;
    summary.textContent = 'Đang kiểm tra tệp Excel…';
    try {
        const response = await fetch('/api/schedule-import', {
            method: 'POST', headers: { 'Content-Type': xlsxType }, body: file
        });
        const result = await response.json();
        if (response.status === 401 || response.status === 403) {
            showLogin(result.error);
            return;
        }
        if (!response.ok) {
            summary.textContent = result.error;
            for (const error of result.errors ?? []) {
                const item = document.createElement('li');
                const sheet = error.sheet ? ` — ${error.sheet}` : '';
                item.textContent = `Dòng ${error.row}${sheet}. ${error.message}`;
                errors.append(item);
            }
            errors.hidden = errors.childElementCount === 0;
            return;
        }
        const roomNote = result.roomsUpdated
            ? ` Cập nhật loại phòng/sức chứa cho ${result.roomsUpdated} phòng.`
            : '';
        summary.textContent = `Đã nhập lịch. Thêm mới ${result.added}, cập nhật ${result.updated}, giữ nguyên ${result.unchanged} khung.${roomNote}`;
        for (const warning of result.warnings ?? []) {
            const item = document.createElement('li');
            const sheet = warning.sheet ? ` — ${warning.sheet}` : '';
            item.textContent = `Lưu ý dòng ${warning.row}${sheet}: ${warning.message}`;
            errors.append(item);
        }
        errors.hidden = errors.childElementCount === 0;
    } catch {
        summary.textContent = 'Không kết nối được máy chủ. Vui lòng thử lại.';
    } finally {
        submit.disabled = false;
    }
});

async function initialize() {
    try {
        const response = await fetch('/api/session');
        if (!response.ok) {
            showLogin('Bạn cần đăng nhập bằng tài khoản cán bộ.');
            return;
        }
        if ((await response.json()).role !== 'staff') {
            showLogin('Chỉ cán bộ được nhập lịch phòng.');
            return;
        }
        access.textContent = '';
        dashboard.hidden = false;

        if (templateBuilding && templateDownloadLink) {
            const updateTemplateHref = () => {
                const selected = templateBuilding.value;
                templateDownloadLink.href = selected
                    ? `/api/schedule-import/template.xlsx?building=${encodeURIComponent(selected)}`
                    : '/api/schedule-import/template.xlsx';
            };
            templateBuilding.addEventListener('change', updateTemplateHref);
            try {
                const bRes = await fetch('/api/schedule-import/buildings', { cache: 'no-store' });
                if (bRes.ok) {
                    const buildings = await bRes.json();
                    for (const { building, roomCount } of buildings) {
                        templateBuilding.add(new Option(`Tòa ${building} (toàn bộ ${roomCount} phòng)`, building));
                    }
                }
            } catch {
                // Giữ mặc định tải mẫu tất cả tòa nhà nếu không tải được danh sách
            }
            updateTemplateHref();
        }
    } catch {
        access.textContent = 'Không kiểm tra được quyền cán bộ. Vui lòng tải lại trang.';
    }
}

initialize();