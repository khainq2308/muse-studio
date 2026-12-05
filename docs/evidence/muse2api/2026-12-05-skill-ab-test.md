# MuseStudio so với cách làm của ba skill Muse: thử A/B trên luồng thật (2026-12-05)

**Câu hỏi:** nếu viết prompt và sinh video theo ba skill `muse-video-prompt`, `muse-video-prompt-skill` và `muse-video-skill` (xem [`docs/research/2026-12-muse-video-skills.md`](../../research/2026-12-muse-video-skills.md)), kết quả có tốt hơn MuseStudio hiện tại không?

**Trả lời ngắn:**
- **Không nên làm theo toàn bộ skill.**
  - Sinh video thẳng từ chữ, như hai skill `muse-video-prompt-skill` và `muse-video-skill`, cho từng shot đẹp hơn nếu xem riêng lẻ.
  - Nhưng cách đó mất tính liền mạch, nên các shot không ghép được thành phim.
- **Prompt dài có cấu trúc của `muse-video-prompt`, vẫn đi kèm khung đầu, cho tín hiệu tốt nhưng còn nhỏ.**
  - Có 2/6 take dùng được, MuseStudio có 0/6.
  - So từng shot thì hai bên thắng 3–3.
  - Mỗi nhánh chỉ có 1 take cho mỗi shot, nên chưa đủ để đổi cách viết prompt.
- Phần lớn lỗi xuất hiện ở cả ba nhánh: đạo cụ mất hoặc nhân đôi, màu tóc lệch, chữ trong hình sai, shot nối khung tự mâu thuẫn. Prompt kiểu nào cũng không sửa được các lỗi này.

## 1. Thiết lập

- **Thời gian:** 2026-12-05, khoảng 18:26–19:05 (UTC+7).
- **Mã nguồn:**
  - muse-studio `8685118` cộng bản sửa ở PR #119.
  - Bản sửa này bỏ câu "Interior space… no rain falls indoors" mà MuseStudio chèn nhầm vào cảnh sân ga ngoài trời: chữ "office" trong cụm "ticket office window" khiến bối cảnh bị coi là trong nhà.
  - Gateway muse2api 0.5.0, driver trình duyệt, 1 tài khoản muse.ai.
- **Dự án:** `proj_5cc59d078f`. Đây là bản sao có nội dung của "Vé tàu lúc 21:47" ([kịch bản](2026-12-05-ve-tau-real-flow/ve-tau-2147.museflow)): 6 shot × 5 giây, 2 nhân vật, shot 1.2 và 2.2 nối khung.
- **Đầu vào chung cho mọi nhánh:**
  - 2 ảnh tham chiếu nhân vật, chép từ dự án gốc.
  - 4 khung đầu vẽ mới cho shot 1.1, 1.3, 2.1 và 2.3 ([ảnh](2026-12-05-skill-ab-test/first-frames.jpg)).
  - Request gửi gateway có cùng dạng với request của MuseStudio: `muse-video`, `size 16:9`, `duration 5`, 2 ảnh tham chiếu.
- **Lượt đã tốn:** 23.
  - 4 khung đầu.
  - 19 video: A 6, B 7 (B 1.2 lỗi phía muse.ai một lần rồi sinh lại), C 6.

| Nhánh | Cách làm | Khung đầu | Prompt | Shot nối khung |
|---|---|---|---|---|
| **A**, MuseStudio | pipeline MuseStudio thật (`batch/launch`) | khung đã vẽ | `motion_prompt` ngắn, 900–1300 ký tự tiếng Anh: chỉ tả phần thay đổi | frame cuối thật của shot trước, MuseStudio tự nối |
| **B**, `muse-video-prompt-skill` (có mẫu 6 phần lấy từ `muse-video-skill`) | gửi thẳng gateway | **không có**: sinh từ chữ kèm ảnh tham chiếu | 6 phần tiếng Trung, 1400–1900 ký tự; lặp nguyên văn mô tả nhân vật; câu khóa mặt; cấm mọi chuyển động máy; khai báo "đoạn N của phim 30 giây" | chỉ khai báo bằng chữ ("tiếp nối đoạn trước"), vì gateway không có snapshot |
| **C**, `muse-video-prompt` | gửi thẳng gateway | khung đã vẽ | tiếng Trung khoảng 1500–1600 chữ Hán: mục ưu tiên, tổng quan, hình thức, timeline, ràng buộc theo từng vật; đã qua review 3 vòng | frame cuối thật cộng câu neo viết từ bảng 3 frame cuối ([bảng](2026-12-05-skill-ab-test/c-three-frame-tables.md)) |

