# Arm B — six-part text(+reference)-to-video: notes

Source skills:
- P = `/Users/khainq/NAL/Vibe Coding/muse-video-prompt-skill/` (primary; it wins where they conflict)
- S = `/Users/khainq/NAL/Vibe Coding/muse-video-skill/references/` (model-compiler.md and reference-image-over-text.md, used only where P points at them)

Script: `muse-studio/docs/evidence/muse2api/2026-12-05-ve-tau-real-flow/ve-tau-2147.museflow`, treated as the director's final answers (P: CONSTITUTION.md §2 FINAL CUT; S model-compiler.md "不替代创意判断" says the same). I took nothing out of the script and added no creative content: no new beats, props, camera moves or dialogue.

The prompts were built by `/private/tmp/claude-501/s/112896332703/scratchpad/abtest/gen_B.py` so that shared blocks are byte-identical across files. Nothing was generated and no network call was made.

## Rules applied, and where each comes from

| # | Rule | Source | How it shows up in the prompts |
|---|------|--------|--------------------------------|
| 1 | Six-part template, field order: [duration/aspect] [one-line scene] → 人物 → 场景(地点/时间/光线/氛围) → 剧情/节拍 with a time axis → 镜头语言(机位/运镜/景别/稳定/禁止的运镜) → 声音 → 对白语言 → 参考图说明 → 限制 | P references/prompt-template.md §通用模板; the six-part idea is from S model-compiler.md §Prompt 六段式编译模板 (P's header credits it) | Every file follows this order. Style (S's "Style" part) goes into the header line, because P's template has no separate style field. Lighting and palette go under 场景 (光线 / 色调 / 氛围). |
| 2 | Write in Chinese (the templates are Chinese); dialogue is the exception | P SKILL.md Operating Rule 1 + the templates; the test brief | Prompts are in Chinese. Only the quoted Vietnamese lines are not. |
| 3 | Character description reused **verbatim** in every segment ("改写是变脸第一诱因"), down to colour and cut | P references/consistency.md §有效手段 #1; prompt-template.md §写作纪律 | Fixed AKIRA and HANA blocks pasted unchanged into every shot where that character appears. That includes 1.3 (hands only). The scene/light/palette block is also verbatim; only the time and clock reading change by scene. |
| 4 | Strong face-lock instruction at the very start of the prompt ("聊胜于无") | P consistency.md #3 | First paragraph of every file. The wording is the skill's text verbatim. For the scene-2 shots it covers both people ("两人不得互换长相" names the two-person case). |
| 5 | Reference-image scope declaration (only the declared part is used) | P consistency.md #4; prompt-template.md field 参考图说明; case 北京胡同周五早晨 | See "Reference-image scope declaration" below. |
| 6 | Negative anchoring: 不要面部漂移/身体比例变化/衣服变形/手指畸形; the limit list "宁多勿少"; past failures (穿模, 入镜, 磨皮) listed explicitly | P consistency.md #6; prompt-template.md §写作纪律 + template 限制 | One shared 限制 line = the script's [NEGATIVE] list translated + the skill's anchors + 穿模/磨皮, then one shot-specific item per file. |
| 7 | Key constraints written as **strong constraints in a paragraph of their own** (weak ones get ignored) | P prompt-template.md §POV variant; case 天台落日 POV | A separate paragraph in every file: "Akira alone; Hana 绝不入镜" for 1.1–1.3, "only these two people" for 2.1–2.3, and "only hands, face never in frame" for 1.3. |
| 8 | Direction words fixed hard (走出/走进; left→right) | P case 北京胡同 (v2 direction reversed) and case 男友视角玄关 (spell out cause and order) | 1.1: "从画面左侧朝画面右侧方向（只能从左往右）". 2.1: "从门里走出来（是走出来，不是走进去）" and "只能从右往左". Matching anti-items appear in 限制. |
| 9 | Colour words made absolute | P case 东京地铁 (颜色词要绝对化) | Applied to the identity colours most likely to drift: Akira's hair "赤褐色（红棕色，不是黑色也不是金色）", scarf "暗芥末黄，不是橙色", Hana's hair "纯黑色". |
| 10 | Declare the aspect ratio in the prompt | P references/model-notes.md §硬限制 (画幅) | Header "【5秒｜16:9｜24fps】". |
| 11 | Describe the sound atmosphere in words; the model generates the audio itself | P model-notes.md (自带合成音效) | 声音 field = the script's Âm thanh (plus Nhạc for 2.3). Shots without dialogue state "本段无台词、无人声对白" (the template's 声音 asks for 台词（注明）). |
| 12 | Dialogue: Chinese quote marks, tone noted, lip-sync note "（声音与画面同步，口型与台词对齐，无文字叠加）" | P references/dialogue.md §台词写法 | 2.1 and 2.2: the line sits on its timestamp inside the beat, with tone taken from the script's (nhẹ nhàng)/(bình tĩnh). 声音 adds the voice from the character sheet, "only this one line" and the lip-sync note. |
| 13 | Dialogue language in its own final paragraph; the Taiwanese-Mandarin default is dropped when the user specifies the language; drop the line when there is no dialogue | P dialogue.md §默认项; prompt-template.md (对白语言…无对白则删) | 2.1 and 2.2 carry "对白语言：所有对白为越南语，按引号内原文逐字说出…". The other four files have no 对白语言 line. |
| 14 | Multi-segment film: every segment gets its own prompt and opens with "本段为 30 秒短片的第 N 段（X-Y 秒），延续上一段的同一人物/场景/光线/质感，人物服装发型面容严格保持一致。" | P prompt-template.md §多段长片; stitch-workflow.md §拆段 | All six files (1.1 is segment 1 and only establishes). The cut shots add "与上一段之间是硬切，换成新机位" (script: cắt). |
| 15 | Continuous shots without a snapshot: state the continuation in text | P prompt-template.md §多段长片 (text declaration) + the test brief | 1.2 and 2.2: "本段开头直接接续上一段最后一帧：<the previous shot's Khung cuối>", and the first beat restates that frame. |
| 16 | Camera terms | S model-compiler.md §镜头运动术语翻译表 (Chinese DP-term column only; the English Seedance fragments are not used because P writes Chinese) | 固定机位（三脚架锁定）, 平视, 全景/中全景/中景/特写, 俯拍, 慢推（几乎察觉不到的缓慢前推）. The script's VIDEO SUFFIX ("camera performs only the described movement") becomes the 禁止的运镜 list. |
| 17 | Keep the emotional beats | S model-compiler.md §Narrative Anchor (consistent with P's "原样传入") | The script's Cảm xúc lines are kept in the beats: "神情从淡淡的好奇转为专注" (1.2), "从惊讶转为担忧 / Akira 保持平静" (2.2), "一动不动" (2.3). |
| 18 | Time axis per beat, kept within the segment | P prompt-template.md §写作纪律 | The beats use the script's own 0–2/2–5 s and 0–3/3–5 s splits, and each ends with "结束画面：<Khung cuối>". |

## Reference-image scope declaration used

Identical in all six prompts:

> 参考图说明：共两张参考图，按顺序：参考图1 = Akira Seno 角色设定图；参考图2 = Hana Kirishima 角色设定图。只参考对应人物的外观（脸、发型、服装与标志配饰），不参考设定图的背景、排版、文字标注、姿势、构图和光线。参考图不是开场画面，不要把设定图的画面放进视频。

Scene 1 (1.1–1.3) appends: `本段只用参考图1；参考图2的人物本段不出场。`
Scene 2 (2.1–2.3) appends: `本段两人都出场，各自对应自己的参考图。`

Why the scope includes costume: the skill's example scope is face only ("只参考面部特征，不参考服装配饰发型背景"), because there the reference photo's clothes differed from the clothes wanted. Here the sheets are the film's own character designs, and their costume matches the script. So the scope covers the character's appearance and excludes everything else on the sheet (background, layout, labels, pose, composition, lighting), and it says the sheet is not the opening frame.

## Conflicts resolved (P wins)

- **Reference-image-over-text vs verbatim description.** S reference-image-over-text.md says not to restate in text what a reference image already shows. P consistency.md ranks verbatim text description first and calls built-in Muse reference images weak (the 以晴 and 锁脸四连测 cases: "内置视频'像谁'这件事不存在"). P wins, so the full character description stays in every prompt. From S I kept only the idea of naming images by order ("参考图1/参考图2", the counterpart of `image_ref_N`), which P's 参考图说明 field also supports.
- **S's Seedance-specific mechanics are not used**: arkcli, image_ref weights, first_frame_ref, video_ref, the 5-slot allocation, English prompt translation. They do not apply to Muse's built-in model.
- **Per-segment declaration vs face-lock "at the very start".** Both want the first position. The face-lock goes first (P consistency.md says "附在提示词开头"). The segment declaration comes immediately after it, still ahead of all shot content.

## Could not apply / deviations, and why

1. **No `resume_from_snapshot_id`** for 1.2 and 2.2 (nor for the others). P SKILL.md step 4, stitch-workflow.md and consistency.md #5 chain segments by snapshot. The test interface cannot do this. Continuity is declared in text only (rule 15). Per the skill's own 旗袍麻将 case correction, a snapshot would not have guaranteed identity anyway.
2. **"每段 2-3 个镜头" / about 10 s per segment** (stitch-workflow.md, prompt-template.md). The test fixes one shot = one 5 s request, so each segment holds one shot. P model-notes.md says duration is roughly 10 s and not controllable. The 5 s target is declared in the header, but the model may not honour it.
3. **Pure text preferred / use fewer reference images** (P SKILL.md step 3 "纯文本优先"; cases 晓晓 and 锁脸四连测). The test requires the two sheets to be attached, so they are scoped (rule 5) and paired with the face-lock (rule 4), as P prescribes for when references are used. Both images are attached to every request in the fixed order, including the scene-1 shots where Hana does not appear. That is why those prompts tell the model in a separate strong paragraph that she must not enter the frame.
4. **ASCII filenames for references** (P SKILL.md rule 5, model-notes.md). This is out of scope for prompt text. Whoever submits must make sure the two sheet files have ASCII names, or the upstream rejects them with HTTP 400.
5. **User approval of the prompt before running, frame extraction afterwards, case card** (P SKILL.md workflow 2/5/6, CONSTITUTION §2–§4). Not applicable: the script stands in for the approval, and this arm only writes prompts. Audio, Vietnamese pronunciation, lip sync and motion continuity have to be checked by a human (P dialogue.md §盲区声明; model-notes.md §我的盲区).
6. **Upstream `cinematic-shot-design` and downstream `ai-director-video-review`** (P integration.md). Not run; the script already provides the shot decisions.
7. **Inconsistency in the script, passed through unchanged.** The [SET] block puts the ticket window on the LEFT, while 2.1 has Hana step out of the ticket-office door at screen-right. 2.3 puts the clock above the ticket window at frame left. To avoid contradicting a single shot, the shared scene block names the set elements without left/right positions, and screen positions appear only in each shot's 构图 line, exactly as the script gives them per shot (1.1 and 2.3 left window, 2.1 right door). I did not reinterpret the geography.
8. **Clock/time.** Scene 1 uses 21:40. 2.1 and 2.2 use the scene-2 context time 21:44. 2.3 uses 21:47, because its first frame says the clock reads 21:47.
9. **Text in frame.** The script requires the handwritten "21:47" on the ticket and a clock face. These are kept as written: the script is final. Everything else is barred as text/subtitles/watermark, and 1.3 explicitly allows only "21:47" and the red stamp. The model may render the time imperfectly.
10. **Akira's umbrella** is part of his verbatim description ("随身一把透明塑料伞"). It is not in his hands after 1.2, where he leans it against the bench. The beats carry the umbrella's state, so the character block did not have to change.

## Character counts (Python `len`, UTF-8 text)

| File | Characters |
|------|-----------|
| 1.1.txt | 1411 |
| 1.2.txt | 1498 |
| 1.3.txt | 1487 |
| 2.1.txt | 1918 |
| 2.2.txt | 1910 |
| 2.3.txt | 1655 |

All are under the 3500-character limit.
