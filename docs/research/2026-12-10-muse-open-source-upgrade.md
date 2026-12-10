# Open source quanh Muse và lộ trình nâng cấp độ nhất quán (2026-12-10)

Bản này nối tiếp [nghiên cứu nhất quán 2026-10-29](2026-10-29-video-consistency-research.md) và [đối chiếu ba skill Muse 2026-12-04](2026-12-muse-video-skills.md). Nó trả lời ba câu hỏi:
1. Từ sau 2026-12-04, cộng đồng open source quanh Muse có gì mới?
2. MuseStudio đã làm được gì và còn thiếu gì để giữ nhân vật, bối cảnh và tính liên tục?
3. Nên nâng cấp theo thứ tự nào?

Mức tin cậy:
- **[ĐÃ ĐỌC]**: đã đọc trực tiếp nguồn.
- **[BÁO CÁO]**: agent nghiên cứu tóm tắt, chưa đọc lại từng dòng.
- **[ĐÃ ĐO]**: đã đo trên dữ liệu của MuseStudio.
- **[CHƯA RÕ]**: nguồn mâu thuẫn hoặc chưa kiểm chứng.

## 1. Kết luận ngắn

1. **Muse vừa đổi cách khuyên làm phim dài.** Skill nội bộ của Muse (snapshot 2026-12-10) ghi:
   - mỗi lần sinh dài **4–30 giây**;
   - một cảnh dài tới 30 giây nên nằm trong **một lần sinh**;
   - cảnh dài hơn thì **nối tiếp bằng `previous_video`** và gửi kèm cùng bộ character sheet.

   MuseStudio thì làm ngược lại: chia mỗi shot thành một clip 5 giây riêng, rồi nối khung cuối.

   **Đã đo (B1, 4 lượt, [bằng chứng](../evidence/muse2api/2026-12-10-scene-duration-probe.md)):**
   - Qua gateway, một lần sinh vẫn tối đa **10 giây**.
   - Xin 30 giây thì agent của Muse tự ghép 6 đoạn 5 giây, và mỗi đoạn lại bắt đầu từ khung đầu của cả cảnh.
   - Vì vậy **không đổi kiến trúc** sang mỗi cảnh một lần sinh.
   - Một lần sinh 10 giây tự cắt được 3–4 shot với nhân vật khá đồng nhất, nên hướng "gộp hai shot 5 giây vào một lần sinh" vẫn đáng thử.
2. **Các dự án mới chạy trên muse2api hoặc dựa trên Muse đều chung bốn kỹ thuật:**
   - Vẽ khung đầu có nhân vật đứng **trong bối cảnh** trước, rồi mới tạo video. MuseStudio đã làm việc này.
   - Ghép nhiều nhân vật lên **một tấm cast sheet**.
   - **Chọn ứng viên khung đầu bằng model thị giác.**
   - **Chỉ nối khung khi shot không có cú cắt.** Có cú cắt thì dùng ảnh tham chiếu thay vì khung đầu.

   MuseStudio còn thiếu ba kỹ thuật sau.
3. **Lỗi máy quay "đẩy chậm mà ra nhanh"** chưa có nguyên nhân rõ:
   - MoonReel nói Muse luôn chậm ở giây đầu và tăng tốc ở 1,5 giây cuối.
   - Đo trên 19 take thật của MuseStudio thì quy luật đó **chỉ đúng với một số ít take** (mục 4).
   - Vì vậy không nên tự động cắt đầu và đuôi mọi take.
4. **Còn ba chỗ đã có code nhưng chưa phát huy:**
   - Khóa nhận diện nhân vật trong prompt video đang **tắt** theo mặc định (D7).
   - QC khung đầu chỉ chạy khi bấm tay và **không chặn gì**.
   - Kiểm tra bên trong clip (9.6) mới là **pilot, chưa có API**.

   Bật được ba phần này thì không cần nghiên cứu thêm.

