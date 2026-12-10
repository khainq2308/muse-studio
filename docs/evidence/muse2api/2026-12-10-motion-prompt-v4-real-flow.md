# Prompt video phiên bản 4 trên luồng thật (2026-12-10)

Phép thử này kiểm tra nhóm 1 trong [nghiên cứu ngày 2026-12-10](../../research/2026-12-10-muse-open-source-upgrade.md). Prompt video `MOTION_PROMPT_VERSION` 4 thêm ba câu:
- máy đẩy, kéo hoặc zoom "only a short distance at one even speed… the last frame is still" giữ cỡ cảnh;
- "invent no writing";
- "Nobody speaks on screen; every mouth stays closed" cho shot không có thoại.

**Kết quả ngắn:** một take mỗi shot chưa đủ để kết luận prompt v4 tốt hơn.
- Dùng được: 1 take, cộng 2 take "vừa đủ".
- **Câu về quãng đẩy máy không có tác dụng** ở shot 1.3: vé to lên khoảng 5,2 lần và máy tăng tốc ở 2–4 giây.
- **Câu cấm bịa chữ không có tác dụng:** biển và giấy vẫn có chữ giả kanji. Riêng "21:47" lại xuất hiện ở nhiều chỗ hơn: 4 lần trên vé, thêm một bảng số và một tấm thẻ.
- Không có miệng nào cử động trong 4 shot không thoại. Ở 2.1, Hana nói đúng lúc. Nhưng không có số liệu trước đây để so sánh.

## 1. Thiết lập

- **Mã nguồn:** `main` tại `de1bf44`, cộng prompt v4 (chưa commit). API và worker đã khởi động lại để nạp code mới. Gateway muse2api 0.5.0.
- **Dự án:** `proj_f76e95abec`, bản sao có nội dung của `proj_0a82330f0b` ("Vé tàu lúc 21:47"). Kịch bản giữ nguyên, kể cả hai shot nối khung có đổi cỡ cảnh, mà lint `FRAME_CHAIN_SIZE_CHANGE` vẫn cảnh báo.
- **Lượt đã tốn: 10:** 4 khung đầu (`first-frame-images`) và 6 video (`batch/launch`). Hai shot nối khung tự vào hàng đợi.
- Đã kiểm `prompt_snapshot` của các task: cả ba câu mới đều có mặt. Shot 2.1 có thoại nên không có câu im lặng.

## 2. Mối nối (seam check)

| Shot | 1.1 | 1.2 (nối khung) | 1.3 | 2.1 | 2.2 (nối khung) | 2.3 |
|---|---|---|---|---|---|---|
| Frame 0 so với khung đầu | 0.819 | 0.997 | 0.634 | 0.795 | 0.998 | 0.594 |

Cả 6 take đều được xếp "khớp".

## 3. Chấm mù

Một agent mới chấm, không biết prompt đổi gì và không xem kết quả các lần trước. Chi tiết: [`blind-review.md`](2026-12-10-motion-prompt-v4-real-flow/blind-review.md), [`blind-scores.json`](2026-12-10-motion-prompt-v4-real-flow/blind-scores.json). Ảnh 2 frame/giây của cả 6 take: [`takes-2fps.jpg`](2026-12-10-motion-prompt-v4-real-flow/takes-2fps.jpg).

| Shot | Akira | Hana | Hành động | Khung | Hướng | Số người | Đồ vật | Lỗi hình | Dùng được |
|---|---|---|---|---|---|---|---|---|---|
| 1.1 | 4 | — | 4 | 5 | 5 | 5 | 4 | 3 | có |
| 1.2 | 3 | — | 3 | 2 | 4 | 5 | 1 | 3 | không: cú cắt cứng giữa take; hai tấm vé |
| 1.3 | 4 | — | 2 | 2 | — | 5 | 3 | 2 | không: bốn chỗ "21:47", chữ giả kanji, máy đẩy mạnh |
| 2.1 | 3 | 4 | 3 | 4 | 4 | 5 | 2 | 3 | vừa đủ: cửa biến mất |
| 2.2 | 3 | 4 | 3 | 2 | 3 | 5 | 1 | 3 | không: đèn lồng biến mất, thoại trễ |
| 2.3 | 3 | 4 | 3 | 2 | 4 | 5 | 2 | 3 | vừa đủ nếu chỉ lấy 0–3,7 giây |

So với [lần chạy sau sửa ngày 2026-12-05](2026-12-05-post-fix-real-flow.md), cùng kịch bản và cùng số lượt (lần đó có 1/6 take vừa đủ):
- **Tiến bộ:**
  - Hana không còn biến thành nam (lần trước 2.2 bị).
  - Shot 1.3 không còn mặt.
  - 2.3 có đúng một đèn tàu ở xa trong 3 giây đầu.
- **Giữ nguyên:**
  - Tóc Akira đổi kiểu giữa các shot.
  - Đồng hồ không chỉ 21:40 hay 21:47.
  - Hai shot nối khung không đạt cỡ cảnh trong kịch bản.
- Đây không phải phép so sánh có kiểm soát: chỉ 1 take mỗi shot, và khung đầu vẽ lại nên khác lần trước.

## 4. Nhận định

1. **Chữ trong prompt không điều khiển được tốc độ đẩy máy của muse.ai.**
   - Đã thử ba cách: "slow push-in" (2,5 lần ở lần kiểm tra lại 1.3 ngày 2026-12-06), khối ưu tiên v3, và quãng đẩy ngắn của v4 (5,2 lần).
   - Hướng chắc chắn hơn: sinh shot với **máy đứng yên**, rồi tạo chuyển động đẩy ở bước dựng (cắt và phóng đều bằng FFmpeg). Kết quả xác định được, không tốn lượt, nhưng phóng ảnh 1248×704 lên 1080p thì mất nét.
2. **Viết rõ chữ trên đạo cụ có tác dụng phụ:** muse.ai chép "21:47" lên các vật khác (một bảng số, một tấm thẻ, nhiều chỗ trên vé). Hướng sửa:
   - chỉ ghi chữ cho đạo cụ đang được thấy trong shot;
   - nói thêm "only on the ticket";
   - hoặc để vật có chữ ra khỏi khung, rồi chèn chữ ở hậu kỳ.
3. **Nối khung có đổi cỡ cảnh vẫn hỏng** như dự đoán của lint: 1.2 tự chèn cú cắt ở giây 3,17; 2.2 giữ nguyên trung toàn. Luật mới của normalizer chỉ áp dụng cho kịch bản chuẩn hóa lại, không sửa kịch bản này.
4. **Đồ vật vẫn biến mất hoặc nhân đôi** (đèn lồng, cửa, vé), dù khối đồ vật của v3 vẫn còn trong prompt.
