# Hai shot trong một lần sinh 10 giây ("take đôi") (2026-12-10)

Phép đo B3 (thu hẹp) trong [nghiên cứu ngày 2026-12-10](../../research/2026-12-10-muse-open-source-upgrade.md).

**Câu hỏi.** [Phép đo B1](2026-12-10-scene-duration-probe.md) cho thấy một lần sinh 10 giây tự cắt được thành nhiều shot. Nếu gộp hai shot 5 giây liền nhau vào một lần sinh rồi cắt ra ở timeline, liệu nhân vật có đồng nhất hơn? Liệu shot thứ hai có đạt cỡ cảnh mới, việc mà cách nối khung không làm được?

**Kết quả ngắn:**
- **Chưa nên đưa vào pipeline.**
- Cú cắt không bao giờ nằm ở giây 5 như đã xin: 4/4 take cắt ở giây 1,8–2,8, nên shot đầu chỉ dài 2–3 giây và thiếu nửa hành động.
- Shot thứ hai đạt cỡ cảnh mới, điều cách nối khung không làm được. Nhưng nhân vật vẫn đổi qua cú cắt ở 3/4 take, chủ yếu là tóc Akira.

## 1. Thiết lập

- **Gửi thẳng gateway** bằng [`run_pair.py`](2026-12-10-two-shot-takes/run_pair.py): `muse-video`, `duration 10`, `size 16:9`, khung đầu của shot đầu, kèm ảnh nhân vật.
- **Hai cặp shot**, mỗi cặp chạy 2 take:
  - P1: shot 1.1 (toàn cảnh) với 1.2 (trung cảnh);
  - P2: shot 2.1 (trung toàn) với 2.2 (trung cảnh).
- Khung đầu lấy từ `proj_f76e95abec`. Prompt viết tay từ prompt video v4 của hai shot, có câu "one hard cut at exactly 5 seconds" ([`prompts/`](2026-12-10-two-shot-takes/prompts/)).
- **Lượt đã tốn: 4 video.**

## 2. Kết quả

Vị trí cú cắt (FFmpeg, `scene > 0.2`): P1a 2,71 s; P1b 2,21 s; P2a 2,83 s; P2b 1,83 s. Mỗi take có đúng một cú cắt. Ảnh 1 frame/giây của cả 4 take: [`pairs-1fps.jpg`](2026-12-10-two-shot-takes/pairs-1fps.jpg).

Chấm mù do một agent mới thực hiện ([`blind-review.md`](2026-12-10-two-shot-takes/blind-review.md), [`blind-scores.json`](2026-12-10-two-shot-takes/blind-scores.json)), chấm từng phần A và B như hai shot riêng:

| Take | Phần A dùng được | Phần B dùng được | Nhận diện qua cú cắt (1–5) |
|---|---|---|---|
| P1a | vừa đủ (chỉ 2,7 s, chưa kịp gấp ô) | vừa đủ (máy nghiêng xuống) | 3 |
| P1b | vừa đủ (chỉ 2,2 s) | vừa đủ nếu cắt trước 9,8 s (vé thứ hai xuất hiện) | 3 |
| P2a | vừa đủ (cửa đã mở sẵn, câu thoại bị cắt) | không (tóc Akira đổi, đèn lồng lơ lửng) | 2 |
| P2b | vừa đủ (chỉ 1,8 s) | vừa đủ (đủ hành động, nhưng Hana nói đúng lúc của Akira) | 4 |

Trong [lần chạy prompt v4](2026-12-10-motion-prompt-v4-real-flow.md), hai shot nối khung 1.2 và 2.2 đều không dùng được, vì giữ nguyên cỡ cảnh của shot trước. Ở take đôi, phần B luôn đạt trung cảnh. Nhưng hai lần chạy dùng hai cách khác nhau và mỗi cách có rất ít take, nên chưa phải phép so sánh có kiểm soát.

## 3. Nhận định

1. **muse.ai tự chọn chỗ cắt.** Dù prompt nói "exactly 5 seconds", cú cắt luôn rơi vào giây 2–3. Nếu dùng take đôi thì timeline phải cắt theo cú cắt phát hiện được, và shot đầu sẽ ngắn hơn kịch bản.
2. **Cùng một lần sinh vẫn không giữ được nhân vật.** Tóc Akira đổi kiểu ngay trong một take (P2a, P2b), giống như khi sinh riêng từng shot.
3. **Chữ giả vẫn còn** trên vé và trên biển, dù prompt có câu cấm bịa chữ.
4. Có thể cân nhắc lại khi muse.ai giữ được thời điểm cắt, hoặc chỉ dùng cho cặp shot mà shot đầu là một nhịp ngắn (shot toàn mở đầu).
