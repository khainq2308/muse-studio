# Hard shots on the current pipeline: real run (2026-12-18)

**Question.** Static and dialogue shots came out clean on 2026-12-18 ([shot-fidelity A/B](2026-12-18-shot-fidelity-skill.md)). Where does the current pipeline still fail when the shots are harder: a door entry, a tracking walk, an object handed over, a turn from back to front, three characters? Is the Vietnamese speech right?

**Correction (same day).** The verdict below judged each shot on its own, and it was wrong for the film. An independent review of the exported film (Gemini, pasted by the user) found faults that only show across cuts. They are summarised in "Film-level review" below, together with the gated re-run (v3).

**Answer (per shot, as first written).**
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

## Film-level review and the gated re-run (v3)

**Faults the film had that the per-shot review missed:**
- **Characters missing from their place.** Khang was missing from 1.2 and 1.5, which frame his counter. Bà Hoa first appeared in 1.6, in the armchair that 1.1 showed empty.
- **Cuts.** Between 1.3 and 1.4 there was a jump cut with a skipped action. Mai Linh's pose and place jumped between 1.1 and 1.2 and between 1.5 and 1.6.
- **Sound.** -19 LUFS, 26 LU range, 7 silences of 1 s or more, an abrupt end.

**Where each fault came from:**
- **The script.** It left the cast out of shots that frame them, and put two same-size shots next to each other.
- **The operator.** No logic review was run, and videos were launched with `require_first_frame_qc: false` although the check had flagged 5 of 6 frames.
- **The export.** It did no loudness work.
- **The model.** The added "Ừ", loose lip-sync, a door that closes by itself.

**Gates added:**
- `9c9a104`: the review has `presence` and `editing` categories.
- `2923b38`: no first frames until the logic review is current and has no blocker.
- `12e82e7`: a frame that fails its check is redrawn with the findings; video is held on unchecked frames by default.
- `103b059`, `6982e12`: loudness normalised to -16 LUFS, edge fades at cuts, a fade in and out of the film.
- `d5a9b95`: the production skill states the gates.

**v3** ([`2026-12-18-hard-shots-v3.museflow`](2026-12-18-hard-shots-v3.museflow), project `proj_37049900e6`):
1. The logic review was run until it had no issue left: 3 rounds, the second of which caught a blocker the operator's own edit had missed.
2. The first frames went through the check with automatic redraws: 11 frames for 6 shots. 1.1 and 1.5 passed after 1 redraw each.
3. 1.6 was still in review after 2 redraws. The attempt with the fewest findings was kept and the shot was held. The operator let it through, judging the remaining finding to come from the script. That was a mistake, see below.
4. Then 6 videos, 1 take each.

![v3 at 1 fps](2026-12-18-hard-shots-v3.jpg)

| Fault of the first film | v3 |
|---|---|
| Bà Hoa appears in 1.6 | fixed: seated from 1.1, visible in 1.1, 1.2 and 1.6 |
| Khang missing in 1.2 and 1.5 | fixed: behind the counter in all 6 shots |
| 1.2 opens standing still, eyes closed | fixed: walking, stops at the counter, flows into 1.3 |
| jump cut 1.3 → 1.4 | fixed: over-the-shoulder 1.3, he lifts the book; 1.4 is a hands insert |
| listener's "Ừ" | not heard this time (1 take, possibly the over-the-shoulder framing) |
| sound | -15.9 LUFS, silences of 1 s or more 7 → 2, fades at start and end; range still 26 LU |

**Still wrong in v3:**
- ~~1.5 opens with the book back in Khang's hands~~. **Withdrawn:** this was a misreading of the 1 fps contact sheet. At full size, the first frame and the clip both show Mai Linh holding the book while Khang's hands rest empty on the counter. The check passed it correctly. A frame with the book in Khang's hands does fail the new `[props]` check (QC v4).
- In 1.6 Mai Linh stands by the window instead of at the counter where 1.5 ended. The check had flagged this, and the operator overrode it.
- The sound range is still wide, so an ambience bed is needed.
