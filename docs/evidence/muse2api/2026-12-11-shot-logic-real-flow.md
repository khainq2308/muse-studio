# Logic của shot trên luồng thật: người bước vào, đạo cụ bị khuất, mưa dưới mái (2026-12-10/11)

Lần chạy này kiểm tra lớp "logic shot" (`services/shot_logic.py`, `MOTION_PROMPT_VERSION` 6). Lớp này sửa ba lỗi logic người vận hành chỉ ra trong các lần chạy trước:
1. Mưa rơi lên nhân vật đang ở dưới mái che.
2. Tấm vé tự dưng nằm trên ghế, nhưng nhân vật lại nhặt vé từ dưới gầm ghế lên.
3. Người phụ nữ mở cửa mà không rõ từ đâu đi ra.

## Thiết lập

- **Dự án:** `proj_4f68b5427f`, bản sao có nội dung của `proj_0a82330f0b`. Đã kích hoạt biên dịch lại.
- **Lint mới báo đúng ở shot 2.1:**
  - `SET_ELEMENT_UNDEFINED`: shot nhắc tới cửa, nhưng bối cảnh không có cửa nào;
  - `SET_SIDE_CONFLICT`: bối cảnh đặt phòng vé bên LEFT, shot lại đặt ở screen-right.
- **Sửa kịch bản theo gợi ý của lint**, như người vận hành sẽ làm:
  - thêm "a closed wooden staff door of the station office on the RIGHT, beside the lamp post" vào bố cục bối cảnh;
  - shot 2.1 dùng cửa đó; khung đầu ghi "the staff door at screen-right is still closed; Hana is not visible".

  Sau khi sửa, lint không còn báo nữa.
- **Lượt đã tốn: 6.**
  - 2 khung đầu (1.1 và 2.1).
  - 4 video: 1.1, 1.2 (nối khung) và 2.1; shot 2.2 nối khung tự vào hàng đợi.
  - Ngoài ra QC khung đầu tự động (A1) chạy hai lượt chat.
- **Ảnh:** [khung đầu](2026-12-11-shot-logic-real-flow/first-frames-1.1-and-2.1.jpg), [4 take ở 2 frame/giây](2026-12-11-shot-logic-real-flow/takes-2fps.jpg).
- Một agent mới chấm logic từng take theo mốc thời gian: [`logic-review.md`](2026-12-11-shot-logic-real-flow/logic-review.md).

## Kết quả

| Lỗi | Trước đây | Lần này |
|---|---|---|
| Người bước ra từ cửa (2.1) | Hana đã đứng ngoài cửa ngay ở giây 0 (lần chạy 05/12 và lần chạy v4) | **Đạt.** Khung đầu có cửa đóng và không có Hana. Cửa mở ở 0,3 s, Hana bước ra ở 0,75–1,25 s, đèn lồng trong tay từ lúc xuất hiện. Sau khi mở, cánh cửa đổi kiểu (có kính), và vị trí cửa so với cột đèn khác với shot 1.1. |
| Tấm vé dưới ghế (1.2, nối khung từ 1.1) | vé nằm trên mặt ghế | **Chưa đạt.** Ở 0,125 s một tấm vé hiện ra giữa không trung rồi rơi xuống nền trước ghế. Take tự cắt ở 3,33 s sang cận cảnh, nên không thấy cảnh nhặt vé. |
| Mưa dưới mái | mưa rơi dưới mái | **Chưa đạt.** Ở cả 4 take vẫn có vệt mưa vẽ đè lên mái, ghế và nhân vật; nền dưới mái ướt. |
| Đèn lồng (2.2) | biến mất ở lần chạy v4 | còn trong tay tới 4,5 s rồi biến mất ở 4,625 s |

## Nhận định

1. **Ai có mặt ở khung đầu thì sửa được bằng prompt khung đầu.** Bỏ nhân vật bước vào sau ra khỏi danh sách và phần mô tả, nói rõ cửa đóng, thì khung đầu đúng, và video diễn đúng cảnh bước ra.
2. **Mưa là lớp hiệu ứng muse.ai phủ lên cả khung.** Câu "dưới mái thì khô" không đổi được điều đó, giống như câu chữ không điều khiển được tốc độ đẩy máy. Kịch bản còn tự mâu thuẫn: luật ánh sáng ghi "wet reflections on the platform". Hướng thử tiếp:
   - bỏ hoặc sửa câu ánh sáng đó;
   - tả mưa như một tấm màn chỉ ở phía sau mép mái;
   - hoặc chấp nhận mưa phủ khung như một quy ước của anime.
3. **Đạo cụ xuất hiện lần đầu trong shot nối khung thì không có chỗ đứng hợp lý.** Khung đầu của shot nối khung là frame cuối của shot trước, nơi không có vé, nên muse.ai tự bịa ra chỗ cho vé. Hướng sửa ở kịch bản: cho vé có mặt sẵn (nằm khuất dưới ghế) từ shot trước, hoặc đổi shot đó thành "cắt" và vẽ khung đầu có vé dưới ghế. Lint `FRAME_CHAIN_NEW_PROP` (thêm sau lần chạy này) cảnh báo trường hợp này trước khi sinh.
4. **Còn lại:**
   - đồng hồ kim không bao giờ chỉ đúng giờ kịch bản;
   - chiếc ô đổi chỗ giữa các shot (dựng vào ghế, rồi nằm trên ghế). Trạng thái liên tục chưa ghi chỗ đặt ô.
