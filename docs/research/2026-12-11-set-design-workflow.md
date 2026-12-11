# Học quy trình "phim trường" của CineART cho MuseStudio (2026-12-11)

Bản này đề xuất cách đưa quy trình giữ bối cảnh nhất quán của CineART vào MuseStudio, gồm cả backend và luồng màn hình. Chỉ học **quy trình**, không học model: CineART chạy Seedance 2.0, còn MuseStudio vẫn dùng muse.ai.

Trạng thái:
- **P0 đã chạy và đạt** (2026-12-11, 22 lượt sinh ảnh; [bằng chứng](../evidence/muse2api/2026-12-11-set-design-p0.md)). Kết quả và những điều chỉnh thiết kế nằm ở mục 9.
- **P1 + P2 đã commit (`01cfec6`), P3 đã commit (`1abbdda`), P4 đã viết code.** P2 gồm các endpoint `/locations/{code}/set`, job `set_plan`/`set_view`, slot `set_view`, câu máy quay và lint `SET_CAMERA_BEHIND`. Xem `docs/ARCHITECTURE.md`, mục Reference images.
- P2–P4 chờ người dùng xem kết quả P0.

Người dùng đã chọn (2026-12-11): stage Bối cảnh riêng; làm P0 + P1 trước; sơ đồ kiểu 3D cắt ngang, nhìn thẳng từ trên xuống.

Mức tin cậy: **[ĐÃ XEM]** là thấy trực tiếp trong video, **[THÔNG CÁO]** là lời công ty tự nói, **[CODE]** là đã đọc code MuseStudio, **[GIẢ THUYẾT]** là chưa đo.

## 1. CineART làm gì

Nguồn:
- Reel "Một mẹo giúp kiểm soát tính nhất quán của bối cảnh khi làm video AI" (Facebook, 128 giây; đã tải về và đọc từng khung hình).
- Thông cáo ra mắt ngày 2026-03-25 của Thiên Ngu Số Khoa (天娱数科).
- Tin tích hợp Seedance 2.0 tháng 4/2026.

| # | Bước | Chi tiết | Tin cậy |
|---|---|---|---|
| 1 | **Kho tài sản** (资产中心) | Các tab Nhân vật, **Phim trường AI** (AI片场), Đạo cụ, Sản phẩm, Diễn viên. "Định nghĩa một lần, dùng lại toàn bộ phim", gọi trong prompt bằng `@`. | [ĐÃ XEM] + [THÔNG CÁO] |
| 2 | **Sơ đồ phim trường** | Một câu lệnh ("tạo sơ đồ phân bố không gian hoàn chỉnh của căn hộ") sinh ra ảnh 3D cắt ngang, nhìn từ trên, không có chữ. | [ĐÃ XEM] |
| 3 | **Đặt máy quay trên sơ đồ** | Nhấp vào sơ đồ để đặt máy, kéo để chỉnh hướng, bấm "Sinh" để ra ảnh góc nhìn từ chỗ đó. Góc ngược thì đặt thêm một máy đối diện; góc từ trên xuống hoặc từ dưới lên thì thêm mô tả. | [ĐÃ XEM] |
| 4 | **Không đưa sơ đồ vào video** | Video nói rõ: dùng thẳng ảnh sơ đồ thì "mất chi tiết nền, rối góc quay". Sơ đồ chỉ để sinh ảnh góc nhìn. | [ĐÃ XEM] |
| 5 | **Mỗi phòng một ảnh góc nhìn** | Ảnh góc nhìn được `@` vào prompt phân cảnh. | [ĐÃ XEM] |
| 6 | **Prompt bối cảnh có cấu trúc** | Xem mục 1.1. | [ĐÃ XEM] |
| 7 | **Trợ lý biên kịch AI** | Viết prompt chuyển động máy theo từng giây kèm hành động và cảm xúc. | [ĐÃ XEM] |
| 8 | **Xem trước phân cảnh** (分镜预览) | Phác thảo đen trắng có mốc giờ, cỡ cảnh, chuyển động máy và mô tả từng giây. Sửa prompt rồi xem lại, chưa tốn điểm sinh video. | [ĐÃ XEM] |
| 9 | Bảng phân cảnh, dựng thô, lồng tiếng | "Kịch → tập → cảnh → phân cảnh"; chế độ khung đầu hoặc khung đầu + cuối; "dùng khung cuối của phân cảnh trước". | [THÔNG CÁO] |

### 1.1 Prompt bối cảnh của CineART (dịch từ màn hình)

