# Nghiên cứu: tính nhất quán đa-shot cho video anime (2026-10-29)

Mục tiêu: chẩn đoán vì sao storyboard → shot → muse.ai ra video lệch nhân vật, bối cảnh, ánh sáng/hiệu ứng, camera, hướng màn hình; đối chiếu với cách các công cụ hàng đầu (Google Veo 3.1/Flow/Omni Flash, Nano Banana, Runway, Kling, Hailuo, Sora 2, Luma, Higgsfield, LTX Studio, Midjourney, Seedance) giải quyết; đề xuất lộ trình.

Mức tin cậy: [OFFICIAL] = tài liệu chính hãng; [3P] = bên thứ ba; [UNCERTAIN] = chưa kiểm chứng/nguồn mâu thuẫn.

---

## 1. Kết luận ngắn

Lệch không đến từ một lỗi duy nhất mà từ 5 nguyên nhân chồng lên nhau, xếp theo mức ảnh hưởng ước tính:

1. **Có thể gateway đang bỏ qua khung đầu và ảnh tham chiếu** → phần lớn shot thực chất là text-to-video, mỗi shot "tưởng tượng lại" nhân vật/bối cảnh từ đầu.
2. **Video prompt mâu thuẫn với khung đầu**: khi đã có first frame, ta vẫn mô tả lại style/nhân vật/bối cảnh; Google ghi rõ việc này làm model rối và cho kết quả kém.
3. **Prompt ảnh và prompt video mang hai tập thông tin khác nhau** (video thiếu palette + lighting; ảnh thiếu thời gian/thời tiết của cảnh) → ánh sáng, màu, VFX trôi giữa keyframe và clip, và giữa các shot.
4. **Storyboard không có ngữ pháp liên tục** (trục hành động/180°, hướng nhìn, vị trí trái-phải nhân vật, góc ngược) và camera là text tự do → góc quay, hướng nhân vật nhảy lung tung.
5. **Không có seed, không có cổng QC keyframe**, tham chiếu nhân vật chỉ là 1 ảnh chính diện nền xám.

## 2. Hiện trạng trong code (đã kiểm tra)

| Vấn đề | Vị trí | Chi tiết |
|---|---|---|
| Khung đầu có thể bị bỏ qua | [MUSE2API_CAPABILITY_MATRIX.md:11](../MUSE2API_CAPABILITY_MATRIX.md) | Gateway chưa vá (`949f326`) "accepts `image` but ignores it". Batch chỉ cảnh báo `frame_chain_continuity_not_guaranteed` ([batch_service.py:65](../../apps/orchestrator/muse_orchestrator/application/batch_service.py)). |
| Ảnh tham chiếu video là có điều kiện | [muse2api_adapter.py:395-409, 533-543, 660-667](../../apps/orchestrator/muse_orchestrator/providers/muse2api_adapter.py) | Chỉ gửi khi probe `video_references` ok; tối đa 3. A/B chưa đo ([ARCHITECTURE.md:164](../ARCHITECTURE.md)). |
| Video prompt luôn mô tả lại tất cả | [prompt_compiler.py:478-498](../../apps/orchestrator/muse_orchestrator/services/prompt_compiler.py) | Style + Subjects + Environment + Camera + Action + Continuity + Technical, kể cả khi có first frame. |
| Video prompt bỏ palette và lighting | `_location_text` [prompt_compiler.py:350-365](../../apps/orchestrator/muse_orchestrator/services/prompt_compiler.py); `GLOBAL_STYLE_LOCK` L479 | `color_palette` và `lighting_rule` được nạp vào lock nhưng không render. |
| Prompt khung đầu bỏ trạng thái cảnh | `shot_first_frame_prompt` [reference_prompts.py:92-148](../../apps/orchestrator/muse_orchestrator/services/reference_prompts.py) | Không có time/weather (`continuity_notes`), không có negatives của style. |
| Request ảnh không có negative | [reference_image_service.py:403-410](../../apps/orchestrator/muse_orchestrator/application/reference_image_service.py) | Chỉ prompt + aspect + refs. |
| Không có seed / camera control | [providers/base.py:57-80](../../apps/orchestrator/muse_orchestrator/providers/base.py) | Camera chỉ là chữ. |
| Không có luật hướng màn hình | Normalizer `RULES` [script_normalizer.py:33-60](../../apps/orchestrator/muse_orchestrator/services/script_normalizer.py) | Chỉ có "Bố cục" của SET theo tường/cạnh; shot không có trục, eyeline, vị trí trái/phải. |
| Tham chiếu nhân vật mỏng | `bible_reference_prompt` [reference_prompts.py:50-85](../../apps/orchestrator/muse_orchestrator/services/reference_prompts.py); `shot_reference_asset_ids` L151-169 | 1 ảnh full-body chính diện nền xám; shot chỉ lấy ảnh **đầu tiên** của mỗi nhân vật, tổng tối đa 4. Location: 1 ảnh wide, không có góc ngược. |
| Lint chỉ cảnh báo | prompt_compiler.py:231-289 | `LOCATION_CONTINUITY_BREAK`, `ACTION_HANDOFF_*` không chặn, không sửa. |
| Bằng chứng drift | [evidence 2026-10-27](../evidence/muse2api/2026-10-27-conan-film-and-normalizer-live.md); ADR-020 | Kenji và bố cục phòng trôi giữa shot; tuổi Conan, mặt Mori, màu vest đổi. Lần chạy đó không dùng ảnh tham chiếu. |

