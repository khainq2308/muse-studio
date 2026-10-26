# Kiến trúc Frontend chuẩn cho `apps/studio-web`

Tài liệu này là **chuẩn bắt buộc** cho mọi thay đổi trong `apps/studio-web`, áp dụng cho mọi coding agent (Claude, Gemini, Codex, người) làm việc trong repo. Nó cụ thể hoá — không thay thế — hợp đồng chung trong `AGENTS.md` và kiến trúc tổng thể trong `docs/ARCHITECTURE.md`. Các lựa chọn nền tảng được ghi thành ADR-006 và ADR-007 trong `docs/DECISIONS.md`.

Bối cảnh: backend (M1–M7) hiện đã có các API phục vụ các luồng chính, trong khi frontend từng chỉ là một file `App.tsx` placeholder và nhiều bản giao diện sinh tự động (hand-rolled CSS, không thư viện component/icon, tự chế data-fetching, contracts viết tay trôi khỏi API thật, hiển thị JSON thô thay cho media). Lưu ý theo kỷ luật bằng chứng của `AGENTS.md`: "có endpoint" không đồng nghĩa "capability đã được kiểm chứng" — từng capability vẫn phải được xác minh theo OpenAPI, implementation và test tương ứng (xem `docs/MUSE2API_CAPABILITY_MATRIX.md`). Tài liệu này khoá các quyết định để tình trạng của frontend không lặp lại.

## Trạng thái triển khai hiện tại

Bảng này là nguồn trạng thái duy nhất cho các artifact frontend. Mỗi PR Phase 0/1/2/3/4 phải cập nhật bảng dựa trên file, test và CI thực tế; không suy ra trạng thái từ việc tài liệu đã mô tả thiết kế.

| Hạng mục | Trạng thái ở revision hiện tại | Điều kiện đổi trạng thái |
|---|---|---|
| Chuẩn kiến trúc frontend | Đã đặc tả; chưa đồng nghĩa runtime đã được viết lại | Kiểm chứng các artifact trong PR phase tương ứng |
| Foundation frontend (dependencies, lockfile, client, router, theme, lint) | Đã triển khai trong PR #49; theme dark-first + chuyển theme, font Geist, utility `glass`, `AmbientBackdrop` và mức chữ 12px thêm ở redesign R0 (ADR-011); app shell dạng thanh đảo, ⌘K, drawer hàng đợi và menu phiên ở R1; CI của nhánh phải xanh trước khi merge | Build, typecheck, lint, unit test và browser smoke chạy trên dependency đã khóa |
| Xuất OpenAPI/snapshot/kiểm tra sai lệch | Đã triển khai và merge ở PR #52; kiểm tra snapshot/schema chạy trong CI và có lệnh local | Giữ exporter + generated schema byte-for-byte đồng bộ với route/model, kiểm tra CI và local đều đạt |
| Typed backend routes | Đã merge PR #56–#59; tất cả router đã có response contract hoặc disposition rõ ràng | CI kiểm tra 13 router; OpenAPI audit còn 0 generic/missing success-response schemas và 0 JSON contract gaps |
| Generated frontend API consumers | Đã merge ở PR #60; query parameter names/types được suy từ OpenAPI cùng Queue Monitor (commit a6c6fbd) | `apiGet` suy response và query type từ operation; type tests bảo vệ route, enum query, tên query và path parameters; không khai báo response interface song song |
| Frontend product feature UI | Trạng thái từng module/stage nằm ở bảng "Trạng thái theo tính năng" ngay bên dưới (một dòng cho mỗi module/stage, kèm bằng chứng và giới hạn). Tóm tắt: mọi module đã có UI nối vào API thật; bằng chứng UI gần như hoàn toàn là Vitest + Playwright với API mock, ngoại lệ duy nhất là lượt chạy stack thật ngày 2026-10-23 (xem "Lịch sử bằng chứng") | Đổi trạng thái một dòng chỉ khi có bằng chứng tương ứng; M4 vẫn partial đến khi worker/API enqueue được xác minh end-to-end |
| Browser smoke / e2e | Playwright chỉ chạy Chromium (`devices["Desktop Chrome"]`) trên Vite production preview, API được mock bằng `page.route()` trong `e2e/support/studio-mocks.ts`. 12 spec trong `apps/studio-web/e2e/`: `deep-link`, `dialog-position`, `i18n`, `production-modules`, `queue-needs-input`, `script-studio`, `shot-board-generation`, `shot-board-takes`, `shot-board`, `ui-aspect-ratios`, `ui-viewports`, `workspace-navigation`. Ngoài ra `scripts/test_nginx_prod.sh` chạy smoke trên production Nginx image với một orchestrator mock cô lập | Playwright xác minh deep link, hành vi theo tác vụ của từng stage và hình học (không tràn ngang, hộp thoại căn giữa) trên API mock; Nginx smoke kiểm tra SPA fallback, `/healthz` proxy và giữ nguyên đường dẫn `/api/`. Kết quả của lần chạy gần nhất: xem CI, tài liệu này không ghi số liệu pass/fail. Không spec nào chạy với orchestrator/provider thật |

### Trạng thái theo tính năng

Định nghĩa "xong" dùng cho bảng này gồm bốn tiêu chí: (1) API thật tồn tại và được dùng, (2) logic thật (không giả lập), (3) UI được nối vào API đó, (4) có test. Nhãn:

- **HOÀN THÀNH:** đủ bốn tiêu chí và đã có bằng chứng chạy trên trình duyệt với backend thật. Hiện chưa dòng nào được gán nhãn này, vì chưa có hạng mục nào được kiểm theo cách đó ngoài lượt chạy Shot Board ngày 2026-10-23 (provider `mock`).
- **GẦN XONG:** đủ bốn tiêu chí; thiếu bằng chứng trình duyệt + backend thật (hoặc provider thật) cho phần còn lại.
- **MỘT PHẦN:** thiếu ít nhất một tiêu chí hoặc còn phần chức năng trong phạm vi chưa làm/chỉ là metadata.
- **MOCK-STUB:** kết quả hiển thị do mô phỏng, không phải kết quả thật.
- **CHƯA BẮT ĐẦU:** chưa có code.

Trừ khi ghi khác, "bằng chứng" là file test có thật trong repo tại revision làm việc hiện tại (đường dẫn tính từ `apps/studio-web/src/` hoặc `apps/studio-web/e2e/`) và "xem CI" nghĩa là kết quả chạy không được ghi ở đây. Nhãn "UI mock" nghĩa là test chạy với fetch stub (Vitest) hoặc `page.route()` (Playwright), không có orchestrator thật phía sau.

| Hạng mục | Trạng thái | Bằng chứng thực tế | Giới hạn trung thực |
|---|---|---|---|
| **Kịch bản** (`script-studio`): nhập kịch bản, review/áp dụng `ScriptRevision`, Story Bible CRUD, upload ảnh tham chiếu, xuất danh sách shot JSON/CSV | GẦN XONG | `features/script-studio/pages/script-studio-page.integration.test.tsx`, `script-document.test.ts`, `attention.test.ts`, `import-empty-outline.test.tsx`, `app/script-studio-url.integration.test.tsx`; `e2e/script-studio.spec.ts` (UI mock) | Chưa chạy trình duyệt với backend thật. Backend không lưu tiêu đề cảnh nên tên cảnh được suy từ `location_code` của shot đầu cảnh; chip "đã áp dụng" không ghi số revision vì backend không đánh dấu revision hiện hành (xem §5.9) |
| **Shot**: Tập trung, Storyboard, so sánh A/B, composer, chọn take, gắn cờ continuity (`shot-board`) | GẦN XONG | `features/shot-board/components/shot-workspace.test.tsx`, `shot-rail.test.tsx`, `pages/shot-board-takes.integration.test.tsx` (gồm so sánh A/B và chọn take), `pages/shot-board-page.integration.test.tsx`, `composer-draft-store.test.ts`, `shot-labels.test.ts`, `queue-status.test.ts`, `generation-settings-store.test.ts`; `app/shot-board-url.integration.test.tsx`; `e2e/shot-board.spec.ts`, `shot-board-takes.spec.ts`, `shot-board-generation.spec.ts`, `ui-aspect-ratios.spec.ts`, `dialog-position.spec.ts`. Một lượt Chromium với stack local thật (provider `mock`) ngày 2026-10-23 cho phần duyệt take: xem "Lịch sử bằng chứng" | Lượt chạy thật dùng provider `mock`, không phải video của provider thật. Các thay đổi sau lượt đó (composer draft, roving tabindex, Escape đóng workspace, click-to-load video, giới hạn 4 fetch đồng thời) chỉ có Vitest/jsdom và Playwright mock. Ô composer chỉ `PATCH` action của shot (backend không nhận chỉ dẫn riêng cho từng take). `shot_size`/`camera_motion` là `string` tự do trong schema nên bản dịch chỉ phủ các giá trị phổ biến, giá trị lạ hiện nguyên văn |
| **Sinh hàng loạt và "Thử lại shot lỗi"** (`batch-launch-panel`, `retry-failed-dialog`) | GẦN XONG | `features/shot-board/components/batch-launch-panel.test.tsx`, `retry-failed-dialog.test.tsx`, `pages/shot-board-page.integration.test.tsx` (UI mock). Backend: `POST /api/v1/projects/{project_id}/batch/retry-failed` trong `apps/orchestrator/muse_orchestrator/api/batch.py` | Chưa chạy với backend/provider thật. Endpoint retry-failed không nhận body, chỉ nhận query tùy chọn `connection_id` và `model_id` (áp dụng cho mọi shot được retry); studio-web luôn gửi cả hai từ generation settings. Trả `{retried_count, new_task_ids}`: UI không biết số shot bị bỏ qua/chặn; 422 `retry_precondition_failed` nghĩa là chưa tạo task nào, 422 `retry_partially_applied` nghĩa là một phần task đã được tạo. Hộp thoại xác nhận bị khoá khi thiếu model hoặc output không phải video. Chỉ có test với API mock (frontend) và `apps/orchestrator/tests/test_retry_failed_model_contract.py` (backend) |
| **Dựng** (`timeline-editor`): kho take, viewer clip, sắp xếp/trim/transition/gap/xoá clip, lưu qua `custom_clips` | MỘT PHẦN | `features/timeline-editor/clip-draft.test.ts`, `pages/timeline-editor-page.test.tsx`, `api.test.tsx`, `timecode.test.ts`; `e2e/production-modules.spec.ts`, `ui-aspect-ratios.spec.ts` (UI mock) | Lane NHẠC chỉ là metadata (văn bản UI nói rõ "không render vào MP4") và không gắn được file nhạc; lane phụ đề hiển thị metadata; đường playhead chỉ đánh dấu clip đang chọn (vị trí = thời điểm bắt đầu clip), không phát; nút "Phát" tải cả video nguồn chưa cắt (không có preview đã trim trước khi export); audio clip (volume/fade) không được backend render; trim chỉ qua ô nhập trong inspector, không có tay kéo cạnh clip |
| **Xuất** (`deliver`): preset theo tỉ lệ, preflight "Sẽ có / Không có", poll job, xem trước MP4, tải xuống, huỷ export | GẦN XONG | `features/timeline-editor/pages/deliver-page.test.tsx`, `api.test.tsx`; `shared/take-media.test.tsx`; UI mock. Backend: `apps/orchestrator/tests/test_export_cancel.py` (gồm tiến trình FFmpeg thật), các test render FFmpeg trong suite orchestrator | Chưa chạy trình duyệt với backend/FFmpeg thật. Preflight chỉ còn liệt kê `clip_audio` và `audio_tracks` là chưa render (title card và phụ đề đã được render, xem `docs/ARCHITECTURE.md`). Huỷ export giữa chừng: xem §5.6 và ADR-013 (tiến trình FFmpeg mồ côi nếu worker bị kill cứng) |
| **Workflow canvas: đồ thị, layout, dry-run** (`workflow-canvas`) | GẦN XONG | `features/workflow-canvas/pages/workflow-canvas-page.test.tsx`, `components/flow-model.test.ts`; `e2e/production-modules.spec.ts` (UI mock). Backend: `GET`/`POST` workflow, `PUT` graph, `PATCH` layout, `POST .../runs` | Graph và layout được lưu ở backend và tải lại tự động; lịch sử run chỉ nằm trong phiên trình duyệt. Chưa chạy với backend thật |
| **Workflow canvas: thực thi node** | MOCK-STUB | `apps/orchestrator/muse_orchestrator/application/workflow_service.py`; badge mô phỏng trong `workflow-canvas-page.tsx` | Chạy `full`/`from_here`/`downstream` chỉ ghi `NodeExecution` giả lập (`output_refs.status = "simulated"`, `placeholder: true`), không gọi hàng đợi sinh media (xem M3 trong `docs/IMPLEMENTATION_PLAN.md`) |
| **Hàng đợi** (`queue-monitor`) và **drawer hàng đợi** (pill ở shell) | GẦN XONG | `features/queue-monitor/**/*.test.*` (6 file, gồm `awaiting-input-alert.test.tsx`), `app/shell/queue-control.test.tsx`, `entities/task/digest.test.ts`; `e2e/queue-needs-input.spec.ts` (UI mock). Hạ tầng worker: job CI `arq-e2e` và lượt chạy tay có provider thật trong `docs/evidence/m4/2026-10-23-real-arq-worker.md` | Các bằng chứng worker ở trên kiểm API + worker, không kiểm UI Queue Monitor. Chưa có worker thật trên PostgreSQL và chưa kiểm crash/restart giữa task (xem M4) |
| **Kết nối** (`connections`): connection, account pool, test/health | GẦN XONG | `features/connections/pages/connections-page.test.tsx` (UI mock); trạng thái provider thật ở `docs/MUSE2API_CAPABILITY_MATRIX.md` | Việc "test connection" thành công không đồng nghĩa capability đã được kiểm chứng (xem ma trận capability). Provider `mock` bị từ chối ngoài môi trường development trừ khi `ALLOW_MOCK_PROVIDER=true` (ADR-012) |
| **Dự án / Cài đặt dự án** (`projects`, `settings`) | GẦN XONG | `features/projects/pages/projects-page.test.tsx`, `project-settings-page.test.tsx`; `e2e/production-modules.spec.ts` (UI mock) | Nhân bản project chỉ sao chép thiết lập (không Story Bible/shot/asset). Chưa chạy với backend thật |
| **Hệ thống** (`system-ops`): metrics, restore backup, quét/dọn orphan, xoá asset theo ID, log | GẦN XONG | `features/system-ops/pages/system-ops-pages.test.tsx`, `format.test.ts`; `e2e/production-modules.spec.ts` (UI mock) | Dọn orphan quét media root của mọi project và chỉ bật xoá thật sau dry-run; chưa có bằng chứng vận hành thật cho accounts/proxy/cleanup end-to-end (xem M7) |
| **Tổng quan + Next Best Action** (`workspace-overview`) | GẦN XONG | `features/workspace-overview/progress.test.ts`, `attention.test.ts`, `attention-inbox.test.tsx`, `pages/overview-page.test.tsx`; `e2e/workspace-navigation.spec.ts` (UI mock) | Backend không có endpoint tóm tắt project nên mỗi thẻ tốn một `GET /shots`; tiến độ chỉ tính cho 4 project gần nhất; `updated_at` không tăng khi shot/take đổi |
| **Command palette** (⌘K) | GẦN XONG | `app/shell/command-palette.test.tsx`, `palette-filter.test.ts`; `e2e/dialog-position.spec.ts` kiểm vị trí hộp thoại | Không lệnh nào gọi API tốn quota. Vị trí/hoạt ảnh chỉ được kiểm bởi spec Playwright trên mock, kết quả: xem CI |
| **Theme + i18n** (dark mặc định, VI/EN) | GẦN XONG | `styles/theme-contrast.test.ts`, `lib/i18n/parity.test.ts`, `formatters.test.ts`, `lib/stores/theme-store.test.ts`, `components/shared/theme-switcher.test.tsx`; `e2e/i18n.spec.ts` | Tương phản token được tính từ giá trị trong `globals.css`, không đo trên trang đã render. Tài liệu này không ghi nhận việc xem lại ảnh chụp trực quan cho các thay đổi gần nhất |