- Prompt B và C do hai agent riêng viết, mỗi agent chỉ làm theo skill của nhánh mình và không biết quan điểm của MuseStudio.
- Prompt B và C nằm trong [`prompts/`](2026-12-05-skill-ab-test/prompts/), script chạy là [`run_arm.py`](2026-12-05-skill-ab-test/run_arm.py).

## 2. Đo tự động (SSIM của `seam_check`, không tốn lượt)

| | A | B | C |
|---|---|---|---|
| Frame 0 so với khung đầu đã vẽ, shot 1.1 | 0.691 | (0.170) | **0.715** |
| shot 1.3 (cận cảnh) | 0.123 lệch | (0.057) | **0.529** |
| shot 2.1 | 0.375 cần xem | (0.160) | 0.387 cần xem |
| shot 2.3 | **0.799** | (0.138) | 0.618 |
| Nối khung 1.1 → 1.2 (frame cuối so với frame 0) | 0.996 | **0.093** | 0.994 |
| Nối khung 2.1 → 2.2 | 0.994 | **0.173** | 0.997 |
| Take lỗi phía muse.ai | 0 | 1 (lỗi nội bộ, sinh lại được) | 0 |

- Cột B để trong ngoặc vì B không nhận khung đầu. Con số chỉ cho biết B tự dựng hình khác khung đã vẽ đến mức nào.
- Shot cận cảnh 1.3 của nhánh A lệch ở cả hai lần chạy thật: 0.189 hôm trước và 0.123 lần này. Nhánh C giữ được khung, đạt 0.529.
- Câu neo 3 frame của C không cải thiện mối nối. Khi khung đầu là frame thật, mối nối của A đã gần như tuyệt đối sẵn (0.99).

## 3. Chấm mù

- **Cách chấm:**
  - Một agent mới chấm, chỉ được xem kịch bản, ảnh tham chiếu và ảnh tổng hợp 5 frame của mỗi take ([ảnh đối chiếu đã mở mã](2026-12-05-skill-ab-test/arms-at-60pct.jpg); cột từ trái sang phải là A, B, C; hàng là shot 1.1 đến 2.3).
  - Mỗi take mang một mã ngẫu nhiên theo từng shot. Mã chỉ được mở sau khi chấm xong ([`blind_key.json`](2026-12-05-skill-ab-test/blind_key.json)).
  - Thang điểm 1–5, cao hơn là tốt hơn.
- Chi tiết từng take nằm ở [`blind-review.md`](2026-12-05-skill-ab-test/blind-review.md) và [`blind-scores.json`](2026-12-05-skill-ab-test/blind-scores.json).

| Tiêu chí (trung bình) | A | B | C |
|---|---|---|---|
| Nhận diện Akira | 3.00 | **3.67** | 3.17 |
| Nhận diện Hana (chỉ cảnh 2) | 2.67 | 3.00 | **3.67** |
| Làm đúng hành động | 3.00 | **3.33** | 3.17 |
| Cỡ cảnh, bố cục, máy | 2.67 | **3.17** | **3.17** |
| Hướng màn hình | 3.83 | 4.00 | **4.17** |
| Đúng số nhân vật | **5.00** | **5.00** | 4.83 |
| Lỗi hình, chữ | 2.33 | **3.00** | 2.83 |
| Hạng trung bình trong shot (1 là tốt nhất) | 2.33 | **1.67** | 2.00 |
| Số lần đứng đầu shot | 1 | **3** | 2 |
| Take dùng được ngay | 0/6 | 1/6 | **2/6** |
| Mối nối 1.2 và 2.2 ([ảnh](2026-12-05-skill-ab-test/chain-seams.jpg)) | **5, 5** | 1, 1 | **5, 5** |

**Mở mã ra mới thấy:**
- **B vẽ mỗi shot một nhà ga khác.** Ví dụ 1.1 có buồng vé xanh với cột đỏ, còn 2.3 là một sân ga khác hẳn. Shot 2.2 của B cho Akira đứng, trong khi 2.1 kết thúc lúc cậu đang ngồi.
  - Chấm mù không bắt được lỗi này, vì mã thay đổi theo từng shot.
  - Hai shot nối khung của B đứng đầu vì có cỡ cảnh trung đúng kịch bản. Nhưng chúng "nhảy" ở mối nối, điểm 1/5.
