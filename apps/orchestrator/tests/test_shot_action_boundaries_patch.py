"""PATCH /shots/{id} edits action_start/action_end (ADR-010) and rejects unknown fields.

Before this contract the PATCH body silently ignored ``action_start``/``action_end`` (200,
nothing saved) while the ACTION_HANDOFF_UNSPECIFIED lint asked the operator to fill them in.
"""
# The `client` fixture is imported from test_queue_review2; test parameters reuse its name.
# ruff: noqa: F811
from __future__ import annotations

from httpx import AsyncClient

from muse_orchestrator.application.pipeline_service import PipelineService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ShotRecord
from tests.test_queue_review2 import (  # noqa: F401 - `client` is a pytest fixture
    STATE,
    _setup,
    _shots,
    client,
)


async def _patch(client: AsyncClient, pid: str, shot_id: str, body: dict):
    return await client.patch(f"/api/v1/projects/{pid}/shots/{shot_id}", json=body)


async def _hashes(pid: str, shot_id: str):
    async with STATE["maker"]() as db:
        _rows, hashes = await PipelineService(
            StudioRepository(db)
        ).recompile_project_shots_with_prompt_hashes(pid, commit=False)
        await db.rollback()
    return hashes[shot_id]


def _codes(shot: dict) -> list[str]:
    return [issue["code"] for issue in shot["lint_report"]]


async def test_patch_saves_both_boundaries_and_recompiles_the_prompt(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)
    before = (await _shots(client, pid))[s1["id"]]

    response = await _patch(
        client,
        pid,
        s1["id"],
        {"action_start": "Hero crouches at the gap edge", "action_end": "Hero lands on the far roof"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert (
        "Action: Leaps across neon gap. Starts: Hero crouches at the gap edge. "
        "Ends: Hero lands on the far roof."
    ) in body["prompt_final"]
    assert body["prompt_hash"] != before["prompt_hash"]

    listed = (await _shots(client, pid))[s1["id"]]
    assert listed["action_start"] == "Hero crouches at the gap edge"
    assert listed["action_end"] == "Hero lands on the far roof"
    assert listed["prompt_final"] == body["prompt_final"]
    assert listed["prompt_hash"] == body["prompt_hash"]
    async with STATE["maker"]() as db:
        row = await db.get(ShotRecord, s1["id"])
        assert (row.action_start, row.action_end) == (
            "Hero crouches at the gap edge",
            "Hero lands on the far roof",
        )


async def test_list_shots_exposes_the_imported_boundaries(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)

    shot = (await _shots(client, pid))[s1["id"]]

    # script_parser defaults for a shot without Action_start/Action_end lines.
    assert (shot["action_start"], shot["action_end"]) == ("in position", "completes motion")


async def test_placeholder_or_empty_boundaries_keep_prompt_and_hash(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)
    before = (await _shots(client, pid))[s1["id"]]

    for start, end in (("", ""), ("neutral pose", "pose completed"), ("  ", "completes motion")):
        response = await _patch(client, pid, s1["id"], {"action_start": start, "action_end": end})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["prompt_hash"] == before["prompt_hash"], (start, end)
        assert body["prompt_final"] == before["prompt_final"], (start, end)
        stored = (await _shots(client, pid))[s1["id"]]
        assert (stored["action_start"], stored["action_end"]) == (start, end)


async def test_informative_boundary_changes_hash_but_not_legacy_hash(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)
    original = await _hashes(pid, s1["id"])
    assert original.current == original.legacy

    response = await _patch(client, pid, s1["id"], {"action_end": "Hero lands in a crouch"})
    assert response.status_code == 200, response.text

    after = await _hashes(pid, s1["id"])
    assert response.json()["prompt_hash"] == after.current
    assert after.current != original.current
    # ADR-010: the legacy hash ignores boundaries, so pre-upgrade takes keep matching it.
    assert after.legacy == original.legacy
    assert "Ends: Hero lands in a crouch." in response.json()["prompt_final"]
    assert "Starts:" not in response.json()["prompt_final"]


async def test_handoff_lint_clears_when_both_adjacent_boundaries_are_informative(
    client: AsyncClient,
):
    pid, _cid, s1, s2 = await _setup(client)
    assert "ACTION_HANDOFF_UNSPECIFIED" in _codes((await _shots(client, pid))[s2["id"]])

    # Only this shot's start: the previous shot's end is still the generic default.
    response = await _patch(client, pid, s2["id"], {"action_start": "Hero rolls onto the roof"})
    assert response.status_code == 200, response.text
    assert "ACTION_HANDOFF_UNSPECIFIED" in _codes(response.json())

    response = await _patch(client, pid, s1["id"], {"action_end": "Hero drops toward the roof"})
    assert response.status_code == 200, response.text

    assert "ACTION_HANDOFF_UNSPECIFIED" not in _codes((await _shots(client, pid))[s2["id"]])


async def test_unknown_field_is_rejected_and_nothing_is_saved(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)
    before = (await _shots(client, pid))[s1["id"]]

    response = await _patch(
        client, pid, s1["id"], {"action": "Leaps far", "action_starts": "typo field"}
    )

    assert response.status_code == 422, response.text
    assert "action_starts" in response.text
    assert (await _shots(client, pid))[s1["id"]]["action"] == before["action"]


async def test_boundary_length_and_null_are_validated(client: AsyncClient):
    pid, _cid, s1, _s2 = await _setup(client)

    too_long = await _patch(client, pid, s1["id"], {"action_start": "x" * 10_001})
    null_end = await _patch(client, pid, s1["id"], {"action_end": None})
    at_limit = await _patch(client, pid, s1["id"], {"action_start": "x" * 10_000})

    assert too_long.status_code == 422, too_long.text
    assert null_end.status_code == 422, null_end.text
    assert at_limit.status_code == 200, at_limit.text