### Giới hạn đã biết

- **Bằng chứng UI:** toàn bộ test UI dùng API mock, trừ lượt chạy tay ngày 2026-10-23. Chưa có video của provider thật phát được trong UI Studio; trình duyệt chỉ được kiểm trên Chromium.
- **Thực thi workflow là giả lập** (xem dòng "thực thi node" ở bảng trên).
- **Đổi admin token làm mount lại workspace Shot:** query của danh sách shot có `sessionVersion` trong key, nên sau khi đổi token trạng thái `isPending` của `QueryState` thay nội dung bằng màn hình loading và workspace mount lại. Bản nháp composer được giữ (nằm trong `composer-draft-store.ts`) nhưng bản nháp của form cờ continuity đang mở sẽ mất. Đây là kết luận từ việc đọc code, chưa có test riêng.
- **Không ảo hoá danh sách:** rail và storyboard render một nút cho mỗi shot, dùng `content-visibility: auto` (`cv-auto`) và chỉ tải thumbnail khi gần viewport (tối đa 4 request cùng lúc). Ghi chú trong `shot-rail.tsx` ước tính khoảng 1,5 nghìn DOM node cho 100 shot và khuyến nghị bổ sung ảo hoá khi vượt khoảng 300 shot; đó là ước lượng, chưa được đo.
- **Nhãn kích cỡ/chuyển động camera:** `shot_size` và `camera_motion` là `string` tự do trong schema nên `features/shot-board/shot-labels.ts` chỉ dịch các giá trị đã biết.
- **Provider mock:** bị từ chối ở ngoài development trừ khi `ALLOW_MOCK_PROVIDER=true` (ADR-012), nên UI có thể nhận 403 `mock_provider_disabled` khi tạo/test connection `mock` ở môi trường production. Mọi đường từ chối mock trả cùng envelope `{detail, category: "mock_provider_disabled", retryable: false}` (status theo từng đường: 403 tạo/test connection; 422 enqueue, batch launch, retry-failed, flag-continuity), nên client phải phân nhánh theo `category`. **Frontend hiện chưa phân nhánh theo category này**: `ApiError` mang `category`/`retryable` nhưng UI chỉ hiển thị thông điệp lỗi thường (không có hướng dẫn riêng cho mock bị tắt). Đã xác nhận bằng `grep` không có tham chiếu `mock_provider_disabled` trong `apps/studio-web/src`.
- **Chưa kiểm trong trình duyệt thật:** mọi hành vi mới của mục 5.10 (hộp thoại căn giữa, hoạt ảnh, click-to-load video, giới hạn fetch, Escape/IME, leave guard, tải xuống có tiến độ, tự reload khi chunk lỗi) chỉ có test Vitest/jsdom, trừ các spec Playwright mô tả ở đó và các quan sát thủ công ngày 2026-10-26 ghi ở "Lịch sử bằng chứng". Vẫn **chưa** kiểm trong trình duyệt thật: hoạt ảnh sheet/popover/dropdown, hiển thị vòng focus, `AspectStage` ở viewer của Shot cho mọi tỉ lệ ngoài những gì `ui-aspect-ratios.spec.ts` khẳng định, và hiệu ứng shimmer. Kết quả của toàn bộ suite Playwright: xem CI.
- **Rủi ro còn lại đã biết:** (1) auto-enqueue frame-chain (`resolve_frame_chain_generation_config` trong `services/generation_queue.py`) dùng lại model của take upstream khi người vận hành chọn connection mới chưa có lịch sử; đây là hành vi cố ý, có test (`apps/orchestrator/tests/test_m5_batch_and_continuity.py`) và cùng loại vấn đề với retry-failed (model id gắn với gateway) nhưng quy tắc "chỉ dùng lại model trên cùng connection" **không** áp dụng cho đường này. (2) Idempotency key đổi với task mock loại ảnh bỏ `model_id` (xem `docs/OPERATIONS.md`): replay một request cũ có thể tạo task mock mới thay vì trả task cũ. (3) Đổi admin token vẫn làm mất form cờ continuity đang mở (đã xác nhận lại trong code: key của `useProjectShots` chứa `sessionVersion`, không có `placeholderData`, nên `QueryState` hiện loading và workspace mount lại). (4) Huỷ export sau khi worker bị kill cứng có thể để lại tiến trình FFmpeg hoặc file dở, chỉ được dọn bởi orphan cleanup trong khi hàng job vẫn là `canceled` (xem M6 trong `docs/IMPLEMENTATION_PLAN.md`).

### Lịch sử bằng chứng

- **2026-10-26, quan sát thủ công về lớp hộp thoại và chiều cao app shell (do coordinator ghi nhận, chưa có artifact trong `docs/evidence/`):** (a) `e2e/dialog-position.spec.ts` được chạy trên bản keyframe cũ và **fail 6/6** (độ lệch tâm 179–512 px), rồi **pass** sau khi sửa keyframe theo quy tắc ở 5.10. (b) `--app-chrome-h` đo trong Chromium ở 1280×800, 1440×900 và 1920×1080 đều bằng 140 px và `document.scrollHeight == innerHeight` (trước đó tràn khoảng 20 px ở cao 800 px). (c) Spec "Escape in the A/B compare and the flag form keeps the shot workspace open" (`e2e/shot-board-takes.spec.ts`) tồn tại như một **bảo vệ hồi quy**; lỗi nghi ngờ ban đầu **không tái hiện được**, nên đừng coi spec này là bằng chứng đã sửa một lỗi. (d) Race huỷ-export so với thành công trên PostgreSQL 16 được chạy tay một lần (2 test trong `apps/orchestrator/tests/test_postgres_integration.py`), chưa có bằng chứng từ CI; xem `docs/TEST_STRATEGY.md`. Không có kết quả pass/fail nào khác được ghi ở đây.
- **2026-10-23, Shot Board take review trên stack local thật:** Chromium (script Playwright chạy tay, không nằm trong `e2e/`) với uvicorn API + ARQ worker thật + Redis + SQLite, connection provider `mock`, không dùng provider tính phí. Quan sát: danh sách take với thumbnail frame có xác thực (blob URL); so sánh A/B hai take thật; chọn take 2 trỏ lại Shot 2 nối frame (UI liệt kê shot đó, backend đặt nó về `not_started` trên frame mới); gắn cờ continuity kèm regenerate tạo task `tsk_82db1ed740` (priority 80) được worker hoàn thành thành take mới; không có lỗi API. Bằng chứng do coordinator thu thập; chưa có artifact tương ứng trong `docs/evidence/` (thư mục đó chỉ có `m4/` và `muse2api/`). Chưa kiểm phát video của provider thật (muse.ai).
- **2026-10-23, worker thật:** xem `docs/evidence/m4/2026-10-23-real-arq-worker.md` (job CI `arq-e2e` và lượt chạy tay có tài khoản muse.ai thật); không lặp lại ở đây.
- Ngữ nghĩa idempotency, `force_retry` và `created_new` đã có ở mục 5.4; hành vi "kết quả không chắc chắn" của flag + regenerate (backend lưu cờ trước rồi mới enqueue với `force_retry`, nên lỗi mạng/timeout/5xx/422 sau khi cờ đã lưu được báo là outcome unknown, không mời thử lại) nằm ở `features/shot-board/components/continuity-flag-form.tsx` và `pages/shot-board-takes.integration.test.tsx`.
- Ràng buộc validation clip của Dựng bám theo backend: effective duration tối thiểu 0,1 s, transition tối đa 5 s và ngắn hơn hai clip kề, không dissolve qua gap, gap 0 hoặc từ 0,1 s (`features/timeline-editor/clip-draft.ts`).

## Local development API routing

In the development Compose stack, the browser must call the Studio Web origin (`VITE_ORCHESTRATOR_URL=.`). Vite then proxies `/api/*` and `/healthz` from inside the `studio-web` container to `ORCHESTRATOR_PROXY_TARGET`, whose Compose default is `http://orchestrator-api:8000`. Do not set the browser-facing base URL to `http://localhost:8000` in Docker: `localhost` would refer to the user's browser machine and would bypass the same-origin proxy. Outside Compose, Vite defaults the upstream target to `http://127.0.0.1:8000`.

The Vite dev and preview servers bind to loopback (`DEV_SERVER_HOST = "127.0.0.1"` in `vite.config.ts`, port 5173 with `strictPort`) because they proxy an admin API. Only the development Compose container passes `--host 0.0.0.0`, and Compose publishes that port on the host's `127.0.0.1` only. Do not change the default to a LAN-reachable address. The orchestrator's development Host/Origin guards (see `docs/ARCHITECTURE.md`) expect the UI at `http://localhost:5173` or `http://127.0.0.1:5173`.

## 1. Nguyên tắc nền tảng

1. **Media-first.** MuseStudio là studio sản xuất video: shot, take và asset phải được hiển thị bằng media thật (frame, video preview) chứ không phải bằng văn bản mô tả hay JSON thô.
2. **Type-safe từ đầu đến cuối.** Mọi kiểu dữ liệu trao đổi với backend phải suy ra từ OpenAPI schema của chính backend. Không tồn tại nguồn type thứ hai do người/agent viết tay.
3. **Server state và client state là hai thứ khác nhau.** Server state đi qua TanStack Query; client state thuần UI đi qua Zustand. Không trộn lẫn, không sao chép server data vào store.
4. **Mọi thứ bản build cần phải nằm trong `apps/studio-web`.** Đây là build context của cả hai Dockerfile của studio-web; import ra ngoài thư mục này là phá build (xem mục 6).
5. **Chỉ dùng endpoint có thật.** Trước khi viết một lời gọi API, đối chiếu OpenAPI schema (`/openapi.json` của orchestrator) hoặc router tương ứng trong `apps/orchestrator`. Cấm đoán đường dẫn từ trí nhớ hoặc từ tài liệu mô tả.

## 2. Stack chuẩn

