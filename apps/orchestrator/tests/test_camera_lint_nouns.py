"""CAMERA_MOTION_CONFLICT reads camera moves, not the nouns they share a word with."""
from __future__ import annotations

import pytest

from muse_orchestrator.services.prompt_compiler import PromptCompiler, ShotSpec, StyleBibleLock


def _codes(composition: str, action: str) -> set[str]:
    spec = ShotSpec(
        shot_id="s", scene_id="sc", sequence_index=1, subject_ids=[], location_id="l",
        shot_size="medium_wide", camera_angle="eye_level", camera_motion="static",
        composition=composition, action=action, action_start="a", action_end="b",
        continuity_notes="", duration_seconds=5.0,
    )
    result = PromptCompiler.compile_and_lint(spec, StyleBibleLock("m", "a", "c"), {}, {}, set())
    return {issue.code for issue in result.lint_issues}


def test_the_railway_track_of_a_static_platform_shot_is_not_a_tracking_move() -> None:
    # 2026-12-05, "Vé tàu lúc 21:47" shot 2.3: blocked although the camera never moves.
    assert "CAMERA_MOTION_CONFLICT" not in _codes(
        "Akira and Hana side by side by the bench, both turned toward the track at the back",
        "0–2s both turn toward the track; 2–5s a train headlight appears far down the track",
    )


@pytest.mark.parametrize("text", [
    "the tracks gleam in the rain", "a truck drives past the gate", "a frying pan on the stove",
    "a crane stands in the shallow river", "railway track along the back edge",
])
def test_nouns_that_share_a_word_with_a_camera_move_do_not_conflict(text: str) -> None:
    assert "CAMERA_MOTION_CONFLICT" not in _codes("center", text)


@pytest.mark.parametrize("text", [
    "the camera tracks Akira along the platform", "tracks the car", "rapid orbit around subject",
    "Quick dolly toward the hero", "slow pan across the room",
])
def test_a_camera_move_still_conflicts_with_a_static_camera(text: str) -> None:
    assert "CAMERA_MOTION_CONFLICT" in _codes("center", text)
