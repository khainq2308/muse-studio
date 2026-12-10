# MuseFlow v2: format reference for script writers

This is the reference file of the Gemini-app version of the `museflow-script-writer` skill. In the repository it is a copy of `.agents/skills/museflow-script-writer/references/format.md` with only this introduction changed. The Gemini app cannot run MuseStudio's validator, so check every rule below by hand. The user validates the script in MuseStudio afterwards.

## Skeleton

```text
MUSEFLOW 2

[STYLE]
Chất liệu: <medium, e.g. 2D Japanese mystery anime, cel-shading>
Chỉ đạo hình ảnh: <linework, proportions, lighting rules, camera rhythm; "no text, subtitles or watermark">
Bảng màu: <palette>
Khung hình: 16:9, 24fps
Âm thanh trong video: có
Giọng dẫn: <only when a scene has narration>

[CHAR]
CODE_NAME: Display Name
  Khuôn mặt: <face shape, fixed marks>
  Mắt: <shape, colour, glasses>
  Tóc: <style, colour, length, one distinctive detail>
  Vóc dáng: <height, build, age-appropriate proportions>
  Độ tuổi cảm nhận: <number>
  Biểu cảm: <signature expression>
  Phụ kiện nhận diện: <ONE detail recognisable at a glance>
  Trang phục: <default outfit, colours named>
  Diễn xuất: <acting cue>
  Giọng: <gender, age, timbre, language>          (required if the character speaks)

[SET]
CODE_SET: Display Name
  Bố cục: <fixed positions by wall or screen side: "ticket window on the LEFT; bench in the CENTER; ...">
  Ánh sáng: <default lighting>

[PROP]
CODE_PROP: <one-line description; readable writing goes in double quotes: a time "21:47">

[NEGATIVE]
<comma-separated global negatives>

[VIDEO SUFFIX]
<one sentence appended to every video prompt>

CẢNH 1 (0:00–0:15): Scene title
  Bối cảnh: CODE_SET | <state: time, weather, light>
  Tóm tắt: <review note, never in a prompt>

  SHOT 1.1 (5s): Shot title
    Nhân vật: CODE_A, CODE_B              (characters VISIBLE in frame, or —)
    Trang phục: CODE_A=<outfit for this shot>   (optional)
    Đạo cụ: CODE_PROP                      (optional)
    Cỡ cảnh: <shot size, see vocabulary>
    Góc máy: <angle, see vocabulary>
    Chuyển động máy: <move [direction] [speed]>
    Bố cục: <where each subject is in the frame>
    Hướng: CODE_A: screen-left, looks screen-right at CODE_B; CODE_B: screen-right, walks screen-left
    Khung đầu: <exact state of the first frame, including what has NOT happened yet>
    Khung cuối: <exact state of the last frame>
    Hành động: 0–2s <beat>; 2–5s <beat>
    Cảm xúc: CODE_A: <visible emotion>      (optional)
    Ánh sáng: <only if different from the set>
    Liên tục: <subject: state that holds in later shots>   (optional)
    Thoại: 2.5s CODE_A (nhẹ nhàng, chậm): "Line in the project language"
    Âm thanh: <sound effects and ambience>
    Nhạc: <music cue>
    Negative: <shot-specific negatives>
    Nối khung: cắt | nối tiếp
```

## Required vs optional

| Section / field | Required |
|---|---|
| `MUSEFLOW 2` as the first non-empty line | yes |
| `[STYLE]` `Chất liệu`, `Chỉ đạo hình ảnh` | yes |
| `[CHAR]` `Trang phục`; either `Ngoại hình` or the 7 DNA fields (use the 7 DNA fields; partial DNA warns `V2_DNA_INCOMPLETE`) | yes |
| `[CHAR]` `Giọng` | when the character speaks |
| `[SET]` `Bố cục` | yes |
| Scene `Bối cảnh` | yes |
| Shot `Nhân vật`, `Cỡ cảnh`, `Góc máy`, `Chuyển động máy`, `Bố cục`, `Khung đầu`, `Khung cuối`, `Hành động` | yes |
| Everything else | optional |

## Animal and creature characters

An animal is a `[CHAR]` with the same seven DNA fields, read for an animal. Never write `Trang phục: none`, an age in human years, or a human face.

```text
MUN_CAT: Mun
  Khuôn mặt: small round kitten head, short muzzle, pink nose, white whiskers
  Mắt: large round amber eyes
  Tóc: fluffy jet-black short fur, one white patch on the chest
  Vóc dáng: domestic short-hair kitten, about the size of an adult's two hands, four short legs, one tail
  Độ tuổi cảm nhận: kitten, about 3 months old
  Biểu cảm: ears flatten when scared, tail tucked
  Phụ kiện nhận diện: faded sky-blue ribbon collar with a tiny brass bell
  Trang phục: no clothing; only the sky-blue ribbon collar
  Diễn xuất: moves like a real cat (crouches, sniffs, rubs its head); never stands on two legs or makes human gestures
```