| Hạng mục | Lựa chọn | Ghi chú |
|---|---|---|
| Framework | React 18 + TypeScript (strict) + Vite | Đã có sẵn; giữ nguyên, chưa nâng React 19. |
| Điều hướng / URL state | **TanStack Router** (v1) | Project đang chọn và module hiện tại nằm trên URL (`/projects/:projectId/<module>`); công cụ cấp workspace có route riêng (`/`, `/projects`, `/connections`, `/system`) — xem mục 5.9, deep-link được và sống sót qua reload; không giữ các thông tin này chỉ trong store. |
| CSS / design system | **Tailwind CSS v4** + **shadcn/ui** (trên Radix primitives) | Theme bằng CSS variables của shadcn. **Dark là theme mặc định** (ADR-011); người dùng chuyển System/Dark/Light bằng `ThemeSwitcher`, lựa chọn lưu ở `localStorage` qua `lib/theme/storage.ts`. Vùng preview media luôn nền đen (`bg-media-well`) ở cả hai theme. |
| Icons | **lucide-react** | Nguồn icon duy nhất. Cấm dùng emoji làm icon, cấm nhúng SVG rời tự vẽ cho các khái niệm đã có trong Lucide. |
| Server state / data fetching | **TanStack Query v5** | Query, mutation, polling (`refetchInterval`), invalidate theo query key. |
| Client state | **Zustand v5** | Trạng thái UI thuần (panel mở/đóng, lựa chọn tạm thời) và admin token trong bộ nhớ. Dữ liệu đã có trên URL hoặc ở server thì không sao chép vào store. |
| Forms | **react-hook-form** + **zod** | Schema validate suy từ generated types khi có thể. |
| Workflow canvas | **@xyflow/react** v12 (React Flow) | Bắt buộc cho module workflow-canvas (M3); node/edge là component typed. |
| Kéo–thả | **dnd-kit** | Sắp xếp shot trên board, clip trên timeline. |
| Bảng / danh sách dài | TanStack Table / @tanstack/react-virtual | Chỉ thêm khi một màn hình thực sự cần. |
| Test | **Vitest** + Testing Library (môi trường jsdom) + **Playwright** | Thực tế: test component/hook dùng fetch stub (`vi.stubGlobal("fetch", ...)`) và Playwright mock API bằng `page.route()` trong `e2e/support/studio-mocks.ts`. `msw` có trong `devDependencies` nhưng không có file nào import nó, và `openapi-msw` không phải dependency: handler mock không được sinh từ snapshot OpenAPI, nên không có gì ngăn mock trôi khỏi schema ngoài type của generated schema. Xem mục 7. |
| Lint / format | ESLint + Prettier cho frontend | ESLint chặn raw `fetch`/browser storage và các alias import vi phạm layering; AST-based boundary checker kiểm tra import tĩnh/động, cross-layer/cross-feature imports, import ra ngoài `src/`, raw fetch/storage và JSON dump trong `<pre>`. Mọi feature mới phải giữ các rule này trong CI. |
| Lockfile | `package-lock.json` | Bắt buộc commit; cài đặt trong CI/Docker bằng `npm ci`. Cấm sửa lockfile bằng tay (theo `AGENTS.md`). |

Thư viện ngoài danh sách này chỉ được thêm khi có nhu cầu cụ thể của một feature và được nêu lý do trong PR. Không thêm thư viện "để dành".

## 3. Contracts: sinh tự động từ OpenAPI — cấm viết tay

- Nguồn sự thật duy nhất cho API types là OpenAPI schema của orchestrator. Schema được xuất offline bởi `scripts/export_openapi.py` vào `apps/orchestrator/openapi.json`; script import đối tượng FastAPI app nhưng không chạy lifespan nên không cần DB/Redis. Exporter và snapshot được giới thiệu ở PR #52.
- `npm run gen:api` đọc snapshot đã commit và tạo `src/lib/api/schema.d.ts`; CLI `openapi-typescript@7.13.0` đã được khóa trong `devDependencies` và `package-lock.json`, không cài tạm qua `npx`:

  ```bash
  npm run gen:api   # openapi-typescript ../orchestrator/openapi.json -> src/lib/api/schema.d.ts
  ```

  File sinh ra có header "generated — do not edit", không bao giờ sửa tay. PR thay đổi hành vi API ở backend phải kèm snapshot và file generated đã cập nhật (hoặc ghi rõ vì sao chưa cần).
- **CI chống drift là bắt buộc** (thêm ở Phase 0): một step chạy script export offline và snapshot được bổ sung ở Phase 0 cùng `gen:api`, rồi `git diff --exit-code` trên cả snapshot lẫn `schema.d.ts`. Thiếu cơ chế này thì quy tắc trên chỉ là lời hứa.
- Điều kiện tiên quyết ở backend: FastAPI chỉ sinh type tốt khi route khai báo `response_model`. **Phase 0c phải audit toàn bộ router**, không chỉ queue/batch/workflows: gồm pipeline (shots, Story Bible, import script), queue, batch/takes, workflows, timeline/export và các router còn lại. Dùng `python3 scripts/audit_openapi_responses.py` để tạo danh sách response schema còn tổng quát từ snapshot hiện tại; không đóng đinh số liệu audit cũ vì source thay đổi theo từng PR. Mỗi endpoint chưa typed phải được ghi rõ và là blocker cho feature tiêu thụ endpoint đó; không được dùng `Record<string, unknown>` như một cách né contract gap.
- Mọi response/request type trong features lấy từ `components['schemas'][...]` của generated schema. **Cấm** dùng `Record<string, unknown>` làm kiểu response trong features, và cấm định nghĩa interface payload/response song song trong file service.
- `packages/contracts` đã được xóa ở PR #60 sau khi rà soát toàn bộ file TypeScript/JavaScript: không còn import/reference từ consumer và bốn union cũ (`ShotApprovalState`, `ShotGenerationState`, `NodeExecutionState`, `ConnectionHealthState`) đã có schema generated tương ứng. Không tạo lại package này hoặc thêm type API viết tay. Lý do: package nằm ngoài Docker build context của studio-web và nội dung viết tay từng trôi khỏi API thật. ADR-007 ghi lại phương án bị loại là nới Docker build context lên root monorepo.

## 4. Cấu trúc thư mục chuẩn

```text
apps/studio-web/src/
  main.tsx
  app/                  # App shell: providers, route composition, shared layout and navigation
    app-shell.tsx         # Floating top island + Outlet + command palette
    shell/                # Island parts: stage/workspace nav, project switcher, queue pill +
                          #   drawer, session menu, ⌘K; read shared entity queries only
    router.tsx
    project-module-route.tsx
  components/
    ui/                 # Component shadcn/ui (sinh bằng shadcn CLI, chỉnh sửa tối thiểu)
    shared/             # Component dùng chung không gắn domain: QueryState, TakeMedia, AspectStage,
                        # AmbientBackdrop, ConfirmActionDialog (modal), LeaveGuardDialog +
                        # useLeaveGuard, PageHeader, ResourceCard, ThemeSwitcher, LanguageSwitcher.
                        # Badge trạng thái shot và TakeCompare nằm trong features/shot-board.
  entities/
    project/            # Mỗi entity gồm: api.ts (query/mutation hooks DÙNG CHUNG),
    connection/         #   badge/status mapping, type rút từ generated schema.
    shot/               # Đây là nơi duy nhất chứa hook dữ liệu dùng chung giữa
    task/               #   nhiều feature (vd connections, projects, shots).
    export/             # Lịch sử export của project (dùng chung Deliver và Tổng quan)
    system/
  features/
    admin-session/
      components/
        admin-token-form.tsx
    api-status/
      components/
        api-status-badge.tsx
      use-api-status.ts
    workspace-overview/  # Overview cấp workspace: project gần đây + bước tiếp theo
      progress.ts         # Suy tiến độ/bước tiếp theo/poster từ ProjectShotOut (hàm thuần)
      attention.ts        # Danh sách "Cần bạn" từ shot, task và connection (hàm thuần)
      pages/
        overview-page.tsx
      components/
        overview-hero.tsx
        attention-inbox.tsx
        project-progress-card.tsx
    projects/
    connections/
    script-studio/
    shot-board/
      api.ts            # Query/mutation hooks của feature; không gọi fetch trực tiếp
      components/       # UI con chỉ thuộc shot-board
      pages/            # Component cấp route
      index.ts          # Public surface của feature
    workflow-canvas/
    queue-monitor/
    timeline-editor/
    system-ops/
  lib/
    keyboard.ts         # Predicate cho phím tắt: editable/overlay/media target, IME
    lazy-with-retry.ts  # React.lazy chịu được chunk lỗi sau khi deploy
    media/              # use-asset-media, fetch-limiter, use-in-view, use-object-url, aspect
    api/
      client.ts         # HTTP transport duy nhất được phép gọi fetch
      errors.ts         # Shared HTTP/auth error classification and messages
      schema.d.ts       # OpenAPI-generated; không sửa tay
      queryKeys.ts      # Query keys dùng thống nhất
    stores/             # Zustand stores (session, theme, open-overlay)
    utils.ts            # cn() và helpers thuần
  styles/
    globals.css         # Tailwind entry + theme tokens duy nhất
```

Cách chia trách nhiệm:

- `lib/api/client.ts` là lớp transport dùng chung: base URL, header xác thực, query params, `AbortSignal`, chuẩn hoá lỗi và tải file có xác thực. Nó không chứa logic nghiệp vụ của riêng domain.
- `features/<feature>/api.ts` chứa các TanStack Query hooks và mutation của đúng feature; các hooks gọi `lib/api/client.ts`, không gọi `fetch` trực tiếp.
- `entities/<entity>/api.ts` chỉ dành cho query/mutation hooks được dùng thật sự bởi từ hai feature trở lên. Không chuyển mọi request vào một service tổng hợp hoặc tạo entity chỉ để gom file.
- `components/ui/` chứa primitive UI không biết domain; `components/shared/` chứa component tái sử dụng nhưng vẫn nhận props đã typed. Phần ghép state/domain vào giao diện nằm ở feature.
- `app/app-shell.tsx` chỉ chứa layout dùng chung, token form và health badge với `<Outlet />`; không gọi query dữ liệu projects/connections.
- `features/workspace-overview/pages/overview-page.tsx` là trang đầu của workspace: compose `useProjects`, `useConnections` và `projectShotsQueryOptions` (`entities/shot`) để hiển thị tối đa 4 project cập nhật gần nhất kèm tiến độ shot và **một** bước tiếp theo do `progress.ts` suy ra từ field thật (`generation_state`, `selected_take_id`, `lint_report`). Backend không có endpoint tóm tắt project nên mỗi thẻ tốn một `GET /projects/{id}/shots`; không tạo/sửa project hay connection tại đây (việc đó ở `/projects` và `/connections`).
- Lỗi 401/403 được phân loại trong `lib/api/errors.ts`; lỗi hiển thị ở resource phát sinh, không chuyển thành trạng thái xác thực toàn cục của shell.
- Không tạo `src/services/` như một lớp monolithic API client. Cũng không tự dựng `useAsyncData`/`usePolling`; dùng TanStack Query để quản lý cache, hủy request, invalidate và polling.

Quy tắc phụ thuộc:

- Chỉ `lib/api` được gọi `fetch`. Component và hook trong features/entities không tự gọi mạng.
- Hook dữ liệu dùng chung (cần ở từ hai feature trở lên — ví dụ danh sách connections cho queue-monitor và shot-board, danh sách projects cho project selector) đặt ở `entities/<entity>/api.ts`. Hook chỉ một feature dùng thì ở trong feature đó.
- Features **không import lẫn nhau**; chúng compose từ `entities/`, `components/shared/` và được lắp ở `app/`.
- `entities/` không import `features/`; `components/ui` không import features, entities hay `lib/api`.
- Alias đường dẫn chỉ nội bộ app: `@/` trỏ tới `src/`. Cấm mọi import dạng `../../` ra khỏi `apps/studio-web`.

Ánh xạ feature ↔ milestone của backend:

| Feature | Milestone | Phạm vi |
|---|---|---|
| `projects` | M1 | CRUD project, duplicate, revisions, chọn project (qua URL) |
| `connections` | M1 | Connections + account pool + test/health |
| `script-studio` | M2 | Import kịch bản, xem trước & áp dụng bản nháp `ScriptRevision`, Story Bible |
| `shot-board` | M2 + M5 | Shot board, duyệt take A/B, batch launch, compare-takes, flag continuity |
| `workflow-canvas` | M3 | DAG canvas, runs, approve manual gate |
| `queue-monitor` | M4 + M5 | Hàng đợi generation task, step/pause/resume/cancel, takes theo shot |
| `timeline-editor` | M6 | Assemble timeline, export job + polling + tải MP4 |
| `system-ops` | M7 | Backups (tạo/list/tải/restore), quét & dọn orphan, metrics, diagnostics |

Cơ chế thực thi (thiết lập ở Phase 0, không dựa vào tự giác): ESLint dùng `no-restricted-globals` để chặn truy cập trực tiếp tới `fetch` và browser storage. Script [AST boundary checker](../apps/studio-web/scripts/check_frontend_boundaries.mjs) kiểm tra import tĩnh/động, alias `@/` và `src/`, import ra ngoài `src/` (bao gồm `@muse-studio/contracts`), phân lớp entities/features/UI primitives, truy cập raw fetch/storage và JSON dump trong `<pre>`. Vì checker chạy trên AST nên comment/string không bị coi là hành vi thực thi. Các quy tắc chưa máy móc hoá được (hard-code hex, JSON dump biến thể) thuộc checklist review của PR và Definition of Done ở mục 7.

## 5. Quy tắc triển khai theo lớp

### 5.1 API client & data fetching