## 3. Các công cụ hàng đầu làm gì

### Mẫu chung của cả ngành
**Kho asset có tên, bền vững** (Kling Elements, Flow Ingredients, Runway References, LTX Elements `@Name`, Higgsfield Soul ID) được **bơm lại vào mọi lần sinh**, cộng với một trong hai: sinh đa-shot trong một lần (Kling 3.0, Seedance 2.0, Higgsfield Popcorn) hoặc **keyframe trước, animate sau**.

### Google (nền tảng gần nhất với muse.ai)
- **Veo 3.1 reference-to-video**: tối đa 3 ảnh của **một** subject (`referenceType: asset`); khi có subject refs, `veo-3.1-generate-001` chỉ trả clip 8 s. Ảnh ref là "hướng dẫn", không phải khung đầu chính xác: `image` = khung đầu, `lastFrame` = khung cuối, `referenceImages` = danh tính/style. [OFFICIAL] https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/use-reference-images-to-guide-video-generation
- **Seed**: cùng seed + cùng tham số cho kết quả gần giống; best practice khuyên dùng chung seed giữa các cảnh. [OFFICIAL] https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/best-practice
- **Mô tả nhân vật**: "copy-paste toàn bộ mô tả nhân vật, không đổi, vào mọi prompt". [OFFICIAL, như trên]
- **Image-to-video: chỉ prompt chuyển động.** Mô tả lại subject/ánh sáng đã có trong ảnh "làm model rối, cho kết quả kém"; gọi subject chung chung ("cô gái", "họ"). [OFFICIAL, như trên]
- **Một khoảnh khắc mỗi prompt**; chuỗi nhiều sự kiện → tách clip. [OFFICIAL]
- **Cấu trúc prompt**: Subject, Action, Scene (địa điểm, giờ, thời tiết), Camera angle, Camera movement, Lens, Visual style (ánh sáng, tông, palette), Temporal, Audio (câu riêng). Từ vựng camera chuẩn: eye-level/low/high/bird's-eye/worm's-eye/Dutch/OTS/POV; static/pan/tilt/dolly/truck/pedestal/zoom/crane/aerial/handheld/whip pan/arc. Negative prompt là **danh từ**, không dùng "no/don't". [OFFICIAL] https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/video-gen-prompt-guide
- **Flow**: Frames-to-Video (đầu/cuối), Ingredients (≤3 ref), Scenebuilder Extend (nối từ khung cuối) và Jump To (shot mới, giữ ngữ cảnh). [OFFICIAL] https://blog.google/technology/ai/flow-video-tips/
- **Thay đổi nền tảng**: Veo 3.1 preview trên Gemini API đã tắt 2026-10-22; thay bằng `veo-3.1-*-001` (GA) hoặc Gemini Omni Flash (`reference_to_video`, 3–10 s). Imagen đã thành legacy. [OFFICIAL] https://ai.google.dev/gemini-api/docs/video

