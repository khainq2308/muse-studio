"""Warnings for what Muse video handles badly (docs/research/2026-12-muse-video-skills.md)."""
from __future__ import annotations

from dataclasses import replace

from muse_orchestrator.services.prompt_compiler import (
    CharacterLock,
    PromptCompiler,
    ShotSpec,
    StyleBibleLock,
)

BASE = ShotSpec(
    shot_id="s1", scene_id="sc1", sequence_index=1, subject_ids=[], location_id="",
    shot_size="medium", camera_angle="eye_level", camera_motion="static", composition="",
    action="Kenji stands by the fireplace", action_start="", action_end="", continuity_notes="",
    duration_seconds=5.0,
)


def _codes(shot: ShotSpec, cast: int = 0):
    characters = {f"c{i}": CharacterLock(f"c{i}", f"Person {i}", "", "") for i in range(cast)}
    result = PromptCompiler.compile_and_lint(
        shot=replace(shot, subject_ids=list(characters)),
        style=StyleBibleLock(medium="2D anime", art_direction="tv", color_palette="warm"),
        characters=characters, locations={}, available_assets=set(),
    )
    return {issue.code: issue for issue in result.lint_issues}, result


def test_a_shot_over_ten_seconds_warns_without_blocking() -> None:
    issues, _ = _codes(replace(BASE, duration_seconds=15))
    issue = issues["CLIP_TOO_LONG"]
    assert issue.severity == "warning" and issue.field == "duration_seconds"
    assert "15 giây" in issue.message and "tách" in issue.message
    assert "CLIP_TOO_LONG" not in _codes(replace(BASE, duration_seconds=10))[0]


def test_facial_detail_in_a_wide_shot_warns() -> None:
    wide = replace(BASE, shot_size="wide", action="Kenji keeps still while his eyes dart sideways")
    issue = _codes(wide)[0]["SIZE_DETAIL_MISMATCH"]
    assert issue.field == "shot_size" and "'eyes'" in issue.message
    # Vietnamese emotion text counts too; one warning per shot.
    both = replace(wide, emotion="nước mắt lăn trên má")
    assert sum(issue.code == "SIZE_DETAIL_MISMATCH" for issue in _codes(both)[1].lint_issues) == 1
    # The same text in a close-up is fine, and so is a wide shot of body movement or a verb "tears".
    assert "SIZE_DETAIL_MISMATCH" not in _codes(replace(wide, shot_size="close_up"))[0]
    assert "SIZE_DETAIL_MISMATCH" not in _codes(replace(BASE, shot_size="wide", action="She tears the letter"))[0]


def test_five_characters_in_one_shot_is_a_note_not_a_warning() -> None:
    issue = _codes(BASE, cast=5)[0]["ENSEMBLE_SHOT"]
    assert issue.severity == "info" and "5 nhân vật" in issue.message
    assert "ENSEMBLE_SHOT" not in _codes(BASE, cast=4)[0]


def test_the_limit_lints_only_report_and_never_rewrite_the_prompt() -> None:
    _, plain = _codes(BASE)
    _, flagged = _codes(replace(BASE, duration_seconds=12))
    # Only the stated duration differs: the warning adds nothing to the prompt.
    assert plain.prompt_final.replace("5.0s", "12.0s") == flagged.prompt_final
