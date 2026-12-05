# Đối chiếu ba skill video Muse với MuseStudio (2026-12-04)

Nguồn là ba repo nằm cạnh repo này trong thư mục `Vibe Coding`. Cả ba là skill cho agent (Claude Code, Codex, Hermes), không phải thư viện:

- **muse-video-prompt-skill** (Mason Mosen, MIT): vòng khép kín với video có sẵn trong Muse (`media.generate_video`): viết prompt sáu phần → sinh → nối đoạn bằng `resume_from_snapshot_id` → ghép bằng ffmpeg → trích frame kiểm tra. Repo có một kho case đã thử thật (2026-10-05).
- **muse-video-prompt** (skill cho Codex): phỏng vấn đạo diễn → chia đoạn ≤10 giây → prompt song ngữ Trung/Anh khoảng 1500 chữ Hán → review ba vòng → sinh qua cầu nối Muse4AI. Phần nối đoạn dựa trên phân tích ba frame cuối. Repo không có kết quả sinh thật.
- **muse-video-skill** (v0.36.7): engine tiền kỳ (kịch bản, storyboard, art direction) và "model compiler" cho Seedance 2.0. Compiler chỉ là tài liệu để agent làm tay, không phải code.

Lưu ý khi áp dụng: hai skill đầu sinh video từ chữ (text-to-video) qua công cụ của Muse. MuseStudio sinh khung đầu trước rồi tạo video từ khung đó (image-to-video), gọi qua gateway muse2api. Vì đầu vào khác nhau, kinh nghiệm của skill chỉ áp dụng được khi nó không mâu thuẫn với bằng chứng đã đo của MuseStudio (`docs/evidence/muse2api/`).

## 1. MuseStudio đã làm

| Bài học | Nguồn | Chỗ trong MuseStudio |
|---|---|---|
| Mô tả nhân vật lặp nguyên văn giữa các shot | prompt-skill `consistency.md` | DNA blocks và video locks (`services/shot_context.py`) |
| Không tả lại bằng chữ những gì ảnh tham chiếu đã cho thấy | video-skill `reference-image-over-text.md` | `motion_prompt` chỉ tả phần thay đổi sau khung đầu (`MOTION_PROMPT_OPENING`) |
| Phụ đề và thoại không đưa vào video prompt | video-skill `model-compiler.md` | `_action_section`: thoại không bao giờ vào video prompt |
| Ràng buộc cấm phải nằm trong prompt | prompt-skill `prompt-template.md` | gateway bỏ `negative_prompt`, nên các điều cấm thành dòng `Avoid:` |
| Trích frame để kiểm tra sau khi sinh | prompt-skill `stitch-workflow.md` | trích frame đầu/cuối của take (`media-engine/boundary_frames.py`), QC khung đầu |
| Từ chỉ hướng phải ghi rõ, không để model làm ngược | prompt-skill case "胡同" | hướng màn hình và trục 180° (`screen_direction.py`, lint `SCREEN_DIRECTION_FLIP`) |

## 2. Áp dụng trong lần này

Đây là ba lint mới trong `services/prompt_compiler.py` (`_lint_generation_limits`). Lint chỉ cảnh báo: không chặn sinh, không sửa prompt, không đổi `prompt_hash`.

- **`CLIP_TOO_LONG`** (warning): shot dài hơn 10 giây. Cả hai skill ghi nhận mỗi lần Muse sinh khoảng 10 giây; khi xin 15 giây, case "东京地铁" chỉ ra 10 giây và nội dung bị nén. Ngưỡng là `MUSE_MAX_CLIP_SECONDS`.
- **`SIZE_DETAIL_MISMATCH`** (warning): cỡ cảnh rộng nhưng phần hành động hoặc cảm xúc tả chi tiết khuôn mặt (mắt, nước mắt, môi…). Nguồn là quy tắc "cỡ cảnh không phải trọng tâm thị giác" và vòng 2 trong review của muse-video-prompt. Động từ "tears" (xé) và "gaze/glance" không bị tính, vì hướng đầu vẫn nhìn thấy được ở khung rộng.
- **`ENSEMBLE_SHOT`** (info): shot có từ 5 nhân vật trở lên. Ở case mạt chược 30 giây, ba đoạn ra ba nhóm người khác nhau; repo kết luận cảnh đông người là chỗ giữ nhân vật kém nhất. Mức info vì MuseStudio có khung đầu giữ nhân vật, còn bằng chứng của skill là text-to-video.

