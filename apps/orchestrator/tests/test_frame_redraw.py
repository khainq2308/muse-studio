"""A first frame whose check did not pass is drawn again with the check's findings (2026-12-18)."""
from __future__ import annotations

from muse_orchestrator.services import frame_redraw


def _qc(verdict: str, asset: str, issues: list[str], redraw: dict | None = None) -> dict:
    qc = {"state": "done", "verdict": verdict, "asset_id": asset, "issues": issues}
    if redraw is not None:
        qc["redraw"] = redraw
    return qc


def test_a_frame_in_review_is_redrawn_with_its_findings() -> None:
    qc = _qc("review", "ast_1", ["Mai Linh stands still facing the camera", "shelves on the wrong wall",
                                  "Mai Linh stands still facing the camera"])
    action, state = frame_redraw.decide(qc, 2)
    assert action == "redraw" and state["attempts"] == 1
    assert state["history"] == [{"asset_id": "ast_1", "faults": 2}]
    note = frame_redraw.redraw_note(frame_redraw.faults(qc))
    assert note.startswith(frame_redraw.REDRAW_HEAD) and note.count("\n- ") == 2


def test_when_the_redraws_run_out_the_attempt_with_fewest_faults_is_kept() -> None:
    open_cycle = {"attempts": 2, "history": [{"asset_id": "ast_1", "faults": 3}, {"asset_id": "ast_2", "faults": 1}]}
    action, state = frame_redraw.decide(_qc("review", "ast_3", ["a", "b"], open_cycle), 2)
    assert action == "keep_best" and state["kept"] == "ast_2" and state["closed"] is True


def test_a_pass_closes_the_cycle_and_a_first_pass_does_nothing() -> None:
    assert frame_redraw.decide(_qc("pass", "ast_1", []), 2)[0] == "none"
    action, state = frame_redraw.decide(_qc("pass", "ast_2", [], {"attempts": 1, "history": []}), 2)
    assert action == "pass" and state["closed"] is True


def test_the_gate_can_be_turned_off_and_a_failed_check_is_left_alone() -> None:
    assert frame_redraw.decide(_qc("review", "ast_1", ["x"]), 0)[0] == "none"
    assert frame_redraw.decide({"state": "failed", "asset_id": "ast_1"}, 2)[0] == "none"
    closed = {"attempts": 2, "history": [], "closed": True}
    assert frame_redraw.decide(_qc("review", "ast_1", ["x"], closed), 2)[0] == "none"