> Căn hộ gỗ ấm ban ngày, **thống nhất ánh sáng tự nhiên ~5500K, mọi phòng cùng nhiệt độ màu**. Lấy **@Phim trường 1 – góc máy mặc định làm bản đồ mặt bằng duy nhất**. Hành lang giữa chạy Đông–Tây, là trục nối duy nhất, cửa mọi phòng đều mở ra hành lang này, **vị trí cửa cố định, không được trôi**. **Lấy hướng người mẹ quay mặt về phía Đông làm chuẩn**:
> - Phía Bắc (tay trái), từ Tây sang Đông: bếp không cửa…, rồi cửa phòng ngủ chính (đóng suốt);
> - Phía Nam (tay phải): …
>
> **Trái/phải luôn theo góc nhìn của người mẹ. Ảnh tham chiếu các phòng chỉ là từ điển chất liệu và màu nội thất, không cung cấp vị trí máy, không đại diện cho một shot riêng.**

Có bốn kỹ thuật dùng được với mọi model:
1. Một **bản đồ duy nhất**.
2. **La bàn neo theo hướng nhìn của nhân vật**.
3. **Khóa vị trí cửa** và dùng **một dòng ánh sáng chung**.
4. **Nói rõ vai trò của từng ảnh tham chiếu**.

## 2. MuseStudio đang có gì [CODE]

| Kỹ thuật CineART | MuseStudio hôm nay | Khoảng trống |
|---|---|---|
| Kho tài sản | Story Bible có `character / location / style / prop`. Nhân vật có stage riêng ("Nhân vật & DNA"); bối cảnh và đạo cụ chỉ là panel nhỏ bên phải stage Kịch bản (`story-bible-panel.tsx`). | Bối cảnh chưa có chỗ làm việc riêng. Chưa có ô nhập `@` có gợi ý (composer chỉ có gợi ý `@nhân-vật`/`#bối-cảnh` từ shot). |
| Sơ đồ phim trường | Không có. `immutable_traits` của bối cảnh là đoạn văn mô tả bố cục. MuseFlow `[SET] Bố cục` đã cho viết theo hướng la bàn. | Thiếu hoàn toàn. |
| Máy quay trên sơ đồ | Không có. Shot có `shot_size`, `camera_angle`, `camera_motion`, `composition`, `screen_direction`, nhưng không có vị trí máy, hướng máy hay tiêu cự (`domain.py:268-296`). UI không hiện `camera_angle`. | Thiếu hoàn toàn. |
| Ảnh góc nhìn cho từng máy | Location sheet chỉ có **một** ảnh "wide establishing view" (`reference_prompts.py:164-171`), và downstream chỉ dùng ảnh đầu tiên (`shot_context.py:522`). Scene master phải đánh dấu tay và phải có khung đầu trước khi chạy batch. | Chỉ một góc, nên shot ngược không có chỗ dựa. |
| Vai trò từng ảnh tham chiếu | Chỉ ảnh style (`STYLE_REFERENCE_NOTE`) và khung master (`MASTER_FRAME_NOTE`) có câu giải thích. Location sheet được gửi **không kèm ghi chú gì**. Nhân vật và đạo cụ chỉ có câu chung "as in the attached reference images" (`reference_prompts.py:384-386`). | Thiếu, và sửa rất rẻ. |
| La bàn neo theo nhân vật | `set_logic_issues` kiểm trái/phải theo màn hình (`shot_logic.py:204-236`); không có hướng nhìn của nhân vật. | Thiếu. |
| Một dòng ánh sáng chung | Có `lighting_rule` của bối cảnh, nhưng ánh sáng riêng của shot **thay thế** nó (`reference_prompts.py:317-321`). | Ánh sáng dễ lệch giữa các shot cùng bối cảnh. |
| Chuyển động máy theo từng giây | Motion prompt v6 tả máy bằng **một câu**. Mốc thời gian chỉ có trong beat hành động (`0–2s …`). | Thiếu, nhưng xem mục 3. |
| Xem trước phân cảnh | Khung đầu (ảnh màu) đã có trước khi sinh video, kèm QC khung đầu. Bố cục Storyboard là lưới thẻ shot. | Đã có tương đương; chỉ thiếu cách hiển thị. |

## 3. Không nên chép

