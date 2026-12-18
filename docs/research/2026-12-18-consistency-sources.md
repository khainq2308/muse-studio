# Nguồn mới về đồng bộ nhân vật, bối cảnh và góc máy (2026-12-18)

Bản này nối tiếp [2026-10-29](2026-10-29-video-consistency-research.md), [2026-12-04](2026-12-muse-video-skills.md), [2026-12-10](2026-12-10-muse-open-source-upgrade.md) và [2026-12-11](2026-12-11-set-design-workflow.md). Các ý đã có ở đó (turnaround, face sheet, plate trống, la bàn → trái/phải màn hình, fidelity contract, prop state, chọn ứng viên bằng VLM) không nhắc lại, trừ khi nguồn mới thêm bằng chứng.

Mức tin cậy: **[ĐÃ ĐỌC]** đọc trực tiếp nguồn; **[BÁO CÁO]** tóm tắt từ nguồn thứ cấp hoặc kết quả tìm kiếm; **[CHƯA RÕ]** chưa kiểm chứng hoặc nguồn mâu thuẫn; **[CODE]** đã đối chiếu code MuseStudio.

## Kết luận ngắn

1. **Câu cấm có thể gây ra chính thứ bị cấm.** Benchmark 2026 về phủ định: model ảnh **vẫn vẽ** khái niệm bị phủ định ở 8–19% trường hợp và chỉ xóa được một phần thêm 9–25%; Gemini-2.5-Flash-Image và GPT-Image-1.5 cũng chỉ đạt chỉ số nhạy phủ định khoảng 0,09 [ĐÃ ĐỌC abstract]. Image contract hiện tại của skill `film-shot-fidelity` liệt kê từng từ "signs, labels, logos, subtitles", và câu thời tiết nhắc "dry" cạnh mưa [CODE]. Đây là ứng viên rẻ nhất cho lỗi chữ bịa và mưa dưới mái.
2. **Mỗi ảnh tham chiếu phải ghi rõ lấy gì và không lấy gì.** Hướng dẫn chính thức của Seedance 2.5 yêu cầu viết cho từng ảnh "采用什么、不采用什么", ví dụ "只采用空间布局、建筑和光线，不采用图中人物" [BÁO CÁO]. Kling và Runware cũng khuyên giao mỗi ảnh một việc [ĐÃ ĐỌC]. MuseStudio đặt nhãn "Image N" nhưng chưa có câu giới hạn phạm vi.
3. **Hai thứ giữ nhất quán tốt nhất là neo nhân vật chuẩn và dùng lại neo bối cảnh theo địa điểm** (CANVAS, 2026, chạy trên Gemini-3-pro-image, không cần huấn luyện):
   - bỏ neo nhân vật thì mặt, quần áo và dáng giảm khoảng 38–40%;
   - bỏ việc gom shot theo địa điểm và dùng lại nền thì độ nhất quán nền giảm 50–57%;
   - sinh 3 ứng viên là đủ, thêm nữa không tăng điểm [ĐÃ ĐỌC].
4. **Chữ mô tả góc máy là kênh yếu.** Các trình sửa ảnh phổ thông như Nano Banana, Seedream4 và Qwen-Image-Edit có sai số góc nhìn 0,84–0,92 (thang 0–1, thấp là tốt) [ĐÃ ĐỌC]. Giới làm phim Trung Quốc dùng ảnh **白模 / greybox** (khối 3D thô render từ đúng máy) làm tham chiếu bố cục [BÁO CÁO]. MuseStudio đã có tọa độ x, y, yaw của máy trong `set_design`, nên tự render được ảnh này.
5. Lỗi tóc và áo đổi trong clip chủ yếu do biên độ chuyển động. Ba nguồn độc lập cùng khuyên:
   - giới hạn góc quay đầu;
   - không để tay che mặt;
   - tránh trang phục bay;
   - mỗi giai đoạn chỉ một thay đổi trạng thái, và ghi rõ trạng thái nhìn thấy được ở cuối [BÁO CÁO].
