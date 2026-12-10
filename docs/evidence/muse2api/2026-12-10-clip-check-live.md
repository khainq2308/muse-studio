# Kiểm tra nhân vật bên trong clip: chạy thật trên 6 take (2026-12-10)

Phép thử này chạy A2 trong [nghiên cứu ngày 2026-12-10](../../research/2026-12-10-muse-open-source-upgrade.md) (`POST …/takes/{take_id}/clip-check`) trên 6 take của [lần chạy prompt v4](2026-12-10-motion-prompt-v4-real-flow.md), dự án `proj_f76e95abec`.

- **Cách chạy:** dự án chưa có rule DNA được duyệt, nên mọi take đi theo cách `reference`. Mỗi take lấy 3 frame (0,5 s, 2,5 s, 4,5 s); mỗi frame là một lượt chat `muse-chat`, gửi kèm ảnh tham chiếu của nhân vật trong shot.
- **Chi phí:** 2 lần chạy × 18 lượt chat. Không tốn lượt sinh ảnh hay video. Worker chạy xong mỗi lần trong khoảng 1,5–2 phút.

## Lần 1: cảnh báo nhầm

Cả 6 take đều bị xếp "cần xem", nhưng phần lớn lý do là nhầm:
- Số trên mặt đồng hồ (`10, 11, 12, 1, 2, 3`) bị tính là chữ bịa.
- "21:47" trên đồng hồ ở shot 2.3 bị tính là chữ bịa, dù kịch bản có ghi. Nguyên nhân: danh sách chữ được phép chỉ lấy chữ của đạo cụ.
- Khác biệt nhỏ hoặc không thấy rõ cũng bị tính là "không giống": "không thấy nốt ruồi", "khăn mỏng hơn", "mặt dài hơn".

**Đã sửa** (`services/clip_identity.py`):
- Model ghi mỗi khác biệt kèm mức `major` hoặc `minor`. Chỉ khác biệt lớn mới tính: khác giới tính hoặc nhóm tuổi, khác màu hoặc kiểu tóc, kính, khác trang phục hoặc màu trang phục.
- Số trên mặt đồng hồ được bỏ qua.
- Chữ được phép gồm chữ trong ngoặc kép và các giờ (`21:47`, kể cả khi đọc ra là `21.47`) có trong đạo cụ, hành động, bố cục và prompt khung đầu của shot.

## Lần 2: sau khi sửa

Kết quả đầy đủ: [`clip-checks-refined.json`](2026-12-10-clip-check-live/clip-checks-refined.json).

| Shot | Kết luận | Nhân vật | Chữ | Chấm mù cùng take |
|---|---|---|---|---|
| 1.1 | cần xem | tóc Akira mượt, sẫm, không có túm tóc dựng (cả 3 frame) | chữ giả trên áp phích ở cửa bán vé | dùng được; Akira 4/5 |
| 1.2 | cần xem | tóc Akira như trên | chữ giả trên áp phích và trên vé ở ghế | không; Akira 3/5, tóc sẫm hơn |
| 1.3 | cần xem | (chỉ có tay) | chữ giả khắp tấm vé | không; nhiều chữ giả trên vé |
| 2.1 | cần xem | tóc Akira xoăn và bồng | chữ giả trên biển và giấy dán | vừa đủ; tóc Akira xoăn |
| 2.2 | cần xem | tóc Akira xoăn; búi tóc Hana nằm trên mũ (0,5 s, 2,5 s) | chữ giả trên biển | không; Akira 3/5, Hana 4/5 |
| 2.3 | cần xem | tóc Akira đỏ cam, dựng cao hơn | chữ giả dưới đồng hồ số và trên áp phích | vừa đủ; tóc Akira đổi |

## Nhận định

1. **Lỗi nhận diện mà phép kiểm tra tìm thấy trùng với chấm mù:** tóc Akira lệch ảnh tham chiếu ở cả 6 take, cũng là lỗi người chấm ghi nhận. Phép kiểm tra không thấy Hana bị đổi giới tính, và ở lần chạy này cũng không take nào có lỗi đó.
2. **Tóc lệch ngay từ frame 0,5 giây**, tức là đã sai từ khung đầu, không phải trôi dần trong clip. Vì vậy nên xử lý ở khung đầu và ảnh tham chiếu, kết hợp QC khung đầu A1, chứ không phải ở prompt video.
3. **Chữ giả trên biển và áp phích có ở mọi take** và có từ khung đầu. Phép kiểm tra không phân biệt chữ trên đạo cụ quan trọng với chữ nền; nếu cần ít nhiễu hơn, có thể tách thành hai mức.
4. **Cả 6 take đều "cần xem"**, nên với dự án này phép kiểm tra chưa phân biệt được take dùng được (1.1) với take không dùng được. Lý do: tóc Akira lệch ở mọi take, kể cả take người chấm cho 4/5. Cần thêm dữ liệu, gồm dự án có nhân vật khớp ảnh tham chiếu và người duyệt nhãn, trước khi dùng kết quả này để chặn hay tự sinh lại.