- `Vóc dáng` names the species (and breed, if any) and the **size relative to a person or an object** in the film.
- `Phụ kiện nhận diện` is the one detail that tells this animal apart from any other of its kind: a collar, a marking, a torn ear.
- An animal gets a `Giọng` only if it speaks. Its sounds go in `Âm thanh`.
- Add `extra tails or legs, animal standing like a human` to `[NEGATIVE]` when the film has an animal.

## Rules the validator checks

Errors (the script cannot be imported until they are fixed):
- CODE identifiers are `UPPER_SNAKE_CASE`, 2–64 characters, unique (`V2_DUPLICATE_CODE`), and every code a shot uses is defined (`V2_UNKNOWN_CODE`).
- Required fields are present (`V2_MISSING_FIELD`). Field names come from the skeleton (`V2_UNKNOWN_KEY`). Vocabulary values come from the lists below (`V2_BAD_VOCAB`).
- Shot numbers are `scene.shot` and consecutive: 1.1, 1.2, 1.3, then 2.1 (`V2_ORDER`).
- Durations are whole or half seconds, and times are well-formed (`V2_BAD_TIME`). A scene's shots add up to the time range in its header, within ±0.5 s (`V2_DURATION_MISMATCH`).
- A speaker on screen is listed in `Nhân vật` (`V2_SPEAKER_NOT_IN_CAST`). Speech from off screen is written `CODE (ngoài khung)` or `NARRATOR (ngoài khung)`. A speaking character has `Giọng` (`V2_VOICE_MISSING`).
- A line starts before the shot ends (`V2_LINE_AFTER_END`) and fits in it: Vietnamese speech runs at about 2.5 words a second, so a 4 s shot holds about 10 words (`V2_LINE_TOO_LONG`).
- `Nối khung: nối tiếp` rules:
  - The script's first shot cannot use it (`V2_LINK_WITHOUT_PREVIOUS`).
  - It needs this shot's `Khung đầu` and the previous shot's `Khung cuối` (`V2_LINK_NEEDS_FRAMES`).
- `Khung hình` matches the project, `16:9, 24fps` by default (`V2_FRAME_MISMATCH`).

Warnings (the script imports, but fix them):
- The `Hành động` beats leave a gap or do not reach the end of the shot (`V2_BEATS_GAP`).
- A cast code is listed but never mentioned in the framing, start, end or action (`V2_CAST_NOT_IN_TEXT`).
- `Khung đầu` or `Khung cuối` is `—` (`V2_FRAME_STATE_MISSING`).
- A `nối tiếp` shot is on a different set from the previous shot (`V2_LINK_ACROSS_SET`).
- The character DNA is only partly filled in (`V2_DNA_INCOMPLETE`).

Skill checks (`validate_museflow.py` adds them; the Studio does not):
- `PROP_NOT_LISTED` (warning): a prop is named in a shot's framing, frames or action, but is missing from that shot's `Đạo cụ`.
- `DIRECTION_VOCAB` (warning): a `Hướng` side is not `screen-left`, `center` or `screen-right`.
- `BUSY_SHOT` (info): the beats of a shot hold more clauses than about one per 2 seconds, which usually means more than one main action.

## Vocabularies

- **Cỡ cảnh:** `extreme_wide`, `wide`, `medium_wide`, `medium`, `medium_close_up`, `close_up`,
  `extreme_close_up`, `over_the_shoulder`, `two_shot`.
- **Góc máy:** `eye_level`, `low`, `high`, `overhead`, `dutch`, `pov`.
- **Chuyển động máy:** `static` | `pan left/right` | `tilt up/down` | `dolly in/out` | `push_in` |
  `tracking left/right/forward/backward` | `crane up/down` | `orbit left/right` | `zoom in/out` |
  `handheld`, then optional speed `slow` / `medium` / `fast` (default slow). One move per shot.
- **Hướng:** `CODE: <side>, <facing>; …`, where side is `screen-left` | `center` | `screen-right`, and facing is `looks screen-left` | `looks screen-right` | `walks screen-left` | `walks screen-right` | `looks at camera` | `looks away` | `looks at CODE`.
- **Nối khung:** `cắt` (default, a cut) or `nối tiếp` (the shot starts from the real last frame of
  the previous shot).

## Language

- English: everything a video or image model reads, including appearance, outfit, layout, framing, first and last frames, action, emotion, sound notes, negatives and voice descriptions.
- Project language (Vietnamese by default): scene and shot titles, `Tóm tắt`, spoken lines and narration.

## Lessons from real muse.ai runs (the Studio lints most of these)