6. Gateway muse2api giới hạn **4 ảnh tham chiếu** cho mỗi yêu cầu ảnh (`routes/images.py:26`) trong khi `media.image_gen` nhận tới 10 [CODE]. Đây là nút thắt khi muốn thêm neo theo kiểu CANVAS.

## Nguồn và kỹ thuật

| # | Kỹ thuật | Nguồn | Bằng chứng | Áp vào MuseStudio + muse.ai |
|---|---|---|---|---|
| S1 | Model ảnh vẫn vẽ vật bị phủ định | [arXiv 2611.09304](https://arxiv.org/abs/2611.09304); [NegT2IBench 2610.03084](https://arxiv.org/pdf/2610.03084); [ASU FURI](https://forge.engineering.asu.edu/furiproject/text-to-image-models-do-not-know-how-to-interpret-no/) | Đo trên hơn 450K lượt [ĐÃ ĐỌC abstract]. NegT2IBench: độ chính xác khoảng 14,5% [BÁO CÁO]. FURI: thất bại 60–90% [BÁO CÁO]. Chưa ai kiểm cách viết lại bằng câu khẳng định. | Viết lại contract bằng câu khẳng định ("plain unmarked surfaces"); không nêu tên vật bị cấm trong prompt ảnh. |
| S2 | Ghi phạm vi "lấy gì / không lấy gì" cho từng ảnh; đánh số @ảnh; xếp ảnh theo nhóm Nhân vật / Đạo cụ / Cảnh | [Seedance 2.5 guide (woshipm)](https://www.woshipm.com/ai/6439817.html) | Hướng dẫn chính thức, không có số đo [BÁO CÁO] | Thêm một dòng phạm vi cho mỗi `Image N` trong `reference_prompts.py`. |
| S3 | Nhiều ảnh góc nhìn cùng định nghĩa **một** vật ("成片中始终只有一盏"); ảnh góc nhìn rời ổn định hơn ảnh ghép | như S2 | [BÁO CÁO] | Câu khóa số lượng cho prop; thử cắt ô của sheet. |
| S4 | Mỗi ảnh một việc; nhận diện nêu một lần; một hành động và một chuyển động máy; xem frame ở giây 0, 2, 4, 6; quay đầu 15–30° | [Atlas Cloud, Kling](https://www.atlascloud.ai/blog/tips/kling-4-reference-image-subject-lock) | Kinh nghiệm, tự nhận không phải tài liệu chính thức [ĐÃ ĐỌC] | Lint và QC clip. |
| S5 | Thứ tự tag quyết định ưu tiên; màu ghi bằng HEX; cảnh lưng ghi "face hidden, no facial details"; nền ghi "no characters" | [Vidu blog](https://vidu.com/blog/create-ai-animation-3-characters-1-scene-vidu-multi-reference) | Kinh nghiệm của nhà cung cấp [ĐÃ ĐỌC] | HEX cho tóc và áo trong DNA; luật cho cảnh lưng. |
| S6 | "Ảnh tham chiếu chỉ mang mặt mà nó cho thấy"; không để pose của ảnh lọt vào kết quả, mỗi shot ghi pose mới; model card của Google ghi lỗi nhầm trái/phải | [Runware, Nano Banana](https://runware.ai/docs/models/google-gemini-nano-banana-3/guides/subject-consistency.md) | Có dẫn model card [ĐÃ ĐỌC] | Chọn ảnh theo góc mặt; prompt luôn ghi pose; QC trái/phải. |
| S7 | Chiều cao tương đối: giới hạn ảnh chỉ cho mặt và quần áo, rồi tả chiều cao bằng quan hệ ("đầu cô ấy tới vai anh ấy") | [Google AI forum](https://discuss.ai.google.dev/t/reference-images-keep-faces-consistent-but-ignore-character-size-scale-any-way-to-control-relative-height/176840) | Một người trả lời nói có hiệu quả; ghi chiều cao bằng số thì thất bại [ĐÃ ĐỌC] | Câu chiều cao tương đối từ thước đo của turnaround. |
| S8 | Bộ nhớ thực thể có kế hoạch (nhân vật, địa điểm, trạng thái prop); chọn neo theo ba trường hợp; N=3 ứng viên chọn bằng QA | [CANVAS 2604.13452](https://arxiv.org/html/2604.13452v1) | Có ablation [ĐÃ ĐỌC] | Lấy khung đã duyệt của shot trước cùng set làm neo; N=3 + `frame_qc`. |
| S9 | Ngân hàng bộ nhớ (nhân vật, prop, nền), "tìm lại hoặc sinh mới", sinh trạng thái mới có điều kiện từ ảnh cũ | [VideoMemory 2601.03655](https://arxiv.org/html/2601.03655) | Bỏ bộ nhớ thì độ nhất quán nền giảm 0,72 → 0,28 [ĐÃ ĐỌC] | Sheet cho prop ở từng trạng thái. |
| S10 | Lập lịch shot: sinh trước shot cho nhiều thông tin thực thể nhất, rồi dùng nó làm nguồn tham chiếu | [GroundShot 2606.20799](https://arxiv.org/abs/2606.20799) | Abstract không có số [ĐÃ ĐỌC] | Sinh trước shot rộng hoặc master của cảnh rồi mới tới cận. |
| S11 | Reviewer chú thích lại frame cuối theo 5 trường dope-sheet, so từng trường (ngưỡng 0,8), sửa tối đa 2 vòng | [AnimeAgent 2602.20664](https://arxiv.org/html/2602.20664v1) | Bỏ reviewer: CSD 0,701 → 0,657 [ĐÃ ĐỌC] | QC clip so từng trường với khóa của shot. |
| S12 | Audit & Repair: VLM tìm thuộc tính lệch rồi **sửa cục bộ** thay vì sinh lại | [arXiv 2506.18900](https://arxiv.org/html/2506.18900v1) | [BÁO CÁO] | Nối `frame_qc` → `frame_edit` tự động. |
| S13 | 白模 / greybox render từ máy làm tham chiếu bố cục; dùng khối màu để biểu thị hướng mặt | [flick.art](https://flick.art/zh/blog/blender-ai-filmmaking), [BAAI hub](https://hub.baai.ac.cn/view/57229), [invideo FAQ](https://invideo.io/faq/how-do-you-use-a-blender-blocking-render-as-a-camera/), [woshipm 6452339](https://www.woshipm.com/ai/6452339.html) | Nhiều người thực hành, chưa có đo kiểm [BÁO CÁO] | Render khối từ `set_design` theo máy. |
| S14 | Model chưa tuân theo chữ mô tả góc máy | [SpatialEdit 2604.04911](https://arxiv.org/html/2604.04911) | Sai số góc nhìn: Nano Banana 0,845, Seedream4 0,839 [ĐÃ ĐỌC] | Ủng hộ S13; tả góc máy bằng những gì thấy trong khung, không bằng độ xoay. |
| S15 | Phác thảo thô làm tham chiếu bố cục ("Turn the sketch into…") | [Adobe Firefly + Gemini 3.1](https://www.adobe.com/learn/firefly/web/firefly-photographers-prompting-basics) | Một ví dụ [ĐÃ ĐỌC] | Bản yếu hơn của S13. |
| S16 | Gói tham chiếu tối đa 3 ảnh tĩnh cùng ánh sáng; thêm ràng buộc từng cái một; khung chuyển động ngắn; tránh khăn, áo bay và họa tiết lặp | [WaveSpeed, Seedance 2.0](https://wavespeed.ai/blog/zh-CN/posts/blog-character-consistency-seedance-2-0/) | Tác giả tự báo, 5–8 lần thử [ĐÃ ĐỌC] | Lint trang phục; ngân sách chuyển động. |
| S17 | Mỗi giai đoạn chỉ một thay đổi chính, ghi rõ trạng thái nhìn thấy ở cuối; giữ thuật ngữ máy và dịch ra thay đổi nhìn thấy | như S2 | [BÁO CÁO] | Dòng "End state" trong `task`. |
| S18 | Contact sheet 3×3 hoặc 宫格 cho cả cảnh trong một lần sinh, rồi tái tạo từng ô | [ComfyUI 3x3](https://comfy.org/workflows/6c3fa01b5d73-6c3fa01b5d73/), [LibTV (QQ)](https://news.qq.com/rain/a/20260318A02GIL00), [1Prompt1Story](https://arxiv.org/abs/2501.13554) | Mâu thuẫn: pipeline của Esman thấy sheet 6 ô làm mặt trôi giữa các ô; 即梦 làm theo lệnh dạng lưới không ổn định [CHƯA RÕ] | Chỉ dùng làm tham chiếu ánh sáng và bố cục, không làm khung đầu. |
| S19 | Người thực hành: dựng mặt trước trên nền xám; plate trống; mô tả nhân vật bằng dấu hiệu nhìn thấy, không bằng tên | [Gregory-Esman/ai-film-pipeline](https://raw.githubusercontent.com/Gregory-Esman/ai-film-pipeline/main/CLAUDE.md) | [ĐÃ ĐỌC] | Phần lớn MuseStudio đã có. |
| S20 | Skill cho Muse: chưa có luồng cài chính thức, phải dán SKILL.md vào chat rồi nhờ "remember" | [awesome-muse-skills](https://raw.githubusercontent.com/aicodedecode/awesome-muse-skills/main/README.md) | [ĐÃ ĐỌC] | MuseStudio đã dùng `custom-skills`, cách này mạnh hơn. |

## Top 10

Xếp theo lợi ích kỳ vọng × độ khả thi. Mỗi mục nêu lỗi mục tiêu.

1. **Bỏ phủ định có tên vật trong prompt ảnh (S1).**
   - Lỗi mục tiêu: chữ bịa, mưa dưới mái, sự kiện làm quá.
   - Viết lại image contract thành mô tả khẳng định, ví dụ "every surface is plain and unmarked; walls, boards and screens are blank" và "the area under the roof is dry and still".
   - Trong prompt khung đầu, không nêu vật sẽ xuất hiện sau đó (đoàn tàu), vì luật "chỉ vẽ khoảnh khắc mở đầu" lại phải nhắc tên nó.
   - Chi phí: chỉ sửa chữ, không tốn lượt.
   - Rủi ro: chưa ai đo cách viết khẳng định có tốt hơn, nên cần chạy E1.
2. **Câu phạm vi cho từng ảnh tham chiếu (S2, S4, S6, S7).**
   - Lỗi mục tiêu: chi tiết set thay đổi, trôi nhận diện và tỉ lệ, pose của ảnh lọt sang.
   - Ví dụ:
     - "Image 2 (set view): use only room layout, furniture, light; ignore any person."
     - "Image 3 (face sheet): use only face, hair, outfit; not pose, size or background."
   - Sinh tự động từ `SlotClass` trong `reference_selection.py`.
3. **Neo theo kiểu CANVAS (S8, S10).**
   - Lỗi mục tiêu: chi tiết set thay đổi giữa các shot, trôi nhận diện.
   - Với shot có cú cắt trong cùng set, thêm khung đầu **đã duyệt** của shot trước làm neo bố cục và ánh sáng. Đây là ảnh tham chiếu, không phải khung nối.
   - Sinh trước shot rộng hoặc master của cảnh.
   - Cần đo trước khi nâng trần 4 ảnh ở gateway lên 6–8, vì Vidu và Seedance đều khuyên dùng ít ảnh.
4. **N=3 ứng viên khung đầu, chọn bằng `frame_qc` (S8).**
   - Lỗi mục tiêu: mọi lỗi tĩnh.
   - CANVAS cho thấy lợi ích bão hòa ở N=3.
   - Đổi lại, số lượt ảnh tăng gấp 3. Chỉ bật cho shot có checklist dài: nhiều prop hoặc nhiều nhân vật.
5. **Ngân sách chuyển động và dòng trạng thái cuối trong `task` video (S4, S16, S17).**
   - Lỗi mục tiêu: tóc và áo đổi trong clip, sự kiện làm quá.
   - Thêm các dòng sau:
     - "Head turns stay under 20°."
     - "Hands never cross the face."
     - "One action."
     - "At the end the frame shows: <trạng thái>."
   - Thêm lint cho trang phục bay hoặc họa tiết lặp ở nhân vật chính.
6. **Ảnh bố cục greybox theo máy (S13, S14).**
   - Lỗi mục tiêu: góc máy, cỡ cảnh, hướng màn hình, mặt bị lật bên.
   - Render khối thô từ `set_design`: tường, đồ lớn, và hình nhân bằng khối màu với mặt trước khác màu.
   - Gắn kèm câu "use only camera position, framing and where things stand; ignore grey material".
   - Chi phí: cần một renderer nhỏ (Pillow chiếu phối cảnh, hoặc three.js headless). Lợi ích có thể lớn nhất cho máy quay, nhưng hiện chỉ có kinh nghiệm thực hành làm bằng chứng.
7. **Cắt đúng ô sheet theo góc mặt của shot (S3, S6).**
   - Lỗi mục tiêu: mặt bị lật bên, trôi nhận diện.
   - Gửi ô `left_three_quarter` đã cắt thay cho cả face sheet; giữ ảnh turnaround cho quần áo.
   - Không tốn lượt sinh sheet mới.
8. **Khóa số lượng prop bằng câu "một vật, nhiều góc" (S3).**
   - Lỗi mục tiêu: prop biến mất hoặc nhân đôi.
   - Ví dụ: "Image 4 shows the one and only red umbrella; exactly one red umbrella is in the frame, in Mai's left hand".
   - `prop_states.py` đã biết holder nên sinh câu này rẻ.
9. **QC clip so từng trường và sửa cục bộ (S11, S12).**
   - Lỗi mục tiêu: trôi trong clip, chi tiết set thay đổi.
   - Chú thích lại frame ở giây 0, 2, 4 và frame cuối theo các trường: nhân vật, trang phục, prop, set, máy. So từng trường với khóa của shot.
   - Với khung đầu: lỗi cục bộ thì chuyển cho `frame_edit` thay vì sinh lại cả khung.
10. **Câu chiều cao tương đối và màu HEX (S5, S7).**
    - Lỗi mục tiêu: tỉ lệ cơ thể, màu tóc và áo trôi.
    - Từ thước đo của turnaround, sinh câu như "Mai's head reaches Ken's chin".
    - DNA lưu màu HEX cho tóc và áo chính, và đưa vào prompt cạnh tên màu.

## Ba thí nghiệm đề xuất

Theo memory "verify on fresh generations": chạy trên một project mới được nhân bản, chỉ chấm frame mới sinh. Mỗi nhánh chạy tuần tự. Skill muse.ai có phạm vi toàn tài khoản, nên phải đổi skill giữa hai nhánh và ghi lại phiên bản skill đã dùng.

### E1. Contract khẳng định và contract phủ định (12 ảnh)

- **Giả thuyết:** viết contract bằng câu khẳng định và không nêu tên vật bị cấm sẽ giảm chữ bịa và thời tiết sai chỗ.
- **Shot thử:**
  - phố có mặt tiền cửa hàng;
  - sân ga có mái lúc trời mưa;
  - lớp học có bảng.
- **Cách chạy:** 2 nhánh × 3 shot × 2 lần.
  - Nhánh A: contract hiện tại.
  - Nhánh B: contract khẳng định, và prompt shot bỏ tên vật chỉ xuất hiện sau khoảnh khắc mở đầu.
- **Chấm:** đếm vùng có chữ hoặc ký tự không được yêu cầu, và vùng mưa hoặc ướt dưới mái.
- **Đạt khi:**
  - tổng lỗi của B ≤ một nửa của A, và B ít hơn A ít nhất 3 lỗi;
  - `frame_qc` của B không tệ hơn ở các mục khác (người thừa, prop).

### E2. Ô sheet theo góc mặt và câu phạm vi, so với cả sheet (12 ảnh)

- **Giả thuyết:** gửi ô đã cắt đúng góc mặt, kèm câu "use only face, hair, outfit", sẽ giảm mặt bị lật bên và trôi nhận diện, mà không làm hỏng trang phục.
- **Shot thử:** 6 shot, gồm 3 shot ba phần tư trái và 3 shot nghiêng phải, có 2 nhân vật.
- **Cách chạy:**
  - Nhánh A: face sheet nguyên.
  - Nhánh B: ô đã cắt cộng dòng phạm vi.
  - Turnaround giữ nguyên ở cả hai nhánh.
- **Chấm:**
  - mặt có quay đúng bên không;
  - mặt, tóc và áo có khớp DNA không (`frame_qc` identity group).
- **Đạt khi:**
  - lỗi lật bên của B = 0/6 và ≤ của A;
  - điểm nhận diện của B ≥ A;
  - lỗi áo và tóc không tăng.

### E3. Ngân sách chuyển động và trạng thái cuối trong video (8 video)

- **Giả thuyết:** thêm dòng trạng thái cuối, giới hạn quay đầu dưới 20°, tay không che mặt và chỉ một hành động sẽ giảm tóc và áo đổi trong clip, cùng sự kiện làm quá.
- **Shot thử:** 4 shot đã từng lỗi, lấy từ `docs/evidence/muse2api` (tóc đổi màu, "đèn xa" thành đoàn tàu, cử chỉ thừa).
- **Cách chạy:** 2 nhánh × 4 shot, dùng cùng khung đầu.
- **Chấm:** trích frame ở giây 0, 2, 4 và frame cuối (`clip_sampling`), đếm lỗi trôi và lỗi làm quá.
- **Đạt khi:**
  - tổng lỗi của B ≤ A − 3;
  - B không có shot nào kém A;
  - chuyển động vẫn đúng hành động được yêu cầu, tức là không đứng im hoàn toàn.

Nếu E2 đạt, thí nghiệm tiếp theo nên là **neo kiểu CANVAS cho chi tiết set** (top 3): 4 shot cắt trong một set × 2 nhánh, có và không có khung đã duyệt của shot trước kèm câu phạm vi, tổng 8 ảnh. Chấm 5 mốc của set.

## Không áp dụng

- **Higgsfield Soul ID, LoRA, IP-Adapter, InstantID, Midjourney `--oref/--ow`:** cần huấn luyện hoặc tham số trọng số tham chiếu. muse.ai không có các tham số này.
- **StoryDiffusion, ConsiStory, 1Prompt1Story (IPCA), FilmWeaver, MultiShotMaster, DCDM:** can thiệp attention, RoPE hoặc cache trong model, hoặc phải huấn luyện. Chỉ phần "gộp nhiều shot vào một ngữ cảnh" chuyển được thành ý tưởng contact sheet (S18), và bằng chứng của nó đang mâu thuẫn.
- **Depth map và ControlNet (NVIDIA 3D-guided blueprint):** `media.image_gen` không nhận depth. Greybox chỉ dùng được như ảnh tham chiếu thường, nên kém chính xác hơn.
- **Tính năng sinh đa shot gốc (Kling 3.0 storyboard, Vidu Q3 reference, Seedance @video tham chiếu chuyển động, Runway Act-Two):** `media.generate_video` không có tham số shot list, video tham chiếu, khung cuối, seed hay thời lượng.
- **Đánh giá bằng DINOv2, CLIP hoặc LightGlue như trong các paper:** chạy cục bộ được, nhưng Refrain (2611.27806) cảnh báo CLIP và DINO lẫn chuyển cảnh hợp lệ với trôi style. Giữ QC bằng VLM theo checklist, và chỉ dùng embedding như tín hiệu phụ [BÁO CÁO].
- **Dán SKILL.md vào chat rồi nhờ "remember" (S20):** yếu hơn `custom-skills` với `include_in_prompt`, mà MuseStudio đã đo là hiệu quả.
- **Skill "导演" trên woshipm (6508758):** không có repo và không có số đo. Chỉ lấy ý "skill phải dám phản biện trước khi sinh", và `script_logic` đã làm việc này.
