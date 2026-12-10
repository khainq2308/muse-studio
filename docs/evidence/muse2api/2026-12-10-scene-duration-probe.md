# Thử sinh cả một cảnh trong một lần: 15 và 30 giây qua gateway (2026-12-10)

Phép đo B1 trong [nghiên cứu ngày 2026-12-10](../../research/2026-12-10-muse-open-source-upgrade.md).

**Câu hỏi.** Skill nội bộ của Muse (obra/muse-skills, snapshot 2026-12-10) nói mỗi lần sinh dài 4–30 giây, và một cảnh dài tới 30 giây nên nằm trong một lần sinh. Nếu điều này làm được qua muse2api thì mỗi cảnh chỉ cần một lần sinh, và nhân vật trong cảnh dùng chung một "trí nhớ".

**Kết quả ngắn:**
- Qua gateway, **một lần sinh vẫn tối đa 10 giây**: xin 15 giây ra 10 giây (2/2 lần), xin "một lần sinh 30 giây" cũng ra 10 giây.
- Khi có khung đầu và xin 30 giây, agent của muse.ai trả về đúng 30 giây. Nhưng video đó là **6 đoạn 5 giây ghép lại**, và 4 trong 6 đoạn bắt đầu lại từ chính khung đầu, kể cả các đoạn của shot trung cảnh. Không dùng được làm shot.
- Một lần sinh 10 giây **tự cắt thành 3–4 shot**, và nhân vật trong các shot đó khá đồng nhất. Nhưng agent nén hành động, bỏ nhịp và tự chọn chỗ cắt.
- Model vẽ **tên nhân vật trong prompt lên đồ vật**: vé ghi "HANA KIRISHIMA". Hai ảnh tham chiếu không có chữ nào.

## 1. Thiết lập

- **Mã nguồn:** muse-studio `main` tại `de1bf44`; gateway muse2api 0.5.0 với driver trình duyệt, 1 tài khoản.
- **Gửi thẳng gateway** bằng [`run_b1.py`](2026-12-10-scene-duration-probe/run_b1.py), cùng dạng request với MuseStudio: `muse-video`, `size 16:9`.
- **Đầu vào:**
  - khung đầu shot 1.1 hoặc 2.1 và hai ảnh nhân vật 2048×1152 của `proj_0a82330f0b` ("Vé tàu lúc 21:47");
  - prompt viết tay ([`prompts/`](2026-12-10-scene-duration-probe/prompts/)), mỗi shot một đoạn có mốc giây và "Hard cut." giữa các shot.
- **Lượt đã tốn: 4 video.**

| Job | Nội dung | Ảnh gửi | `duration` xin | Nhận được |
|---|---|---|---|---|
| S1 | cảnh 1, 3 shot | khung đầu 1.1 + Akira | 15 | **10,0 s**, 1248×704 |
| S2 | cảnh 2, 3 shot, 2 câu thoại | khung đầu 2.1 + Akira + Hana | 15 | **10,0 s**, 1248×704 |
| S12 | cả hai cảnh, 6 shot | khung đầu 1.1 + Akira + Hana | 30 | **30,0 s**, 1280×720 |
| S12b | như S12, thêm câu "ONE single 30-second video generation… not separate clips joined"; khung 1.1 gửi làm ảnh bối cảnh, không phải khung đầu | 3 ảnh tham chiếu | 30 | **10,0 s**, 1248×704 |

Gateway ghi `duration` vào prompt dưới dạng "(aspect ratio 16:9, N seconds long)"; agent của muse.ai tự chọn độ dài khi gọi công cụ video của nó. Gateway không lưu câu trả lời chữ của agent, nên không biết agent đã nói gì về độ dài.

## 2. S12: 30 giây là 6 đoạn ghép

- Phát hiện cú cắt bằng FFmpeg (`scene > 0.2`) cho thấy cắt đúng ở 5, 10, 15, 20 và 25 giây.
- Frame ngay sau mỗi mốc được so với khung đầu đã gửi bằng phép đo của `seam_check`:

