# "Vé tàu lúc 21:47" sau các bản sửa: chạy lại luồng thật (2026-12-05)

Lần chạy này kiểm tra các PR #119–#126 trên luồng thật, với cùng kịch bản và cùng số lượt như [lần chạy đầu tiên](2026-12-05-ve-tau-real-flow.md) buổi sáng.

**Kết quả ngắn:**
- **Đạt:**
  - Ảnh đủ độ phân giải: 2048×1152.
  - Không còn take nào lệch khung đầu: 0/6, lần đầu là 2/6.
  - Lint `FRAME_CHAIN_SIZE_CHANGE` bắt đúng hai shot nối khung.
  - Vé không còn lộ giờ trong khung đầu.
- **Chưa đạt:**
  - Chấm mù chỉ có **1/6 take dùng được** (shot 1.1, vừa đủ).
  - Hai lỗ hổng mới lộ ra:
    1. Khi khung đầu đã giấu chữ thì video **tự bịa chữ** lúc để lộ: vé ghi "18:45".
    2. Shot chỉ có tay vẫn ra mặt, vì câu mô tả cỡ close-up nói "the face … fills the frame".

## 1. Thiết lập

- **Mã nguồn:** `main` tại `9b85eee` (đã gồm #119–#126), chạy bằng `bash scripts/studio.sh up`. Gateway muse2api 0.5.0 với driver trình duyệt.
- **Dự án:** `proj_0a82330f0b`, bản sao có nội dung của `proj_036eb4addf`. Kịch bản giữ nguyên, kể cả chỗ mâu thuẫn ở hai shot nối khung, để so được với lần đầu.
- **Lượt đã tốn: 12**, bằng lần đầu:
  - 2 ảnh tham chiếu vẽ lại ở 2048×1152. Hai mục nhân vật chỉ trỏ tới ảnh mới.
  - 4 khung đầu, 2048×1152.
  - 6 video qua `batch/launch`. Hai shot nối khung tự vào hàng đợi.
- **Đầu ra:** timeline `seq_f5b411d4cd`, xuất `ast_exp_0fa96899`, H.264 1920×1080, 24 fps, có AAC, dài 30,0 giây.
- **Ảnh:**
  - [Ảnh tham chiếu](2026-12-05-post-fix-real-flow/references.jpg)
  - [Khung đầu](2026-12-05-post-fix-real-flow/first-frames.jpg)
  - [Ảnh tổng hợp từ file xuất](2026-12-05-post-fix-real-flow/export-contact-sheet.jpg)

## 2. Kiểm tra trước khi sinh

| Kiểm tra | Kết quả |
|---|---|
| Prompt video phiên bản 3 (khối ưu tiên và khối đồ vật, #124) | có ở cả 6 shot |
| Câu "Interior space" sai (#119) | không còn |
| Lint `FRAME_CHAIN_SIZE_CHANGE` (#121) | cảnh báo ở 1.2 và 2.2, đúng như thiết kế |
| Giờ trên vé trong prompt khung đầu (#126) | "a smudged ink time (not readable in this frame)" ở 1.1, 1.3, 2.1. Riêng 2.3 giữ "21:47" vì mô tả khung đầu nói đồng hồ chỉ 21:47 |
| Câu "Draw only the opening moment" (#126) | có ở cả 4 khung đầu |

## 3. Mối nối: frame 0 so với khung đầu

| Shot | Lần đầu (khung 498px) | Lần này |
|---|---|---|
| 1.1 | 0.585 | 0.762 |
| 1.2 (nối khung) | 0.996 | 0.997 |
| 1.3 | **0.189 lệch** | 0.631 |
| 2.1 | 0.541 | 0.805 |
| 2.2 (nối khung) | 0.997 | 0.997 |
| 2.3 | **0.149 lệch** | 0.594 |

## 4. Chấm điểm (một agent mới chấm, theo thang của các lần thử A/B)

Chi tiết nằm ở [`blind-review.md`](2026-12-05-post-fix-real-flow/blind-review.md) và [`blind-scores.json`](2026-12-05-post-fix-real-flow/blind-scores.json). Take mới không được đặt cạnh take cũ để so.

| Shot | Dùng được | Lỗi chính |
|---|---|---|
| 1.1 | **có**, vừa đủ | Tóc Akira thành một búi xoăn đỏ, không có túm tóc dựng; cặp mất ở frame cuối |
| 1.2 | không | Giữ khung rộng của 1.1 (đã được lint cảnh báo); không thấy vé |
| 1.3 | không | Mặt Akira trong khung từ 0%; máy đẩy vào nhanh khoảng 3 lần; vé ghi **"18:45"** nhiều lần, có chữ giả kanji, đổi kiểu vé giữa shot |
| 2.1 | không, suýt đạt | Ngay từ 0%, Hana đã ở ngoài cửa (nhịp "cửa mở" không xảy ra); khung và máy đúng; Akira giống ảnh tham chiếu nhất; biển ghi "24:40" |
| 2.2 | không | Giữ khung trung toàn; giữa shot Hana biến thành một nam soát vé; kính Akira đổi kiểu |
| 2.3 | không | Cả một đoàn tàu sáng đèn ở sau lưng thay vì một đèn ở xa; đồng hồ không chỉ 21:47; tóc Akira đổi màu |

Mối nối 1.2 và 2.2 đạt 5/5, nhưng chỉ vì hai shot này giữ nguyên khung của shot trước.

## 5. Nhận định

1. **Ảnh đủ độ phân giải giữ được khung đầu**: không còn take lệch, các điểm thấp nhất đều tăng. Bản sửa #122 có tác dụng.
2. **Giấu chữ trong khung đầu (#126) mới đúng một nửa.**
   - Khung đầu 1.3 chỉ còn con dấu, đúng như mục tiêu.
   - Nhưng prompt video không nói vé ghi gì. Khi để lộ, muse.ai bịa ra "18:45".
   - Ở phép thử A/B, prompt A+ viết tay có ghi "21:47 stays 21:47", và đó là take 1.3 dùng được.
   - → **Khối đồ vật trong prompt video cần mang theo chữ của đạo cụ** (chuỗi trong ngoặc kép của định nghĩa đạo cụ).
3. **Shot chỉ có tay vẫn ra mặt.**
   - Ngay khung đầu 1.3 đã có mặt Akira, nên câu "never tilts up to a face" trong prompt video đến quá muộn.
   - Prompt khung đầu mô tả cỡ close-up là "the face (or the object) fills most of the frame", trái với bố cục "hands only".
   - → Khi bố cục là chỉ thấy tay, câu mô tả cỡ cảnh nên đổi thành "the hands and the object fill the frame; no face".
4. **Câu "Draw only the opening moment" không giữ được Hana ở trong cửa** (2.1). Cần mô tả khung đầu rõ hơn trong kịch bản (ví dụ "the door is still closed; Hana is not visible"), hoặc một cơ chế khác. Chưa có bằng chứng cho cách nào.
5. **Nhận diện nhân vật vẫn trôi:** tóc Akira đổi kiểu và đổi màu giữa các shot, Hana thành nam ở 2.2. Một take mỗi shot là quá ít để biết prompt phiên bản 3 có giúp gì cho nhận diện hay không; ở phép thử A/B với 9 take, điểm nhận diện tăng từ 3.11 lên 3.89.
6. **2.3 (tàu vào sân ga):** trong 10 take 2.3 được chấm hôm nay, chỉ có 1 take giữ được một đèn tàu ở xa: take A thứ nhất ở phép thử A/A+. Kết quả không phụ thuộc vào cách viết prompt. Có thể muse.ai không hiểu "một đèn tàu ở xa".

## 6. Kiểm tra lại shot 1.3 sau PR #128 và #129 (2026-12-06)

- **Đã chạy:**
  - Mã nguồn `main` tại `bfb5ca9`.
  - Dự án mới `proj_af7d802675`, bản sao có nội dung của `proj_0a82330f0b`, giữ ảnh tham chiếu 2048×1152.
  - Chỉ sinh shot 1.3: 1 khung đầu và 1 video, tổng **2 lượt**.
- **Prompt khung đầu:**
  - Framing ghi "close-up: only the hands and what they hold fill the frame; no face, head or shoulders are in the frame".
  - Dòng nhân vật ghi "Only the hands of Akira Seno are in the frame".
  - Giờ trên vé được thay bằng "(not readable in this frame)".
- **Prompt video:** có thêm câu `Whenever it can be read, the train ticket reads "21:47", and nothing else is written on it.`

| | Lần chạy sau sửa (#119–#126) | Kiểm tra lại (#128, #129) |
|---|---|---|
| Khung đầu | có mặt Akira; vé chỉ còn con dấu | **chỉ có hai bàn tay**; chữ trên vé nhòe, không đọc được; con dấu đỏ; mép khăn vàng ở dưới ([ảnh](2026-12-05-post-fix-real-flow/recheck-1.3-first-frame.jpg)) |
| Mặt trong video | có từ 0% | **không có lần nào** |
| Giờ khi lật vé | "18:45", lộ ngay từ đầu | **"21:47"**, lộ từ khoảng 50% khi vé xoay ra ánh đèn ([5 frame](2026-12-05-post-fix-real-flow/recheck-1.3-take.jpg)) |
| Mối nối (frame 0 so với khung đầu) | 0.631 | 0.630 |

**Lỗi còn lại:**
- "21:47" xuất hiện 2–3 lần trên vé, kèm chữ giả kanji.
- Vé có thêm một sọc xanh từ giữa clip.
- Máy đẩy vào nhanh hơn mức "slow" (vé to lên khoảng 2,5 lần), nên khăn ra khỏi khung sau 50%.

Đây chỉ là một take, nên kết quả cho thấy hai bản sửa có tác dụng ở shot này, chưa phải bằng chứng thống kê.