| Rule | Why | Lint |
|---|---|---|
| Keep shots 4–8 s, never over 10 s | one muse.ai generation is about 10 s; longer comes back cut or compressed | `CLIP_TOO_LONG` |
| A `nối tiếp` shot keeps the previous shot's size when the camera is static | it opens on the previous shot's real last frame; a static camera cannot change size without a jump | `FRAME_CHAIN_SIZE_CHANGE` |
| No facial detail (eyes, tears, lips) in wide or extreme-wide shots | not visible at that size; the model pushes in to show it | `SIZE_DETAIL_MISMATCH` |
| At most 4 characters in a shot | five or more drift the most in identity and costume | `ENSEMBLE_SHOT` |
| Static camera words never conflict with motion words in the same shot | "static" plus "tracking" blocks the shot | `CAMERA_MOTION_CONFLICT` |
| `Khung đầu` describes only the first instant, and says what has not happened yet ("the door is still closed; Hana is not visible yet") | the first frame drew Hana already outside the door because the composition said she steps out | — |
| A hands-only insert says `hands only` in `Bố cục` | the first frame then shows only the hands and the camera never tilts up to a face | — |
| Readable writing (a time, a name on a sign) goes in double quotes in the `[PROP]` definition | the first frame hides it until the action reveals it, and the video prompt states what it reads; otherwise the model invents text ("18:45" instead of "21:47") | — |
| One main action per shot; reveals get their own short close-up | each shot is one generated clip; three actions in 5 s come back rushed or with steps skipped | `BUSY_SHOT` (skill) |
| `Đạo cụ` lists every prop visible or mentioned in the shot, in every shot where it appears | an unlisted prop is drawn sometimes and missing other times; props vanished or doubled in most real takes | `PROP_NOT_LISTED` (skill) |
| A prop is introduced before it is used (seen or mentioned earlier) | a towel suddenly pulled from a pocket has no setup, and the model invents its look | — |
| Every change of state that must hold later gets a `Liên tục` line (hood down, coat wet, prop put down or handed over) | later shots are drawn independently and reset the state | — |
| An animal is described as an animal (species, size relative to a person, markings), never with a human face or clothing | human DNA wording drifted animals toward people | — |
| Each scene shows a change; the setup explains why the situation exists | a flat 30 s reads as a slideshow | — |
| Start each scene with a `wide` or `medium_wide` shot of the set and everyone present | anchors the layout for the later shots | — |
| Write `Hướng` in each scene's first shot for everyone present, and again whenever a side or facing changes, using only the vocabulary above; a side change needs a shot where the character walks there | flipped sides between cuts were the most frequent failure; words like `center-right` are not understood | `SCREEN_DIRECTION_FLIP`, `DIRECTION_VOCAB` (skill) |
| Dialogue and reaction shots are static; otherwise prefer a slow `push_in`, a slow `pan`, or `tracking` that follows a walker | muse.ai adds unrequested camera moves; complex moves drift | — |
| Avoid "locked-off, no zoom" style wording in free text | muse.ai once declined such a request | — |
| Indoor scenes say where the weather is seen ("rain visible only through the window") | storms were drawn falling inside rooms | — |
| A roof, awning or canopy outdoors in rain or snow: say the weather falls only beyond its edge and the covered part stays dry; never write "wet floor" or "wet reflections" for the covered part | rain was drawn falling on characters under a platform roof, helped by a lighting line about wet reflections | the Studio adds a shelter rule; words alone do not stop the rain overlay |
| Every door, gate, window or stair a character uses is in the set's `Bố cục` with its side, and the shot uses that same side | Hana came out of a door the set never had, on the opposite side from the ticket office | `SET_ELEMENT_UNDEFINED`, `SET_SIDE_CONFLICT` |
| `Bố cục` places people and things at the start; it never narrates the shot's action ("the staff door at screen-right", not "Hana steps out of the door") | actions written in `Bố cục` were drawn into the first frame | — |
| A prop that is found is planted where it is found, in an earlier frame. If the shot is `nối tiếp`, it must already be in the previous shot's `Khung cuối`; otherwise make the shot `cắt` and say in `Khung đầu` where it is hidden | the ticket "noticed under the bench" fell out of the air in a chained shot, whose first frame had no ticket | `FRAME_CHAIN_NEW_PROP` |
| Posture and held items carry across cuts: a seated character stays seated until a shot shows them stand; a held prop stays in `Đạo cụ` until a shot puts it down or hands it over | a seated boy was standing in the next shot, and a lantern vanished from a hand | — |
| Never make the story depend on an analog clock reading. Put a time that matters on a prop, in quotes, and keep one time per moment in the scene state, the set and the shots | analog clocks never showed the scripted time, and the script gave three different times for one moment | — |
| Plan readable writing only on the one prop that carries it; no signs or posters that must be read | the video invented writing on signs and copied "21:47" onto other objects | — |
| Write the camera move you want (`push_in slow`); do not rely on "very slow" or a distance | the model ignores speed words; the Studio makes push-ins at export, evenly | `POST_CAMERA_MOVE` (info) |