| Thời điểm | 0 s | 5,04 s | 10,04 s | 15,04 s | 20,04 s | 25,04 s |
|---|---|---|---|---|---|---|
| Điểm so với khung đầu 1.1 | 0,572 | **0,954** | 0,114 | **0,972** | **0,939** | **0,941** |

- Shot 2, 4, 5 và 6 mở bằng chính khung rộng của shot 1 rồi mới chuyển sang cỡ cảnh của mình, mất khoảng 1–2 giây mỗi shot ([ảnh quanh 5 và 15 giây](2026-12-10-scene-duration-probe/s12-around-5s-and-15s.jpg), [18 frame](2026-12-10-scene-duration-probe/s12-contact.jpg)). Shot 3 là cận cảnh tay, không bắt đầu lại từ khung đầu (0,114).
- Cách giải thích hợp lý nhất: agent tự chia thành 6 lần sinh image-to-video 5 giây và gửi khung đầu cho mỗi lần, vì gateway dặn "use it exactly as the first frame". Sau đó agent ghép 6 đoạn lại. Điều này khớp với bước 4 trong skill của Muse: "use FFmpeg to join separate scenes".
- Nhận diện giữa các đoạn khá tốt: Akira giữ tóc, kính và khăn; Hana luôn là nữ. Riêng ở shot 4, mặt Hana tròn và già hơn ở shot 5 và 6.

## 3. S1, S2, S12b: một lần sinh 10 giây

- **S1** ([1 frame/giây](2026-12-10-scene-duration-probe/s1-1fps.jpg)): đi ra ghế ở 0–4 giây, cận cảnh vé ở 5–7 giây, rồi hai shot không có trong kịch bản (thân người, mặt). Vé ghi "21:47" ba lần.
- **S2** ([1 frame/giây](2026-12-10-scene-duration-probe/s2-1fps.jpg)): ba shot theo đúng thứ tự, cắt ở 1,8 và 5,5 giây.
  - Hana là nữ trong cả clip.
  - Akira **mất kính** từ shot 2.
  - Tàu ở xa đúng như yêu cầu, nhưng cho thấy cả một đoàn tàu.
- **S12b** ([1 frame/giây](2026-12-10-scene-duration-probe/s12b-1fps.jpg)): bốn shot trong 10 giây.
  - Trên vé có chữ **"HANA KIRISHIMA"**.
  - Ở shot cuối, tàu tiến sát vào ga.

## 4. Kết luận cho MuseStudio

1. **Không đổi sang "mỗi cảnh một lần sinh 30 giây".** Qua gateway, giới hạn thật vẫn là 10 giây mỗi lần sinh; lint `CLIP_TOO_LONG` giữ nguyên. Video 30 giây do agent ghép thì kém hơn cách MuseStudio đang làm, vì mỗi shot lại bắt đầu từ khung đầu của cả cảnh.
2. **Còn một hướng đáng thử:** gộp hai shot 5 giây liền nhau (có cú cắt) vào một lần sinh 10 giây, rồi cắt ra ở timeline. Hai shot đó sẽ dùng chung một lần sinh, nên nhân vật đồng nhất hơn. Rủi ro là agent tự dời chỗ cắt (ở S2 cắt tại 1,8 và 5,5 giây). Cần đo trên vài cặp shot trước khi làm.
3. **Tên nhân vật trong prompt có thể bị vẽ thành chữ trên đồ vật.** Điều này ủng hộ câu "invent no writing" của prompt video v4. Cũng nên cân nhắc gọi nhân vật bằng vai ("the boy", "the station attendant") trong prompt video khi đã có khung đầu.
4. Skill của Muse viết cho agent bên trong Muse, nơi công cụ `media.generate_video` có thể nhận `duration` tới 30 và `previous_video`. Qua giao diện chat mà gateway điều khiển, agent không tự dùng được khả năng đó cho một lần sinh, hoặc công cụ chỉ cho tối đa 10 giây. Chưa thử `previous_video`, vì gateway chưa đính kèm được video.