- **Một shot liền đi qua 5 phòng.** Đã đo trên muse.ai: một lần sinh tối đa 10 giây; hai shot trong một lần sinh 10 giây luôn bị cắt ở giây 2–3; chữ trong prompt không điều khiển được tốc độ hay quãng đẩy máy (xem [nghiên cứu 2026-12-10](2026-12-10-muse-open-source-upgrade.md)). Kiểu shot liền của CineART dựa vào Seedance 2.0.
- **Phác thảo đen trắng riêng.** Ở muse.ai, một ảnh phác thảo tốn quota y như một khung đầu màu, mà khung đầu màu của MuseStudio đã đóng vai trò xem trước. Chỉ học **cách trình bày**: mốc giờ, cỡ cảnh, chuyển động máy hiện ngay trên thẻ storyboard.
- **Trợ lý biên kịch AI trong trang.** MuseStudio đã có skill Gemini viết kịch bản MuseFlow và phần duyệt logic kịch bản.

## 4. Quy trình đề xuất

```
Kịch bản ──► Nhân vật ──► Bối cảnh (MỚI) ─────────────────────► Shot ──► Dựng ──► Xuất
                          1. Sơ đồ mặt bằng (sinh từ [SET] Bố cục)
                          2. Đặt máy C1..Cn trên sơ đồ
                          3. Sinh + duyệt ảnh góc nhìn cho từng máy (plate trống, không người)
                          4. Khóa: la bàn, cửa, dòng ánh sáng
                                                      Shot gắn máy Cx ──► khung đầu dùng ảnh Cx
```

Ba quy tắc lõi:
1. **Sơ đồ là nguồn sự thật duy nhất về không gian** nhưng **không bao giờ được gửi cho model video**. Nó chỉ dùng để sinh ảnh góc nhìn và để người dùng nhìn.
2. **Mỗi shot gắn đúng một máy quay của bối cảnh.** Ô bối cảnh khi chọn ảnh tham chiếu cho khung đầu sẽ dùng **ảnh góc nhìn của máy đó** thay cho location sheet chung.
3. **Mọi ảnh tham chiếu gửi đi đều kèm một câu vai trò**, ví dụ: "Image 2 is the set view from camera C2: keep walls, doors, windows and furniture positions; it shows no people". Dòng ánh sáng của bối cảnh được giữ nguyên văn; ánh sáng riêng của shot chỉ được **thêm vào**, không thay thế.

## 5. Luồng màn hình

### 5.1 Thanh stage

Hiện tại: Kịch bản · Nhân vật & DNA · Shot · Dựng · Xuất.

Đề xuất: **Kịch bản · Nhân vật · Bối cảnh · Shot · Dựng · Xuất**. Stage mới dùng module `set-design`, URL `/projects/:id/set-design?set=<code>&cam=<id>`. URL cũ giữ nguyên.

Phương án khác: gộp Nhân vật và Bối cảnh thành một stage "Tài sản" có tab, giống Kho tài sản của CineART. Phương án này giữ 5 stage nhưng phải làm lại khung trang Character DNA. Câu hỏi mở 1.

### 5.2 Stage Bối cảnh (mới)

Theo ngôn ngữ cinematic hiện tại: panel kính nổi, rail trái, sân khấu giữa, inspector phải, dải ảnh và composer dưới.

```
┌ Kịch bản · Nhân vật · [Bối cảnh] · Shot · Dựng · Xuất ─────────────── ⌘K  ● Hàng đợi ┐
│┌ Bối cảnh ──┐ ┌──────────────── Sơ đồ mặt bằng ─────────────────┐ ┌ Inspector ────────┐│
││▣ CĂN HỘ    │ │   ┌────────┬──────┬────────┐                     │ │ [Bối cảnh] [Máy C2]││
││  sơ đồ ✓   │ │   │ trẻ em │ bếp  │ ngủ    │      N               │ │ Bố cục (la bàn)    ││
││  4 máy·3 ✓ │ │   ├────────┴──┬───┴────────┤      ▲               │ │  Bắc: bếp, ngủ…    ││
││▢ QUÁN CÀ   │ │   │ khách  ◉C1 │ tắm │ sách  │                     │ │ Cửa: cố định ✓     ││
││  thiếu sơ đồ│ │   │   ◢C2      │     │  C3◣  │                     │ │ Ánh sáng (nguyên   ││
││            │ │   └────────────┴─────┴───────┘                     │ │  văn): 5500K…      ││
││            │ │  Nhấp để đặt máy · kéo vòng để xoay · ⌫ xoá          │ │ Shot dùng: 12      ││
│└────────────┘ └──────────────────────────────────────────────────────┘ └───────────────────┘│
│┌ Ảnh góc nhìn ─────────────────────────────────────────────────────────────────────────┐│
││ [C1 ✓ duyệt] [C2 ✓] [C3 ⟳ đang sinh] [C4 ⚠ chưa sinh]                [Sinh 1 ảnh/máy]  ││
│└───────────────────────────────────────────────────────────────────────────────────────┘│
│┌ Composer: "Sinh lại sơ đồ: bỏ ban công, thêm kệ giày cạnh cửa chính"         [Sinh] ┐ │
```