### Nano Banana (keyframe)
- Tối đa 14 ảnh ref. Nano Banana 2.1/2: ≤4 nhân vật + ≤10 vật thể. Pro: ≤5 nhân vật + ≤6 vật thể + ≤3 style ref. **Lite: không hỗ trợ nhân vật, không dùng cho keyframe.** [OFFICIAL] https://ai.google.dev/gemini-api/docs/image-generation
- Chỉnh sửa nhiều lượt: "giữ nguyên mọi thứ khác, bảo toàn style, ánh sáng, bố cục". Với tranh minh họa, ghi cụ thể nét/màu (bold lines, colors) để nhất quán. [OFFICIAL]

### Các công cụ khác
- **Sora 2 guide** (dịch vụ đã đóng, guide vẫn giá trị): dòng style lên đầu; **một chuyển động máy + một hành động mỗi shot**; hai clip 4 s tốt hơn một clip 8 s; giữ cùng "logic ánh sáng", đặt tên **3–5 màu palette** và nguồn sáng ("ánh cửa sổ mềm, đèn ấm fill, rim lạnh từ hành lang"); mỗi lần lặp chỉ đổi một thứ. [OFFICIAL] https://developers.openai.com/cookbook/examples/sora/sora2_prompting_guide
- **Kling 3.0**: Element Library (≤7 nhân vật cho video, kèm giọng); storyboard gốc ≤6 shot/lần, ≤15 s. [OFFICIAL snippet / 3P]
- **Runway Gen-4 References**: ≤3 ref, lưu thành tag, giữ nhân vật qua ánh sáng/bối cảnh khác nhau. [OFFICIAL]
- **Luma Ray3**: khung đầu + khung cuối + character ref; đầu+cuối trôi ít hơn chain khung cuối. [OFFICIAL]
- **LTX Studio**: script → scene → shot, tự trích Elements (nhân vật/đạo cụ/địa điểm), gắn `@Name` vào shot — gần nhất với kiến trúc MuseStudio. [OFFICIAL blog]
- **Higgsfield Popcorn**: storyboard ≤8 khung giữ danh tính/ánh sáng từ ≤4 ref; camera preset xếp chồng ≤3 move. [OFFICIAL vendor]
- **Midjourney** `--oref`/`--ow`, `--sref`/`--sw` cho khóa style. [OFFICIAL snippet / UNCERTAIN]

### Ngữ pháp phim và chain khung
- **Quy tắc 180°/shot-reverse-shot**: eyeline ngang ngược chiều, cùng cỡ cảnh. Không vendor nào cam kết model tuân "screen left/right" bằng chữ [UNCERTAIN] → **đòn bẩy chắc chắn duy nhất là keyframe đã dựng đúng vị trí trái/phải**, rồi I2V chỉ mô tả chuyển động.
- **Chain khung cuối suy giảm**: màu trôi, ánh sáng lệch, mặt đổi dần sau ~3 bước. Khắc phục: **mỗi cú cắt neo lại vào keyframe từ ảnh tham chiếu đã duyệt**, chỉ chain cho hành động liên tục thật. [3P, anecdotal] (MuseStudio hiện đã chỉ chain cho "nối tiếp" — đúng hướng, nhưng chưa giới hạn độ dài chuỗi.)
- **Anime** (ít nguồn chính thống): khóa "style spine" cố định (độ dày nét, mức cel-shading 2/3 tông, palette hex); ưu tiên máy tĩnh/chậm, chuyển động nhân vật tối thiểu (hợp limited animation, giảm biến dạng); từ vựng: background plate, held cut, still + pan.

## 4. Đề xuất cho MuseStudio (theo thứ tự ưu tiên)