## 3. Không áp dụng, vì bằng chứng của MuseStudio ngược lại

- **Ghi trạng thái kết thúc vào video prompt** (muse-video-prompt `storyboard-workflow.md`): MuseStudio đã đo được rằng có trạng thái kết thúc thì muse.ai cắt thẳng tới đó (ghi chú ở `motion_prompt`).
- **Lặp lại toàn bộ danh tính, trang phục và bối cảnh trong mỗi đoạn** (muse-video-prompt `continuity-workflow.md`): với image-to-video, tả lại khiến model vẽ lại khung (hướng dẫn Veo và audit 2026-10-29). MuseStudio giữ quy tắc "describe nothing new".
- **Câu khóa camera cứng** ("tuyệt đối không pan/push/zoom"): muse.ai từ chối clip khi gặp "locked-off, no zoom" (pilot 2026-10-29), nên `_motion_camera` dùng câu mềm hơn.
- **Prompt song ngữ dài khoảng 1500 chữ Hán**: chính repo nói độ dài chỉ là sở thích của người dùng, không phải thông số đã kiểm chứng.
- **Đặt mục "ưu tiên cao nhất" lên đầu và nhắc lại ràng buộc ba lần**: chưa có bằng chứng trên Muse. Đổi cấu trúc prompt thì phải đo lại trên shot mới, có tốn lượt sinh.
- **Snapshot để giữ nhân vật**: chính repo đã sửa lại kết luận vì snapshot không giữ được mặt. MuseStudio cũng không dùng snapshot.
- **Tên file ảnh phải là ASCII**: không áp dụng, vì MuseStudio gửi ảnh qua URL hoặc data, không qua tên file.

## 4. Đề xuất, cần duyệt hoặc cần lượt sinh để kiểm chứng

1. **Kiểm tra mối nối (seam check)**: đã làm, xem mục 5.
2. **Ba frame cuối và câu neo mối nối**: trích các frame N-3..N-1 dưới dạng PNG, chấm từng mục là ổn định, thay đổi chậm, thay đổi nhanh hoặc chưa xác định. Mục ổn định thì khóa. Mục đang thay đổi chỉ ghi xu hướng (ví dụ "camera đang chậm lại"), rồi đưa vào `motion_prompt` của shot nối khung. Việc này phù hợp với quy tắc chỉ tả phần thay đổi, nhưng cần gọi model chat và cần lượt sinh để chứng minh có cải thiện.
3. **Giữ đà chuyển động khoảng 2 giây đầu sau mối nối**: tiếp tục hướng và tốc độ của shot trước. Hiện `motion_prompt` không có trường cho việc này. Cần sinh thử trên dự án mới.
4. **Điều cấm có phạm vi** ("không trước giây 3", "chỉ nhân vật này"), tách "chưa vào khung" khỏi "vắng cả phim": cần đổi mô hình dữ liệu.
5. **Thang sửa khi take hỏng**: sửa chữ trước, rồi ảnh tham chiếu, rồi thông số, rồi mới sửa storyboard; mỗi lần đổi một lớp. Có thể đưa vào gợi ý khi chọn lại take.
6. **Theo dõi nguồn gốc từng phần của prompt và chấm chất lượng** (GOOD / DEGRADED / INSUFFICIENT, muse-video-skill `model-compiler.md`): biết phần nào lấy từ trường nào, và phần nào phải dùng giá trị mặc định vì thiếu dữ liệu.
7. **Bỏ frame trùng ở mối nối khi xuất**: take nối khung bắt đầu bằng đúng frame cuối của take trước. Cần đo xem frame 0 của image-to-video có trùng khung điều kiện hay không trước khi cắt.

## 5. Kiểm tra mối nối (đã làm, 2026-12-04)

