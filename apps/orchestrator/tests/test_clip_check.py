"""Intra-clip check pilot: deterministic sampling and drift (docs/CHARACTER_DNA_SPEC.md 9.6, 13.2 Sampling)."""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

from muse_media.boundary_frames import SampledFrame
from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models import domain as d
from muse_orchestrator.services.clip_sampling import Beat, drift, parse_beats, sample_plan
from tests.test_reference_images import FakeChat, _setup, _shot_with_frame, env  # noqa: F401 - pytest fixture
from tests.test_rule_check import CONAN, SEEN, FailingChat, _no_sleep, install_ready_conan

NINE = ("0–0.5s Conan waits; 0.5–1s he looks around; 1–1.5s he raises his watch; 1.5–2s he aims; "
        "2–3s he turns to the door; 3–3.5s Ran enters; 3.5–4s she speaks; 4–5s he nods; 5–6s silence")


def test_beats_are_read_from_the_action() -> None:
    beats = parse_beats("0–2s Conan waits; 2-4.5s he raises his watch")
    assert beats == [Beat(0.0, 2.0, "Conan waits"), Beat(2.0, 4.5, "he raises his watch")]
    assert parse_beats("Conan waits") == []


def test_a_6s_clip_with_9_beats_and_a_cap_of_6_samples_first_last_middle_prop_and_pose() -> None:
    sampling = sample_plan(6.0, parse_beats(NINE), ["watch", "glasses"], cap=6)
    assert [(s.time, s.reason) for s in sampling.samples] == [
        (0.0, "first_frame"), (1.25, "prop"), (2.5, "pose"), (3.0, "middle"), (3.25, "entrance"), (6.0, "last_frame")]
    assert sampling.coverage == "partial"
    assert [b.label() for b in sampling.not_sampled] == ["0–0.5s", "0.5–1s", "1.5–2s", "3.5–4s", "4–5s", "5–6s"]
    record = sampling.record()
    assert record["coverage"] == "partial" and record["not_sampled"][0] == "0–0.5s Conan waits"


def test_ties_are_broken_by_time_and_a_shared_moment_is_one_sample() -> None:
    beats = parse_beats("0–2s he raises his watch; 2–4s he turns; 4–6s he sits")
    sampling = sample_plan(6.0, beats, ["watch"], cap=10)
    assert [(s.time, s.reason) for s in sampling.samples] == [
        (0.0, "first_frame"), (1.0, "prop"), (3.0, "middle"), (5.0, "pose"), (6.0, "last_frame")]
    # The 2–4 s beat's midpoint is the middle sample: it counts as sampled.
    assert sampling.coverage == "full" and sampling.not_sampled == []


def test_drift_is_a_pass_followed_by_a_fail_and_not_a_change_of_visibility() -> None:
    results = [
        {"character": CONAN, "rule_id": "W", "status": "pass", "timestamp_s": 0.0},
        {"character": CONAN, "rule_id": "W", "status": "not_visible", "timestamp_s": 2.0},
        {"character": CONAN, "rule_id": "W", "status": "fail", "timestamp_s": 4.0},
        {"character": CONAN, "rule_id": "H", "status": "pass", "timestamp_s": 0.0},
        {"character": CONAN, "rule_id": "H", "status": "not_visible", "timestamp_s": 4.0},
        {"character": CONAN, "rule_id": "E", "status": "fail", "timestamp_s": 0.0},
        {"character": CONAN, "rule_id": "E", "status": "pass", "timestamp_s": 4.0},
    ]
    assert drift(results) == [{"character": CONAN, "rule_id": "W", "passed_at": 0.0, "failed_at": 4.0}]


async def test_a_take_is_sampled_and_each_sample_judged_by_the_identity_group(env, tmp_path: Path) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    await install_ready_conan(client, maker, pid, cid)
    async with maker() as session:
        record = await session.get(d.ShotRecord, shot["id"])
        record.action, record.action_start, record.duration_seconds = (
            "0–2s Conan waits; 2–4s he raises his watch; 4–5s he lowers it", "Conan waits", 5.0)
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

    asked: list[list[float]] = []

    def extractor(path, workdir, times):
        asked.append(list(times))
        frames = []
        for n, t in enumerate(times):
            out = Path(workdir) / f"s{n}.png"
            Image.new("RGB", (8, 8)).save(out)
            frames.append(SampledFrame(str(out), t, n))
        return frames

    others = [{"name": n, "present": True, "regions_seen": ["face"]} for n in ("Yuka Kobayashi", "Kenji Yamada")
              if any(n.split()[0].lower() in c for c in shot["subject_codes"])]
    right = {**SEEN, "props": {**SEEN["props"], "watch": "right wrist"}}
    compare = json.dumps({"results": [{"n": 1, "match": True}, {"n": 2, "match": True}]})
    replies = []
    for person in (SEEN, SEEN, right):  # 0 s and 2.5 s: left wrist; 5 s: right wrist
        describe = json.dumps({"people": [person, *others]})
        replies += [describe, describe, compare]
    chat = FakeChat(replies)
    async with maker() as session:
        service = ClipCheckService(StudioRepository(session), provider_factory=lambda _c: chat, extractor=extractor)
        result = await service.check_take(pid, "tk_clip", connection_id=cid, cap=3)

    assert asked == [[0.0, 2.5, 5.0]]
    assert [s["reason"] for s in result["samples"]] == ["first_frame", "middle", "last_frame"]
    # Three samples cannot reach the beats' midpoints: the result says so.
    assert result["coverage"] == "partial"
    assert result["not_sampled"] == ["0–2s Conan waits", "2–4s he raises his watch", "4–5s he lowers it"]
    # Stage A of every sample sees that sample alone.
    assert all(c[0]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
               for c in chat.calls if isinstance(c[0]["content"], list))
    watch = [next(r for r in item["rules"] if r["rule_id"] == "CONAN_WATCH") for item in result["results"]]
    assert [(w["timestamp_s"], w["status"]) for w in watch] == [(0.0, "pass"), (2.5, "pass"), (5.0, "fail")]
    assert result["drift"] == [{"character": CONAN, "rule_id": "CONAN_WATCH", "passed_at": 0.0, "failed_at": 5.0}]
    assert result["review"] is True

    # The gateway goes away after the first sample: that sample is kept and the check says partial.
    failing = FailingChat(replies[:3])
    async with maker() as session:
        service = ClipCheckService(StudioRepository(session), provider_factory=lambda _c: failing, extractor=extractor,
                                   sleep=_no_sleep)
        stopped = await service.check_take(pid, "tk_clip", connection_id=cid, cap=3)
    assert [r["time"] for r in stopped["results"]] == [0.0]
    assert stopped["coverage"] == "partial" and "gateway gone" in stopped["stopped"] and stopped["review"] is True