> **Cập nhật sau P0 (2026-10-29)** — xem [2026-10-29-consistency-p0-audit.md](../evidence/muse2api/2026-10-29-consistency-p0-audit.md):
> - Khung đầu **có** được dùng. Lệch xảy ra *bên trong* clip: camera tự zoom, nhân vật quay hướng, mưa trong nhà.
> - Gateway **bỏ `negative_prompt`** → mọi "không được" phải viết thành câu khẳng định ngắn trong prompt.
> - muse.ai là agent chat tự chọn model → **không có seed / chọn model / camera preset**; mục 2 và 15 bên dưới không làm được qua gateway này.
> - Ảnh tham chiếu chưa chứng minh có ích (1 mẫu, còn thêm nơ cổ áo). Giữ sau cờ cho tới khi có A/B.
> - 7/10 video gần nhất là text-to-video 10 s → bắt buộc có khung đầu cho mọi shot "cắt".
>
> Thứ tự mới: **P1 (prompt ngắn chỉ chuyển động, một hành động, negative → câu khẳng định) → bắt buộc keyframe → P2 → P3**.

### P0 — Đo trước khi sửa (1–2 ngày)
1. **Xác minh gateway thực sự dùng khung đầu và ảnh ref.** Đọc `/readyz driver.capabilities` của gateway đang chạy; chạy A/B 3 shot: T2V vs first frame vs first frame + refs. Nếu gateway bỏ qua `image`, mọi đề xuất khác chỉ là vá — phải vá gateway trước.
2. **Xác minh model thật phía sau `muse-image` và `muse-video`**: nếu là Veo 3.1 preview (đã tắt 22/10) hoặc Nano Banana Lite (không hỗ trợ nhân vật) thì phải đổi.
3. Ghi kết quả vào capability matrix (thêm dòng `video reference_images`, `seed`, `lastFrame`).

### P1 — Prompt (thay đổi chỉ ở orchestrator, ít rủi ro)
4. **Tách hai chế độ video prompt** trong `PromptCompiler`:
   - *Có khung đầu (I2V)*: chỉ `Action` (một nhịp, có mốc thời gian) + `Camera` (từ vựng chuẩn) + `Audio`; nhân vật gọi chung ("the girl"); bỏ Style/Subjects/Environment.
   - *Không khung đầu (T2V)*: giữ prompt đầy đủ như hiện nay.
   Lưu ý: thay đổi hash prompt → cần chiến lược hash như đã làm với `legacy_prompt_hash`.
5. **Thống nhất một "khối khóa cảnh"** dùng chung cho prompt ảnh và prompt T2V: style spine + palette (3–5 màu) + công thức ánh sáng của location + trạng thái cảnh (giờ/thời tiết). Hiện video thiếu palette/lighting, ảnh thiếu trạng thái cảnh.
6. **Negative dạng danh từ** và gửi cả cho request ảnh (hiện không gửi).
7. **Mô tả nhân vật verbatim** (đã gần đúng — giữ nguyên, không để normalizer rút gọn giữa các batch).

### P2 — Storyboard có ngữ pháp liên tục
8. Thêm vào schema shot v2 và luật normalizer:
   - `axis` cho mỗi scene (nhân vật A bên trái, B bên phải; trục hành động);
   - `screen_position` cho mỗi nhân vật trong shot (left/center/right) và `facing`/`eyeline` (screen-left/right/camera);
   - `movement_direction` (L→R / R→L) cho shot có di chuyển;
   - Lint **chặn** khi shot-reverse-shot vi phạm 180° hoặc hướng di chuyển đảo không có shot trung gian.
9. **Camera thành enum** ánh xạ đúng từ vựng Google (thêm `over_the_shoulder`, `worm's-eye`, `truck`, `pedestal`, `arc`…); một move mỗi shot (đã có luật, cần enforce).
10. Mỗi scene bắt đầu bằng **establishing shot** (wide) để model và người xem có bản đồ không gian.