Mỗi take video sinh từ khung đầu được chấm xem frame 0 có khớp với khung đầu đó không. Điểm và khung đầu được lưu trên take (`shot_takes.seam_similarity`, `seam_reference_asset_id`, migration 0020). Chỉ đo cục bộ bằng FFmpeg: không gọi provider, không tốn lượt. Lần đo thất bại thì ghi NULL, không làm hỏng take. Take mock không được đo. Take cũ đo lại được bằng `POST /api/v1/queue/shots/{shot_id}/takes/{take_id}/seam-check`, hoặc bằng nút trong popover thông tin của take.

**Vì sao không dùng PSNR như skill đề xuất.** Trên take thật duy nhất có khung đầu (Conan "Khe hở dưới cửa", `tke_a0ed05d4b5`):
- muse-video trả về frame 0 là chính khung đầu nhưng **phóng to khoảng 15%** và vẽ lại nét.
- So ở độ phân giải gốc, cặp đúng chỉ đạt SSIM 0.47 và PSNR 21 dB, không hơn các khung đầu khác cùng dự án.

**Cách đo (`muse_media.frame_similarity`).** Lấy SSIM xám ở 64x36 sau khi thử vài mức cắt giữa (1–1.2) của khung đầu, rồi giữ điểm cao nhất:

| Cặp | Điểm |
|---|---|
| frame 0 với khung đầu của nó | 0.62 |
| frame 0 với 12 khung đầu khác cùng dự án | 0.05–0.24 |
| ảnh tổng hợp: khung phóng 12% về 1216x672 | 0.91 |
| ảnh tổng hợp: ảnh khác hẳn | 0.17 |

**Ngưỡng** (`services/seam_check.py`): từ 0.45 là "khớp", dưới 0.30 là "lệch", ở giữa là "cần xem". Ban đầu ngưỡng đặt trên một cặp thật. Lần chạy phim "Vé tàu lúc 21:47" ngày 2026-12-05 (`docs/evidence/muse2api/2026-12-05-ve-tau-real-flow.md`) thêm 6 take thật, xem tay từng cặp:
- 2 take nối khung đạt 0.996 và 0.997;
- 2 take bắt đầu từ khung đầu vẽ đạt 0.585 và 0.541;
- 2 take muse.ai vẽ lại hẳn, không bắt đầu từ khung đầu, chỉ đạt 0.189 và 0.149.

Phép đo phân loại đúng cả 6. Như vậy có 7 cặp thật: 5 match (0.541–0.997), 2 drift (0.149–0.189). Giữ nguyên ngưỡng.

**Phạm vi.** Phép đo bắt được take không bắt đầu từ khung đầu, tức gateway hoặc model bỏ qua khung, hoặc vẽ lại hẳn. Nó không thấy được mặt bị đổi trong một khung vẫn khớp; việc đó vẫn thuộc QC nhận diện.


## 6. Thử A/B trên luồng thật (2026-12-05)

Ba cách làm được chạy trên cùng phim "Vé tàu lúc 21:47", tốn 23 lượt:
- **A:** MuseStudio hiện tại.
- **B:** sinh video từ chữ với prompt 6 phần.
- **C:** prompt dài có cấu trúc của `muse-video-prompt`, kèm khung đầu.

Chi tiết ở [`docs/evidence/muse2api/2026-12-05-skill-ab-test.md`](../evidence/muse2api/2026-12-05-skill-ab-test.md).

**B:**
- Khi xem riêng từng shot, B đẹp nhất.
- B mất liền mạch ở cả hai chỗ nối khung (0.09 và 0.17 so với 0.99) và vẽ mỗi shot một nhà ga khác, nên không dùng được.

**C so với A:**
- C nhỉnh hơn A: 2/6 take dùng được so với 0/6, và giữ được khung ở cận cảnh 1.3 (0.53 so với 0.12).
- So từng shot thì hòa 3–3, với 1 take mỗi shot. Chưa đủ để đổi `motion_prompt`.
- C tả lại nhân vật và bối cảnh rất nhiều mà vẫn giữ khung không kém A. Kết quả này chưa ủng hộ quy tắc "describe nothing new" ở mục 3; cần thử lại với nhiều take hơn.
