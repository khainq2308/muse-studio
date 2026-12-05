# Phim ngắn "Vé tàu lúc 21:47": chạy luồng thật và kiểm tra mối nối (2026-12-05)

- **Thời gian:** 2026-12-05, khoảng 13:55–14:10 (UTC+7).
- **Mã nguồn:** muse-studio `ee195df` (merge #117: gateway trong `apps/muse2api`, muse2api 0.5.0), chạy bằng `bash scripts/studio.sh up`.
- **Gateway:** muse2api 0.5.0, driver trình duyệt, một tài khoản muse.ai thật, `/readyz` báo `video_first_frame: true` và `video_references: true`.
- **Dự án:** `proj_036eb4addf` ("Vé tàu lúc 21:47 (thử luồng thật)"), 16:9, 24 fps, DB dev.
- **Kịch bản:** [`ve-tau-2147.museflow`](2026-12-05-ve-tau-real-flow/ve-tau-2147.museflow). Đây là kịch bản trinh thám gốc gồm 2 nhân vật có đủ DNA 7 trường, 1 bối cảnh, 2 cảnh, 6 shot × 5 giây. Shot 1.2 và 2.2 nối khung (`Nối khung: nối tiếp`).
- **Lượt đã tốn:** 12 lượt (2 ảnh tham chiếu `muse-image`, 4 khung đầu `muse-image`, 6 video `muse-video`). Không task nào lỗi, không có câu hỏi từ provider.

## 1. Diễn biến

| Bước | Kết quả |
|---|---|
| Kiểm tra kịch bản (`POST …/scripts/validate`) | hợp lệ, 0 cảnh báo; 2 nhân vật, 1 bối cảnh, 2 cảnh, 6 shot |
| Nhập và áp dụng | shot 2 và 5 thành `frame_chain` |
| Lint sau khi áp dụng | shot 6: 2 lỗi chặn `CAMERA_MOTION_CONFLICT` sai (xem mục 4); shot 3 và 6: cảnh báo `CHARACTER_VIEW_UNSPECIFIED` |
| Ảnh tham chiếu 2 nhân vật | đều `succeeded`, khớp DNA (tóc nâu đỏ có túm, kính tròn, khăn vàng mù tạt; đồng phục hàng khuyên đồng, còi dây đỏ) |
| Khung đầu shot 1, 3, 4, 6 (`POST …/first-frame-images`) | đều `succeeded`; bố cục và hướng màn hình đúng ([ảnh](2026-12-05-ve-tau-real-flow/first-frames.jpg)) |
| Batch video (`POST …/batch/launch`) | 4 shot vào hàng đợi; shot 2 và 5 `blocked_upstream_frame`, rồi tự vào hàng đợi khi shot 1 và 4 xong |
| Thời gian sinh | khoảng 80 giây mỗi video; một tài khoản nên chạy nối tiếp; 6 video mất khoảng 8 phút |
| Ghép timeline và xuất | `seq_a3561f745d`, 6 clip, 30,0 giây; MP4 1920×1080 H.264 + AAC, 24 fps ([ảnh tổng hợp](2026-12-05-ve-tau-real-flow/export-contact-sheet.jpg)) |

## 2. Kiểm tra mối nối trên 6 take thật

Điểm do `services/seam_check.py` chấm tự động khi lưu take (SSIM xám 64x36, có thử cắt giữa 1–1.2). Cột "đối chiếu" là kết quả xem tay cặp khung đầu và frame 0 ([ảnh](2026-12-05-ve-tau-real-flow/seams-first-frame-vs-frame0.jpg), trái là khung đầu, phải là frame 0).

| Shot | Take | Điều kiện | Điểm | Đánh giá | Đối chiếu |
|---|---|---|---|---|---|
| 1.1 | `tke_4235809e5d` | khung đầu vẽ `ast_4243c8647f` | 0.585 | match | cùng bố cục; muse.ai vẽ lại: Akira đứng gần quầy vé hơn, cột đổi màu đỏ |
| 1.2 | `tke_7b48b3d0d7` | khung cuối shot 1.1 `ast_lf_7760ddd5` | **0.996** | match | gần như y hệt |
| 1.3 | `tke_d40e475bfc` | khung đầu vẽ `ast_76fef9ec0d` | **0.189** | drift | vẽ lại hoàn toàn: tay cầm vé ở góc khác, có áo khoác và khăn phía sau; cuối clip thành cận mặt và vé ghi "7:30 PM" |
| 2.1 | `tke_1051f6c36c` | khung đầu vẽ `ast_e4c426e4e4` | 0.541 | match | gần như y nguyên; Hana đứng trong khung cửa |
| 2.2 | `tke_1d0b5021c9` | khung cuối shot 2.1 `ast_lf_2e86f925` | **0.997** | match | gần như y hệt |
| 2.3 | `tke_0f75d926e8` | khung đầu vẽ `ast_6aaa1629f6` | **0.149** | drift | vẽ lại: nhân vật to hơn, nền hiện đường ray và đèn tàu |

**Nhận định:**
- Phép đo phân loại đúng cả 6 take. Take khớp thấp nhất (0.541) và take lệch cao nhất (0.189) cách nhau xa, hai ngưỡng tạm 0.45 và 0.30 đều nằm trong khoảng trống đó.
- **Nối khung giữ mối nối gần như hoàn hảo** (0.996, 0.997), khi điều kiện là một frame video thật ở đúng độ phân giải video.
- **Với khung đầu vẽ bằng model ảnh, muse.ai vẽ lại 2 trên 4 shot** (cận cảnh 1.3 và trung toàn 2.3), làm mất chi tiết cốt truyện: giờ trên vé. Trên take thật trước đó (Conan, 2026-12-04), muse.ai cũng trả frame 0 phóng to khoảng 15% và vẽ lại nét.

**Hiệu chỉnh:** tính cả take Conan (0.62, match), hiện có 7 cặp thật: 5 match (0.541–0.997) và 2 drift (0.149–0.189), cộng 12 cặp âm của dự án Conan (0.05–0.24). Giữ nguyên ngưỡng.

## 3. Chất lượng khác quan sát được (không đo tự động)

- **Nhân vật:** Hana ổn định qua các shot. Tóc Akira có shot ngả sang đỏ hơn so với ảnh tham chiếu.
- **Chữ trong ảnh không ổn định:** giờ trên vé lần lượt là "21:47" (khung đầu 1.3), "7:30 PM" (cuối clip 1.3), "21:40" (shot 2.2).
- **Hướng màn hình** đúng ở mọi shot hai người (Akira bên trái, Hana bên phải).
- **Âm thanh:** file xuất có track AAC. Lời thoại và chất giọng chưa được nghe kiểm.

## 4. Lỗi phát hiện và đã sửa

`CAMERA_MOTION_CONFLICT` coi danh từ "track" (đường ray) là động tác máy "tracking", nên chặn shot 2.3 dù máy đứng yên ("both turn toward the track"). Trong lần chạy này, câu chữ của shot đã được đổi thành "rails" (`PATCH …/shots/sht_381b7139`) để chạy tiếp. Lint đã được sửa trong cùng PR với tài liệu này: với những từ vừa là động tác máy vừa là danh từ (track, truck, crane, pan, dolly, orbit), nếu đứng sau một từ báo hiệu danh từ (mạo từ, "railway", "frying"…) thì không bị tính.