- **Rail trái:** các bối cảnh của Story Bible, mỗi bối cảnh có chip mức sẵn sàng: có sơ đồ chưa, số máy, số ảnh góc nhìn đã duyệt, số shot dùng.
- **Sân khấu giữa:** ảnh sơ đồ cùng lớp SVG phủ lên trên. Mỗi máy là chấm có số, mũi tên hướng và hình nón tầm nhìn. Nhấp để thêm máy, kéo để di chuyển, kéo vòng để xoay. Dùng được bằng bàn phím: phím mũi tên dời máy, `[`/`]` xoay. Khi chưa có sơ đồ: nút "Sinh sơ đồ từ mô tả bố cục" (tốn quota, phải xác nhận như mọi hành động tốn quota khác).
- **Inspector phải**, hai tab:
  - **Bối cảnh:** bố cục theo la bàn, ghi chú cửa cố định, dòng ánh sáng nguyên văn, giờ trong ngày.
  - **Máy Cx:** tên máy, độ cao (ngang mắt, cao, thấp), tiêu cự (rộng, thường, tele), câu hướng nhìn tự sinh (ví dụ: "đứng góc tây nam phòng khách, nhìn về đông bắc, thấy hành lang"), danh sách shot dùng máy này, nút sinh lại, duyệt hoặc bỏ ảnh góc nhìn.
- **Dải ảnh góc nhìn:** đây chính là "set sheet". Mỗi máy có ảnh đã duyệt, đang sinh hoặc chưa sinh. Có so sánh A/B như TakeStrip.
- **Composer:** sửa sơ đồ hoặc ảnh góc nhìn bằng lời.

### 5.3 Thay đổi ở stage Shot

- **Inspector → tab Chi tiết:** thêm khối "Máy quay" gồm sơ đồ thu nhỏ (máy của shot được tô sáng) và ô chọn `C1…Cn` hoặc "Tự động" (chọn theo cỡ cảnh và ý đồ shot). Hiện thêm `camera_angle`, trường đang bị ẩn.
- **Inspector → tab Prompt:** danh sách ảnh tham chiếu ghi **số thứ tự và vai trò** đúng như prompt gửi đi ("Ảnh 1 · Phong cách", "Ảnh 2 · Góc máy C2 — chỉ bố cục", "Ảnh 3 · Lan — nhận diện").
- **Storyboard (`?layout=board`):** mỗi nhóm cảnh có một sơ đồ nhỏ đánh dấu máy của các shot trong cảnh. Thẻ shot có nhãn máy (`C2`), mốc giờ, cỡ cảnh và chuyển động máy, giống thẻ phân cảnh của CineART.
- **Hộp thoại sinh khung đầu hàng loạt:** thêm bước kiểm sẵn sàng: "3 shot chưa gắn máy · bối cảnh QUÁN CÀ chưa có sơ đồ". Không chặn cứng, nhưng phải xác nhận mới chạy tiếp.

### 5.4 Thay đổi ở các stage khác

- **Kịch bản:** thẻ bối cảnh trong Story Bible có nút "Mở phim trường". Sau khi nhập kịch bản, gợi ý bước tiếp: Kịch bản → Nhân vật → Bối cảnh → Shot.
- **Tổng quan → "Cần bạn":** thêm dòng "Bối cảnh X chưa có ảnh góc nhìn cho N shot".
- **⌘K:** nhảy tới bối cảnh hoặc máy.

## 6. Backend

- **Lưu trữ (đã làm ở P2, thay cho migration 0023 dự kiến):** giống Character DNA, không thêm bảng.
  - Bối cảnh: `mutable_attributes["set"]` của mục bối cảnh, gồm các bức tường theo la bàn, sơ đồ và tối đa 12 máy quay.
  - Shot: máy quay được gắn nằm ở `shot_state.set_camera`.

  Nhờ vậy, nhân bản và khôi phục backup dùng lại cơ chế remap asset sẵn có, còn upsert Story Bible được chặn sửa thẳng khoá `set` như với khoá `dna`.
