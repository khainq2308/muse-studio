# Rà logic kịch bản bằng model chat: chạy thật trên "Vé tàu lúc 21:47" (2026-12-11)

**Tính năng:** `POST /api/v1/projects/{project_id}/logic-review`. Model chat đọc toàn bộ kịch bản (định nghĩa bối cảnh, nhân vật, đạo cụ và mọi shot theo thứ tự) và chỉ ra lỗi logic trước khi sinh. Mỗi lỗi gắn với một shot và kèm cách sửa ngay trong kịch bản.

- **Dự án:** `proj_0a82330f0b`, kịch bản gốc, chưa sửa các lỗi đã thấy ở các lần chạy trước.
- **Chi phí:** 1 lượt chat `muse-chat` cho 6 shot, chạy hết khoảng 100 giây qua worker. Không tốn lượt sinh ảnh hay video.
- **Kết quả:** [`review.json`](2026-12-11-script-logic-review/review.json). [Ảnh stage Kịch bản](2026-12-11-script-logic-review/script-stage.png) có bảng "Rà logic kịch bản" ở cột phải.

## Lần chạy đầu: JSON hỏng

Model trả lời đúng nội dung, nhưng chép câu chữ kịch bản có dấu ngoặc kép vào trong giá trị `fix` mà không escape. JSON vì vậy hỏng ở cả hai lần hỏi, và lượt rà bị ghi `failed`.

Đã sửa theo hai lớp:
- Prompt dặn model trích câu chữ bằng nháy đơn.
- Khi JSON hỏng, bộ đọc tách từng lỗi theo trường (`_lenient_items`).

## Lần chạy sau khi sửa: 13 lỗi

Dưới đây là 13 lỗi model tìm được, đối chiếu với lỗi đã thấy trên video ở các lần chạy trước:

| Shot | Nhóm | Mức | Lỗi model chỉ ra | Đã thấy trên video? |
|---|---|---|---|---|
| 2 | liên tục | blocker | nối khung nhưng đổi cỡ cảnh từ wide sang medium | có: 1.2 giữ khung rộng hoặc tự cắt giữa take |
| 2 | đạo cụ | warning | vé không có trong khung cuối của shot 1, nhưng shot 2 lại cần vé nằm dưới ghế | có: vé hiện ra giữa không trung (2026-12-11) |
| 3 | nhân quả | warning | khung đầu không nói ngón cái che giờ, nên "21:47" có thể lộ sớm | có: giờ lộ từ 0% (2026-12-05) |
| 4 | bối cảnh | blocker | bối cảnh không có cửa, phòng vé ở bên trái mà shot lại dùng cửa bên phải | có: Hana không rõ đi ra từ đâu. Cách sửa model đề xuất ("a staff door on the RIGHT beside the iron lamp post", rồi thay 'ticket office door' bằng 'staff door') giống cách đã sửa tay |
| 4 | ra vào | warning | bố cục và khung đầu đã tả Hana bước ra, trong khi hành động 0–2 s mới là lúc cửa mở | có: Hana đứng sẵn ngoài cửa ở giây 0 |
| 4 | đạo cụ | info | chiếc ô đã dựng vào ghế ở shot 2, nhưng shot 4 không ghi chỗ đặt ô | có: ô đổi chỗ giữa các shot |
| 5 | liên tục | blocker | nối khung nhưng đổi cỡ cảnh từ medium-wide sang medium | có |
| 5 | ra vào | warning | khung đầu chỉ tả Hana, không có Akira và tấm vé | — |
| 5 | nhân quả | info | bố cục đã tả Akira giơ vé lên trước khi hành động bắt đầu | — |
| 6 | thời gian | blocker | đồng hồ ghi 21:47, trạng thái cảnh ghi 21:44, bối cảnh ghi 21:40 | có: đồng hồ không chỉ đúng giờ nào |
| 6 | đạo cụ | warning | shot không có đạo cụ nào, nên vé và đèn lồng biến mất | có: đèn lồng biến mất |
| 6 | trạng thái nhân vật | warning | Akira đang ngồi ở shot 4 và 5, nhưng sang shot 6 thì đứng mà không có cảnh đứng dậy | — |
| 6 | nhân quả | warning | bố cục và khung đầu đã tả hai người quay về phía đường ray, trước khi hành động bắt đầu | — |

**Chưa bắt được:** mưa dưới mái che, và mâu thuẫn giữa câu ánh sáng "wet reflections on the platform" với phần mái che.

## Nhận định

1. **Bắt được những lỗi mà luật cố định không bắt:** tấm vé phải có sẵn ở shot trước, chiếc ô, đồng hồ, đạo cụ biến mất ở shot 6, nhân vật đang ngồi lại đứng. Cách sửa model đề xuất đủ cụ thể để dán thẳng vào kịch bản.
2. **Rẻ:** một lượt chat cho mỗi 12 shot. Nên chạy trước khi tốn lượt sinh ảnh hay video.
3. **Giới hạn:**
   - Model vẫn bỏ sót lỗi, như mưa dưới mái.
   - Một số lỗi có thể là ý đồ của người viết, ví dụ đồng hồ nhảy tới 21:47 đúng lúc tàu tới.
   - Kết quả chỉ là khuyến nghị, không tự sửa kịch bản và không chặn sinh.
   - Đây mới là một kịch bản và một lần chạy; chưa đo tỉ lệ báo nhầm trên nhiều kịch bản.
