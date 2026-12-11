# Phim đầu tiên từ kịch bản Gemini: "Chìa khóa trong mưa" (2026-12-11)

Đây là lần chạy trọn quy trình `muse-film-production`:
- Gemini app viết kịch bản bằng skill `museflow-script-writer`.
- MuseStudio rà logic kịch bản, rồi gửi lỗi lại cho Gemini sửa, 3 vòng.
- muse.ai vẽ ảnh tham chiếu, khung đầu và video.
- MuseStudio ghép và xuất phim.

## Thiết lập

- **Code:**
  - `aa17d10` (main, sau #133);
  - các sửa đổi bên dưới, chưa commit lúc chạy.

  API và worker đã được khởi động lại sau mỗi lần sửa.
- **Gateway:** muse2api local, 1 tài khoản, `video_first_frame: true`.
- **Dự án:** `proj_ca66afd9a2`. Kịch bản là [`script.museflow`](2026-12-11-gemini-film/script.museflow), bản thứ 3 của Gemini:
  - 2 cảnh, 6 shot, đều nối bằng cắt;
  - nhân vật Minh và Bà Lan;
  - đạo cụ chìa khóa nhà, đèn pin, túi ni lông.
- **Rà logic:** 6 lỗi → 1 → 1. Lỗi còn lại là đèn pin đặt trên ghế đẩu cạnh Bà Lan, có thể làm bối cảnh có thêm ghế. Lỗi này nhẹ và đã được chấp nhận.
- **Lượt muse.ai: 22.**

  | Hạng mục | Lượt | Ghi chú |
  |---|---|---|
  | Ảnh tham chiếu | 6 | 2 nhân vật, vẽ lại 3 lần để sửa lỗi prompt nhân vật bên dưới |
  | Khung đầu | 8 | 6 lần đầu, 2 lần vẽ lại sau khi sửa code |
  | Video | 8 | 6 lần đầu, 2 lần sinh lại (2.1 và 2.3) |

  Ngoài ra còn các lượt chat cho rà logic, QC khung đầu và clip check.
- **Bản xuất:** `exp_1df8a474dc`.
  - H.264 1920×1080, 24 fps, có AAC, dài 24,458 s (theo ffprobe).
  - [Ảnh 1 frame/giây của bản xuất](2026-12-11-gemini-film/final-cut-1fps.jpg).

## Lỗi tìm ra và sửa trong code trước khi tốn lượt video

| Lỗi | Nguyên nhân | Sửa |
|---|---|---|
| Ảnh tham chiếu: chìa khóa xuất hiện trên người cả hai nhân vật; Minh cúi chào, mắt nhắm | Câu palette của style ("one brass gold accent on the house key") lọt vào ảnh nhân vật. Các trường `acting` và `signature expression` biến ảnh tham chiếu thành ảnh diễn xuất. | `bible_reference_prompt` bỏ trường diễn xuất, bỏ mệnh đề palette nhắc tới đạo cụ, và yêu cầu "eyes open, calm neutral expression". |
| Khung đầu 2.2 vẽ chìa khóa đã nằm trong tay Minh | Dòng `Liên tục` của chính shot là trạng thái **lúc kết thúc** ("MINH_BOY: holding HOUSE_KEY"), nhưng khung đầu lại đọc nó như trạng thái phải giữ. | Khung đầu và QC khung đầu chỉ dùng trạng thái mang từ các shot **trước** (`scene_carried(..., at_opening=True)`). |
| Khung đầu 2.2 có đèn pin và tay Bà Lan, dù khung đầu ghi "the flashlight itself out of frame" | Thứ gì có trong danh sách đạo cụ và diễn viên đều bị vẽ vào. | Thêm `out_of_frame`: thứ nào khung đầu nói nằm ngoài khung thì không vẽ. Thêm `unnamed_in_insert`: shot chỉ có bàn tay mà không nhắc tới nhân vật nào thì bỏ nhân vật đó. Câu "previous shot ended with" giờ nhường cho khung đầu. |
| Khung đầu 1.1 thiếu túi ni lông Minh cầm | Trong một mệnh đề, chữ "hidden" (nói về chìa khóa) làm túi cũng bị coi là khuất, nên prompt ghi "Plastic Bag: hidden behind the heels". | `present_in` tách câu theo cả dấu phẩy. Một chú thích ngắn kiểu ", not yet visible," vẫn áp dụng cho chủ thể đứng ngay trước nó. |
| Video 2.3 bị in cứng phụ đề "Cháu cảmơn bà nhiều ạ." | Luật chung "no subtitles" nằm xa câu thoại trong ngoặc kép. | Phần Audio có thêm câu: "the spoken words are sound only: no subtitle, caption or speech text of them appears in the picture". Take sinh lại không còn phụ đề. Đây mới là 1 mẫu, nên chưa phải bằng chứng chắc. |

Cả hai khung đầu vẽ lại đều được QC tự động chấm `pass`: [1.1 và 2.2](2026-12-11-gemini-film/first-frames-1.1-2.2.jpg).

## Duyệt take

Cả 8 take đều có seam `match`. Một agent mới, không biết gì về các thay đổi, đã chấm 6 take đầu theo strip 2 frame/giây so với kịch bản. Tôi tự xem lại từng strip.

| Shot | Kết quả | Quyết định |
|---|---|---|
| 1.1 | Minh đi vào và dừng lại, nhưng **chìa khóa không rơi**: không lúc nào thấy chìa khóa. Túi đổi tay ở 3,3–4,2 s. | Giữ, ghi nhận là lỗi (xem nhận định 1) |
| 1.2 | Chìa khóa nằm yên bên vũng nước. Khung rộng hơn cận cảnh. Ghế đẩu trống, và quầy hàng khác quầy ở 1.1. | Giữ |
| 1.3 | Minh vỗ túi, ngồi xuống tìm. Từ 4,5 s có thêm một chiếc chìa thứ hai trong tay Minh. | Giữ, cắt còn 0–4,3 s |
| 2.1 | Bà Lan đứng dậy, bật đèn. Cả 2 take đều có **áo khoác xanh của Minh hóa màu be** khi chùm đèn cam quét qua (khoảng 3,0 s). | Take 2, cắt còn 0–2,75 s |
| 2.2 | Tay Minh nhặt chìa khóa ở 0,8–1,7 s. Từ khoảng 2,6 s **tay Bà Lan đưa vào và Minh trao chìa cho bà**, ngược với câu chuyện. | Giữ, cắt còn 0–2,4 s |
| 2.3 | Take 1 có phụ đề in cứng và chùm chìa khóa có 2 chìa. Take 2 không có phụ đề, nhưng Minh giơ túi bánh thay vì giơ chìa khóa. | Take 2, giữ nguyên |

Ảnh: [strip các take lỗi (2.2, 2.3 take 1, 2.1 take 1)](2026-12-11-gemini-film/failed-takes-2fps.jpg).

## Nhận định

1. **Không làm được cảnh đạo cụ đang khuất lộ ra ngoài.** Ở 1.1, chìa khóa nằm trong túi áo lúc khung đầu, nên video không bao giờ cho nó rơi ra. Kết quả này cùng kiểu với kết luận cũ: "khung đầu có gì thì video giữ nấy; shot nối khung không thêm được đạo cụ mới". Cách viết kịch bản nên dùng là để đạo cụ **thấy được từ khung đầu**, ví dụ dây đỏ thò ra khỏi túi, hoặc tách thành một shot cận cảnh riêng cho lúc rơi. Nên thêm luật này vào skill Gemini.
2. **Hành động ngắn hơn clip thì muse.ai tự bịa phần còn lại.** Ở 2.2, cảnh nhặt chìa xong lúc khoảng 1,7 s, và trong khoảng 3 s còn lại muse.ai tự thêm cảnh trao chìa cho Bà Lan. Cắt bớt trên timeline cứu được take mà không tốn lượt. Về lâu dài, kịch bản nên cho insert ngắn (3 s) và ghi rõ hành động kết thúc ở đâu.
3. **Ánh sáng màu chiếu qua làm đổi màu áo.** Ở cả 2 take của 2.1, chùm đèn cam quét qua làm áo xanh thành màu be. Khả năng tránh được: khung đầu có sẵn đèn đã bật, chiếu xuống đất, không quét qua nhân vật.
4. **Quầy hàng đổi kiểu ở mỗi shot**, vì cảnh không có master frame. Kịch bản không đánh dấu shot master (`is_scene_master`). Nên cho Gemini đánh dấu shot toàn cảnh đầu tiên của mỗi cảnh là master.
5. **Số chiếc chìa đổi giữa các shot (1 hoặc 2)**, dù prompt đã ghi "one house key". Đạo cụ nhỏ có nhiều chi tiết dễ bị nhân đôi.
6. **Dưới mái che:** phần lớn đúng, nhưng vẫn còn vài vệt mưa ở mép mái và phía sau bóng đèn (2.3).