- HTTP client (`lib/api/client.ts`) chịu trách nhiệm: gắn header `X-Studio-Admin-Token` (lấy từ store), chuẩn hoá lỗi thành `ApiError` gồm `status: number`, `detail: unknown`, `category?: string`, `retryable?: boolean`; backend có thể trả `detail` dạng string, object hoặc array (ví dụ lỗi validation 422). Giữ nguyên các field backend thực sự cung cấp, không ép mọi `detail` thành string và không log nội dung nhạy cảm. Client hỗ trợ huỷ bằng `AbortSignal` của TanStack Query và tải file có auth qua blob + object URL (nhớ `revokeObjectURL`). `apiGet` suy response, query parameter names và query enum values từ generated OpenAPI ở thời điểm biên dịch. `apiPost` suy successful JSON response, request body, path parameter names và query parameters từ generated OpenAPI operation; caller không khai báo response generic. `apiPut`, `apiPatch` và `apiDelete` vẫn là transport primitives generic và phải dùng generated request/response schemas ở nơi gọi. Đây là kiểm tra thời điểm biên dịch, không phải runtime validation. `apiRequest<T>` không xác thực payload JSON khi chạy. Backend response-model/OpenAPI drift checks và test vẫn là gate; chỉ thêm runtime validator khi feature có yêu cầu rõ ràng.
- Mọi request có timeout: `DEFAULT_REQUEST_TIMEOUT_MS` = 20 giây cho request JSON; `LONG_REQUEST_TIMEOUT_MS` = 10 phút cho body `FormData`/`Blob` (upload asset, restore backup); với `downloadFile`, mốc 10 phút chỉ giới hạn thời gian chờ response headers, còn phần body stream dưới timeout nhàn rỗi `DOWNLOAD_IDLE_TIMEOUT_MS` = 60 giây được đặt lại mỗi khi nhận một chunk (link chậm vẫn tải xong file lớn, kết nối đứng thì thất bại). Caller có thể truyền `timeoutMs` riêng. Hết thời gian thì request bị huỷ và reject bằng `ApiError` có `category: "timeout"` và `retryable: true`; `AbortSignal` của caller vẫn huỷ bình thường.
- Backend không có `GET /api/v1/projects/{project_id}`. Route `/projects/$projectId/$module` kiểm tra project tồn tại bằng danh sách project (`useProjects`, không phân trang): khi danh sách tải thành công mà không có ID thì hiển thị trạng thái not-found; khi danh sách lỗi thì module tự hiển thị lỗi của nó thay vì kết luận project không tồn tại.
- Query key theo mẫu `['<feature>', ...ids, paramsObject]`, khai báo tập trung ở `lib/api/queryKeys.ts`.
- Polling chỉ qua `refetchInterval` và phải dừng theo enum của **đúng resource**. `QueueTaskState` hiện gồm `queued | paused | running | awaiting_input | succeeded | failed | poll_timeout | canceled`: terminal là `succeeded | failed | poll_timeout | canceled`; `paused` không terminal nhưng phải dừng polling/re-enqueue tự động cho tới khi người dùng resume, còn `poll_timeout` là kết thúc và không được poll tiếp như `running`. `awaiting_input` không terminal và vẫn được polling như task active (backend tự poll lại provider; câu hỏi có thể được trả lời ở nơi khác hoặc hết hạn, và summary `active_tasks` của backend đã tính trạng thái này); Queue Monitor hiển thị câu hỏi `pending_input` dạng plain text, gửi trả lời qua `POST /api/v1/queue/tasks/{task_id}/reply` (đúng một trong `choice`/`text`), cho phép cancel nhưng không hiện nút pause. `ExportJobState` terminal là `succeeded | failed | canceled`. Tập trạng thái này phải trở thành enum trong response model/OpenAPI thay vì một trường `dict[str, Any]`/string không mô tả; sinh helper `isTerminal...` từ generated schema theo từng domain. Polling phải có backoff (ví dụ 2s → 5s → 10s) và trần thời gian (ví dụ 30 phút); quá trần thì dừng poll, giữ trạng thái gần nhất và cho phép làm mới thủ công. Chính sách này nằm ở `entities/task/state.ts` (`getQueuePollIntervalMs`: 2 s trong phút đầu, 5 s đến phút thứ 5, 10 s sau đó, dừng ở `QUEUE_POLL_WINDOW_MS` = 30 phút) và được export polling dùng lại (xem 5.6). Cấm tự chế hook kiểu `useAsyncData`/`usePolling` bằng `useEffect` + `setInterval`. Với Queue Monitor (`getQueueRefetchInterval` trong `features/queue-monitor/state.ts`), query ở trạng thái `error` chỉ tiếp tục polling khi lỗi là **retryable** (lỗi mạng, timeout, 429, 5xx tạm thời theo `retryable` của `ApiError`): khi đó interval là mức chậm nhất `QUEUE_ERROR_POLL_INTERVAL_MS` (10s) và vẫn tôn trọng cửa sổ 30 phút; lỗi **không retryable** (auth, validation, not found) dừng polling cho tới khi người dùng Refresh/Retry. Query `pending` của lần tải đầu vẫn được polling trong cửa sổ có giới hạn. Cửa sổ 30 phút được khởi động lại khi đổi project/filter, thao tác queue thành công hoặc người dùng chọn Refresh/Retry. Queue GET endpoints phải yêu cầu admin auth. Queue Monitor dùng phân trang offset với `limit` mặc định 50 và trần server-side 100; summary cards phản ánh totals toàn project, độc lập với state filter và trang đang xem.
- Mutation thành công phải invalidate đúng query keys liên quan; lỗi mutation phải hiển thị cho người dùng, không nuốt lỗi.
- Admin token chỉ giữ **trong bộ nhớ** (Zustand store, không persist). Cấm lưu vào `localStorage`/`sessionStorage`.

### 5.2 Components & trạng thái hiển thị

- Mọi màn hình/danh sách dùng dữ liệu server phải có đủ bốn trạng thái: **loading / empty / error (có nút thử lại) / data**. Thiếu một trong bốn là chưa đạt.
- **Cấm** render JSON thô (`<pre>{JSON.stringify(...)}</pre>`) cho dữ liệu domain trong UI chính thức. Chỉ chấp nhận trong một panel "raw/debug" có chủ đích, mặc định ẩn.
- Component trình bày (presentational) nhận props đã typed; component cấp route/pages nối query hooks. Logic nghiệp vụ của một feature ở trong feature đó, không rò rỉ vào `components/shared`.

### 5.3 Media

- Shot/take/asset phải render thumbnail hoặc video preview thật qua endpoint asset download có auth (`GET /api/v1/assets/{asset_id}/download`). Endpoint backup download (`GET /api/v1/backups/{backup_id}/download`) trả file ZIP và chỉ dành cho luồng system-ops; không dùng nó để preview media. Không có asset thì hiển thị placeholder rõ ràng kèm trạng thái generation của shot.
- `apiGetBlob(path, { maxBytes })` trong `lib/api/client.ts` là transport dùng chung cho preview có auth: từ chối body vượt `maxBytes` theo `Content-Length` hoặc khi đọc stream (ApiError `category: "too_large"`), giữ media type của response; `useObjectUrl` (`lib/media/`) tạo object URL và revoke khi Blob đổi/unmount. Shot Board giới hạn 20 MB cho frame và 200 MB cho preview take; preview video dùng `gcTime: 0` (đóng preview là giải phóng Blob), không tự retry khi timeout/quá giới hạn/404. Trường hợp xấu nhất của so sánh A/B là 2 × 200 MB = 400 MB video trong bộ nhớ trình duyệt (cộng tối đa 4 frame × 20 MB), vì vậy so sánh chỉ tải media khi người dùng mở nó.
- Cơ chế blob + object URL (tải file kèm header auth rồi tạo URL tạm) là giải pháp v1 và có **giới hạn phải tôn trọng**: nó tải toàn bộ file vào bộ nhớ, không seek/range, nên chỉ dùng cho ảnh và preview theo yêu cầu từng item. **Cấm** dùng nó để tải hàng loạt video cho lưới thumbnail. ADR-005 mô tả trích xuất boundary frames để nối shot; không tự suy ra từ ADR này rằng đã có endpoint poster/thumbnail chuyên dụng. Trước khi có nguồn poster đã được xác minh, không tải hàng loạt video để tạo thumbnail ở client. Poster asset/endpoint streaming có range + URL ký ngắn hạn là năng lực backend cần thiết kế và kiểm chứng riêng — cho tới lúc đó, lưới dùng placeholder hoặc poster asset đã tồn tại và video chỉ tải khi người dùng mở xem một item.
- API takes hiện có các field `first_frame_asset_id` và `last_frame_asset_id`; chúng có thể null. Khi có ID, frontend tải ảnh PNG đầy đủ qua endpoint asset download dùng chung và chỉ lazy-load khi item sắp hiển thị/được mở. Đây là asset frame hiện có, không phải một endpoint poster chuyên dụng; không tải hàng loạt file ảnh/video về memory.
- **Stage Shot (dựng lại theo prototype, R7):** hai bố cục giữ trên URL (`?layout=board` cho Storyboard, mặc định là Tập trung).
  - **Tập trung** vừa khít viewport ở `lg` (không cuộn trang), không có thanh công cụ:
    - **Filmstrip trái:** nhãn "Cảnh n", thumbnail theo tỉ lệ project, số shot, chấm trạng thái. Trạng thái đầy đủ chỉ dành cho trình đọc màn hình.
    - **Ở giữa:** dòng phụ (cảnh · shot n/N · góc máy · chuyển động · thời lượng) và tiêu đề căn giữa, kèm nút Storyboard và Trước/Sau. Viewer lớn có nhãn take đè lên khung. Dưới viewer là hàng thao tác của take (phát, chọn, gắn/bỏ cờ continuity, popover thông tin), dải take có ô "+" và nút So sánh A/B. Ô chọn A/B chỉ hiện trong chế độ so sánh; so sánh mở trong hộp thoại.
    - **Ô sinh take** ở đáy: ô nhập *action* của shot, chip model mở hộp thoại cấu hình sinh, chip thời lượng, tỉ lệ và nối frame, nút Sinh take (phím tắt G).
      - Backend không nhận chỉ dẫn riêng cho từng take. Vì vậy action đã sửa được `PATCH` vào shot (prompt biên dịch lại) trước khi mở hộp xác nhận, và có dòng nhắc nói rõ điều đó.
      - Bản nháp chưa sửa sẽ đi theo action đã lưu.
      - Ô nhập chỉ đọc, và phím G không chạy, khi editor shot hoặc hộp xác nhận đang mở. G cũng bị bỏ qua trong ô nhập, dialog, alertdialog và video.
    - **Inspector:** tab Prompt & lint (prompt, trạng thái lint, chuỗi frame, chi tiết), Details (kèm form sửa shot) và Continuity (`?tab=prompt|details|continuity`). Thẻ task mới nhất nằm ở đáy.
  - **Storyboard:** tiêu đề lớn, chip model, bộ lọc shot, nút chuyển bố cục; thẻ shot theo cảnh; thanh nổi ở đáy (số shot chưa có take và số bị chặn) mở hộp thoại sinh hàng loạt.
  - Hộp thoại cấu hình sinh và sinh hàng loạt trả focus về phần tử đã mở chúng. Khi cửa sổ polling hết mà vẫn còn task đang chạy, trang báo đã dừng tự động làm mới, kèm nút Làm mới.
  - **Media:** khung theo tỉ lệ đầu ra của project (`lib/media/aspect.ts`), nền đen ở cả hai theme. Filmstrip, dải take và Storyboard dùng frame cuối đầy đủ (PNG, tối đa 20 MB, tải lười), không phải poster riêng. Video chỉ tải khi bấm phát và được revoke khi quay về ảnh tĩnh hoặc đổi take. Ánh sáng nền (`ShotAmbient`) dùng lại frame đã cache.

- Duyệt take phải có chế độ so sánh A/B đặt hai take cạnh nhau bằng media thật, kèm thao tác chọn take và gắn cờ continuity — đây là nghiệp vụ lõi của shot-board, không phải trang trí.

### 5.4 Forms, hành động tốn quota & idempotency

