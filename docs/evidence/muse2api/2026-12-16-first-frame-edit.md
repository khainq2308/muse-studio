# First-frame edit in one sentence: real run (2026-12-16)

**Question.** muse.ai has no inpainting: the gateway rejects `mask` on `/v1/images/edits`. Can a shot's first frame still be changed in one place while the rest is kept? The approach is to send the current frame back as the first reference, add a copy with a red box around the area to change, and give an instruction to redraw the frame unchanged except for that change.

**Setup.**
- Local muse2api gateway, browser driver. Account `thuong883355` was preferred because the other account had used its weekly allowance.
- Orchestrator from this branch on a copy of the dev DB (`run-muse-studio` stack) with a temporary ARQ worker.
- Project `proj_2f6e0db617`, a duplicate with content of the Conan v4 project, shot 5 ("Ran giục vào nhà").
- Two image generations in total:
  1. The shot's first frame (the duplicate holds no generated media).
  2. The edit.

**Request.**
`POST /api/v1/projects/proj_2f6e0db617/shots/sht_f74d23af81/first-frame-image/edit` with this body:
```json
{"connection_id": "conn_874fe6e7", "instruction": "đổi chiếc ô Ran đang cầm thành màu đỏ tươi",
 "region": {"x": 0.18, "y": 0.0, "w": 0.56, "h": 0.62}}
```
- The job sent two references: `[ast_91979ed73e (frame), ast_0455831d72 (red-boxed copy)]`.
- The prompt is `first_frame_edit_prompt(…, marked=True)` (`services/frame_edit.py`).

**Result.** ![before / boxed copy / after](2026-12-16-first-frame-edit.jpg)
- The job succeeded in about 50 s. The result `ast_7b08c154b5` became the shot's `first_frame_asset_id`; the old frame stays as an asset.
- The umbrella turned bright red.
- Ran's pose, face and hoodie were kept, and so were Conan, the wall lamp, the door, the clock tower, the rain and the night lighting.
- No red box or marking is left in the output.
- The instruction was written in Vietnamese, as an operator would type it.

**Limits.**
- This is one run with one kind of change (a colour inside a boxed object).
- Structural changes, such as closing the umbrella or moving a hand, and edits without a region were not run.
- Without inpainting, the whole frame is redrawn. Small drift outside the box is possible and should be judged per edit.
