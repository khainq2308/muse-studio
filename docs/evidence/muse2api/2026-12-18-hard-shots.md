# Hard shots on the current pipeline: real run (2026-12-18)

**Question.** Static and dialogue shots came out clean on 2026-12-18 ([shot-fidelity A/B](2026-12-18-shot-fidelity-skill.md)). Where does the current pipeline still fail when the shots are harder: a door entry, a tracking walk, an object handed over, a turn from back to front, three characters? Is the Vietnamese speech right?

**Answer.**
- **Picture:** all six hard shots were usable on the first take. Every seam matched (SSIM 0.998–0.999).
- **Speech:** with Whisper `medium`, 11 of 13 lines across three films were heard word for word. The other 2 differ only in a tone mark or a vowel, which may also be a recognition error.
- **The one fault:** in a question-and-answer two-shot, the listener's "Ừ"/"Ừm" is added to the audio. Neither a prompt sentence nor a rewritten script removed it (3 of 3 takes).

## Setup

- **Code:** `main` at `13ab053`. Gateway muse2api 0.5.0, browser driver, accounts dkmmr2 and ruanguangkai2308 (the others were cooling).
- **Project:** `proj_40a6c6adcb`, with a new script [`2026-12-18-hard-shots.museflow`](2026-12-18-hard-shots.museflow) ("Tiệm sách cũ", 6 × 5 s, 3 characters, one prop). The script validator reported 0 errors and 0 warnings.
- **Inputs:** 4 reference images and 6 first frames at 2048 px, then 1 video take per shot with `batch/launch` and `muse-video`.

| Shot | What it tests |
|---|---|
| 1.1 Bước vào tiệm | door opens from outside, someone enters, a second character reacts |
| 1.2 Đi tới quầy | `tracking right slow` with a walking character |
| 1.3 Hỏi sách | two-shot, one line, the listener nods and turns away |
| 1.4 Đưa sách | the book passes from his hands to hers |
| 1.5 Quay lại | back to camera → face to camera, holding the book |
| 1.6 Bà Hoa | three characters, the oldest speaks |

## Results

Rows are shots 1.1–1.6, 10 frames at 2 fps each:

![takes](2026-12-18-hard-shots.jpg)

| Shot | Result |
|---|---|
| 1.1 | The door opens, Mai Linh steps in, Khang looks up. Correct. |
| 1.2 | The camera follows her walk to screen-right and the shelves slide past behind her. Correct. |
| 1.3 | The line is right and Khang nods and turns to the shelf. **"Ừm" is added after the line.** |
| 1.4 | One book passes from Khang's hands to hers; no duplicate, no float. Correct. |
| 1.5 | She turns from back to front; face, red scarf, tote and book stay the same. Correct. |
| 1.6 | Three people, no extra, Bà Hoa nods and speaks. Correct. |

## The listener's "Ừ"

| Take | What the prompt or script said | Heard after the line |
|---|---|---|
| baseline | "3–5s Khang nods and turns toward the shelf" | "Ừm" |
| prompt sentence | + "Only the quoted lines are spoken; Khang says nothing at all: no reply, no "yes", no hum or laugh, mouths closed, and any agreement is a silent nod." (found verbatim in the muse.ai thread) | "Ừ" |
| script rewrite | "3–5s Khang gives a silent nod with his lips closed and turns…" | "Ừm" |

![listener](2026-12-18-hard-shots-listener.jpg)

The rows are the prompt-sentence take and the script-rewrite take. Khang's mouth stays closed in both, so the "Ừ" is in the audio only.

The prompt sentence was committed (`d88dd26`, motion prompt v7) and then reverted (`f8d726b`), because it had no effect. Fixing this would need audio work, such as ducking speech outside the scripted line windows at export. Prompt or skill wording cannot fix it.

## Speech check

All dialogue takes of the day (8 takes of "Trạm xe", 3 lines of "Quán mì", 2 of "Tiệm sách") were run through Whisper `medium` (int8, beam 5, `language="vi"`).

| Heard ≠ script | Where |
|---|---|
| "Con chỉ **con** mười nghìn ạ" for "còn" | Quán mì 1.3 |
| "cuốn sách **biệt** xanh" for "bìa" (the take after it read "bìa") | Tiệm sách 1.3, baseline |

The `small` model had made 3 more errors on the same audio ("Sẽ cuối đi chứ", "10 nhìn"…). These were recognition errors, not speech errors.

## Other findings

- muse.ai returns 1280×720 video. Asked directly, muse.ai does not know whether 1080p is possible or how to ask for it.
- Cost: 10 images (4 references, 6 first frames) and 8 videos (6 baseline, 2 for the listener test). 2 chat turns.
