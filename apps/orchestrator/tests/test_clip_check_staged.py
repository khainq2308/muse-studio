"""Check of frames sampled inside a take, stored on the take (A2, docs/research/2026-12-10-muse-open-source-upgrade.md)."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from muse_media.boundary_frames import SampledFrame
from muse_orchestrator.application import clip_check_service
from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models import domain as d
from muse_orchestrator.services import clip_identity
from tests.test_reference_images import FakeChat, _setup, _shot_with_frame, env  # noqa: F401 - pytest fixture


def test_samples_skip_frame_0_and_look_at_the_middle_and_the_end() -> None:
    assert clip_identity.sample_times(5.0) == [0.5, 2.5, 4.5]
    assert clip_identity.sample_times(0) == []


def test_the_prompt_names_each_image_and_the_writing_the_shot_allows() -> None:
    text = clip_identity.sample_prompt(2.5, [("char_hana", "Hana", "petite woman, station cap")],
                                       ["Hana (char_hana)"], ["21:47"])
    assert "taken 2.5 s into" in text and "Image 2 is the reference image of Hana (char_hana)." in text
    assert "- char_hana: Hana (petite woman, station cap)" in text
    assert 'other than "21:47"' in text


def test_a_sample_needs_review_for_a_mismatch_a_stranger_or_invented_writing() -> None:
    names = {"char_hana": "Hana", "char_akira": "Akira"}
    reply = "Here: " + json.dumps({
        "characters": [
            {"code": "char_hana", "present": True, "matches_reference": False, "differences": ["looks like a man"]},
            {"code": "char_akira", "present": False, "matches_reference": False, "differences": ["x"]},
        ],
        "other_people": 1, "invented_text": ["18:45"],
    })
    sample = clip_identity.parse_sample(reply, ["char_hana", "char_akira"], names, 4.5)
    assert sample["verdict"] == "review"
    assert sample["issues"] == [
        "4.5s: Hana khác ảnh tham chiếu (looks like a man)",
        "4.5s: có 1 người không thuộc shot",
        "4.5s: chữ không có trong kịch bản: 18:45",
    ]
    # A character out of frame is no mismatch (people leave shots).
    assert sample["characters"][1] == {"code": "char_akira", "present": False, "matches_reference": None, "differences": []}
    clean = clip_identity.parse_sample(json.dumps({"characters": [{"code": "char_hana", "present": True,
                                                                    "matches_reference": None}]}), ["char_hana"], names, 0.5)
    assert clean["verdict"] == "pass" and clean["issues"] == []
    with pytest.raises(ValueError):
        clip_identity.parse_sample("no json here", ["char_hana"], names, 0.5)


def test_the_take_verdict_is_its_worst_sample() -> None:
    samples = [{"time": 0.5, "issues": []}, {"time": 2.5, "issues": ["a"]}, {"time": 4.5, "issues": ["b", "c"]}]
    assert clip_identity.take_verdict(samples) == {"verdict": "review", "issues": ["a", "b", "c"], "worst_time": 4.5}
    assert clip_identity.take_verdict([{"time": 0.5, "issues": []}])["worst_time"] is None


async def _take(client, maker, pid: str, cid: str) -> dict:
    shot = await _shot_with_frame(client, maker, pid, cid)
    async with maker() as session:
        session.add(d.Asset(id="ast_clip", project_id=pid, asset_type="video", filename="v.mp4",
                            storage_rel_path=f"{pid}/generated/v.mp4", mime_type="video/mp4", size_bytes=1,
                            sha256="0" * 64))
        await session.flush()
        session.add(d.GenerationTaskRecord(id="tsk_clip", project_id=pid, shot_id=shot["id"], connection_id=cid,
                                           model_id="m", idempotency_key="k", state=d.QueueTaskState.SUCCEEDED,
                                           take_id="tk_clip", result_asset_id="ast_clip"))
        await session.flush()
        session.add(d.ShotTakeRecord(id="tk_clip", project_id=pid, shot_id=shot["id"], take_number=1,
                                     task_id="tsk_clip", asset_id="ast_clip", model_id="m", prompt_hash="h"))
        await session.commit()
    video = Path(settings.media_root) / pid / "generated" / "v.mp4"
    video.parent.mkdir(parents=True, exist_ok=True)
    video.write_bytes(b"not decoded: the extractor is a stand-in")
    return shot


def _extractor(path, workdir, times):
    frames = []
    for n, t in enumerate(times):
        out = Path(workdir) / f"s{n}.png"
        Image.new("RGB", (8, 8)).save(out)
        frames.append(SampledFrame(str(out), t, n))
    return frames


async def test_a_take_is_checked_on_the_worker_and_the_result_stored(env, monkeypatch) -> None:  # noqa: F811
    client, maker, pool = env
    pid, cid = await _setup(client)
    shot = await _take(client, maker, pid, cid)
    url = f"/api/v1/queue/shots/{shot['id']}/takes/tk_clip/clip-check"

    assert (await client.post("/api/v1/queue/shots/sht_other/takes/tk_clip/clip-check",
                              json={"connection_id": cid})).status_code == 404
    staged = await client.post(url, json={"connection_id": cid})
    assert staged.status_code == 202, staged.text
    assert staged.json()["clip_check"]["state"] == "queued"
    assert pool.jobs[-1][0] == "clip_check_job" and pool.jobs[-1][1] == ("tk_clip",)
    # A second request while the first is queued is refused.
    assert (await client.post(url, json={"connection_id": cid})).status_code == 409

    codes = shot["subject_codes"]
    ok = json.dumps({"characters": [{"code": c, "present": True, "matches_reference": True, "differences": []}
                                    for c in codes], "other_people": 0, "invented_text": []})
    bad = json.dumps({"characters": [{"code": codes[0], "present": True, "matches_reference": False,
                                      "differences": ["hair is black"]}], "other_people": 0, "invented_text": []})
    chat = FakeChat([ok, "sorry, no json", ok, bad])
    monkeypatch.setattr(clip_check_service, "probe_video", lambda _path: SimpleNamespace(duration_seconds=5.0))
    async with maker() as session:
        service = ClipCheckService(StudioRepository(session), provider_factory=lambda _c: chat, extractor=_extractor)
        assert await service.run_staged("tk_clip") == "done"
    # The frame comes first, then the cast's references.
    first = chat.calls[0][0]["content"]
    assert first[0]["type"] == "text" and first[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")

    takes = (await client.get(f"/api/v1/queue/shots/{shot['id']}/takes")).json()
    check = next(t for t in takes if t["id"] == "tk_clip")["clip_check"]
    assert (check["state"], check["method"], check["verdict"], check["worst_time"]) == ("done", "reference", "review", 4.5)
    assert [s["time"] for s in check["samples"]] == [0.5, 2.5, 4.5]
    assert [s["verdict"] for s in check["samples"]] == ["pass", "pass", "review"]
    assert len(check["issues"]) == 1 and check["issues"][0].startswith("4.5s: ")
    assert "khác ảnh tham chiếu (hair is black)" in check["issues"][0]


async def test_a_check_the_queue_cannot_take_fails_instead_of_blocking(env) -> None:  # noqa: F811
    client, maker, pool = env
    pid, cid = await _setup(client)
    shot = await _take(client, maker, pid, cid)

    async def refuse(*_args, **_kwargs):
        raise ConnectionError("redis down")

    pool.enqueue_job = refuse
    response = await client.post(f"/api/v1/queue/shots/{shot['id']}/takes/tk_clip/clip-check", json={"connection_id": cid})
    assert response.status_code == 202
    assert response.json()["clip_check"]["state"] == "failed"
    # Failed, not queued: the operator can start it again at once.
    pool.enqueue_job = lambda *a, **k: _ok()
    assert (await client.post(f"/api/v1/queue/shots/{shot['id']}/takes/tk_clip/clip-check",
                              json={"connection_id": cid})).json()["clip_check"]["state"] == "queued"


async def _ok() -> object:
    return object()


async def test_with_approved_rules_the_rules_pilot_decides(env, monkeypatch) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _take(client, maker, pid, cid)
    rules = {
        "take_id": "tk_clip", "shot_id": shot["id"], "coverage": "partial", "review": True,
        "results": [
            {"time": 0.0, "review": False, "rules": [{"character": "char_x", "rule_id": "WATCH", "status": "pass"}]},
            {"time": 5.0, "review": True, "rules": [{"character": "char_x", "rule_id": "WATCH", "status": "fail"}]},
        ],
        "drift": [{"character": "char_x", "rule_id": "WATCH", "passed_at": 0.0, "failed_at": 5.0}],
    }

    async def fake_check_take(self, *_args, **_kwargs):
        return rules

    monkeypatch.setattr(ClipCheckService, "check_take", fake_check_take)
    assert (await client.post(f"/api/v1/queue/shots/{shot['id']}/takes/tk_clip/clip-check",
                              json={"connection_id": cid})).status_code == 202
    async with maker() as session:
        assert await ClipCheckService(StudioRepository(session)).run_staged("tk_clip") == "done"
    check = next(t for t in (await client.get(f"/api/v1/queue/shots/{shot['id']}/takes")).json()
                 if t["id"] == "tk_clip")["clip_check"]
    assert (check["method"], check["verdict"], check["coverage"], check["worst_time"]) == ("rules", "review", "partial", 5.0)
    assert check["issues"] == ["char_x WATCH: đạt ở 0.0s, hỏng ở 5.0s", "5.0s: char_x WATCH: fail"]


def test_only_major_differences_and_unnamed_writing_count() -> None:
    names = {"char_hana": "Hana"}
    reply = json.dumps({
        "characters": [{"code": "char_hana", "present": True, "matches_reference": False, "differences": [
            {"text": "no visible mole under the left eye", "major": False},
            {"text": "face slightly longer", "major": False},
        ]}],
        "other_people": 0,
        # Clock-face numerals, and the time the shot names in another notation, are no invented writing.
        "invented_text": ["10, 11, 12, 1, 2, 3", "12", "21.47", "1:47", "illegible pseudo-writing on the poster"],
    })
    allowed = clip_identity.allowed_writing('ticket with a smudged ink time "21:47"', "the clock reads 21:47")
    assert allowed == ["21:47"]
    sample = clip_identity.parse_sample(reply, ["char_hana"], names, 2.5, allowed)
    assert sample["issues"] == ["2.5s: chữ không có trong kịch bản: 1:47, illegible pseudo-writing on the poster"]
    major = json.dumps({"characters": [{"code": "char_hana", "present": True, "matches_reference": False,
                                        "differences": [{"text": "hair is short and grey", "major": True}]}]})
    assert clip_identity.parse_sample(major, ["char_hana"], names, 2.5)["issues"] == [
        "2.5s: Hana khác ảnh tham chiếu (hair is short and grey)"]
