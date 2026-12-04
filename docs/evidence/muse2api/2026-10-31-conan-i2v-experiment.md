# Conan Image-to-Video (I2V) First-Frame Conditioning Experiment - 2026-10-31

- **Date & Time:** 2026-10-31 18:39 - 18:41 (UTC+7).
- **Target Project:** `proj_b41e7f7234` (*"Conan Image-to-Video Experiment"*).
- **Target Shot:** `sht_4f853279e6` (*"Khe hở dưới cửa"*, scene 1, sequence index 28).
- **Gateway:** `muse2api` local instance at `http://127.0.0.1:18610`, browser driver (`capabilities.video_first_frame: true`, `capabilities.video_references: true`), active account `acc_b271d2f46a` (`thuthuong883355`).
- **Connection:** `conn_874fe6e7` (`muse2api local gateway (real)`).
- **Model:** `muse-video`.

---

## 1. Mục tiêu và Điều kiện thử nghiệm

1. **Kiểm chứng cơ chế Image-to-Video (I2V) End-to-End:**
   - Kế thừa toàn bộ Story Bible, Character DNA (Conan Edogawa), và 13 First Frame đã được duyệt QC.
   - Thử nghiệm trên shot `sht_4f853279e6` với First Frame conditioning là `ast_2dafc74455` (`first_frame_khe_ho_c062c205.jpg`, JPEG 247 KB).
2. **Kiểm chứng cơ chế Motion Prompt Invariant:**
   - Khi shot có First Frame hợp lệ, `GenerationQueueService.enqueue_shot_generation` tự động nạp `prompt_mode: "motion"` từ `shot.motion_prompt`.
   - Prompt chỉ mô tả chuyển động camera tĩnh (`static`), nhịp hành động 0-5s (`Conan crouches and studies the gap under the door`), thời tiết trong nhà và quy tắc hướng màn hình; không nhắc lại chi tiết diện mạo đã có trên First Frame.
   - Cơ chế Reference Selection tự động gửi kèm 1 turnaround reference của Conan (`ast_928d66ef05`) để khóa nhận dạng nhân vật.

---

## 2. Nhật ký Thực thi (Execution & Polling)

- **Task Orchestrator ID:** `tsk_42c1a23b27`
- **External Gateway Task ID:** `task_3305aaec58344139`
- **Thời gian sinh video:** 91.5 giây (từ 18:39:10 đến 18:40:42) với 11 chu kỳ polling (từ 5.1s lên 60.0s backoff).
- **Trạng thái kết thúc:** `SUCCEEDED` (không có lỗi provider, không cần operator input).

---

## 3. Kết quả Đo lường & Bằng chứng Kỹ thuật

### A. Thông số File Video (`ffprobe`)
- **File:** `apps/orchestrator/storage/media/proj_b41e7f7234/generated/b0b8661b00f61eba_39bafe87.mp4`
- **Dung lượng:** 1,149,206 bytes (~1.15 MB)
- **SHA256:** `b0b8661b00f61ebaa0ac480c705112535409c8e8845c27ed0de21ca8d7920a6e`
- **Độ phân giải:** 1216 x 672 (tỉ lệ xấp xỉ 16:9, chuẩn anime HD từ muse-video)
- **Thời lượng:** 5.000000 giây (đúng chuẩn 5.0s yêu cầu của kịch bản)
- **Video Codec:** H.264 (High Profile, yuv420p, 24 fps, 120 frames)
- **Audio Codec:** AAC LC (mono, 24 kHz, 123 kbps)

### B. Phân tích Chuyển động & Tính liên tục (Motion Analysis)
- **Luma Frame Difference (Signalstats YDIF):**
  - Số frame phân tích: 120 frames
  - YDIF Min: 0.00, Max: 9.15, Trung bình: 2.63
  - Số frame tĩnh giữ nguyên (YDIF < 0.1): 20 / 120 frames
  - *Đánh giá:* Video thể hiện đúng phong cách chuyển động hoạt hình giới hạn (TV Anime limited animation / held poses): nhân vật giữ thế cúi người và có các chuyển động quan sát tinh tế, chớp mắt, không bị trôi (drift) hình ảnh hay giật camera.
- **Tính ổn định của First Frame:**
  - Chroma SSIM (kênh màu U/V) đạt **0.913** (U) và **0.905** (V), bảo toàn tông màu trang phục (áo vest xanh navy, nơ đỏ, sơ mi trắng) và ánh sáng căn phòng.
  - Overall SSIM: **0.612** (chủ yếu do bước chuẩn hóa scale 1216x672 từ ảnh gốc 1920x1080 và chuyển động tức thời ở frame đầu).

### C. Quản lý Dữ liệu Take & Frame Chain
- **Take ID:** `tke_a0ed05d4b5` (Take #1, `is_selected: True`)
- **Boundary Frames tự động trích xuất:**
  - First frame asset: `ast_ff_916a24bd`
  - Last frame asset: `ast_lf_0a5e55e3`
- Khung hình cuối (`last_frame_asset_id`) đã sẵn sàng để làm conditioning input cho shot kế tiếp nếu cấu hình `continuity_mode: frame_chain`.

---

## 4. Hiện vật (Artifacts)
- Script thực thi: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/run.py`
- Dữ liệu chi tiết: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/results.json`
- Ảnh so sánh First Frame: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/first_frame_comparison.jpg`
- Dải frame chuyển động 5s: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/motion_strip.jpg`
- Khung hình đầu giải mã: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/gen_first_frame.jpg`
- Khung hình cuối giải mã: `docs/evidence/muse2api/2026-10-31-conan-i2v-experiment/gen_last_frame.jpg`

