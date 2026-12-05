"""A chained shot cannot change shot size with a static camera (2026-12-05 A/B run)."""
from __future__ import annotations

from dataclasses import replace

from muse_orchestrator.services.prompt_compiler import PromptCompiler, ShotSpec, StyleBibleLock

WIDE = ShotSpec(
    shot_id="s1", scene_id="sc1", sequence_index=1, subject_ids=[], location_id="",
    shot_size="wide", camera_angle="eye_level", camera_motion="static", composition="",
    action="Akira stops beside the bench and closes his umbrella", action_start="", action_end="",
    continuity_notes="", duration_seconds=5.0,
)
CHAINED = replace(
    WIDE, shot_id="s2", sequence_index=2, shot_size="medium", continuity_mode="frame_chain",
    previous_shot_id="s1", action="Akira sits down and reaches under the bench",
)


def _codes(shot: ShotSpec, previous: ShotSpec | None = WIDE) -> dict:
    result = PromptCompiler.compile_and_lint(
        shot=shot, style=StyleBibleLock(medium="2D anime", art_direction="tv", color_palette="warm"),
        characters={}, locations={}, available_assets=set(), previous_shot=previous,
    )
    return {issue.code: issue for issue in result.lint_issues}


def test_a_static_chained_shot_that_changes_size_warns() -> None:
    issue = _codes(CHAINED)["FRAME_CHAIN_SIZE_CHANGE"]
    assert issue.severity == "warning" and issue.field == "shot_size"
    assert "'wide'" in issue.message and "'medium'" in issue.message and "cắt" in issue.message


def test_no_warning_when_the_size_holds_the_camera_moves_or_the_shot_is_a_cut() -> None:
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(replace(CHAINED, shot_size="wide"))
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(replace(CHAINED, shot_size="Wide"))
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(replace(CHAINED, camera_motion="push_in slow"))
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(replace(CHAINED, continuity_mode="standard"))
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(CHAINED, previous=None)
    # Chained to another shot than the one compiled before it: nothing to compare.
    assert "FRAME_CHAIN_SIZE_CHANGE" not in _codes(replace(CHAINED, previous_shot_id="s0"))


def test_an_empty_camera_move_counts_as_static() -> None:
    assert "FRAME_CHAIN_SIZE_CHANGE" in _codes(replace(CHAINED, camera_motion=""))


def test_the_lint_leaves_the_prompt_hash_alone() -> None:
    style = StyleBibleLock(medium="2D anime", art_direction="tv", color_palette="warm")

    def compiled(shot: ShotSpec):
        return PromptCompiler.compile_and_lint(shot=shot, style=style, characters={}, locations={},
                                               available_assets=set(), previous_shot=WIDE)

    assert compiled(CHAINED).prompt_hash == compiled(replace(CHAINED, continuity_mode="standard")).prompt_hash