- Form dùng react-hook-form + zod; lỗi `422` từ API hiển thị gần field liên quan khi ánh xạ được.
- Mọi hành động có thể phát sinh chi phí/quota ở provider thật (batch launch, enqueue render, workflow full-run, export) phải qua dialog xác nhận nêu rõ: provider + loại (mock/live), model, số lượng shot/task. Provider `mock` phải được ghi nhãn rõ là không tốn phí.
- Các thao tác tạo tài nguyên phải tôn trọng **cơ chế idempotency thực tế của backend** (đối chiếu với route/service/test hiện hành trên main khi chuẩn bị tích hợp; xác minh lại nếu backend thay đổi), không suy diễn:

  | Endpoint | Cơ chế phía server | Việc phía client |
  |---|---|---|
  | `POST /api/v1/queue/tasks` | `idempotency_key` là optional; khi bỏ key, backend tự chọn key theo nội dung. Response kèm `created_new` (`false` = request trùng, trả lại task của request đó; nếu request đã có các lần chạy `force_retry` thì trả lại lần chạy mới nhất — dù lần đó thành công hay không —, không phải task gốc; khi đó `idempotency_key` trong response là key của lần retry `<key>_retry_<6 hex>` nên client không được đối soát theo key đã gửi). `force_retry` yêu cầu một lần chạy/take mới. | Mặc định **bỏ field `idempotency_key`** và để backend chống trùng. Không tự sinh key ngẫu nhiên ở client. Khi người dùng chủ động retry task đã `failed`, chỉ gửi `force_retry: true` sau dialog xác nhận tạo lượt chạy/take mới vì có thể tốn quota; không dùng nó cho retry mạng cùng một ý định đang được gửi. Nếu `created_new: false`, phải báo rõ request đã khớp và server trả lại task cũ (kể cả task cũ đã failed), hiển thị đúng task/state đó và không báo rằng lượt sinh mới đã bắt đầu. |
  | `POST /api/v1/projects/{id}/batch/launch` | Không nhận key từ client; service tự suy key theo nội dung cho từng task; `only_changed=false` yêu cầu chạy lại cả những shot không đổi | Chống gửi trùng khi mutation đang chạy. Dialog phải hiển thị rõ số lượng shot, cảnh báo quota, và lựa chọn **“Run all regardless of changes”** khi `only_changed=false`; yêu cầu xác nhận riêng trước khi gửi |
  | `POST /api/v1/projects/{id}/timeline/exports` | Chưa hỗ trợ idempotency key | Disable nút khi đang gửi; dựa vào trạng thái job để hiển thị tiến trình, không tự gửi lại |

  Không gửi `Idempotency-Key` header với kỳ vọng server sẽ đọc — hiện backend không đọc header này ở các endpoint trên.

### 5.5 Workflow canvas (M3)

- Dùng `@xyflow/react` với custom node components typed theo generated schema; trạng thái node ánh xạ từ `NodeExecutionState` sang theme tokens.
- Canvas tự động tải workflow mới nhất của project qua `GET /api/v1/projects/{project_id}/workflows` (`useProjectWorkflow`) và khôi phục `nodes`, `edges`, Merkle `cache_keys` cùng vị trí node đã lưu (`ui_layout`).
- Backend hiện chấp nhận `run_mode` gồm `full | dry_run | from_here | downstream` (xem `WorkflowRunRequestIn` trong `apps/orchestrator/muse_orchestrator/api/workflows.py`). UI phải gửi tường minh `run_mode: "dry_run"` cho thao tác mặc định; chỉ gửi `run_mode: "full"` sau xác nhận ở mục 5.4, không dựa vào default phía server để ngầm chạy thật.
- Với thao tác chạy một phần, `from_here` và `downstream` phải đi kèm `start_node_id` là ID của node tồn tại. Backend (`WorkflowRunRequestIn`) đã từ chối bằng lỗi 422 khi thiếu `start_node_id`, và UI cũng không được gửi hai mode này nếu chưa chọn node.
- `run_mode` phải thành enum gồm đủ bốn giá trị trong request/response schema để generated types phản ánh hợp đồng thật; không rút gọn thành chỉ `full | dry_run`.
- Thao tác approve manual gate là hành động first-class trên chính node đang `waiting_approval`, không phải form nhập ID rời rạc.

### 5.6 Timeline & export (M6)

- **Hai stage (redesign R3):** **Dựng** (`timeline-editor`) và **Xuất** (`deliver`) là hai route riêng của cùng feature `timeline-editor`.
  - Dựng gồm: thùng take đã chọn của các shot; viewer clip (frame cuối của take khi clip vẫn dùng take được chọn của shot, video nguồn của clip chỉ tải khi bấm Phát); inspector có tab Clip / Sequence (cả hai panel luôn mount để giữ nội dung đang gõ); panel timeline với track sắp xếp lại được, lane nhạc và phụ đề dạng metadata, thanh lưu/bỏ thay đổi.
  - Draft clip chỉ nằm trong trang Dựng. Route (`app/project-module-route.tsx`) dùng `useBlocker` hỏi trước khi rời stage (kể cả reload) khi còn thay đổi chưa lưu.
  - Xuất luôn render sequence đã lưu: preset theo tỉ lệ khung hình (`RESOLUTIONS_BY_ASPECT`), fps, preflight "Sẽ có / Không có" từ `skippedExportFeatures`.
  - Lựa chọn xuất và export đang chạy lưu trong `export-session-store.ts` (bộ nhớ, theo project) nên còn nguyên khi đổi stage. Lịch sử export lấy từ `GET /api/v1/projects/{id}/timeline/exports` (tối đa 20 job mới nhất của project, `useProjectTimelineExports`), chỉ poll khi còn job `queued`/`running`, được invalidate sau mỗi lần launch; job thuộc sequence cũ được đánh dấu "Sequence trước".
  - `GET /timeline` trả `manifest.subtitle_content` và `last_frame_asset_id` của từng clip. Lưu chỉnh sửa clip mang phụ đề đã lưu theo; chỉ sequence cũ không còn nội dung phụ đề mới phải xác nhận xoá phụ đề. Nút Lưu có phím tắt ⌘S / Ctrl+S (chỉ khi có thay đổi).
- Clip được sắp xếp bằng dnd-kit (chuột và bàn phím).
- **Polling export (backoff 2 → 5 → 10 s, trần 30 phút):** `useProjectTimelineExports` và `useTimelineExportStatus` (`features/timeline-editor/api.ts`) dùng `getQueuePollIntervalMs` của queue. Khi chạm trần mà job vẫn `queued`/`running`, polling tự dừng, trang Xuất hiện thông báo và nút làm mới (`refresh` khởi động lại cửa sổ). Cửa sổ khởi động lại khi đổi project, đổi phiên hoặc launch export mới. Test: `features/timeline-editor/api.test.tsx`, `pages/deliver-page.test.tsx`.
- **Huỷ export:** trang Xuất có nút huỷ khi job `queued`/`running`, có bước xác nhận, gọi `POST /api/v1/projects/{id}/timeline/exports/{export_id}/cancel` (`useCancelExport`). Phản hồi là job ở trạng thái `canceled`; sau mọi kết quả cả hai query (job và lịch sử) được refetch. Nếu backend trả 409 `export_already_finished` (job đã `succeeded`/`failed` trước khi huỷ kịp), UI báo "đã kết thúc" và hiện trạng thái thật của job thay vì giả vờ đã huỷ. 200 chỉ có nghĩa "cancel đã commit": tiến trình FFmpeg dừng sau đó (khoảng một giây). Ngữ nghĩa phía backend và hạn chế (worker bị kill cứng): ADR-013 và `docs/ARCHITECTURE.md`.
- **Xem trước và tải MP4:** xem trước chỉ tải khi bấm nút tải video (`TakeMedia` với `onDemand`, giới hạn `EXPORT_PREVIEW_MAX_BYTES` = 200 MB). Tải xuống dùng lại Blob của bản xem trước nếu đã có (`getCachedAssetMedia`), nếu không thì stream qua `downloadFile` với `maxBytes` = `EXPORT_DOWNLOAD_MAX_BYTES` (2 GB), tiến độ (`onProgress`) và nút huỷ (`AbortController`); rời trang thì download đang chạy bị huỷ. Blob nằm trong bộ nhớ nên file lớn hơn trần bị từ chối thay vì làm sập tab. Đỉnh bộ nhớ khi ghép Blob khoảng **2× kích thước file** (các chunk đã đệm rồi constructor `Blob` sao chép; `readBoundedBlob` xoá mảng chunk ngay sau đó), nên trần 2 GB tương ứng tối đa khoảng 4 GB trong lúc ghép; đây là suy ra từ code, chưa đo.
- **Cửa sổ polling của danh sách export** (`useExportPollWindow`, `features/timeline-editor/api.ts`): ngoài việc khởi động lại khi đổi project/session hoặc người dùng làm mới, cửa sổ 30 phút còn khởi động lại khi tập id job đang chạy (`activityKey`) có thêm một job chưa thấy trước đó, để một export mới sau thời gian nhàn rỗi dài, hoặc một export mới khi job cũ vẫn hiện đang chạy, có cửa sổ riêng.
- Export phía backend là **bất đồng bộ**: `POST /api/v1/projects/{id}/timeline/exports` trả `202` và một export job ở trạng thái `queued`; UI phải poll `GET /api/v1/projects/{id}/timeline/exports/{export_id}` theo quy tắc polling ở mục 5.1 cho tới trạng thái terminal (`succeeded | failed | canceled`) rồi mới thông báo kết quả và hiện liên kết tải. Export thành công vẫn phải qua kiểm FFprobe phía backend trước khi được ghi `succeeded` (xem `docs/ARCHITECTURE.md`); UI chỉ hiển thị trạng thái đó, không tự xác minh media. Cấm hiển thị "hoàn tất" ngay sau khi POST thành công.

### 5.7 Styling & icons

- Viết style bằng Tailwind utilities và component shadcn; màu sắc/spacing lấy từ theme tokens (CSS variables) trong `styles/globals.css`, là nguồn token runtime duy nhất. Tailwind CSS v4 theo CSS-first config: cấm tạo `tailwind.config.js/ts` hoặc chạy `tailwind_config_gen.py` cho MuseStudio. `docs/brand-guidelines.md` đang là Draft và không ghi đè theme dark + semantic shadcn tokens; mọi quyết định adoption palette/font brand phải được reconcile trong tài liệu này/ADR trước khi đưa vào runtime.
Cấm hard-code mã hex rải rác trong component và cấm thêm file CSS toàn cục mới ngoài `styles/globals.css`.
- **Ngôn ngữ thị giác (ADR-011):** chrome đơn sắc, màu đến từ footage. Bề mặt nổi trên sân khấu dùng utility `glass`/`glass-strong` (nền trong mờ + blur + viền mảnh + `shadow-float`); ánh sáng nền lấy từ khung hình hiện tại qua `components/shared/ambient-backdrop.tsx` (cường độ theo token `--ambient-opacity`). Hành động chính dùng `primary` (trắng ở dark, gần đen ở light); vùng chọn/focus dùng `selection`/`ring`; màu trạng thái (`success`, `warning`, `info`, `destructive`) chỉ dùng cho chấm/badge nhỏ, không làm nền lớn quanh media.
- **Theme:** `lib/stores/theme-store.ts` giữ lựa chọn (`system | dark | light`) và đặt `data-theme` trên `<html>` trước lần render đầu (`initTheme()` trong `main.tsx`). CSP `script-src 'self'` không cho script inline trong `<head>`, nên trước khi bundle chạy document hiển thị theme dark mặc định; người chọn Light có thể thấy nháy tối một lần khi tải. Chỉ `lib/i18n/` và `lib/theme/storage.ts` được truy cập `localStorage` (preference không phải credential); ESLint và `check_frontend_boundaries.mjs` cưỡng chế ranh giới này.
- **Typography:** font `Geist Variable` (UI) và `Geist Mono Variable` (timecode, độ phân giải, ID), tự host qua `@fontsource-variable`. Mức chữ tối thiểu là 12px (`text-xs`); `check_frontend_boundaries.mjs` chặn `text-[…]` nhỏ hơn 12px (px, rem/em < 0.75, kể cả dạng `length:`). Màu chữ trạng thái ở theme sáng đạt tương phản AA (≥ 4.5:1) trên `card` và `background`.
- Các stage đã dựng lại theo prototype dùng bố cục toàn màn hình thay cho `PageHeader`: Dựng có `h1` ẩn mang tên stage, Xuất dùng `h1` là tên sequence. Các trang còn lại (workspace và module chưa dựng lại) mở đầu bằng `PageHeader` từ `components/shared/page-header.tsx`; tiêu đề trùng nhãn điều hướng, mô tả viết bằng ngôn ngữ người dùng, thuật ngữ kỹ thuật (FFmpeg, Merkle, DAG...) chỉ xuất hiện trong chi tiết khi cần. Không bọc trang trong thêm một card.
- Mọi nút bấm có icon từ lucide-react đi kèm nhãn chữ hoặc `aria-label` (với nút chỉ-icon). Badge trạng thái dùng token màu + chữ, ánh xạ nhất quán từ các state union của domain (approval/generation/node/health).

### 5.8 Accessibility

- Dùng Radix primitives cho dialog, menu, popover để có sẵn hành vi bàn phím/focus. Điều hướng chính giữa các module là **link theo route** với `aria-current="page"` ở mục đang mở (không dùng pattern `tablist` cho điều hướng chuyển trang); pattern tab đúng nghĩa chỉ dùng cho tab nội bộ trong một trang. Mọi control phải tới được bằng bàn phím và có focus visible.

### 5.9 Điều hướng hai cấp: workspace và project