- **Loại ảnh mới trong `reference_prompts.py`:**
  - `floor_plan`: mặt bằng **chiếu thẳng đứng 90°**, bỏ mái, cắt tường cùng độ cao, cùng tỷ lệ, không người, không chữ; vùng không rõ thì để trống, không bịa (học từ skill mở "场景俯视布局").
  - `set_view`: lấy sơ đồ làm ảnh tham chiếu, cộng mô tả bố cục giữ nguyên văn, cộng câu vị trí và hướng máy suy từ `x`, `y`, `yaw` ra la bàn, cộng độ cao và tiêu cự; ra plate trống không người.
  - Ảnh góc nhìn đầu tiên được duyệt sẽ làm tham chiếu cấu trúc và chất liệu cho các máy sau, nhưng **không lấy theo khung hình** của nó.
- **API (đã làm ở P2)**, tất cả dưới tiền tố `/api/v1/projects/{id}/locations/{code}/set`:
  - `GET` đọc phim trường; `PUT /walls` ghi bố cục;
  - `POST /floor-plan` sinh sơ đồ;
  - `POST /cameras`, `PATCH /cameras/{camera_id}` (gồm cả duyệt ảnh), `DELETE /cameras/{camera_id}`;
  - `POST /cameras/{camera_id}/view` sinh ảnh góc nhìn.

  Ngoài ra `PATCH /shots/{id}` nhận thêm `set_camera_id` và `camera_angle`. Job sinh ảnh dùng lại `ReferenceImageService`, với hai target kind mới `set_plan` và `set_view`.
- **Chọn ảnh tham chiếu (`reference_selection.py`):** slot `set_view`. Thứ tự cho ô bối cảnh: ảnh góc nhìn **đã duyệt** của máy được gắn → scene master → location sheet. Nhánh B của P0 không dùng master khi đã có ảnh góc nhìn, và đạt 5/5.
- **Prompt (`reference_prompts.py`, `prompt_compiler.py`):**
  - Câu vai trò cho **mọi** slot.
  - Dòng ánh sáng nguyên văn, ánh sáng của shot nối thêm vào sau.
  - Câu neo la bàn theo hướng nhìn của nhân vật khi shot có máy.
- **Lint:**
  - **Đã làm ở P2:** `SET_CAMERA_BEHIND`, cảnh báo khi câu bố cục hoặc phần mở đầu của shot nhắc tới một vật chỉ nằm sau lưng máy.
  - **Chưa làm (P5):** cảnh báo hai shot liên tiếp cùng cảnh mà máy ở hai phía của trục hành động (nhảy trục 180°).
- **MuseFlow (sau):** `[SET]` thêm `Máy: C1 tây nam → đông bắc | ngang mắt | rộng`; shot thêm `Máy: C1`. Cập nhật skill viết kịch bản và skill Gemini theo.

## 7. Lộ trình

| Phase | Nội dung | Có UI? | Điều kiện để qua |
|---|---|---|---|
| **P0 – Thí nghiệm** (quota đã được duyệt trước) — **ĐÃ ĐẠT** | Trên **project nhân bản** có một bối cảnh 2–3 phòng: (a) sinh sơ đồ từ bố cục; (b) sinh 3–4 ảnh góc nhìn từ sơ đồ; (c) sinh khung đầu cho 4–6 shot dùng ảnh góc nhìn. Chỉ chấm các khung **mới sinh**, theo cửa, cửa sổ, đồ đạc và hướng ánh sáng. | Không | Ảnh góc nhìn khớp sơ đồ (cửa và đồ lớn đúng chỗ) ở ≥3/4 máy, và khung đầu giữ được bối cảnh tốt hơn location sheet đơn. Nếu trượt: chuyển sang phương án dự phòng "nhiều góc sinh từ ảnh góc nhìn đầu tiên", không dùng sơ đồ. |
| **P1 – Prompt** | Câu vai trò cho mọi ảnh tham chiếu; giữ dòng ánh sáng của bối cảnh; câu ghi chú cho location sheet. Không đổi schema. | Không | Test của prompt compiler; P0 hoặc một lượt sinh nhỏ cho thấy không xấu đi. |
| **P2 – Dữ liệu và API** — **ĐÃ LÀM (chưa commit)** | Lưu phim trường trong mục bối cảnh (không migration), CRUD bức tường và máy quay, job sơ đồ và ảnh góc nhìn, `set_camera_id`, slot `set_view`. Câu máy quay dùng cho khung đầu, QC và prompt video. Lint `SET_CAMERA_BEHIND`. | Không | Test orchestrator (20 test mới), e2e ARQ, `check_openapi`, test web. |
| **P3 – Stage Bối cảnh** — **ĐÃ LÀM (chưa commit)** | Module `set-design`: rail, canvas đặt máy, inspector, dải ảnh góc nhìn, composer; i18n vi/en. | Có | `scripts/test.sh web`, test canvas (thêm/kéo/xoay/bàn phím), e2e viewport 1440/1280/768/390. |
| **P4 – Nối vào stage Shot** — **ĐÃ LÀM (chưa commit)** | Ô chọn máy, sơ đồ nhỏ, vai trò ảnh tham chiếu, storyboard theo máy, kiểm sẵn sàng trước batch, dòng "Cần bạn". | Có | Test component, e2e luồng Bối cảnh → Shot → khung đầu, kiểm trên trình duyệt thật. |
| P5 – Tuỳ chọn | MuseFlow `Máy:`; lint nhảy trục; thử chuyển động máy theo từng giây (độ tin thấp với muse.ai). | — | Theo kết quả P0–P4. |