## 2. Nguồn mới

### 2.1 Nguồn riêng về Muse

| Nguồn | Hoạt động gần nhất | Điểm chính | Mức tin cậy |
|---|---|---|---|
| [obra/muse-skills `media-generation/longform-video.md`](https://github.com/obra/muse-skills/blob/main/media-generation/longform-video.md): snapshot skill nội bộ của Muse, chụp mỗi ngày | 2026-12-10 (`3972b95`) | Xem các ý bên dưới bảng. | [ĐÃ ĐỌC] |
| [LuoJiangYong/muse-video-skill](https://github.com/LuoJiangYong/muse-video-skill) v0.37.0–0.37.3 | 2026-12-09 | Compiler cho nhiều model (Flow/Veo, Kling, Seedance, Wan, Hailuo); router ảnh Seedream, Nano Banana. Đo trên Google Flow: khung đầu và ảnh tham chiếu không dùng chung được. Thứ tự nên thử: khung đầu trước; nếu trôi thì chuyển sang reference-to-video. Prompt "không cần hỏi lại": ghi luôn chế độ, độ dài, tỉ lệ và số lượng vào prompt; tối đa 3 ảnh tham chiếu. Không có gì riêng cho Muse. | [BÁO CÁO], đã kiểm danh sách commit |
| [siri2moon/moonreel](https://github.com/siri2moon/moonreel), chạy trên muse2api | 2026-12-10 | Xem các ý bên dưới bảng. | [ĐÃ ĐỌC] `moonreel-studio/docs/ARCHITECTURE.md` |
| [andrew-babo/muse4ai](https://github.com/andrew-babo/muse4ai) | 2026-12-08 | Cầu nối desktop REST/MCP. `extend` nối tiếp clip tối đa 6 bước (khoảng 60 giây) **trong hội thoại đã sinh ra clip**. | [BÁO CÁO] |
| [Tangled2024/muse-video-studio-suite](https://github.com/Tangled2024/muse-video-studio-suite) | 2026-12-08 | "Neo kép": gửi ảnh chuẩn cộng khung cuối clip trước, mô tả nhân vật dán nguyên văn. Theo repo, ảnh tham chiếu 1:1 kéo video ra vuông 960×960, nên **cắt ảnh tham chiếu đúng tỉ lệ phim** trước khi gửi. QA trích 4–6 frame mỗi clip. | [BÁO CÁO], phần tỉ lệ [CHƯA RÕ] |
| [sonlovinbot-team/Muse-animated-short-film](https://github.com/sonlovinbot-team/Muse-animated-short-film) | 2026-10-31 | Character sheet nhiều góc **đúng tỉ lệ phim**. Khung cuối cảnh N là **cùng một file** với khung đầu cảnh N+1. Kiểm frame đầu, giữa và cuối với sheet; sau 2–3 lần hỏng thì viết lại prompt. Cờ `--last-frame-image` của công cụ nội bộ: [CHƯA RÕ], có thể không gọi được từ chat. | [BÁO CÁO] |
| [imagineVid/Awesome-muse-video-prompts-and-skills](https://github.com/imagineVid/Awesome-muse-video-prompts-and-skills) | 2026-12-10 | Prompt mẫu chính thức của Meta có câu bất biến về số lượng ("exactly five… never add, remove, duplicate") và câu kết "No cuts… invented captions, or watermarks". | [BÁO CÁO] |
| [svenkatreddy/universal-video-skills](https://github.com/svenkatreddy/universal-video-skills) | — | Adapter Muse ghi nhận mặt kém ổn định giữa các clip. QA chấm mỗi clip theo **frame tệ nhất**. | [BÁO CÁO] |

**Ý chính của skill nội bộ Muse (obra/muse-skills):**
- Sinh character sheet cho từng nhân vật, gửi trong `images` và gọi theo thứ tự ("the first image").
- Với người thật có ảnh, dùng chính ảnh đó: sheet sinh ra từ ảnh là "a second, drifted likeness".
- `duration` dài 4–30 giây; cảnh ≤30 giây giữ trong một lần sinh.
- Cảnh dài hơn thì nối tiếp kiểu tự hồi quy: gửi `previous_video`, prompt "chuyện gì xảy ra tiếp theo" và cùng bộ sheet; kết quả cho biết đã được nối hay chưa.
- Nhân vật có thể tự nói dù prompt không có thoại, nên muốn im lặng thì phải ghi rõ.
- So với snapshot 2026-12-04, phần độ dài 4–30 giây và "giữ một cảnh trong một lần sinh" là mới.

**Ý chính của MoonReel:**
- Đưa thẳng chân dung vào video thì frame đầu thành chân dung tĩnh. Vì vậy phải vẽ khung đầu có nhân vật **trong cảnh** trước.
- Shot nhiều nhân vật: ghép các ảnh tham chiếu cạnh nhau trên **một tấm nền xám**, gọi tên từ trái sang phải, và dặn "không chép bố cục của tấm ghép".
- Giây đầu chậm còn khoảng 1/3; 1,5 giây cuối tăng tốc. Họ cắt cả hai đầu khi dựng.
- Không có chữ trong ảnh; phụ đề thêm ở hậu kỳ.

### 2.2 Pipeline đa shot open source

| Nguồn | Kỹ thuật nên lấy | Mức tin cậy |
|---|---|---|
| [HKUDS/ViMax](https://github.com/HKUDS/ViMax), 2026-12-10 | Xem các ý bên dưới bảng. | [BÁO CÁO] |
| [Kevin-thu/StoryMem](https://github.com/Kevin-thu/StoryMem) | Mỗi shot có cờ `cut`: không có cú cắt thì nối từ khung trước; có cú cắt thì chỉ dùng ảnh tham chiếu từ "bộ nhớ", gồm các keyframe đã duyệt của shot trước. | [BÁO CÁO] |
| [eternityspring/shuohao-skills](https://github.com/eternityspring/shuohao-skills), 2026-12-09 | Mọi góc đều lấy từ **một ảnh neo toàn thân chính diện**; câu đầu của mỗi góc ra lệnh đổi khung, nếu không model sẽ chép khung của ảnh tham chiếu. Bối cảnh là **plate trống, không người**, có mốc kiểm tra được ("tấm ván thứ 7 bị gãy"). Mỗi khung kết bằng "No text, no watermark, no borders — a single clean full-bleed frame". Script kiểm cỡ cảnh và người thừa rồi sinh lại. | [BÁO CÁO] |
| waoowaoo (bản cũ, `41ec33d^`) | Mỗi nhân vật có nhiều *appearance* theo `changeReason`, và shot chọn đúng appearance đó. Mỗi bối cảnh có 2–6 `available_slots` (cụm vị trí đứng); storyboard chép nguyên cụm. Có hợp đồng **trạng thái vào và trạng thái ra** từng shot ("đầu vào shot sau = đầu ra shot trước"). Mỗi ảnh tham chiếu ghi **một mục đích**. | [BÁO CÁO], repo nằm cạnh |
| Muse Flow (museflow v0.5.2) | Khối `[STYLE/CHAR/SET LOCK]` lặp nguyên văn trong mọi prompt; cấm viết "như trên". Câu khóa nối khung: "image 1 is the exact first frame… preserve identity, pose, position, camera angle, crop, lighting… no reset, jump, flash, dissolve". Bị từ chối thì thử lại một lần với "safe equivalent". | [BÁO CÁO], repo nằm cạnh |
| huobao-drama, Toonflow-app, Jellyfish | Lọc trùng nhân vật, bối cảnh và đạo cụ; sheet 3–4 góc; `@tên` tự map sang ảnh tham chiếu; mỗi shot sinh nhiều bản để chọn. | [BÁO CÁO] |

**Ý chính của ViMax:**
- Một VLM chọn ảnh tham chiếu cho từng khung, mỗi nhân vật **chỉ một góc**, khớp với hướng của nhân vật trong shot.
- "Cây camera": góc máy mới kế thừa shot cha có khung rộng hơn.
- Mỗi khung đầu sinh **2 ứng viên**; VLM chọn theo giới tính, tuổi, tóc và vị trí trái/phải, và loại khung có viền.

### 2.3 Nghiên cứu 2026

- **Chấm bằng VLM:**
  - MSVBench ([arXiv 2602.23969](https://arxiv.org/abs/2602.23969)) dùng VLM kèm ảnh tham chiếu từng nhân vật; tương quan Spearman với người chấm đạt 94,4%.
  - EntityBench ([arXiv 2605.15199](https://arxiv.org/abs/2605.15199)) thấy độ nhất quán giảm khi hai lần xuất hiện cách xa nhau. Kho ảnh tham chiếu đã duyệt cho từng thực thể cho kết quả tốt nhất. [BÁO CÁO]
- **Chữ trong video** vẫn không đáng tin ([T2VTextBench](https://arxiv.org/html/2505.04946v1)). Cách thực tế là giữ khung đầu và ảnh tham chiếu không có chữ, rồi thêm chữ ở hậu kỳ. Chưa có nghiên cứu nào chứng minh câu "no text" có tác dụng. [BÁO CÁO]
- **Lưới keyframe 3×3** sinh trong một lần để đồng bộ ánh sáng. Bằng chứng chỉ là kinh nghiệm cá nhân, và với Muse có rủi ro model chép bố cục lưới. [CHƯA RÕ]

## 3. Đối chiếu với MuseStudio

| Kỹ thuật | Trạng thái trong MuseStudio | Bằng chứng trong code |
|---|---|---|
| Khung đầu có nhân vật trong cảnh, rồi mới image-to-video | **Có** | `reference_prompts.shot_first_frame_prompt` |
| Ảnh style luôn đứng đầu | Có với ảnh; **không** với video | `reference_selection.select_still` / `select_video` |
| Sheet mặt 5 góc, turnaround, chọn theo cỡ cảnh | Có một phần: chọn theo cỡ cảnh, không theo góc mặt; tên ô trong sheet chưa được nhắc trong prompt (8.4) | `shot_context.py` (chọn sheet), `character_prompt.py:149` |
| Group sheet hoặc cast sheet ghép | **Thiếu**: schema có, chưa nối dây | `still_selection` không truyền `group=` |
| Bối cảnh: plate trống, góc ngược, mốc kiểm tra | **Thiếu**: chỉ một ảnh rộng cộng khung master của cảnh | `continuity_state.py:65-85` |
| Nhiều ứng viên khung đầu, VLM chọn | **Thiếu**: chỉ ảnh canonical có tối đa 3 ứng viên | `reference_image_service.py:247-311` |
| QC khung đầu bằng VLM | Có, nhưng **chỉ khi gọi tay**, chỉ tư vấn | `frame_qc_service.py`, `api/reference_images.py:395-415` |
| Kiểm tra trong clip (9.6), chấm theo frame tệ nhất | **Pilot**, không có API, không lưu | `clip_check_service.py` |
| Seam check, phát hiện take trùng | Có | `seam_check.py`, `generation_queue.py` |
| Khóa nhận diện trong prompt video | Có, **tắt mặc định** (D7) | `core/config.py:97` |
| Nối khung chỉ khi không có cú cắt | Một phần: chỉ shot "nối tiếp" mới nối; cỡ cảnh đổi thì chỉ cảnh báo (`FRAME_CHAIN_SIZE_CHANGE`) | `prompt_compiler.py` |
| Giới hạn độ dài chuỗi nối khung, neo lại | **Thiếu** | — |
| Trạng thái vào/ra từng shot | Có: `entry_state` của cảnh, dòng thời gian đạo cụ và trang phục (D47) | `prop_states.py`, `shot_context.py:146-180` |
| Chữ trên đạo cụ ghi nguyên văn trong prompt video | Có (#128) | `_motion_objects` |
| Câu "no captions / single full-bleed frame" | Một phần: có `Avoid:`, chưa có câu kết thống nhất cho ảnh tham chiếu và sheet | — |
| Một thread muse.ai cho mỗi cảnh | **Thiếu**: gateway chỉ giữ hội thoại cho chat/responses (`conversation_hint`), ảnh và video luôn mở thread mới | `muse2api api/routes/chat.py:49` |
| Một lần sinh cho mỗi cảnh (≤30 giây), nối tiếp bằng `previous_video` | **Thiếu**, chưa đo | — |

## 4. Đo tại chỗ: tốc độ chuyển động trong take thật [ĐÃ ĐO]

Phép đo dùng 19 take muse-video thật, mỗi take 5 giây ở 24 fps, lấy từ 4 dự án "Vé tàu" (`proj_036eb4addf`, `proj_0a82330f0b`, `proj_5cc59d078f`, `proj_af7d802675`). Chỉ dùng FFmpeg, không tốn lượt sinh.

- **Cách đo:** chênh lệch trung bình giữa hai frame xám 96×54 liên tiếp, gom theo mỗi 0,5 giây, rồi chia cho trung vị của chính clip đó.
- **Chậm ở giây đầu** (cả hai ô đầu ≤0,6): 3/19 take.
- **Tăng tốc ở giây cuối** (cả hai ô cuối ≥1,4): 3/19 take.
- **Chậm lại ở giây cuối** (cả hai ô cuối ≤0,6): 6/19 take.
- Script đo và số liệu từng take: [`motion_profile.py`, `motion_profiles.json`](../evidence/muse2api/2026-12-10-scene-duration-probe/).
- **Kết luận:** quy luật "chậm đầu, nhanh cuối" của MoonReel không đúng chung cho clip 5 giây của MuseStudio. Không cắt đầu và đuôi tự động. Lỗi "máy đẩy nhanh hơn slow" ở shot 1.3 vẫn cần giải thích khác, chẳng hạn khoảng cách đẩy chứ không phải tốc độ: prompt nói "slow" nhưng không nói đẩy bao xa.
- **Giới hạn:** độ chênh pixel gộp cả chuyển động máy lẫn chuyển động nhân vật; mẫu nhỏ; clip dài hơn (nếu có) có thể khác.

## 5. Lộ trình nâng cấp đề xuất

Mỗi mục được xếp theo hai tiêu chí: tốn lượt sinh hay không, và cần người vận hành quyết định hay không. Như các lần trước, mỗi thay đổi về prompt hoặc QC được thử trên **dự án mới nhân bản** và chỉ chấm frame mới.

### Đợt A: không tốn lượt sinh (code và kiểm thử offline)

| # | Việc | Nguồn | Giải quyết lỗi |
|---|---|---|---|
| A1 | **Đã làm (2026-12-10):** QC tự chạy sau khi vẽ khung đầu (`AUTO_FIRST_FRAME_QC`), batch có tùy chọn `require_first_frame_qc`. Ý ban đầu: **tự chạy QC khung đầu** sau mỗi lần vẽ khung đầu (dùng `muse-chat`, không tốn lượt media). Thêm cổng tùy chọn: batch video bỏ qua shot có verdict `review` mà chưa được duyệt. | ViMax, waoowaoo, CHARACTER_DNA_SPEC D5 | nhân vật trôi từ khung đầu |
| A2 | **Đã làm (2026-12-10):** `POST …/takes/{take_id}/clip-check`, lưu kết quả ở `shot_takes.clip_check` (migration 0021). Có rule DNA thì kiểm tra theo rule, không có thì so 3 frame với ảnh tham chiếu; có nút trong popover của take. Ý ban đầu: **mở API kiểm tra trong clip (9.6)** và lưu kết quả trên take. Lấy frame đầu, giữa và cuối; điểm của take là điểm của frame tệ nhất. Chạy bằng tay hoặc tự chạy sau take. | universal-video-skills, sonlovinbot, MSVBench | Hana thành nam giữa clip, tóc đổi màu |
| A3 | **Cú cắt không dùng khung trước làm khung đầu.** Shot nối khung mà đổi cỡ cảnh hoặc góc máy thì vẽ khung đầu mới, gửi khung cuối của shot trước làm **ảnh tham chiếu**. Nâng `FRAME_CHAIN_SIZE_CHANGE` từ cảnh báo thành gợi ý sửa. | StoryMem, ViMax "camera tree" | shot nối khung giữ nguyên khung của shot trước |
| A4 | **Ảnh tham chiếu và khung đầu không có chữ.** Câu kết thống nhất "single clean full-bleed frame; no captions, labels, watermark or borders" cho sheet, ảnh tham chiếu và khung đầu. Prompt sheet không vẽ tên hay nhãn. | shuohao, MoonReel, ví dụ của Meta | video bịa chữ và chữ giả kanji |
| A5 | **Giới hạn độ dài chuỗi nối khung**: tối đa N (mặc định 3) shot nối khung liên tiếp; vượt mức thì lint gợi ý neo lại bằng khung đầu mới. | nghiên cứu 10/2026 mục 16, Muse Flow | trôi màu và trôi mặt dọc chuỗi |
| A6 | **Đã thay bằng push-in ở bước dựng (2026-12-10, `services/post_camera_move.py`):** video sinh với máy đứng yên, khi xuất thì phóng đều 15%. Prompt ghi điểm dừng **đã thử, không có tác dụng** ([bằng chứng](../evidence/muse2api/2026-12-10-motion-prompt-v4-real-flow.md)): vé vẫn to lên 5,2 lần. Hướng tiếp theo: sinh với máy đứng yên, rồi tạo push-in ở bước dựng. Cách ban đầu: **prompt chuyển động máy ghi điểm dừng**: "slow push-in from medium close-up to close-up over the whole clip" thay cho chỉ "slow push-in". Sinh từ cỡ cảnh đầu và cuối. | đo ở mục 4 | máy đẩy quá xa và quá nhanh |
| A7 | **Câu im lặng**: shot không có thoại thì ghi "no one speaks; mouths stay closed". | skill nội bộ Muse | nhân vật tự nói |

### Đợt B: cần lượt sinh để đo (cần người vận hành duyệt số lượt)

| # | Phép đo | Lượt ước tính | Nếu đúng thì làm gì |
|---|---|---|---|
| B1 | **Đã đo (2026-12-10, 4 lượt):** một lần sinh tối đa 10 giây; video 30 giây là các đoạn agent tự ghép. | 4 | Giữ `CLIP_TOO_LONG`; B3 đổi thành "gộp hai shot 5 giây vào một lần sinh 10 giây". |
| B2 | **Nối tiếp `previous_video`**: gửi clip trước qua chat của gateway (cần vá muse2api để đính kèm video) và đo xem Muse có nối và ghép không. | 2–4, kèm sửa gateway | Thêm chế độ nối khung kiểu "extend" cho shot nối tiếp thật. |
| B3 | **Đã đo, chưa áp dụng** ([bằng chứng](../evidence/muse2api/2026-12-10-two-shot-takes.md), 4 lượt): cú cắt luôn rơi ở giây 2–3 chứ không ở giây 5; shot sau đạt cỡ cảnh mới; nhân vật vẫn đổi qua cú cắt ở 3/4 take. Ý ban đầu: **hai shot trong một lần sinh**: gộp hai shot 5 giây liền nhau (có cú cắt) vào một lần sinh 10 giây, so với cách mỗi shot một clip. Chấm mù như các lần A/B trước. | khoảng 6–10 | Thêm chế độ "take đôi": cắt clip 10 giây thành hai shot ở timeline. |
| B4 | **Một thread cho mỗi cảnh** cho ảnh và video: thêm `conversation_hint` cho `/v1/images` và `/v1/videos` của muse2api. | khoảng 6 | Truyền khóa cảnh từ orchestrator. |
| B5 | **Bật khóa nhận diện video theo mặc định (D7)** sau một lần A/B mở rộng. Phép thử A/A+ ngày 2026-12-05 đã cho điểm nhận diện 3.11 → 3.89, nhưng mẫu còn nhỏ. | khoảng 12 | Đổi mặc định `video_identity_locks`. |
| B6 | **Cast sheet ghép** cho shot có từ 3 nhân vật, so với gửi từng ảnh riêng. | khoảng 6 | Thêm group sheet theo 6.8 (D20). |
| B7 | **Plate bối cảnh trống và góc ngược** cho cảnh có shot-reverse-shot. | khoảng 4 | Chọn plate theo hướng máy. |

### Đợt C: skill cho agent

- Viết một skill mới tên muse-film-production trong thư mục skill dùng chung (có bản sao cho Claude): quy trình sản xuất một phim trong MuseStudio từ đầu đến cuối. Gồm kịch bản v2, duyệt DNA, sheet, khung đầu, QC, batch, chấm, dựng và xuất, và các quy tắc đã có bằng chứng ở `docs/evidence/muse2api/`. Mục đích là agent nào cũng làm phim theo cùng một quy trình, không phải đọc lại lịch sử.

## 6. Thứ tự đề xuất

1. **A3, A4, A6, A7**: sửa prompt và luật, rủi ro thấp, nhắm đúng các lỗi còn lại của lần chạy 2026-12-05.
2. **A1, A2**: biến QC thành cổng thật, để lỗi nhận diện bị bắt trước khi dựng.
3. **B1**: đã đo; không đổi kiến trúc. B3 thu hẹp thành "take đôi".
4. **B5**, rồi **B2–B4, B6, B7** tùy kết quả.
5. **A5** và đợt C, làm song song khi có thời gian.

## 7. Đã làm ngày 2026-12-10 (chưa commit)

- **Prompt video v4, rồi v5:**
  - câu cấm bịa chữ;
  - câu im lặng cho shot không thoại;
  - chữ trên đạo cụ chỉ được nằm trên chính đạo cụ đó, một lần;
  - máy tiến vào hoặc lùi ra được làm ở bước dựng.
- **QC khung đầu tự chạy** sau khi vẽ, và **cổng QC** tùy chọn khi sinh hàng loạt (có ô chọn ở màn Shot).
- **Luật của normalizer:** chỉ đánh "nối tiếp" khi cỡ cảnh và góc máy giữ nguyên.
- **Đo trên luồng thật, tổng cộng 18 lượt:** B1 (4), prompt v4 (10), take đôi (4).
- **A2:** kiểm tra nhân vật bên trong clip (API, job worker, migration 0021, giao diện); chạy được cả khi nhân vật chưa có rule DNA.
- **Logic shot (2026-12-10/11):** quy tắc cố định cho người bước vào sau, đạo cụ bị khuất, mưa dưới mái, cùng các lint bối cảnh và `FRAME_CHAIN_NEW_PROP` ([bằng chứng](../evidence/muse2api/2026-12-11-shot-logic-real-flow.md)).
- **Rà logic kịch bản bằng model chat** trước khi sinh ([bằng chứng](../evidence/muse2api/2026-12-11-script-logic-review.md)).
- **Còn lại:** A5, B2, B4–B7, đợt C.

