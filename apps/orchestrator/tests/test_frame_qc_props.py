"""Strict [props] checklist items and verdicts for first-frame QC (QC_VERSION 4)."""
from __future__ import annotations

import json
from types import SimpleNamespace

from muse_orchestrator.services.frame_qc import QC_VERSION, parse_verdict, qc_checklist, qc_prompt
from muse_orchestrator.services.prop_states import SceneInput, ShotPropsInput, build_timeline
from muse_orchestrator.services.shot_state import Placement, PropState


def _entry(kind: str, name: str, traits: str = "") -> SimpleNamespace:
    return SimpleNamespace(
        entry_type=kind, display_name=name, immutable_traits=traits,
        mutable_attributes={}, reference_asset_ids=[],
    )


def test_qc_props_checklist_tracks_carried_holder_and_fails_wrong_holder() -> None:
    entries = {
        "char_khang": _entry("character", "Khang"),
        "char_mai_linh": _entry("character", "Mai Linh"),
        "prop_old_book": _entry(
            "prop", "Old Book", "one thick old book with a dark green cloth cover and a cracked spine"
        ),
    }
    shot_15 = SimpleNamespace(
        composition="Mai Linh center, seen from behind at the start; Khang behind the counter",
        action_start="Mai Linh stands with her back to the camera, holding the book in both hands",
        action="0–3s Mai Linh draws the book to her chest as she turns around",
        shot_size="medium", camera_angle="eye_level",
        subject_codes=["char_mai_linh", "char_khang"], prop_codes=["prop_old_book"],
        outfit_overrides={}, emotion="",
    )
    checklist = qc_checklist(
        shot_15, "OLD_BOOK: in Mai Linh's hands; Library door: broken open", entries=entries
    )
    assert [c["item"] for c in checklist if c["group"] == "props"] == [
        "the thick old book with a dark green cloth cover and a cracked spine (OLD_BOOK) "
        "is in Mai Linh's hands; nobody else holds it"
    ]
    # Promoted into strict [props], not duplicated in lenient [continuity]; other facts stay.
    assert [c["item"] for c in checklist if c["group"] == "continuity"] == ["Library door: broken open"]

    prompt = qc_prompt(
        shot_15, [], "OLD_BOOK: in Mai Linh's hands; Library door: broken open", entries=entries
    )
    assert "[props] the thick old book with a dark green cloth cover and a cracked spine (OLD_BOOK)" in prompt
    assert "For [props] items:" in prompt

    prop_index = next(i for i, c in enumerate(checklist, 1) if c["group"] == "props")
    answers = [
        {"n": n, "ok": n != prop_index,
         "seen": "Khang holds the green book across the counter" if n == prop_index else "as described"}
        for n in range(1, len(checklist) + 1)
    ]
    verdict = parse_verdict(json.dumps({"characters": [], "checks": answers}), [], None, checklist, shot_15)
    assert verdict["verdict"] == "review" and verdict["continuity_ok"] is False and verdict["qc_version"] == QC_VERSION
    assert any("OLD_BOOK" in issue and "Khang holds the green book" in issue for issue in verdict["issues"])

    # Structured timeline hand-off (handed_to -> in_hand of new holder).
    timeline = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s14", {
            "prop_old_book#1": PropState(state="handed_to", holder="char_khang", target_character="char_mai_linh"),
        }),
        ShotPropsInput("s15", {}, ["prop_old_book"]),
    ])])
    structured = qc_checklist(shot_15, entries=entries, prop_states=timeline.shots["s15"])
    assert [c["item"] for c in structured if c["group"] == "props"] == [
        "the thick old book with a dark green cloth cover and a cracked spine (OLD_BOOK) "
        "is in Mai Linh's hands; nobody else holds it"
    ]
    right_hand = qc_checklist(
        shot_15, entries=entries,
        prop_states={"prop_old_book#1": PropState(
            state="in_hand", holder="char_mai_linh", placement=Placement(body_part="hand", side="right"),
        )},
    )
    assert [c["item"] for c in right_hand if c["group"] == "props"] == [
        "the thick old book with a dark green cloth cover and a cracked spine (OLD_BOOK) "
        "is held in Mai Linh's right hand (Mai Linh's own right); nobody else holds it"
    ]