- **App shell (redesign R1, `app/app-shell.tsx` + `app/shell/`):** một thanh đảo kính nổi duy nhất (sticky). Logo luôn về `/`. Nút ⌘K (`command-palette.tsx`, mở bằng ⌘K/Ctrl+K) nhảy tới stage, shot của project đang mở, project khác, trang workspace, đổi theme và ngôn ngữ; mọi lệnh chỉ điều hướng hoặc đổi preference, không lệnh nào tốn quota. Menu phiên (`session-menu.tsx`) chứa form token quản trị và trạng thái API; trigger luôn hiện lỗi API hoặc việc thiếu token.
- **Workspace** (ngoài project, `aria-label="Workspace"`): Overview `/`, Projects `/projects`, Connections `/connections`, System `/system`. Đây là công cụ không thuộc một project: connection dùng chung cho mọi project; restore backup tạo project mới; orphan cleanup quét media root của mọi project; xoá asset theo ID dùng ID toàn cục nên nằm ở System và invalidate dữ liệu tham chiếu asset của mọi project. Chúng không được đặt dưới `/projects/:projectId/...`. Trong project, các trang này nằm trong menu của project switcher và trong ⌘K.
- **Project** (`aria-label="Project modules"`): project switcher (`project-switcher.tsx`, giữ module hiện tại khi đổi project); các stage sản xuất theo thứ tự `PIPELINE_STAGES` — Kịch bản (`script-studio`), Shot (`shot-board`), Dựng & Xuất (`timeline-editor`); rồi link biểu tượng có nhãn cho Workflow (`workflow-canvas`) và Cài đặt dự án (`settings`: profile, revisions, duplicate, backup, upload asset và log lọc theo project). Hàng đợi (`queue-monitor`) không còn là một stage: pill trạng thái (`queue-control.tsx`) mở drawer liệt kê task mới nhất của từng shot (`entities/task/digest.ts`: Cần bạn / Đang chạy / Lỗi / Xong gần đây), mỗi dòng dẫn tới shot hoặc tới trang hàng đợi để trả lời; trả lời, tạm dừng, huỷ vẫn chỉ nằm ở trang hàng đợi. Pill dùng chung cache `useRecentProjectTasks` với Shot Board, nhưng vì được mount ở mọi trang project nên các trang Kịch bản, Dựng, Workflow, Cài đặt giờ cũng poll `/queue/tasks` theo cửa sổ có giới hạn của hàng đợi (chỉ khi project còn task đang hoạt động). Drawer liệt kê mọi task đang hoạt động; task đã kết thúc chỉ hiện khi là task mới nhất của shot. Khi đang ở trang hàng đợi, pill mang `aria-current="page"`. Segment URL giữ ổn định.
- State riêng của module nằm trên URL và được validate ở `app/project-search.ts`: Shot Board `?shot=&tab=&layout=`, Kịch bản `?view=script|import`; link sang module khác không mang theo các key này.
- **Stage Kịch bản (dựng lại theo prototype, R4):** hai cột.
  - Trái là trang kịch bản đọc lại từ các shot đã áp dụng (`components/script-document.tsx`). Shot được nhóm theo cảnh; tên cảnh lấy từ bối cảnh của shot đầu tiên trong cảnh có `location_code`, vì backend không lưu tiêu đề cảnh. Mỗi dòng là `action` của shot (rỗng thì dùng tiêu đề), kèm lời thoại nếu có. Tên các thực thể Story Bible mà shot dùng (`subject_codes`, `location_code`) được tô màu, khớp nguyên từ (dấu kết hợp tính là một phần của từ), không phân biệt hoa thường, so sánh ở dạng NFC. Số shot dẫn sang stage Shot (`?shot=`).
  - Đầu trang có chip cho biết kịch bản đã được áp dụng hay chưa và bản nháp mới hơn mọi revision đã áp dụng. Chip không ghi số revision: backend đánh dấu `is_approved` khi áp dụng nhưng không bỏ dấu ở revision cũ và không lưu revision hiện hành, nên áp dụng v1 sau v2 thì cả hai đều approved. Ngoài chip còn có popover lịch sử revision (chỉ đọc; tải hoặc áp dụng revision vẫn ở màn nhập), nút Nhập/Nhập lại kịch bản, xuất danh sách shot JSON/CSV và nút làm mới.
  - Phải là Story Bible (`components/story-bible-panel.tsx`): lọc theo loại; thẻ có ảnh tham chiếu đầu tiên (tải lười) hoặc ô báo thiếu ảnh bắt buộc; badge số shot dùng thực thể. Nhân vật được đếm theo `subject_codes`, bối cảnh theo `location_code`, đúng cách prompt compiler tra cứu. Thực thể phong cách được prompt compiler áp cho mọi shot (bản cuối theo `code_name`). Đạo cụ không vào prompt nên không có badge. Thẻ còn hiện tóm tắt thuộc tính thay đổi được và số ảnh tham chiếu khi có nhiều hơn một. Editor mở thay chỗ lưới; đóng editor thì focus trở về thẻ, hoặc về nút thêm thực thể khi thẻ đã bị lọc hay không còn. Entry bị xoá trong lúc đang sửa (re-import thay Story Bible) sẽ đóng editor. Ô tìm kiếm và chế độ danh sách của bản cũ đã bỏ có chủ đích theo prototype.
  - `?view=import` mở màn nhập kịch bản toàn chiều rộng. Không có `view` thì project trống vào màn nhập, còn lại vào trang kịch bản. `?view=bible` cũ rơi về mặc định. Cả hai view luôn mount (view không active bị `hidden`), nên đổi view không mất kịch bản đang gõ hay bản nháp Story Bible.
- `/projects/:projectId` chuyển tới `shot-board`. URL trước khi tách cấp được redirect (`replace`) để bookmark còn dùng được: `connections` → `/connections`, `projects` và `system-ops` → `settings` (định nghĩa ở `app/project-modules.ts`).
- **Tổng quan, Dự án, Hàng đợi (R5):**
  - **Tổng quan** theo prototype:
    - Banner là project có `updated_at` mới nhất, trên nền poster. Không có endpoint poster, nên poster là frame cuối của shot đầu tiên (theo thứ tự stage Shot) đã chọn take, tải lười tối đa 20 MB; frame này cũng làm ánh sáng nền. Banner có định dạng, số cảnh và shot, bước tiếp theo làm nút chính, nút mở Storyboard (`?layout=board`) và ba chỉ số: có take, đang sinh, cần bạn.
    - Khối "Cần bạn" (`attention.ts`), mỗi shot chỉ một dòng theo lý do khẩn nhất:
      - sự cố kết nối: không connection nào bật, hoặc connection bật mà health là `degraded`/`auth_error`/`unavailable`. Phần này không phụ thuộc project nên vẫn hiện khi workspace chưa có project nào;
      - task `awaiting_input` (dẫn tới hàng đợi), kèm số câu hỏi nằm ngoài 100 task mới nhất (lấy từ `summary`);
      - shot lỗi, rồi shot bị chặn (dẫn tới đúng tab giải thích, cùng quy tắc với bước tiếp theo: lint blocker → Prompt & lint, còn lại → Details), rồi shot chưa chọn take mà không đang sinh và không có task đang hoạt động.
    - Task đang chờ chạy hoặc đang sinh (`queued`/`running`, không tính `paused`) là thông tin, không phải việc cần làm. Chúng hiện thành một dòng ghim riêng, không tính vào số "Cần bạn"; ô "Đang sinh" trên banner dùng cùng số đó.
    - Nguồn nào chưa tải được (shot, hàng đợi, kết nối) thì hiện dòng lỗi kèm nút thử lại. Khi đó danh sách không bao giờ báo "không có việc", và số đếm trên banner hiện "—".
    - Shot của banner không poll riêng; khi số task đang hoạt động giảm thì shot được tải lại.
    - Task lấy qua `digestQueueTasks`, dời từ `app/shell` xuống `entities/task/digest.ts` để shell và Tổng quan dùng chung.
    - Thumbnail 56px của mỗi dòng tải frame đầy đủ (tối đa 20 MB, dùng chung cache với poster và Shot stage), vì backend không có thumbnail nhỏ.
    - Lưới poster 4 project gần nhất (mỗi thẻ một `GET /shots`), kèm thẻ "Dự án mới".
  - **Dự án:** tiêu đề lớn, form tạo dự án trong hộp thoại, lưới thẻ có khung theo tỉ lệ khung hình. Trang này không tải shot của từng project, nên không có poster.
  - **Hàng đợi:** đổi giao diện (tiêu đề lớn, panel kính, thẻ task bo tròn) và đã Việt hoá/song ngữ đầy đủ ở R7 (`locales/vi|en/queue-monitor.json`).
- **Workflow, Cài đặt, Kết nối, Hệ thống (R6):** prototype không vẽ các màn này nên chúng mượn ngôn ngữ của các stage.
  - `PageHeader` dùng chung: tiêu đề lớn, nút hành động bo tròn.
  - Panel cấp trang là panel kính bo lớn, khối con là `--glass-strong`.
  - Canvas React Flow nhận `colorMode` theo theme đã chọn.
  - Bỏ các nhãn đường dẫn API trang trí (`GET /api/v1/...`).
  - Nội dung và hành vi giữ nguyên; đã Việt hoá/song ngữ đầy đủ ở R7 (`locales/vi|en/{workflow-canvas,projects,connections,system-ops}.json`).