### P3 — Asset và keyframe
11. **Character sheet thay vì 1 ảnh**: turnaround front / 3-4 / side / back + 3 biểu cảm, nền phẳng, cùng style spine. Chọn ref theo góc của shot (shot nhìn nghiêng → lấy ảnh side).
12. **Location plate nhiều góc**: wide chính + góc ngược (reverse) cho shot-reverse-shot; ref location chọn theo hướng máy.
13. **Keyframe mã hóa blocking**: prompt khung đầu ghi rõ "A ở screen-left nhìn sang phải, B ở screen-right" từ trường mới ở P2; keyframe là nơi kiểm soát hướng màn hình chứ không phải video prompt.
14. **Cổng duyệt keyframe**: không enqueue video khi keyframe chưa duyệt; tùy chọn chấm tự động bằng vision LLM (so khuôn mặt/trang phục/palette với character sheet, so trái/phải với `screen_position`).
15. **Seed theo scene** (nếu gateway hỗ trợ): thêm `seed` vào `ImageGenerationRequest`/`VideoGenerationRequest`.
16. **Giới hạn chain**: tối đa ~2–3 shot "nối tiếp" liên tiếp rồi neo lại vào keyframe mới; cân nhắc first+last frame (`lastFrame`) khi gateway hỗ trợ.

### P4 — Dài hạn
17. **Một thread/phiên mỗi scene** ở gateway (đã nêu trong SCRIPT_FORMAT_V2.md:334-344) hoặc model sinh đa-shot (Kling 3.0 / Seedance / Omni Flash) cho những scene hội thoại.
18. Nếu có quyền huấn luyện: LoRA style/nhân vật cho anime.

## 4b. Lệch khỏi phong cách anime gốc (Thám tử lừng danh Conan)

Quan sát trên khung đầu `ast_7be3a3a001` và hai take của `sht_f50bda08`: hình ra kiểu "anime điện ảnh" bán tả thực (nếp nhăn vẽ chi tiết, đổ bóng nhiều tầng, nền sơn dầu nhiều texture, tông tối xanh-tím) thay vì kiểu TV Conan hiện tại (nét mảnh đều, cel-shading phẳng 1 tầng bóng, mặt ít nét, mắt to đơn giản, màu sáng và bão hòa, cảnh đêm trong nhà vẫn sáng rõ, nền phẳng mềm).

Nguyên nhân trong dữ liệu dự án `proj_b650ef6d1c`:
- **Style Bible kéo ngược hướng**: "cinematic", "Sharp cinematic 2D anime", "cold lightning against warm lamplight", palette "night navy, dark violet, rain gray" → model hiểu là phim điện ảnh u tối, không phải anime TV.
- **Chỉ có chữ, không có ảnh style**: entry `style_global` không có `reference_asset_ids`, và `shot_reference_asset_ids` ([reference_prompts.py:151-169](../../apps/orchestrator/muse_orchestrator/services/reference_prompts.py)) không bao giờ lấy ảnh style. Chữ không mô tả nổi nét vẽ của một studio cụ thể; các công cụ hàng đầu đều khóa style bằng **ảnh** (Midjourney `--sref`, Nano Banana Pro ≤3 style ref, Flow Ingredients style).
- **Ảnh nhân vật sinh từ chữ** (ADR-020): mô tả chung chung ("tall lean middle-aged detective…") → model vẽ một nhân vật chung chung, rồi ảnh đó được dùng làm chuẩn cho mọi shot, nên sai từ gốc. Một số chi tiết trang phục cũng cần đối chiếu lại với thiết kế gốc.
- **Negative style (`3D CGI`, `live-action`) không tới được muse.ai** (gateway bỏ `negative_prompt`).

Hướng sửa:
1. **Ảnh style thật làm chuẩn**: cho entry style nhận 1–3 ảnh chụp màn hình do người dùng upload (`POST /assets/upload` đã có), và luôn gửi **1 ảnh style ở vị trí đầu** trong mọi request ảnh (khung đầu, ảnh tham chiếu); gateway ảnh nhận tối đa 4 → 1 style + nhân vật + bối cảnh.
2. **Ảnh nhân vật/bối cảnh dựng từ ảnh gốc**, không từ chữ: upload ảnh gốc, rồi sinh character sheet bằng "vẽ lại đúng nhân vật này, toàn thân, nền phẳng, cùng nét vẽ" với ảnh gốc làm ref.
3. **Viết lại style spine** bằng đặc điểm quan sát được của bản TV (nét, số tầng bóng, mắt, mũi, độ bão hòa, ánh sáng đêm trong nhà vẫn sáng), bỏ "cinematic"/"moody"; palette sáng hơn.
4. **Nhắc mục tiêu bằng câu khẳng định** trong prompt (vì negative bị bỏ): "flat TV anime cel shading, not painterly, not realistic".
5. Lưu ý bản quyền: nhân vật và phong cách Conan thuộc chủ sở hữu (Aoyama Gosho / Shogakukan / TMS). Fan content cho dùng nội bộ khác với phát hành thương mại; agent muse.ai cũng có thể cố tình làm "lệch" phong cách khi nhận ra tác phẩm có bản quyền.