def test_qc_props_checklist_tracks_put_down_and_hidden_props() -> None:
    entries = {
        "char_akira": _entry("character", "Akira"),
        "char_mai_linh": _entry("character", "Mai Linh"),
        "prop_red_umbrella": _entry("prop", "Red Umbrella", "a red umbrella"),
        "prop_old_book": _entry("prop", "Old Book", "a green book"),
        "prop_train_ticket": _entry("prop", "Train Ticket", "cream train ticket"),
    }
    # Put down: structured dropped -> on_surface in the next shot, and carried continuity text.
    timeline = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_red_umbrella#1": PropState(state="dropped", surface="the bench")}),
        ShotPropsInput("s2", {}, ["prop_red_umbrella"]),
    ])])
    bench_shot = SimpleNamespace(
        composition="Akira seated on the bench", action_start="Akira sits on the bench", action="",
        shot_size="medium_wide", camera_angle="eye_level",
        subject_codes=["char_akira"], prop_codes=["prop_red_umbrella"],
    )
    dropped_check = qc_checklist(bench_shot, entries=entries, prop_states=timeline.shots["s2"])
    assert [c["item"] for c in dropped_check if c["group"] == "props"] == [
        "the red umbrella (RED_UMBRELLA) lies on the bench; nobody holds it"
    ]
    carried_put_down = qc_checklist(bench_shot, "RED_UMBRELLA: leaning against the bench", entries=entries)
    assert [c["item"] for c in carried_put_down if c["group"] == "props"] == [
        "the red umbrella (RED_UMBRELLA) is leaning against the bench; nobody holds it"
    ]

    # Hidden prop: opening keeps it out of view (not visible yet).
    hidden_opening = SimpleNamespace(
        composition="Mai Linh at the counter",
        action_start="Mai Linh rests both hands on the counter; the green book is not visible yet, hidden under the counter",
        action="0–3s Mai Linh asks; 3–5s Khang lifts the green book from under the counter",
        shot_size="over_the_shoulder", camera_angle="eye_level",
        subject_codes=["char_mai_linh"], prop_codes=["prop_old_book"],
    )
    hidden_check = qc_checklist(hidden_opening, entries=entries)
    assert [c["item"] for c in hidden_check if c["group"] == "props"] == [
        "the green book (OLD_BOOK) is not visible yet (hidden or out of frame in the opening); "
        "must not appear in this frame"
    ]
    prop_n = next(i for i, c in enumerate(hidden_check, 1) if c["group"] == "props")
    bad_hidden = [
        {"n": n, "ok": n != prop_n, "seen": "green book lies on the counter" if n == prop_n else "ok"}
        for n in range(1, len(hidden_check) + 1)
    ]
    verdict = parse_verdict(json.dumps({"characters": [], "checks": bad_hidden}), [], None, hidden_check, hidden_opening)
    assert verdict["verdict"] == "review" and verdict["continuity_ok"] is False

    # Hidden prop found later by the action (shot_logic.hidden_props), stored state, and carried hidden fact.
    found_later = SimpleNamespace(
        composition="Akira beside the bench", action_start="Akira stands beside the bench",
        action="0–2s Akira sits down; 2–5s he notices something under the bench and reaches for it",
        shot_size="medium_wide", camera_angle="eye_level",
        subject_codes=["char_akira"], prop_codes=["prop_train_ticket"],
    )
    assert [c["item"] for c in qc_checklist(found_later, entries=entries) if c["group"] == "props"] == [
        "the cream train ticket (TRAIN_TICKET) is hidden under the bench (not visible yet); "
        "must not appear in view or in anyone's hands"
    ]
    stored_shot = SimpleNamespace(
        composition="Akira stands on the platform", action_start="Akira waits", action="",
        shot_size="medium", camera_angle="eye_level",
        subject_codes=["char_akira"], prop_codes=["prop_train_ticket"],
    )
    stored_check = qc_checklist(
        stored_shot, entries=entries,
        prop_states={"prop_train_ticket#1": PropState(state="stored", container="his jacket pocket")},
    )
    assert [c["item"] for c in stored_check if c["group"] == "props"] == [
        "the cream train ticket (TRAIN_TICKET) is stored in his jacket pocket (not visible yet); "
        "must not appear in view or in anyone's hands"
    ]
    carried_hidden = qc_checklist(stored_shot, "OLD_BOOK: hidden under the counter", entries=entries)
    assert [c["item"] for c in carried_hidden if c["group"] == "props"] == [
        "the green book (OLD_BOOK) is hidden under the counter (not visible yet); "
        "must not appear in view or in anyone's hands"
    ]


def test_qc_props_checklist_notes_out_of_frame_when_holder_is_off_screen() -> None:
    entries = {
        "char_khang": _entry("character", "Khang"),
        "char_mai_linh": _entry("character", "Mai Linh"),
        "prop_old_book": _entry("prop", "Old Book", "a green book"),
    }
    khang_only = SimpleNamespace(
        composition="Khang behind the counter", action_start="Khang smiles behind the counter", action="",
        shot_size="close_up", camera_angle="eye_level",
        subject_codes=["char_khang"], prop_codes=[],
    )
    carried = qc_checklist(khang_only, "OLD_BOOK: in Mai Linh's hands", entries=entries)
    assert [c["item"] for c in carried if c["group"] == "props"] == [
        "the green book (OLD_BOOK) is in Mai Linh's hands "
        "(Mai Linh is off-screen in this framing, so it is out of frame; nobody in the frame holds it)"
    ]

    hands_insert = SimpleNamespace(
        composition="insert on the counter, hands only: Khang's hands resting empty on the counter",
        action_start="Khang's hands rest empty on the counter", action="",
        shot_size="close_up", camera_angle="high",
        subject_codes=["char_khang", "char_mai_linh"], prop_codes=["prop_old_book"],
    )
    structured = qc_checklist(
        hands_insert, entries=entries,
        prop_states={"prop_old_book#1": PropState(
            state="in_hand", holder="char_mai_linh", placement=Placement(body_part="hand", side="unknown"),
        )},
    )
    assert [c["item"] for c in structured if c["group"] == "props"] == [
        "the green book (OLD_BOOK) is with Mai Linh, who is off-screen in this framing "
        "(out of frame); nobody in the frame holds it"
    ]