- **Đa ngôn ngữ VI/EN, stage Shot & Dựng/Xuất theo prototype (R2, R3, R7 — PR #93):**
  - Toàn bộ 9 namespace (`common`, `overview`, `projects`, `script-studio`, `shot-board`, `timeline-editor`, `queue-monitor`, `workflow-canvas`, `connections`, `system-ops`) có đủ cặp locale `vi` (mặc định) và `en`, chuyển đổi qua `LanguageSwitcher` và lưu ở `localStorage` (`lib/i18n/storage.ts`).
  - **Stage Shot (`shot-board`):** hai bố cục chuyển qua `?layout=focus|board`. Bố cục Focus gồm rail cảnh/shot bên trái, viewer trung tâm + dải `TakeStrip` (kèm ô shimmer khi đang sinh, trình so sánh A/B) + thanh composer có gợi ý `@nhân-vật`/`#bối-cảnh` từ các shot của dự án, và inspector phải (nối frame đầu/cuối, Prompt kèm pill thực thể & báo cáo lint, thông số shot). Bố cục Storyboard nhóm theo cảnh (kèm mã bối cảnh), thẻ shot có chấm màu trạng thái, nền sọc chéo giải thích lý do khi chưa sinh/lỗi/bị chặn, mũi tên nối frame `→` (`text-selection`) và thanh dock khởi chạy hàng loạt cố định bên dưới.
  - **Stage Dựng (`timeline-editor`) & Xuất video (`deliver`):** tách thành hai stage riêng trên thanh điều hướng dự án. Stage Dựng có kho take đã chọn bên trái, trình xem clip ở giữa, inspector `Clip` / `Sequence` bên phải và timeline 3 lane (`VIDEO`, `NHẠC`, `PHỤ ĐỀ`) kèm đường playhead và huy hiệu hoà tan `◆`. Stage Xuất video hiển thị thẻ xem trước và bảng cấu hình xuất MP4.
- Danh sách shot của project dùng chung một query (`entities/shot/api.ts`) cho Script Studio, Shot Board và Overview; `isShotBlocked` ở `entities/shot/status.ts`; thứ tự navigator (scene theo shot đầu tiên, rồi `sequence_index`) ở `entities/shot/order.ts` để "shot đầu tiên" trên Overview trùng với rail của Shot Board.
- `aria-current="page"` chỉ thuộc module/trang đang mở: link về `/` và `/projects` dùng `activeOptions.exact`.

### 5.10 Tiện ích dùng chung, token, overlay và bàn phím

Mục này ghi các hành vi dùng chung đã có trong code; mỗi gạch đầu dòng nêu file nguồn. Tất cả chỉ được kiểm bằng Vitest/jsdom, trừ hai spec Playwright ở cuối mục.

**Token và utility trong `styles/globals.css`** (nguồn token duy nhất, xem 5.7):

- Utility Tailwind 4 (`@utility`): `focus-ring` (outline 2 px, offset 2 px theo `--ring`, theo `:focus-visible`), `focus-ring-within` (cùng kiểu cho wrapper có control bên trong), `shot-selected` (vòng chọn bằng `box-shadow`, không phụ thuộc màu viền nên shot bị chặn viền đỏ vẫn thấy được là đang chọn), `interactive-card` (nhấc lên khi hover trên thiết bị có hover, nhấn xuống khi active), `hatch` (nền sọc chéo cho khung media chưa có), `shimmer` (placeholder đang tải, tắt khi `prefers-reduced-motion`) và `cv-auto` (`content-visibility: auto`; vì paint containment cắt ở padding box nên phần tử cần padding cho vòng chọn và hiệu ứng nhấc).
- Token màu: `--destructive-foreground` (chữ trên nền destructive đặc: tối ở dark vì trắng chỉ đạt 2,7:1, trắng ở light; nút `destructive` dùng token này), `--selection-foreground`, `--overlay-scrim` (lớp phủ của dialog/sheet, dùng qua `bg-scrim`) và `--shadow-viewer`. Token `--success` của theme sáng được đổi sang `#0c6e43` để đạt AA.
- Token chuyển động, không đổi theo theme: easing `--ease-out-soft`/`--ease-in-soft` và ba thời lượng `--duration-fast` (120 ms), `--duration-base` (180 ms), `--duration-slow` (280 ms).
- Token hình học: `--app-chrome-h` là tổng chiều cao thật mà app shell chiếm (padding trên của header + đảo `md:h-14` + padding trên và dưới của `main`), để stage toàn chiều cao dùng `h-[calc(100dvh-var(--app-chrome-h))]` kết thúc đúng ở đáy viewport; chỉ áp dụng từ `lg` trở lên. `--app-max-w` (1440 px) là độ rộng container chung của header và `main`.
- Màu `theme-color` của trình duyệt được nhân đôi ở `lib/theme/index.ts` (CSP cấm script inline): hàm đọc token `--background` đang chạy trước, chỉ dùng giá trị dự phòng khi không đọc được, nên phải giữ hai nơi đồng bộ.
- `prefers-reduced-motion`: `.animate-spin` và `.shimmer` được tắt hẳn (spinner dừng ở cung tĩnh), thay vì chạy 0,01 ms.

**Quy tắc hoạt ảnh overlay.** Dialog được căn giữa bằng `translate-x/y-[-50%]` của Tailwind 4, vốn phát ra thuộc tính CSS `translate` độc lập. Vì vậy keyframe **không bao giờ được đặt `transform: translate(...)` hoặc `translate`** (sẽ cộng thêm một độ lệch thứ hai và làm hộp thoại lệch tâm); `muse-dialog-in/out` chỉ hoạt ảnh `opacity` và `scale`. Sheet (`sheet.tsx` không có class `translate`) dùng `transform: translateX`; popover và dropdown chỉ đổi `scale`/`opacity`. `DialogContent` có thêm `max-h-[calc(100dvh-2rem)]` và `overflow-y-auto`.

**Kiểm tra token** (`styles/theme-contrast.test.ts`): đọc trực tiếp `globals.css`, phân tích token hex/`rgb()` của cả hai theme; yêu cầu mọi token màu hoặc là opaque hoặc có tên trong danh sách "trong suốt" tường minh; chữ `foreground`, `muted-foreground`, `success`, `warning`, `info`, `destructive`, `selection` đạt 4,5:1 trên `background` và `card`; các cặp foreground/background được dùng cùng nhau (gồm `destructive-foreground`/`destructive` và `selection-foreground`/`selection`) đạt 4,5:1; vòng focus (`--ring`) đạt 3:1 trên `background` và `card`; và sáu utility `focus-ring`, `focus-ring-within`, `shot-selected`, `hatch`, `cv-auto`, `shimmer` tồn tại. Đây là tính toán từ giá trị token, không phải đo trên trang render.

**Bản nháp và rời trang.**

- `features/shot-board/composer-draft-store.ts`: store Zustand (chỉ trong bộ nhớ) giữ chữ chưa lưu của composer theo `projectId:shotId`; bản nháp sống sót khi đổi shot hoặc module nhưng không sống sót khi reload. Rail đánh dấu shot có bản nháp (`shot-draft-marker`) và đọc cờ dirty bằng selector boolean để từng mục chỉ render lại khi cờ đổi.
- `features/shot-board/composer-draft-store.ts` có thêm `pruneProjectDrafts(projectId, shotIds)`: sau khi danh sách shot của project đã tải, `shot-board-page.tsx` xoá các bản nháp của **project hiện tại** thuộc shot không còn tồn tại (xoá/import lại) để bản nháp mồ côi không giữ cảnh báo unload; bản nháp của project khác được giữ nguyên.
- `components/shared/use-leave-guard.ts` + `leave-guard-dialog.tsx`: `useBlocker` chặn rời trang (route khác, project khác, reload/đóng tab qua `enableBeforeUnload`) khi `dirty`; điều hướng chỉ đổi query string (cùng pathname) không bị chặn, trang tự hỏi. Tham số `unloadDirty` là tín hiệu **chỉ dành cho beforeunload**: bật lời nhắc khi reload/đóng tab nhưng không bao giờ chặn điều hướng trong app. Shot Board dùng nó cho bản nháp composer (`onUnsavedWorkChange` của `shot-board-page.tsx` nối tới `app/project-module-route.tsx`), vì bản nháp sống sót khi đổi module. Khi đang `blocked` mà `dirty` chuyển sang `false` (ví dụ lưu xong khi hộp thoại đang mở) thì hook tự `proceed` để hộp thoại "bỏ thay đổi?" không bị treo. Dùng ở Kịch bản (script/Story Bible chưa lưu), Shot Board (editor shot chưa lưu) và Dựng (chỉnh sửa clip chưa lưu), cùng xác nhận chuyển shot trong Shot Board. Hộp thoại là modal, nút Ở lại có focus.
- `components/shared/confirm-action-dialog.tsx`: modal xác nhận có thêm prop `error` (hiện trong hộp thoại với `role="alert"`, vì lớp phủ modal che trang phía sau nên lỗi đặt ngoài sẽ không ai thấy; hộp thoại giữ mở để thử lại hoặc huỷ) và `returnFocusTo` (phần tử nhận focus khi đóng, cho trường hợp phần tử mở hộp thoại đã bị disable hoặc biến mất). Khi `isSubmitting`, Escape, click lớp phủ và nút Huỷ bị bỏ qua để không đóng hộp thoại giữa mutation. Các call site giữ hộp thoại mở khi lỗi và truyền `error` (đọc từ code): `system-ops/components/delete-asset-form.tsx` (kèm `returnFocusTo` về nút submit hoặc ô ID), `system-ops/pages/project-data-page.tsx` (xoá backup), `system-ops/pages/system-page.tsx` (restore và dọn orphan), `workflow-canvas/pages/workflow-canvas-page.tsx` (xác nhận thay workflow). Các call site còn lại (`clip-inspector`, `deliver-page`, `timeline-editor-page`, `connections-page`, duyệt gate của workflow canvas) không truyền `error`; chúng chỉ dùng `isSubmitting` hoặc đóng hộp thoại và hiện lỗi ngoài hộp thoại.
- `features/shot-board/components/batch-launch-panel.tsx`: `confirming` được đặt lại khi connection biến mất (hộp thoại chỉ render khi có connection, nên không để nút và phần chọn phạm vi bị ẩn/khoá sau một hộp thoại đã đóng); sau khi xác nhận, focus chuyển về tiêu đề panel vì nút sinh bị disable trong lúc batch khởi chạy, còn sau khi huỷ thì nút sinh nhận lại focus.
- `components/shared/confirm-action-dialog.tsx`: **thay đổi hành vi toàn cục**: trước là khối inline, nay là hộp thoại modal (`role="alertdialog"`, focus bị giữ trong hộp, Cancel có focus ban đầu, Escape huỷ, focus trả về phần tử đã mở). Nó được dùng ở Dựng, Xuất, Workflow canvas, Kết nối, Hệ thống và Cài đặt dự án, nên các test hoặc script e2e viết theo dạng inline cần tìm theo `alertdialog`. `RetryFailedDialog` cũng dùng `role="alertdialog"`.

**Bàn phím.**

- `lib/keyboard.ts`: các predicate dùng chung cho phím tắt không kèm modifier: `isEditableTarget` (input/textarea/select/contenteditable/role textbox, combobox), `isInsideOverlay` (dialog/alertdialog/menu/listbox), `isMediaTarget` (video/audio), `isImeComposing` (`isComposing` hoặc `keyCode === 229`, cho Telex/VNI/CJK, kể cả Safari). Phím ⌘K (`use-command-palette-shortcut.ts`) cũng bỏ qua phím thuộc IME.
- `lib/stores/open-overlay-store.ts` + `features/shot-board/use-escape-to-close-workspace.ts`: form/overlay inline (`ShotEditPanel`, `ContinuityFlagForm`, `TakeCompare`) gọi `useRegisterOpenOverlay()` khi đang mở. Escape chỉ đóng workspace Shot về Storyboard (chỉ khi `layout !== "board"`) khi không đang gõ, không đang soạn IME, không ở trong dialog/menu/listbox/media, không có overlay đã đăng ký, không có `[role=dialog]`/`[role=alertdialog]` nào mở trong document và trang không báo `blocked` (setup/batch/xác nhận sinh đang mở, editor shot mở hoặc có thay đổi chưa lưu, composer có bản nháp, hoặc đang chờ xác nhận rời).
- `features/shot-board/components/shot-rail.tsx`: rail là roving tabindex (một mục `tabIndex=0`, các mục khác `-1`; mũi tên/Home/End), `aria-current` cho shot đang mở, liên kết "bỏ qua tới workspace" và nhãn "bản nháp chưa lưu" cho shot có bản nháp.
- Palette (`app/shell/palette-filter.ts`): lọc không phân biệt dấu (NFD, bỏ dấu kết hợp, `đ` thành `d`, hạ chữ thường) cho cả truy vấn và nhãn, nên "canh" tìm được "Cảnh" và "kich ban" tìm được "Kịch bản"; nhãn xếp trên `keywords` (id, bí danh) để gõ một đoạn UUID không đẩy shot lên trên nhãn thật. Nhóm "Phím tắt" cuối palette liệt kê các phím thật (⌘K, G, ⌘S, Esc, ↑ ↓ Home End) và chọn một dòng không làm gì.

**Tải lazy sau deploy.** `lib/lazy-with-retry.ts`: `lazyWithRetry` thử lại một lần khi import động lỗi chunk (stale deploy, mất mạng); lỗi lần hai thì reload trang đúng một lần, rồi chờ. Chống vòng lặp reload bằng cờ trong bộ nhớ và Navigation Timing (nếu trang này đã là kết quả của một lần reload thì ném lỗi cho error boundary); **không dùng storage**. Khi môi trường không có Navigation Timing, hàm coi như đã reload (không tự reload). Auto-reload cũng bị bỏ qua khi trình duyệt offline (`navigator.onLine === false`, vì reload sẽ thay app bằng trang lỗi của trình duyệt và mất state trong bộ nhớ) và khi có overlay inline đang mở theo `open-overlay-store` (mặc định của `hasUnsavedWork`); tín hiệu "unsaved work" mặc định chỉ là store overlay đó, không đọc bản nháp composer. Trong các trường hợp này lỗi được ném cho error boundary và nút "Tải lại trang" để người dùng tự quyết. `app/route-error-page.tsx`: với lỗi chunk, nút chính là "Tải lại trang" (`window.location.reload()`) và ẩn "Thử lại", vì `React.lazy` cache import bị từ chối nên "Thử lại" sẽ ném lại cùng lỗi.

**Media.**

- `components/shared/take-media.tsx`, biến thể `onDemand`: video chỉ được tải sau khi bấm nút; trước đó hiện poster (frame đã có) và dòng nhắc chi phí; file vượt `maxBytes` giữ poster và báo quá lớn thay vì hiện hộp lỗi. `AspectStage` (`components/shared/aspect-stage.tsx`) vẽ khung lớn nhất đúng tỉ lệ trong một hộp có kích thước độc lập với nội dung (`width = min(100cqw, 100cqh * ratio)`), dùng cho viewer của Shot, Dựng và Xuất.
- `lib/api/client.ts`: `downloadFile` nhận `maxBytes` (kiểm `Content-Length` trước, rồi tổng byte khi stream; vượt thì lỗi `too_large`), `onProgress(loaded, total)` (`total` là `null` khi server không gửi `Content-Length`) và `signal` để huỷ. `saveBlobAsFile` là bước lưu Blob thành file dùng chung.
- `lib/media/fetch-limiter.ts`: hàng đợi FIFO giới hạn tối đa 4 request frame đồng thời (`MAX_CONCURRENT_FRAME_FETCHES`); request còn trong hàng đợi bị huỷ sẽ không bao giờ chạy. Chỉ áp dụng cho ảnh tĩnh: frame, thumbnail, cover và hero khi hiển thị ảnh (`useAssetMedia(..., { limited: true })`); video preview không đi qua limiter để không giữ chỗ suốt lúc tải.
- `lib/media/use-in-view.ts`: một `IntersectionObserver` dùng chung cho mỗi `rootMargin`. Với `once: false`, kết quả quay về `false` khi phần tử rời viewport quá `rootMargin`. `TakeMedia` dạng danh sách tải khi cách viewport tối đa 200 px và nhả object URL và bytes khi cách xa hơn 1500 px; request chưa bắt đầu mà không còn ai quan sát thì bị huỷ.

**Tổng quan: Next Best Action** (`features/workspace-overview/progress.ts`, hàm thuần `deriveNextStep`). Thứ tự ưu tiên: chưa có shot (`import_script`), câu hỏi provider đang chờ (`awaiting_input`, từ `summary.awaiting_input_tasks`), shot bị chặn, shot lỗi, shot chưa có take, đang sinh, rồi chuỗi giao hàng: export đang chạy (`wait_export`), có export thành công (`deliver`), có lịch sử export mà lần kết thúc gần nhất không thành công (`export_failed`), cuối cùng `assemble`. Export do người dùng huỷ (`canceled`) bị bỏ qua vì là lựa chọn của người vận hành chứ không phải kết quả: quyết định dựa trên export **kết thúc gần nhất không bị huỷ** (lịch sử newest-first, backend giới hạn 20 job): thành công thì `deliver`, thất bại thì `export_failed`, chỉ toàn lần huỷ thì `assemble`; một export thành công cũ vẫn giao được nếu các lần sau chỉ bị huỷ, còn lần thất bại gần nhất che một lần thành công cũ hơn. Khi thiếu hoặc lỗi connection, bước sắp sinh media (`pick_takes`, `wait_generation`) đổi thành `fix_connection` (mở `/connections`), còn `check_failed` chỉ kèm gợi ý. Mọi trường ngữ cảnh đều tùy chọn: nguồn chưa tải thì không làm đổi bước. **Đánh đổi chi phí:** backend không có endpoint tóm tắt project, nên lịch sử export (`GET .../timeline/exports`) chỉ được đọc cho project nổi bật (hero) và chỉ khi mọi shot đã có take (`shouldReadExports`); thẻ của các project khác không biết về export. Dòng `connectionProblem` dựa trên danh sách connection hiện có (xem `overview-page.tsx`).

**Retry-failed.** `useRetryFailedShots` (`features/shot-board/api.ts`) gọi `POST /api/v1/projects/{project_id}/batch/retry-failed`: **không có body**, chỉ hai query tùy chọn `connection_id` và `model_id`, cả hai áp dụng cho mọi shot được retry. Hợp đồng backend (`api/batch.py`, `resolve_retry_model_id` trong `services/generation_guards.py`): `model_id` tường minh luôn thắng; nếu không có thì model của task trước chỉ được dùng lại khi shot được retry trên **cùng connection** với lần trước (model id chỉ có nghĩa trên gateway của nó); connection tường minh khác connection trước của shot mà không có `model_id` trên connection không phải mock bị từ chối bằng 422 `retry_precondition_failed` nêu các shot, trước khi tạo bất kỳ task nào (all-or-nothing); connection `mock` dùng model mock mặc định. `flag-continuity` với `regenerate_now` theo cùng quy tắc (model của take chỉ được dùng lại trên connection mà take đã chạy). `useRetryFailedShots` luôn gửi cả `connection_id` và `model_id` (đã `trim`) lấy từ generation settings, nên model không bao giờ bị phát lại trên gateway khác. Tạo task mới (`force_retry`) nên luôn qua `RetryFailedDialog`: hộp thoại nêu provider (live/mock), tên connection, model thực sự sẽ được yêu cầu cho mọi shot, số shot và cảnh báo tốn quota; nút xác nhận bị khoá khi chưa có connection, thiếu model hoặc output không phải video (`retryFailedBlockedReason` trong `features/shot-board/state.ts`). Phản hồi `{retried_count, new_task_ids}`; không có số shot bị bỏ qua. 422 `retry_precondition_failed` nghĩa là chưa tạo task nào, 422 `retry_partially_applied` nghĩa là đã tạo một phần.

**Định dạng.** `lib/i18n/formatters.ts`: `formatSeconds` (`"<số> s"`, số theo locale) và `formatDateTime` (mặc định `dateStyle`/`timeStyle` `medium`) theo ngôn ngữ đang chọn; trả chuỗi rỗng cho giá trị thiếu hoặc không hợp lệ. `lib/i18n/parity.test.ts` giờ kiểm cả khóa lẫn các `{{placeholder}}` và thẻ `<tag>` giữa `vi` và `en` theo từng namespace (bỏ qua `{{count}}` vì ngôn ngữ không có dạng số nhiều có thể bỏ nó).

**Bằng chứng trình duyệt cho nhóm này** (Playwright, API mock, Chromium, kết quả chạy: xem CI):

- `e2e/dialog-position.spec.ts`: ở 1280×800 và 390×844 (theme dark), mở hộp thoại so sánh A/B, hộp thoại sinh hàng loạt và command palette; chờ mọi animation dừng rồi đo bounding box: tâm ngang cách tâm viewport không quá 2 px, hộp nằm trong viewport; hộp A/B còn được kiểm căn giữa dọc khi thấp hơn viewport trừ 40 px, và palette phải có mép trên ở 18% chiều cao viewport (sai số 2 px). Đây là hồi quy cho quy tắc không dùng `transform: translate` ở trên.
- `e2e/ui-aspect-ratios.spec.ts`: với project 9:16, 1:1 và 21:9 ở 1280×800, kiểm viewer của Shot (Tập trung), các thẻ của Storyboard, viewer clip của Dựng và khung xem trước của Xuất nằm trọn trong container cha, trang không tràn ngang (`scrollWidth <= innerWidth + 1`), và chữ trong thẻ Storyboard không vượt mép thẻ; ghi ảnh vào `test-results/ui-aspect/`. Spec này không đánh giá chất lượng hiển thị bằng mắt.
- Không có kiểm chứng trong trình duyệt thật cho: click-to-load video, giới hạn 4 fetch, nhả bộ nhớ khi cuộn, Escape/IME, leave guard, tải xuống có tiến độ và reload khi chunk lỗi.

## 6. Bất biến build & Docker

- Cả hai Dockerfile của studio-web build với context là `apps/studio-web`: mọi import phải resolve bên trong thư mục này (hệ quả trực tiếp của nguyên tắc 4, mục 1).
- Dependency khai báo trong `apps/studio-web/package.json` và khoá bằng `package-lock.json`; thay đổi dependency phải đi qua package manager.
- `VITE_ORCHESTRATOR_URL` dùng `.` cho production same-origin qua nginx và URL tuyệt đối cho dev. `lib/api/client.ts` bắt buộc chuẩn hoá `.` hoặc `/` thành base rỗng; mọi API path phải là đường dẫn tuyệt đối bắt đầu bằng `/api/` (ví dụ `/api/v1/projects`). Cấm ghép thành `./api/...` hay chuỗi URL tương đối vì khi đang ở deep link như `/projects/abc/queue-monitor`, trình duyệt sẽ gọi nhầm `/projects/abc/api/...` và nginx có thể trả `index.html`.
Không hard-code host/port trong code feature.

## 7. Kiểm thử & Definition of Done cho một feature

- Vitest + Testing Library cho component/hook; tầng api của feature được test với fetch stub kiểm tra method/path/body (mock dựng tay, kiểu dữ liệu vẫn lấy từ generated schema; không dùng MSW/`openapi-msw` dù `msw` còn trong `devDependencies`). Ít nhất: test cho query/mutation hooks chính và cho các component có logic trạng thái (badge mapping, confirm dialog, A/B compare).
- Playwright là bắt buộc từ Phase 0a và hiện gồm 12 spec (danh sách ở bảng trạng thái đầu tài liệu), chỉ Chromium. Chạy trên Vite `preview` dùng `page.route()`/`route.fulfill()` để mock API: deep link, route params, luồng theo tác vụ của từng stage, kiểm tra không tràn ngang theo viewport và tỉ lệ khung hình, và hộp thoại căn giữa. CI còn chạy `scripts/test_nginx_prod.sh` trên **production image với Nginx thật** và một Orchestrator mock cô lập trong Docker network: kiểm tra `/` và `/projects/test-project/queue-monitor` trả cùng SPA `index.html`, `/healthz` được proxy tới upstream, và `/api/__smoke` tới đúng upstream với đường dẫn tuyệt đối được giữ nguyên. Smoke này không khởi chạy Orchestrator/DB/Redis thật; integration test thật là suite riêng.
- Một feature chỉ "xong" khi đồng thời: `tsc` + `vite build` pass; đủ bốn trạng thái hiển thị; không JSON dump; có media preview thật ở nơi có media; test của feature pass; lint pass; không vi phạm các mục 3–6 của tài liệu này. PR thay đổi giao diện phải kèm **ảnh chụp màn hình** các màn hình chính đã thay đổi (trước/sau nếu là viết lại) trong mô tả PR.

## 8. Lộ trình chuyển đổi từ trạng thái hiện tại

Mỗi phase là một PR riêng; không gộp refactor nền móng với viết lại nhiều feature trong cùng một PR. Các Phase 0–4 dưới đây đã được giao; mỗi mục có một dòng **Trạng thái** ghi mức độ thực tế (bảng chi tiết theo tính năng ở đầu tài liệu). "Đã giao" nghĩa là code và test có trong repo, không phải đã kiểm với backend/provider thật.

> **Lịch sử quyết định — PR #42 (đã đóng, không merge):** PR `feat/studio-web-workspace` từng thử nới Docker build context lên root monorepo, mở rộng contracts viết tay, thêm CSS viết tay và hiển thị JSON thô. PR này đã được đóng mà không merge. Phạm vi chức năng (các module và luồng người dùng) được giữ làm đầu vào yêu cầu cho Phase 1–2, nhưng mã của nhánh đó không được dùng làm nền. ADR-007 ghi lại lý do chọn generated OpenAPI contracts và giữ build context của frontend độc lập.

- **Phase 0a — Frontend foundation:** cài stack đã chốt; commit `package-lock.json`; đổi cả hai Dockerfile frontend sang `npm ci`; thêm `.dockerignore`; dựng `lib/api/client.ts`, router/app shell, theme token trong `styles/globals.css`, ESLint/Prettier và luật layering/raw API access; đưa frontend lint vào `scripts/lint.sh` và CI; giữ `scripts/test.sh web` làm gate typecheck/build và cập nhật job `frontend-build` để cache theo lockfile, chạy `npm ci`, unit test và Playwright smoke trên Vite production preview. Nginx-container smoke được bổ sung vào CI và chạy sau khi production images được build. Chưa viết lại feature. **Trạng thái: đã giao** (PR #49).
- **Phase 0b — Pipeline OpenAPI (PR #52):** `scripts/export_openapi.py` xuất tài liệu OpenAPI của FastAPI ở chế độ offline vào `apps/orchestrator/openapi.json`; `apps/studio-web/src/lib/api/schema.d.ts` được sinh từ snapshot đã commit bằng CLI `openapi-typescript@7.13.0`. Exporter đặt `ENVIRONMENT=development` trước khi import settings và không khởi chạy FastAPI lifespan, vì vậy không cần DB hoặc Redis. CI đồng bộ dependency Python đã khóa và cài dependency frontend bằng `npm ci` ở các job độc lập; bộ test Python kiểm tra tính tái lập và phát hiện snapshot lỗi thời, còn job OpenAPI kiểm tra snapshot cùng TypeScript schema ở chế độ chỉ đọc. Chạy `bash scripts/check_openapi.sh` để kiểm tra cả hai artifact tại máy local; `scripts/test.sh all` cũng bao gồm bước này. Không sửa tay file được sinh tự động: cập nhật route/model, xuất lại snapshot, sinh lại types, xem diff rồi commit các artifact liên quan cùng nhau. **Trạng thái: đã giao** (PR #52).
- **Phase 0c — Typed API + migration consumers:** backend response contracts và generated snapshots đã merge ở PR #56–#59; CI hiện bắt buộc response model cho 13 router và audit OpenAPI xác nhận 0 generic/missing success response schemas. PR #60 bắt đầu consumer migration bằng cách chuyển các query hiện có (`/api/v1/projects`, `/api/v1/connections`, `/healthz`) sang kiểu suy từ generated `paths` và thêm test cho kiểu response; các feature tiếp theo phải làm tương tự khi được triển khai, không khai báo interface response song song. `packages/contracts` đã được gỡ sau khi scan xác nhận không còn import. Phase 0a/0b là prerequisite; queue-monitor chỉ được bắt đầu sau khi queue API và consumer contract cần thiết đủ typed; shot-board chỉ khi pipeline + queue + batch/takes đủ typed. Không chặn feature của router đã sẵn sàng chỉ vì router không liên quan còn thiếu response model. **Trạng thái: đã giao** (PR #56–#60); `bash scripts/check_openapi.sh` và `python3 scripts/audit_openapi_responses.py --strict` là gate.
- **Phase 1 — Vòng sản xuất lõi:** Queue Monitor đã merge (commit a6c6fbd) sau khi queue contract đã typed; shot-board phần A (danh sách/sửa shot, enqueue, batch launch) đã có consumer typed và test với API mock; phần B (media preview + duyệt take A/B, chọn take, flag continuity) đã có consumer typed, test với API mock và một lượt chạy Chromium trên stack local thật với provider `mock` (2026-10-23); chưa kiểm với provider thật. **Trạng thái: đã giao**, mức GẦN XONG (xem bảng trạng thái); Shot Board/Queue Monitor đã được dựng lại theo prototype (R7).
- **Phase 2 — Quản trị:** script-studio, projects, connections, system-ops sau khi các router tương ứng đã typed. **Trạng thái: đã giao** (UI nối API thật, test với API mock; GẦN XONG).
- **Phase 3 — Workflow canvas:** dựng lại bằng @xyflow/react sau khi workflow request/response schema đã typed theo mục 5.5. **Trạng thái: đã giao** cho đồ thị/layout/dry-run; phần thực thi node vẫn là MOCK-STUB (mô phỏng ở backend).
- **Phase 4 — Timeline editor:** dựng theo mục 5.6 khi timeline/export schema đã typed, gồm export job polling. **Trạng thái: đã giao** thành hai stage Dựng và Xuất (MỘT PHẦN/GẦN XONG tương ứng; clip audio và lane nhạc chưa render).

## 9. Anti-patterns bị cấm (rút từ các bản sinh tự động đã bị loại)

- Tự chế hook fetch/polling thay cho TanStack Query.
- Định nghĩa tay API types/payload trong frontend, hoặc gọi endpoint chưa đối chiếu OpenAPI.
- Hiển thị JSON thô thay cho giao diện domain; "canvas" không có canvas; "timeline" không có trục thời gian.
- CSS toàn cục viết tay dài, hard-code màu, không design token; giao diện không icon hoặc dùng emoji thay icon.
- Lưu admin token xuống storage của trình duyệt.
- Sao chép server data hoặc trạng thái đã có trên URL vào Zustand store.
- Nới Docker build context để "lách" quy tắc import nội bộ app, thay vì đưa thứ cần dùng vào trong app.
- Import ra ngoài `apps/studio-web` (kể cả alias tới `packages/contracts`).
- Nhánh/PR gộp nhiều phase, hoặc tuyên bố "đã kiểm thử" khi chưa chạy build/test thật (theo chuẩn báo cáo bằng chứng trong `AGENTS.md`).