### So sánh với ChatGPT (2026-10-29)
Người dùng dán **chính prompt khung đầu do MuseStudio tạo** vào ChatGPT: kết quả ra nét Conan TV (nét mảnh, bóng 1 tầng, mắt/tóc đúng thiết kế, mưa chỉ ngoài cửa sổ). Cùng prompt trên muse.ai ra bán tả thực → **nút thắt chính là model ảnh phía sau muse.ai**, không chỉ chữ. Ảnh đó đã được upload làm ảnh style của dự án Conan (`ast_fdcbb99126`, mục `style_global`).

## 4c. Quy tắc dựng phim anime TV (đã đưa vào normalizer)

Nguồn: báo cáo nghiên cứu ekonte / limited animation / Conan (TV ~300 cut mỗi tập ⇒ ~4,5–5 s/cut; FIX/T.U./T.B./PAN/Follow; 上手/下手; giữ đường trục 180°). Đã thêm vào `RULES` trong [script_normalizer.py](../../apps/orchestrator/muse_orchestrator/services/script_normalizer.py):
- Một shot = một cut, **một hành động chính**; chỉ thêm cử động nhỏ (môi, chớp mắt, liếc, gật).
- **Hướng màn hình**: `Bố cục` ghi phía màn hình (trái/giữa/phải) và hướng nhìn của từng nhân vật; giữ nguyên trong cả cảnh; shot ngược đối xứng eyeline.
- Mở cảnh bằng shot toàn (establishing); sau 4–6 shot gần thì toàn lại.
- Camera: thoại/phản ứng là tĩnh; ngoài ra chỉ push-in chậm, pan chậm, hoặc tracking theo người đi. Không orbit/crane/handheld.
- Khoảnh khắc bất ngờ/phát hiện → cut cận cảnh phản ứng thay vì thêm chuyển động.
- Cảnh trong nhà: ghi rõ mưa chỉ thấy qua cửa sổ ngay trong `Khung đầu`.

Đặc trưng riêng của Conan (chưa mã hóa, để trong Style Bible của dự án vì không phải dự án nào cũng là Conan): máu vẽ màu đen; hung thủ ẩn danh là bóng đen; khoảnh khắc "lóe sáng" với tia sáng sau đầu Conan trên nền đen; màn suy luận "Kogoro ngủ" với chèn Conan nói qua nơ biến giọng; hồi tưởng giảm bão hòa. Trang phục mặc định (nguồn wiki fan, cần đối chiếu screencap): Conan — blazer xanh, sơ mi trắng, nơ đỏ, quần short, tất trắng, giày đỏ; Ran — tóc nâu sẫm dài với mái nhọn, mắt xanh tím; Kogoro — vest xanh xám, ria mép.

Style spine đề xuất (thay cho "cinematic…"): *"2D TV anime screencap, Detective Conan TV anime style, clean thin uniform line art, flat cel colours with a single hard-edged shadow tone, large expressive eyes with simple highlights, small simple noses, simple painted backgrounds, even mid-key lighting, saturated mid-tones; night scenes use a blue-tinted flat palette with flat yellow window and lamp light; not painterly, not realistic, no volumetric light, no lens flare, no depth of field."*

## 5. Cách đo hiệu quả
Bộ test cố định: một script 2 scene × 6 shot (có shot-reverse-shot, có di chuyển L→R, cảnh trong nhà khi bão). Mỗi thay đổi P1–P3 chạy lại và chấm theo bảng: danh tính nhân vật (mặt/tóc/trang phục), bố cục phòng, ánh sáng/palette, đúng trục 180°, đúng camera yêu cầu. Lưu bằng chứng vào `docs/evidence/muse2api/`.
