# Ảnh đủ độ phân giải và prompt có khối ưu tiên: thử trên luồng thật (2026-12-05)

Tài liệu này nối tiếp [thử A/B với ba skill](2026-12-05-skill-ab-test.md). Nó ghi lại hai việc:
1. Tìm ra và sửa lỗi ảnh chỉ rộng 498px (PR #122).
2. Thử thêm vào `motion_prompt` hai phần lấy từ skill `muse-video-prompt`: một khối "ưu tiên cao nhất" và một khối "đồ vật giữ nguyên".

**Kết quả ngắn:**
- Mọi ảnh MuseStudio nhận từ muse.ai trước đây đều là **ảnh xem trước rộng 498px**. Gateway giờ lấy được ảnh gốc, cỡ 2048×1152.
- Với khung đầu đủ độ phân giải, **cả 18/18 take đều bắt đầu đúng từ khung đầu** (điểm 0.57–0.98). Trước đó, cùng ba shot này với khung 498px có 2/6 take lệch hẳn và 1/6 take cần xem lại.
- **Prompt A+ tốt hơn rõ khi chấm mù:**
  - 5/9 take dùng được, so với 1/9 của A.
  - Cỡ cảnh và chuyển động máy được 4.67 điểm, so với 2.67 của A.
  - Riêng shot 2.3 thì A+ không ngăn được đoàn tàu tiến vào gần.
- Phát hiện thêm: **muse.ai có thể trả lại đúng file cũ** khi nhận một request giống hệt request trước, dù prompt mở đầu bằng "This is a new, independent request".

## 1. Ảnh 498px

| | Kết quả |
|---|---|
| Ảnh trong khung chat | 498×280 (16:9), 498×332 (3:2), 498×996 (1:2): **chiều rộng luôn bằng 498**, định dạng webp |
| Ảnh trong trình xem (nút "Mở hình ảnh đã tạo") | **1920×1280** cho cùng ảnh 498×332 đó ([`viewer-probe.json`](2026-12-05-full-size-and-motion-priority/viewer-probe.json)) |
| Video | 1168×640 hoặc 1280×720, không bị thu nhỏ |

Có hai nguyên nhân, cả hai đã được sửa trong PR #122:

1. **Gateway tải ảnh xem trước trong khung chat.** Giờ gateway mở trình xem, tải ảnh gốc trước khi đóng trình xem, và quay về ảnh xem trước nếu không lấy được ảnh gốc.
2. **Tỉ lệ khung hình của ảnh không tới được muse.ai.**
   - Ở profile `compat`, orchestrator gửi tỉ lệ qua trường `aspect_ratio`, nhưng gateway chỉ đọc trường `size`.
   - Vì vậy muse.ai tự chọn tỉ lệ: lần thăm dò ra 3:2 cho một phim 16:9.
   - Giờ request ảnh gửi cả `size`.

Kiểm tra qua MuseStudio: khung đầu shot 2.3 đạt 2048×1152, trước đây chỉ 498×280 ([ảnh 3 khung đầu mới](2026-12-05-full-size-and-motion-priority/first-frames-full-size.jpg)). Ảnh thăm dò được tạo bằng [`probe_image.py`](2026-12-05-full-size-and-motion-priority/probe_image.py).

## 2. Thiết lập phép thử A và A+

- **Dự án:** `proj_5cc59d078f`, phim "Vé tàu lúc 21:47".
  - Ba shot không nối khung: 1.3 (cận cảnh, máy đẩy vào chậm), 2.1 và 2.3 (trung toàn, máy đứng yên).
  - Khung đầu được vẽ lại ở 2048×1152.
- **Mã nguồn:** `main` sau khi merge các PR #119–#122.
- **Hai nhánh**, prompt nằm ở [`prompts/`](2026-12-05-full-size-and-motion-priority/prompts/):
  - **A:** `motion_prompt` hiện tại của MuseStudio, khoảng 900–1250 ký tự.
  - **A+:** prompt của A thêm hai câu, khoảng 1500–1870 ký tự:
    - **Khối ưu tiên**, đặt ngay sau câu mở đầu: cỡ cảnh, góc máy, máy làm gì và không làm gì, số người và vị trí của từng người. Riêng 2.3 có thêm câu "tàu ở xa suốt shot, chỉ có một đèn tàu, tàu không bao giờ vào sân ga".
    - **Khối đồ vật**, đặt ngay sau phần hành động: số lượng, người cầm và chỗ đặt của vé, cặp, ô, đèn lồng, mũ và đồng hồ. Kèm câu "không vật nào xuất hiện, biến mất, nhân đôi hay lơ lửng".
- **Mỗi nhánh 3 take cho mỗi shot**, gửi qua gateway bằng `run_arm.py` (giống [lần trước](2026-12-05-skill-ab-test/run_arm.py)). Thứ tự chạy xen kẽ giữa hai nhánh.
- **Lượt đã tốn:** 22 lượt, gồm 18 video, 2 khung đầu (1.3 và 2.1), 1 ảnh thăm dò, và 1 khung đầu 2.3 dùng để kiểm tra bản sửa.

## 3. Đo tự động (frame 0 so với khung đầu)

| Shot | A (3 take) | A+ (3 take) | Trước đây, khung 498px (nhánh A) |
|---|---|---|---|
| 1.3 | 0.984, 0.652, 0.667 | 0.677, 0.681, 0.969 | 0.189, 0.123 |
| 2.1 | 0.672, 0.610, 0.670 | 0.608, 0.619, 0.574 | 0.541, 0.375 |
| 2.3 | 0.615, 0.639, 0.604 | 0.790, 0.790\*, 0.612 | 0.149, 0.799 |
| Trung bình | 0.679 | 0.702 | — |

- \*Take 1 và take 2 của A+ ở shot 2.3 là **cùng một file**, xem mục 5.
- Cả 18 take mới đều được xếp "match".
- Cột "trước đây" dùng khung đầu khác, vẽ ở 498px, nên đây không phải phép so sánh có kiểm soát. Tuy vậy, mức chênh rất lớn: không còn take nào lệch hay cần xem lại.

## 4. Chấm mù

Mỗi shot có 6 take được trộn lẫn và gắn mã ngẫu nhiên. Chi tiết nằm ở [`blind-review.md`](2026-12-05-full-size-and-motion-priority/blind-review.md), [`blind-scores.json`](2026-12-05-full-size-and-motion-priority/blind-scores.json) và [`blind_key.json`](2026-12-05-full-size-and-motion-priority/blind_key.json). [Ảnh đối chiếu](2026-12-05-full-size-and-motion-priority/a-vs-aplus-at-70pct.jpg) lấy frame ở 70% clip: hàng là shot 1.3, 2.1, 2.3; ba cột viền đen bên trái là A, ba cột viền trắng bên phải là A+.

| Tiêu chí (1–5, trung bình 9 take) | A | A+ |
|---|---|---|
| Nhận diện nhân vật | 3.11 | **3.89** |
| Đồ vật giữ nguyên | 3.89 | **4.44** |
| Chữ và giờ | 3.00 | **3.33** |
| Làm đúng hành động | **3.22** | 3.11 |
| Cỡ cảnh và chuyển động máy | 2.67 | **4.67** |
| Đúng số nhân vật | 5.00 | 5.00 |
| Lỗi hình | 3.11 | **3.56** |
| Hạng trung bình trong shot (1–6) | 4.11 | **2.89** |
| Take dùng được ngay | 1/9 | **5/9** (5/8 nếu bỏ take trùng) |

- **Shot 1.3:** ba hạng đầu đều là A+, trong đó 2 take dùng được.
  - Cả ba take của A ngẩng máy lên mặt Akira, dù kịch bản chỉ có hai bàn tay; kính và tờ vé bị biến dạng.
  - Ba take của A+ giữ đúng khung bàn tay và vé.
- **Shot 2.1:** ba hạng đầu đều là A+, cả ba take đều dùng được.
  - Hai take của A tự đẩy máy vào gần (push-in) trong một shot máy đứng yên.
  - Một take của A cho vé đổi thành **21:40**.
- **Shot 2.3:** chỉ có một take dùng được, và đó là take của A.
  - Take đó là take duy nhất có một đèn trắng ở xa.
  - Ở A+, khối ưu tiên không ngăn được đoàn tàu đỏ tiến lại gần, và take tốt nhất của A+ chỉ xếp hạng 3.
- **Lỗi chung của cả hai nhánh:**
  - Khung đầu đã chứa sẵn điểm mấu chốt của shot: vé đã hiện "21:47" ngay từ đầu shot 1.3, Hana đã ra khỏi cửa ngay từ đầu shot 2.1. Vì vậy các nhịp "lật ngón tay để lộ giờ" và "cửa mở" không thể xảy ra.
  - Tóc Akira và Hana ngả nâu.
  - Chữ giả kanji xuất hiện trên vé và biển hiệu.

## 5. muse.ai trả lại file cũ

- Task `task_79caeb4497b9417a` và `task_d1b766cde65a40a6` (A+, shot 2.3, take 1 và take 2) trả về hai video giống hệt nhau từng byte.
- Hai request có cùng prompt và cùng ảnh, cách nhau khoảng 10 phút (gateway lưu thành hai file khác tên nhưng cùng nội dung).
- Nhiều khả năng agent của muse.ai nhận ra request lặp lại và gửi lại file cũ. Code gateway cũng đã ghi chú khả năng này.
- Hệ quả: trong MuseStudio, "sinh lại take" với prompt không đổi có thể **âm thầm nhận về đúng clip cũ** mà vẫn tính là một take mới.

## 6. Kết luận và việc tiếp theo

1. **Khung đầu đủ độ phân giải là cải thiện lớn nhất**, đã có trong PR #122. Khung đầu và ảnh tham chiếu cũ trong các dự án vẫn là bản 498px, cần vẽ lại.
2. **Nên đưa A+ vào MuseStudio.**
   - Lợi ích rõ nhất là máy quay làm đúng chỉ dẫn: không tự ngẩng lên, không tự đẩy vào. Đồ vật và nhân vật cũng tốt hơn.
   - Phần này nên được sinh tự động từ dữ liệu shot (cỡ cảnh, chuyển động máy, diễn viên và hướng màn hình, đạo cụ và trang phục). Không nên viết tay như trong phép thử.
   - 2.3 cho thấy câu dặn cấm kiểu "tàu không vào sân ga" chưa đủ mạnh.
   - Mẫu vẫn nhỏ (9 take mỗi nhánh, 3 shot), nên cần kiểm tra lại trên shot mới sau khi đưa vào code.
3. **Phát hiện take trùng.** Nếu file trả về trùng với một kết quả trước đó, MuseStudio hoặc gateway nên báo lỗi hoặc sinh lại, thay vì lưu thành một take mới.
4. **Khung đầu không được chứa trước điểm mấu chốt của shot.**
   - Prompt khung đầu hiện kèm định nghĩa đạo cụ (có giờ "21:47"), và dòng bố cục có cả hành động giữa shot ("Hana steps out").
   - Cần lọc hai thứ đó khỏi prompt khung đầu, hoặc có lint cảnh báo.
