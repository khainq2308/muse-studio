# MuseFlow Script v2

Status: **approved; layers 1–3 implemented in the backend** (strict parser and validator in
`apps/orchestrator/muse_orchestrator/services/script_v2.py`, compiler support, migration
`0006_shot_script_v2_fields`; normalizer in `services/script_normalizer.py` run as the ARQ job
`normalize_script_job`, migration `0007_script_normalization_jobs`; ADR-018). API:
`GET /api/v1/projects/{id}/scripts/v2-template`, `POST /api/v1/projects/{id}/scripts/normalize`,
`GET /api/v1/projects/{id}/scripts/normalize/{job_id}`, `POST /api/v1/projects/{id}/scripts/validate`
(check without saving). Studio: the script import desk has "Mẫu MuseFlow v2", "Kiểm tra" (issues by
line, click to select the line) and "Chuẩn hóa sang v2" (connection/model, progress, side-by-side
review of the editable draft, re-check, use the draft); a rejected v2 import lists its issues.
Not yet: reference sheets, and a run of the normalizer against the real `muse-chat` model. See [Compatibility](#compatibility) for scripts without the
`MUSEFLOW 2` marker.

## Why a canonical format

A video model has no memory between shots. Every shot is one independent generation. What
keeps characters, locations and camera language consistent across a film is:

1. the same locked descriptions repeated in every compiled prompt (Story Bible locks);
2. the same reference images sent with every shot (character and set sheets);
3. frame chaining where one shot continues the previous one.

None of this can be guessed from free prose. A heuristic parser can mistake a mentioned
character for a present one ("Kenji says Daiki is upstairs" puts Daiki in the shot), cannot
tell which "Mori" is meant, and cannot split a scene into shots. So the pipeline uses three
layers:

| Layer | Input | Output | Who |
|---|---|---|---|
| 1. Canonical format (this document) | — | a script every shot of which is explicit | spec |
| 2. Strict parser + validator | v2 script | Story Bible, scenes, shots, or line-level errors | deterministic code |
| 3. Normalizer | any script (prose, screenplay, scene blocks) | a v2 script for the operator to review | LLM (`muse-chat` through the muse2api gateway) |

The operator always approves the normalized v2 text before it is applied. The parser never
guesses: anything ambiguous is a validation error, not a default.

## File layout

```text
MUSEFLOW 2

[STYLE]          one block
[CHAR]           one entry per character
[SET]            one entry per location
[PROP]           optional, one entry per recurring prop
[NEGATIVE]       optional, global negative terms
[VIDEO SUFFIX]   optional, sentence appended to every video prompt

CẢNH 1 (0:00–0:10): Scene title
  scene fields
  SHOT 1.1 (4s): Shot title
    shot fields
  SHOT 1.2 (6s): ...
CẢNH 2 ...
```

- The first non-empty line `MUSEFLOW 2` switches the analyzer to strict mode.
- Keys are accepted in Vietnamese or English (aliases in the tables below). Values follow the
  language rule in [Decisions](#decisions): prompt-facing text in English, spoken and
  displayed text in the project language. Controlled-vocabulary items compile to canonical
  English.
- Indentation is optional. A field is one line, `Key: value`. A list field takes a
  comma-separated value.
- `CODE` identifiers are `UPPER_SNAKE_CASE`, 2–64 characters, unique within their section.

## Lock sections

### `[STYLE]`

| Key (vi / en) | Required | Meaning |
|---|---|---|
| `Chất liệu` / `Medium` | yes | e.g. "2D Japanese detective anime, cel-shading" |
| `Chỉ đạo hình ảnh` / `Art direction` | yes | linework, proportions, lighting rules |
| `Bảng màu` / `Palette` | no | palette description |
| `Khung hình` / `Frame` | no | `16:9, 24fps`; validated against the project settings |
| `Âm thanh trong video` / `Audio in video` | no | `có` / `yes` (default) or `không` / `no`: whether dialogue, narration and sound notes are compiled into the video prompt so the model renders them, or kept for subtitles and the audio track only |
| `Giọng dẫn` / `Narrator voice` | if any scene has narration | fixed narrator voice description |

### `[CHAR]`

```text
CONAN_EDOGAWA: Conan Edogawa
  Ngoại hình: 7-year-old boy, spiky black hair, blue eyes, large black-rimmed glasses
  Trang phục: red bow tie, navy blazer, white shirt, gray shorts, red sneakers, silver watch (left wrist)
  Diễn xuất: observant, calm, restrained expressions
  Tham chiếu: conan_sheet.png
```

| Key | Required | Compiled into |
|---|---|---|
| `Ngoại hình` / `Appearance` | yes, unless the DNA fields are given | immutable traits (every shot with the character) |
| DNA: `Khuôn mặt` / `Face`, `Mắt` / `Eyes`, `Tóc` / `Hair`, `Vóc dáng` / `Build`, `Độ tuổi cảm nhận` / `Apparent age`, `Biểu cảm` / `Signature expression`, `Phụ kiện nhận diện` / `Signature detail` | no (recommended) | the character DNA: compiled after `Ngoại hình`, always in this order and as `face: …; eyes: …; …`, into the immutable traits; also kept as `mutable_attributes.dna` |
| `Trang phục` / `Outfit` | yes | default outfit; a shot may override it |
| `Diễn xuất` / `Acting` | no | acting cue appended to the character lock |
| `Giọng` / `Voice` | if the character speaks | fixed voice description (gender, age, timbre, accent, language), repeated with every line so the voice stays the same across shots |
| `Tham chiếu` / `Reference` | no | reference image (asset id or uploaded file name); makes the reference lock required |

**Character DNA.** Instead of one free-text `Ngoại hình`, a character can be defined by the seven
DNA fields above. The compiler writes them in a fixed order with fixed labels, so every prompt of
the character carries the same identity text word for word; only the action, camera, emotion and
setting change from shot to shot. A character that uses some DNA fields but not all gets the
warning `V2_DNA_INCOMPLETE`. `Phụ kiện nhận diện` should be one detail that identifies the
character at a glance (large round glasses, a pendant, a hair tuft). The DNA complements the
Story Bible reference images; it does not replace them, because text alone let characters drift
on muse.ai (`docs/evidence/muse2api/2026-10-29-consistency-p0-audit.md`).

Appearance and outfit are separate on purpose: outfit changes per scene (wet coat, pajamas)
without touching the face and hair lock.

### `[SET]`

```text
LIBRARY: Locked library
  Bố cục: rectangular room; oak desk slightly left with green-shaded lamp; inward-opening door on the SOUTH wall; paned window with brass latch on the NORTH wall; stone fireplace in the NORTH-EAST corner
  Ánh sáng: warm desk lamp, cold window light
  Tham chiếu: library_sheet.png
```

| Key | Required | Compiled into |
|---|---|---|
| `Bố cục` / `Layout` | yes | spatial anchors: fixed positions of doors, windows, furniture |
| `Ánh sáng` / `Lighting` | no | default lighting rule (a scene may override with its state) |
| `Tham chiếu` / `Reference` | no | set reference image |

Layout should name walls or screen sides ("door on the SOUTH wall", "fireplace frame right
from the doorway") so every shot of the set agrees.

### `[PROP]`, `[NEGATIVE]`, `[VIDEO SUFFIX]`

- `[PROP]`: `CODE: description` per line; shots list props by code (`Đạo cụ: NYLON_LINE`).
- `[NEGATIVE]`: comma-separated terms, added to every shot's negative prompt.
- `[VIDEO SUFFIX]`: one sentence appended to every compiled video prompt.

## Scenes

```text
CẢNH 3 (0:20–0:40): Tiếng động lúc chín giờ
  Bối cảnh: LIVING_ROOM | night, storm outside, 9:00 PM
  Lời dẫn: Đúng chín giờ, một tiếng va đập vang lên từ tầng hai.
```

| Key | Required | Meaning |
|---|---|---|
| `Bối cảnh` / `Set` | yes | `SET_CODE \| state`; the state (time, weather, lighting) is inherited by the shots |
| `Lời dẫn` / `Narration` | no | scene narration; written per shot as `Thoại: … NARRATOR (ngoài khung): "…"` so it has a time and a shot |
| `Tóm tắt` / `Summary` | no | review note, never in the prompt |

The time range in the header is the scene's span on the film timeline. The shots' durations
must add up to it (± 0.5 s), otherwise validation fails.

## Shots

```text
  SHOT 3.1 (4s): Đồng hồ điểm chín giờ
    Nhân vật: —
    Cỡ cảnh: close-up
    Góc máy: eye-level
    Chuyển động máy: static
    Bố cục: antique pendulum clock face filling the frame, hands at exactly 9:00
    Khung đầu: pendulum mid-swing, hands at 9:00
    Khung cuối: pendulum at the end of its swing
    Hành động: 0–4s three resonant chimes, the pendulum keeps swinging
    Âm thanh: three deep chimes
    Negative: wrong clock time
    Nối khung: cắt

  SHOT 3.2 (6s): Yuka ở đầu cầu thang
    Nhân vật: YUKA_KOBAYASHI, KOGORO_MORI, RAN_MORI, CONAN_EDOGAWA
    Trang phục: KOGORO_MORI=gray suit still damp from the rain
    Cỡ cảnh: medium-wide
    Góc máy: low
    Chuyển động máy: pan right, slow
    Bố cục: staircase frame left, the three guests frame right with their backs to camera
    Khung đầu: Yuka appears at the top of the stairs, pale
    Khung cuối: a teacup shatters at her feet; everyone looks up at her
    Hành động: 0–2s muffled crash from upstairs; 2–4s Yuka screams and runs down two steps; 4–6s she drops the teacup, the others turn
    Thoại: 2.5s YUKA_KOBAYASHI (hoảng hốt, nhanh): "Chú Daiki…!"
    Âm thanh: muffled crash upstairs, short scream, porcelain shattering
    Nối khung: cắt
```

| Key (vi / en) | Required | Values |
|---|---|---|
| `Nhân vật` / `Cast` | yes | CHAR codes **visible in frame**, or `—` for none. Characters only mentioned in dialogue are not listed. |
| `Trang phục` / `Outfit` | no | `CODE=outfit` overrides for this shot |
| `Đạo cụ` / `Props` | no | PROP codes |
| `Cỡ cảnh` / `Size` | yes | see [Shot size](#shot-size) |
| `Góc máy` / `Angle` | yes | see [Camera angle](#camera-angle) |
| `Chuyển động máy` / `Move` | yes | see [Camera move](#camera-move) |
| `Bố cục` / `Framing` | yes | free text: where each subject is in the frame |
| `Khung đầu` / `Start` | yes | state of the first frame; `—` allowed with a warning (pure establishing or atmosphere shots) |
| `Khung cuối` / `End` | yes | state of the last frame; `—` allowed with a warning |
| `Hành động` / `Action` | yes | timed beats `0–3s …; 3–6s …` covering the whole duration |
| `Cảm xúc` / `Emotion` | no | the visible emotion and expression of the characters in this shot ("Kenji: forced calm, sweat on his temple"); compiled into the first-frame prompt, the full prompt and the motion-only prompt (the performance changes over the clip) |
| `Ánh sáng` / `Lighting` | no | this shot's lighting when it differs from the set's default (a lightning flash, a flashlight beam, a sepia flashback); it replaces the set's lighting in the first-frame prompt and is added to the full prompt. The motion-only prompt leaves it out: the first frame already shows it |
| `Liên tục` / `Continuity` | no | facts that start in this shot and hold in the later shots of the scene, as `subject: state; subject: state` ("Library door: broken open; KENJI: coil of line in his vest pocket"). Each shot inherits the facts of the earlier shots of its scene; the same subject replaces a fact and `subject: -` ends it. The effective state goes into the first-frame prompt and the `Continuity:` section of the full prompt |
| `Hướng` / `Screen direction` | no | each visible character's screen side and where they look or move, as `CODE: screen-left\|center\|screen-right, looks\|walks screen-left\|screen-right\|at camera\|away; …` ("CONAN: screen-right, looks screen-left at KENJI"). Carried through the scene like `Liên tục`: write it in the scene's first shot and again when a side or facing changes. A change of side gets the `SCREEN_DIRECTION_FLIP` lint warning unless a shot says the character walks, enters or leaves there, the cut crosses the axis on purpose (`vượt trục`), only the hands are seen (`hands only`), or the shot is overhead or POV. The effective direction goes into the first-frame, full and image-to-video prompts and the first-frame check |
| `Thoại` / `Dialogue` | no | one line per key, see [Dialogue and voice](#dialogue-and-voice) |
| `Âm thanh` / `Audio` | no | sound effects and ambience of this shot |
| `Nhạc` / `Music` | no | music cue (mood, instruments, in/out) |
| `Negative` | no | shot-specific negative terms |
| `Nối khung` / `Link` | no | `cắt` / `cut` (default) or `nối tiếp` / `continue` = frame chain from the previous shot's last frame |
| `Prompt bổ sung` / `Extra` | no | free text appended to the compiled prompt, for what the fields cannot say |

Shot numbers are `scene.shot` and must be consecutive. Durations are whole or half seconds
(the gateway sends whole seconds).

### Dialogue and voice

```text
Thoại: [time] SPEAKER [(ngoài khung)] [(emotion, pace)]: "line"
```

- `time`: start within the shot (`2.5s`); optional, default right after the previous line.
- `SPEAKER`: a CHAR code, or `NARRATOR` for the narrator voice.
- `(ngoài khung)` / `(off-screen)`: voice-over; the speaker need not be in `Nhân vật` and no
  lip sync is asked for. An on-screen speaker must be listed in `Nhân vật`.
- `(emotion, pace)`: delivery, e.g. `(thì thầm, chậm)`, `(tự tin, to)`.
- The line text stays in the project language: it is what is spoken and what the subtitle shows.

When `Âm thanh trong video` is on, the compiler adds an `Audio:` section to the video prompt:
each line as `<Name> (<voice lock>) says in Vietnamese, <delivery>, at <time>: "<line>"`, plus
the `Âm thanh` and `Nhạc` notes; on-screen lines ask for lip sync, off-screen lines for a
voice-over. The same lines are always exported as subtitles with their timing.

Spoken lines must fit the shot: about 2.5 words per second of Vietnamese speech, so a 4 s
shot holds roughly 10 words. Longer lines fail validation (`V2_LINE_TOO_LONG`).

Whether a given provider model actually renders speech is a capability to verify per model
(one test shot with a short line); until verified for `muse-video`, the queue records the
request but the result is checked by the operator.

### Controlled vocabularies

#### Shot size

| Canonical | Aliases |
|---|---|
| `extreme_wide` | toàn cảnh rộng, extreme wide |
| `wide` | toàn cảnh, wide, establishing |
| `medium_wide` | trung toàn, medium-wide, full shot |
| `medium` | trung cảnh, medium |
| `medium_close_up` | cận trung, medium close-up |
| `close_up` | cận cảnh, close-up |
| `extreme_close_up` | đặc tả, extreme close-up, macro, insert |
| `over_the_shoulder` | qua vai, over-the-shoulder, OTS |
| `two_shot` | hai người, two-shot |

#### Camera angle

`eye_level` (ngang tầm mắt), `low` (góc thấp), `high` (góc cao), `overhead` (từ trên xuống,
top-down), `dutch` (nghiêng), `pov` (góc nhìn nhân vật).

#### Camera move

`<type> [direction] [speed]`

| Type | Aliases | Direction |
|---|---|---|
| `static` | tĩnh, cố định, locked-off | — |
| `pan` | lia ngang | left / right |
| `tilt` | lia dọc | up / down |
| `dolly` | đẩy máy, dolly | in / out |
| `push_in` | đẩy vào chậm, push-in | — |
| `tracking` | bám theo, tracking | left / right / forward / backward |
| `crane` | cẩu máy | up / down |
| `orbit` | xoay quanh | left / right |
| `zoom` | zoom | in / out |
| `handheld` | cầm tay | — |

Speed: `slow` (chậm), `medium` (vừa), `fast` (nhanh); default `slow`. One move per shot; a
shot that needs two moves is two shots.

## Validation

Errors stop the import; warnings are shown with the proposal.

| Code | Level | Rule |
|---|---|---|
| `V2_UNKNOWN_CODE` | error | a CHAR/SET/PROP code used in a shot is not defined |
| `V2_MISSING_FIELD` | error | a required lock or shot field is missing |
| `V2_BAD_VOCAB` | error | size, angle or move is not in the vocabulary (message lists the accepted values) |
| `V2_DURATION_MISMATCH` | error | shot durations do not add up to the scene's time range |
| `V2_BEATS_GAP` | warning | action beats do not cover the shot duration |
| `V2_LINK_WITHOUT_PREVIOUS` | error | `nối tiếp` on the first shot of the film |
| `V2_LINK_ACROSS_SET` | warning | `nối tiếp` between shots on different sets |
| `V2_CAST_NOT_IN_TEXT` | warning | a listed character is not mentioned in framing, start, end or action |
| `V2_FRAME_MISMATCH` | warning | `[STYLE] Khung hình` differs from the project aspect ratio / fps |
| `V2_SPEAKER_NOT_IN_CAST` | error | an on-screen speaker is not listed in `Nhân vật` |
| `V2_VOICE_MISSING` | error | a speaking character has no `Giọng`, or narration without `Giọng dẫn` |
| `V2_LINE_TOO_LONG` | error | spoken lines do not fit the shot duration (≈ 2.5 words/s) |
| `V2_LINE_AFTER_END` | error | a line starts after the shot ends |
| `V2_FRAME_STATE_MISSING` | warning | `Khung đầu` or `Khung cuối` is `—` |
| `V2_LINK_NEEDS_FRAMES` | error | a `nối tiếp` shot has no `Khung đầu`, or the shot before it has no `Khung cuối` |
| `V2_ORDER` | error | scenes not numbered 1, 2, 3 … or shots not `scene.1, scene.2 …` |
| `V2_BAD_TIME` | error | a scene time range that does not move forward, or a non-positive shot duration |
| `V2_DUPLICATE_CODE` | error | a CHAR/SET/PROP code defined twice |
| `V2_UNKNOWN_KEY` | warning | a field name that is not in this specification (typo) |
| `V2_DNA_INCOMPLETE` | warning | a character uses some DNA fields but not all seven |
| `V2_REFERENCE_UNRESOLVED` | warning | `Tham chiếu` is not an asset id (upload the image and link it in the Story Bible) |

Every message names the line number and the shot (`SHOT 3.2, line 48: …`).

## Mapping to the data model

| v2 | Stored as | In the compiled video prompt |
|---|---|---|
| `[STYLE]` | style Story Bible entry | `Style:` section |
| `[CHAR]` appearance + acting / outfit | character entry `immutable_traits` / `current_outfit` | `Subjects:` section, per listed character |
| `[SET]` layout / lighting | location entry anchors / lighting rule | `Environment:` section |
| `[NEGATIVE]` + shot `Negative` | style negatives + `shots.shot_negative_prompt` | negative prompt |
| scene `Bối cảnh` state | scene time/lighting, inherited by shots | `Environment:` state |
| `Nhân vật` | `shots.subject_codes` | which character locks are included |
| size / angle / move | `shot_size`, `camera_angle`, `camera_motion` | `Camera:` section (canonical English) |
| `Bố cục` | `composition` | `Camera:` section |
| `Khung đầu` / `Khung cuối` | `action_start` / `action_end` | `Action:` `Starts:` / `Ends:` |
| `Hành động` | `action` | `Action:` section |
| `Giọng`, `Giọng dẫn` | character / style entry voice lock | `Audio:` section, with each line |
| `Thoại`, `Lời dẫn` | structured lines (speaker, time, delivery, off-screen) | `Audio:` section when audio in video is on; always exported as subtitles |
| `Âm thanh`, `Nhạc` | `shots.audio_notes` | `Audio:` section when audio in video is on |
| `Nối khung: nối tiếp` | `continuity_mode = frame_chain`, `previous_shot_id` | first frame = previous shot's last frame |
| `Tham chiếu` | `reference_asset_ids`, `requires_reference_lock` | reference images sent with the request |
| `Prompt bổ sung` | appended to `action` | end of the `Action:` section |

## Series: the next episode

A series keeps one Story Bible across episodes. Only the story changes; the characters, places,
props, style, reference images and the camera rules stay.

1. **New episode.** Project settings → **New episode** calls
   `POST /api/v1/projects/{id}/duplicate` with `story_bible_only: true` and an episode `name`. The
   new project gets the project settings and the whole Story Bible. The reference and style
   images are stored again under the new project. It gets no script revisions, scenes, shots,
   takes or media.
2. **Episode script.** A script imported with `keep_story_bible: true` (`POST …/scripts/import`,
   or `…/script-revisions/{id}/apply`) may use every existing code without defining it:
   - **Characters, sets and props** can be used directly. A character that already has a voice
     can speak.
   - **Style.** When the script has no `[STYLE]` section, the existing style is kept, including
     its narrator voice.
   - **New entries.** The header defines only new characters, sets and props. A code the script
     defines again updates that entry in place: its id, reference images and reference lock
     stay.
   - **What is replaced.** Applying the script replaces only scenes and shots; the Story Bible is
     never deleted.

   Studio turns `keep_story_bible` on by default when the project has a Story Bible and no shots
   yet, which is exactly the state of a new episode. The operator can turn it off to replace the
   whole pipeline.
3. **Normalizer.** A normalization job on such a project tells the model which codes already
   exist (and that `[STYLE]` exists). The model defines only new entries, and the draft is
   validated against the inherited Story Bible.

Without `keep_story_bible` a script must define every code it uses, as before (`V2_UNKNOWN_CODE`
otherwise).

## Normalizer (layer 3)

1. The operator pastes any script and chooses **Chuẩn hóa sang MuseFlow v2** (a background job;
   the chat model shares the gateway account with video generation, so a busy account is
   waited for, about 10 minutes at most per request).
2. The orchestrator sends this specification (condensed), the project settings and the script
   to `muse-chat` through the existing muse2api connection, asking for v2 text only.
3. The header (lock sections) is drafted first, then scenes in batches of at most 4 scenes or
   6000 source characters, each with the header attached. Scene and shot numbers and scene time
   ranges are rewritten in code from the shot durations, not trusted from the model. The draft
   is validated by layer 2; each failing block (or the header) is sent back once with its
   errors; anything still failing is returned to the operator with the issues marked.
4. The operator reviews the v2 text side by side with the original, edits it, then applies.
   The original script is kept as its own revision; the v2 text becomes a new revision.

The normalizer is the only step that interprets meaning: who is on screen, which "Mori" is
meant, where a scene splits into shots, which camera move a sentence describes. Because its
output is plain v2 text that the operator approves, a wrong guess is visible and editable
before anything is generated.

Limits to state in the UI: the chat model may shorten or drop details; long scripts are sent
scene by scene with the lock sections repeated; the reply is checked, not trusted.

## Generation consistency (after import)

- **Reference sheets**: a step that generates one image per CHAR and SET from its lock text
  (`muse-image`), for the operator to accept, re-roll or replace with an upload. Accepted
  sheets become the `Tham chiếu` of the entry and are sent with every shot.
- **Frame chain**: shots marked `nối tiếp` use the previous shot's last frame as their first
  frame; the queue dispatches shots in order (done) so the upstream frame exists.
- **One thread per scene** (optional, needs a gateway change): shots of one scene are sent as
  replies in one muse.ai thread so the agent can reuse its own keyframes.

## Compatibility

- **MuseFlow v1** (`SCENE n` / `SHOT n` with `- Key: value`) stays readable, with the current
  lenient behaviour.
- **Scene blocks with lock sections** (`[CHAR LOCK]:`, `CẢNH n (0:00–0:10): …` without SHOT
  lines) are read leniently today: one shot per scene, characters detected from their lock
  names, camera move and size inferred from the prompt text, with warnings. This is the
  input the normalizer is expected to replace.
- Strict validation applies only to scripts that start with `MUSEFLOW 2`.

## Decisions

1. **Voice is part of the shot.** Dialogue and narration are structured lines with a fixed
   voice per speaker, compiled into the video prompt when audio in video is on (muse.ai has a
   voice model; the earlier test script simply asked for no speech) and always exported as
   subtitles.
2. **Start and end frames are required**, with `—` allowed as a warning for atmosphere shots;
   frame-chained shots and the shot before them must state them (error).
3. **Language by purpose.** Everything compiled into the video prompt (appearance, outfit,
   layout, framing, start/end, action, negatives, voice descriptions) is written in English
   by the normalizer; what people read or hear (titles, dialogue lines, narration, summaries)
   stays in the project language. The original script is kept as its own revision.
