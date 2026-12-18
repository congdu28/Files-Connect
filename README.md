# Files Connect

Ứng dụng truyền file và văn bản nhanh giữa các thiết bị (Laptop, PC, iPhone, Android) qua mạng Wi-Fi nội bộ (LAN Direct Stream) và P2P WebRTC — hỗ trợ Web App, PWA và kết nối nhanh bằng mã QR.

Cross-device file and text sharing app (Web, PWA, and LAN direct HTTP streaming + WebRTC P2P).

---

## Tính năng chính / Features

- **Tự tìm thiết bị chung mạng (LAN Discovery):** Mở lên là thấy các máy đang cùng mạng Wi-Fi.
- **Kết nối nhanh bằng mã QR / Mã phòng 6 ký tự:** Quét QR từ điện thoại để kết nối ngay, hoặc tạo/nhập mã phòng 6 ký tự khi khác mạng (qua WebRTC P2P).
- **Hai chế độ truyền tải thông minh:**
  - **Tự động (Auto):** Thử kết nối P2P WebRTC trước; nếu tường lửa/mạng nội bộ chặn WebRTC (hết 4.5s), tự động chuyển sang **LAN Direct** qua server nội bộ.
  - **LAN Direct (Zero-buffer Stream):** Truyền trực tiếp qua HTTP streaming trên server Node.js, không ngốn RAM khi gửi file lớn và hỗ trợ tốt tên file tiếng Việt có dấu.
- **Gửi nhiều file / Kéo thả / Gửi văn bản nhanh:** Kéo thả file trực tiếp lên thiết bị cần gửi, xem tiến trình, tốc độ MB/s và thời gian còn lại.
- **PWA:** Có thể cài đặt thành app trên điện thoại (Add to Home Screen) hoặc máy tính (Chrome/Edge).

---

## Cách chạy / Running

### 1. Cài đặt thư viện (lần đầu)
> **Lưu ý trên Windows PowerShell:** dùng `npm.cmd` nếu PowerShell chặn script `npm.ps1`.

```bash
npm.cmd install
```

### 2. Chạy bản Production (khuyên dùng để test với điện thoại qua QR — 1 cổng duy nhất)
```bash
npm.cmd run build
npm.cmd start
```
Mặc định server chạy ở cổng `3000` (`http://localhost:3000` và `http://<IP-LAN-của-bạn>:3000`).
Bạn có thể đổi cổng bằng biến môi trường `PORT` (ví dụ `$env:PORT=8080; npm.cmd start`).

### 3. Chạy chế độ Development (hot-reload)
```bash
npm.cmd run dev
```
- Frontend Vite: `http://localhost:5173` (hỗ trợ `--host` để mở từ điện thoại qua cổng `5173`)
- Backend Node/tsx: `http://localhost:3001`

---

## Kết nối từ điện thoại qua Wi-Fi & Windows Firewall

1. Đảm bảo điện thoại và máy tính kết nối **cùng một mạng Wi-Fi**.
2. Chạy `npm.cmd run build` và `npm.cmd start` trên máy tính.
3. Mở `http://localhost:3000`, bấm nút **QR / Kết nối** và dùng camera điện thoại quét mã QR.
4. **Nếu điện thoại không vào được trang web:** Windows Defender Firewall có thể đang chặn kết nối đến Node.js trên mạng Private/Public.
   - Hãy mở Windows Security → Firewall & network protection → **Allow an app through firewall** và cấp phép cho **Node.js JavaScript Runtime** (hoặc mở port TCP `3000` / `5173` trong Windows Firewall).
   - Nếu đang bật VPN / Wi-Fi ở chế độ Public (hoặc router bật *AP Isolation*), hãy chuyển profile Wi-Fi sang **Private** hoặc chọn lại đúng card mạng Wi-Fi/Ethernet trong modal QR.