P1 độc lập, làm trước được và rẻ nhất. P2–P4 chỉ làm sau khi P0 qua.

## 8. Quyết định của người dùng (2026-12-11)

1. Stage **Bối cảnh riêng**, tức 6 stage. Không gộp thành "Tài sản".
2. Làm **P0 + P1 trước**. P0 chạy trên hai bản nhân bản của Conan v4.
3. Sơ đồ kiểu **3D cắt ngang, chiếu thẳng đứng**.

## 9. Kết quả P0 và điều chỉnh thiết kế

Bằng chứng đầy đủ: [2026-12-11-set-design-p0.md](../evidence/muse2api/2026-12-11-set-design-p0.md).

| Bước | Kết quả |
|---|---|
| Sơ đồ từ ảnh bối cảnh + bố cục từng bức tường | 1/1 dùng được, đúng vị trí mọi tường và đồ vật. |
| Ảnh góc nhìn: gửi sơ đồ **kèm** ảnh bối cảnh cũ | 1/4. Model chép lại góc của ảnh cũ. |
| Ảnh góc nhìn: **chỉ** sơ đồ + câu "trước mặt / trái / phải / sau lưng là tường nào" | 3/3 đúng hướng, cùng một căn phòng. |
| Chỉ có câu, không sơ đồ | Đúng hướng nhưng ra một phòng khác. |
| Chỉ có sơ đồ, không câu | Đúng chất liệu nhưng sai không gian. |
| Khung đầu nhánh A (cách hiện tại: khung master) | 5/5 nhất quán nhưng **đều nhìn về hướng Bắc**; shot ở cửa không bao giờ thấy cửa. |
| Khung đầu nhánh B, bố cục cũ viết theo trái/phải màn hình | 3/5. Hai shot quay ngược bị chữ "cửa ở sau lưng máy" kéo về hướng Bắc. |
| Khung đầu nhánh B, bố cục theo la bàn + câu máy quay | 5/5 đúng góc máy được gắn. |

Điều chỉnh thiết kế (thay cho các chỗ tương ứng ở mục 4–6):

1. **Bố cục bối cảnh lưu theo từng bức tường** (Bắc, Đông, Nam, Tây và các góc), không viết "trái/phải màn hình" hay "sau lưng máy". `location_sets` có thêm trường `walls` (JSON). Inspector của stage Bối cảnh có trình sửa theo từng tường, đặt cạnh sơ đồ.
2. **Câu máy quay tự sinh** từ hướng máy và `walls`: "Camera Cx stands … and looks SOUTH: straight ahead is the SOUTH wall: …; on the screen-left is the EAST wall: …; behind the camera, not visible: …". Câu này đi vào cả prompt ảnh góc nhìn lẫn prompt khung đầu của mọi shot gắn máy đó, thay cho dòng `Setting` viết theo màn hình.
3. **Ảnh góc nhìn chỉ gửi sơ đồ** (cùng ảnh style). Không gửi kèm ảnh góc nhìn khác hay location sheet cũ.
4. **Lint mới:** câu bố cục của shot nhắc tới một vật mà theo máy được gắn thì vật đó nằm sau lưng máy (ví dụ: Kogoro "quay về phía bàn" trong khi ở C2 cái bàn sau lưng máy).
5. **MuseFlow `[SET]`** nên chuyển sang viết theo từng tường. Cần cập nhật skill viết kịch bản và skill Gemini (phase P5).
