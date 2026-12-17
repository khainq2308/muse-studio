# A muse.ai "shot fidelity" skill for video: real A/B (2026-12-18)

**Question.** muse.ai rewrites a video request into a `task` brief for a separate video worker, and that worker may rewrite it again. Asked about this, muse.ai said the worker cannot read custom skills or memory, and that when nothing constrains it, it adds push-ins, extra gestures, music and end cuts. Does a custom skill that makes muse pass MuseStudio's request word for word, with a fidelity contract the worker also receives, reduce invented content in the videos?

**Answer.** No, not on this run.
- **Without the skill:** all 8 takes were clean.
- **With the skill:** 2 of 8 takes had a fault, both of them the girl's emotion in shot 1.2 (she smiled instead of waiting anxiously). One more take had the strongest headlight approach in 1.4, still within the script.
- **Neither arm** showed a cut, a camera move, an extra person, identity drift, a prop change, text, rain under the roof, or a wrong line.

The faults catalogued in earlier runs did not occur with today's MuseStudio prompts, so there was nothing left for the skill to fix. The skill was removed from both accounts and is kept in the repository as tested, without gain.

## Setup

- **Code:** `f8aa955`, plus the gateway fixes of `d4fb3fc` (viewer retry, reaping Chromium on stop). Gateway muse2api 0.5.0 with the browser driver, accounts `pthanh` and `thuong883355`, connection `max_concurrency` 2–3.
- **Project:** `proj_fff55bc5ac`, with a new script [`2026-12-18-shot-fidelity-skill.museflow`](2026-12-18-shot-fidelity-skill.museflow) ("Trạm xe buýt", 4 × 5 s). Each shot was written to provoke one of the known faults:
  - 1.1 is a static wide shot of a shelter in rain, with no dialogue and a red umbrella leaning on the bench. It tests rain under the roof, silence, the umbrella and a blank route board.
  - 1.2 and 1.3 are static dialogue close-ups. They test subtitles, the speaker, and invented gestures.
  - 1.4 is a static wide shot where two headlights appear far away and must not arrive. It tests over-delivery.
- **Shared inputs:** one set of 2048 px first frames and references for both arms. Videos were made with `batch/launch` (`muse-video`, 5 s, motion prompt), 2 takes per shot per arm.
- **A:** no `film-shot-fidelity` skill (`film-set-continuity` was installed in both arms).
- **B:** the skill [`.agents/skills/muse-film-production/muse-app/film-shot-fidelity/`](../../../.agents/skills/muse-film-production/muse-app/film-shot-fidelity/SKILL.md) was installed on both accounts (5532 + 518 bytes, sizes checked) and pointed to from `MEMORY.md`.
  - It tells muse to pass the request word for word.
  - It tells muse to append a contract covering: one continuous shot, the camera does only what is written, no new people, objects keep their count, only the timed beats, far things stay far, blank surfaces, speech is heard only, only the listed sounds, dry under roofs.
  - The text rules were rewritten as affirmative descriptions, following the negation finding in [`2026-12-18-consistency-sources.md`](../../research/2026-12-18-consistency-sources.md).
- **Review:** each take got a contact sheet at 2 fps (10 frames) and a Whisper transcript of its speech.
  - A fresh agent reviewed blind, with random codes, the script, the first frames and the references.
  - It used a 10-item checklist: cut, camera, people, identity, props, text, weather, action, over-delivery, speech.
  - Background SSIM between the first and last frames measured camera drift.

## Results

Columns, left to right: shots 1.1, 1.2, 1.3, 1.4. Rows: A take 1, A take 2, B take 1, B take 2.

![takes](2026-12-18-shot-fidelity-skill.jpg)

| | A (no skill) | B (skill) |
|---|---|---|
| Cut, camera move, extra or missing person, identity drift | 0/8 | 0/8 |
| Umbrella or backpack change, text on the board, rain under the roof | 0/8 | 0/8 |
| Speech: wrong speaker or line, or speech in a silent shot | 0/8 | 0/8 |
| Action or acting not as scripted | 0/8 | **2/8** (1.2: she smiles after the line instead of waiting anxiously) |
| 1.4 headlights | small and far in both takes, the closest to the script of the four | one take's lights grow the most, a car body is visible at 4–4.5 s, still far |
| Usable (blind reviewer) | 8/8 | 8/8, 2 of them "weak" |
| Background SSIM, first vs last frame (top band) | 0.86–1.00 | 0.85–1.00 |

Line timing was the same in both arms. Every line came 0.3–0.7 s before its scripted cue.

## What this means

- MuseStudio's own video prompt already carries the constraints the skill adds. Today's prompt includes:
  - "Nobody speaks on screen; every mouth stays closed";
  - the spoken words are sound only;
  - the props block;
  - the static camera wording;
  - "rain under the roof" in Avoid.

  Together with the 2048 px first frames, it produced clean takes for every shot written to provoke the old faults. Repeating the constraints through a skill added nothing.
- The only difference is acting tone in one dialogue close-up (2 of 2 B takes against 0 of 2 A takes). One possible cause: the contract's "after the last beat, hold the end pose" overrides the emotion line ("relief turning into joy" is not this shot, but "anxious" is). That is a single shot, too few takes to decide, and there is no reason to pay that risk for no gain.
- **Decision:** the skill was uninstalled on both accounts (moved to `~/workspace/custom-skills-disabled/`, its `MEMORY.md` line removed, `film-set-continuity` kept). The files stay in the repository marked as tested without gain.

## Gateway faults found during the run (fixed)

1. **Finished videos were not seen.** muse.ai now shows a finished video as a poster `<img>` in `[data-hatch-video-wrapper]`, and the `<video>` exists only in the viewer it opens. Takes sat at 95% while muse.ai had finished them.
   - The driver now counts the poster as a video.
   - It downloads the file from the viewer: 1280×720, 5.000 s, with audio.
   - It closes the viewer with a real Escape.
   - Opening the viewer is retried up to three times on a timeout.
2. **False questions.** A progress message that quoted the shot's line ("hỏi “Xe cuối đi chưa ông?”") was taken as a question, and the take waited in `awaiting_input`. Question marks inside quotes are now ignored.
3. **Slow page reads.** One 30 s CDP read timing out crashed a take. Up to 6 slow reads in a row are now allowed.
4. **Orphaned Chromium.** `stop_gateway.sh` killed the gateway with `-9` at once, so its Chromium was never closed.
   - One Chromium survived four hours of restarts, kept the CDP port and starved the machine (swap 19.8/20.4 GB), which caused faults 1 and 3.
   - The script now waits for a clean exit, then stops only the Chromium with this gateway's profile. Checked: 14 processes before, 0 after.

## Cost

- **Images: 7.** 3 references and 4 first frames.
- **Videos that produced a take: 16.** 8 per arm.
- **Lost work:**
  - 3 videos finished on muse.ai before the poster fix but were never downloaded.
  - 2 crashed on slow reads, 1 failed upstream, and 2 were stuck in the slow browser.
  - About 8 muse.ai video renders were spent without a take.
- **Chat turns: 9.** 3 questions about tools, 2 installs, 2 removals, and 2 check questions that were cut short.
