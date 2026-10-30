"""Continuity state carried across the shots of a scene (MuseFlow v2 "Liên tục")."""
from __future__ import annotations

from muse_orchestrator.services.continuity_state import carry_forward, parse_state


def test_facts_are_parsed_by_subject() -> None:
    assert parse_state("KENJI: line coil in vest pocket; library door: broken open") == [
        ("KENJI", "line coil in vest pocket"), ("library door", "broken open")]
    assert parse_state("  ;  rain stopped ; ") == [("rain stopped", "")]


def test_facts_carry_forward_until_a_shot_changes_or_clears_them() -> None:
    effective = carry_forward([
        "Library door: broken open",
        "",
        "KENJI: line coil in vest pocket",
        "kenji: line coil on the rug; Library door: -",
    ])
    assert effective == [
        "Library door: broken open",
        "Library door: broken open",
        "Library door: broken open; KENJI: line coil in vest pocket",
        # Same subject (case-insensitive) replaces, in the newest spelling; "-" removes the fact.
        "kenji: line coil on the rug",
    ]
    assert carry_forward([]) == []