- **Ở hai shot nối khung, mối nối và cỡ cảnh loại trừ nhau.** Kịch bản ghi 1.2 và 2.2 là cỡ trung, máy đứng yên, nhưng khung đầu lại là khung rộng cuối của shot trước. Máy đứng yên thì không đổi cỡ cảnh được.
  - Take nào giữ được mối nối thì vẫn ở khung rộng (A, C).
  - Take nào ra đúng cỡ trung thì nhảy ở mối nối (B).
  - Đây là lỗi của kịch bản. MuseStudio chưa có lint cho trường hợp này.
- **Lỗi chung của cả ba nhánh:**
  - Cặp sách biến mất hoặc nhân đôi, đèn lồng lơ lửng, mũ của Hana mất trong 1 take.
  - Tóc Akira ngả đỏ tươi. Một take có khăn hai màu đỏ và vàng. Một take cho Hana tóc nâu buộc đuôi ngựa.
  - Chữ trong hình sai: vé ghi "21:49" (A 1.3), đồng hồ chỉ "21:40" (A 2.3).
  - Ở shot 2.3, cả ba nhánh cho tàu vào sân ga thay vì chỉ một đèn tàu ở xa.

## 4. Kết luận

1. **Không dùng cách sinh video từ chữ (B) cho MuseStudio.**
   - Từng shot trông đẹp hơn: hạng 1.67, đứng đầu 3/6 shot.
   - Nhưng B mất liền mạch ở mối nối (0.09 và 0.17), đổi bối cảnh giữa các shot và sai tư thế. Giữ những thứ đó chính là lý do MuseStudio tồn tại.
   - Bằng chứng này khớp với chính skill: nó tự nhận nhân vật kém ổn định và phải dùng snapshot, mà gateway không có snapshot.
2. **Chưa đổi `motion_prompt` sang dạng dài của C.**
   - C nhỉnh hơn A: 2 take dùng được so với 0, Hana và hướng màn hình tốt hơn, cận cảnh 1.3 giữ được khung.
   - Nhưng so từng shot thì hòa 3–3, và A khớp khung đầu tốt hơn ở 2.3.
   - Với 1 take mỗi shot, chênh lệch dưới khoảng 0.5 điểm vẫn nằm trong dao động ngẫu nhiên.
   - Kết quả này cũng chưa ủng hộ niềm tin cũ của MuseStudio rằng "tả lại sẽ khiến model vẽ lại khung": C tả lại rất nhiều mà vẫn giữ khung như A, thậm chí tốt hơn ở 1.3.
3. **Lỗi lớn nhất không nằm ở cách viết prompt:**
   - Shot nối khung mà kịch bản đổi cỡ cảnh khi máy đứng yên.
   - Đạo cụ không được theo dõi qua các shot.
   - Chữ trong hình.
   - **Ảnh do `muse-image` trả về chỉ rộng 498px** (khung đầu 498×280, ảnh tham chiếu 498×996), trong khi video ra 1168×640. Cả hai lần chạy thật đều như vậy.
     - Có thể gateway đang lấy ảnh xem trước thay vì ảnh gốc.
     - Nếu đúng, các nhánh có khung đầu (A, C) bị thiệt, vì phải bắt đầu từ ảnh nhỏ.
     - Đây là giả thuyết, chưa kiểm chứng.

## 5. Việc nên làm tiếp

| # | Việc | Tốn lượt |
|---|---|---|
| 1 | Tìm vì sao ảnh chỉ rộng 498px (gateway lấy ảnh xem trước hay muse.ai trả ảnh nhỏ), sửa nếu do gateway | không |
| 2 | Lint: shot nối khung có cỡ cảnh khác shot trước trong khi máy đứng yên | không |
| 3 | Lấy riêng hai phần của C có lợi rõ nhất là khối ưu tiên và ràng buộc theo từng đạo cụ (cặp sách, đèn lồng, vé). Đưa vào `motion_prompt` rồi thử lại, ít nhất 3 take mỗi shot, sau khi xong việc 1 và 2 | có |
| 4 | Không làm: chuyển sang sinh video từ chữ, khai báo "đoạn N của phim", câu neo 3 frame cho shot nối khung (A đã đạt 0.99) | — |
