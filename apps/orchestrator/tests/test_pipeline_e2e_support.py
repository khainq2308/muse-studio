"""Unit tests for the full-pipeline E2E support code (no Redis, no gateway, no spend).

They prove the safety properties of the live mode that cannot be exercised by running it:
every unsafe configuration is refused, secrets never reach reprs/reports, the offline fake
speaks the www222fff video contract, and the media validators reject placeholder bytes.
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import zlib
from pathlib import Path

import httpx
import pytest

from tests.pipeline_e2e_support import (
    PLACEHOLDER_MP4,
    ConfigError,
    FakeVideoGateway,
    ProbeError,
    RunReport,
    Secret,
    ffprobe_summary,
    public_readyz_fields,
    redact,
    resolve_config,
    resolve_report_dir,
    validate_png,
)

KEY = "sk-live-super-secret-0123456789"
LIVE_ENV = {
    "PIPELINE_E2E_MODE": "live",
    "MUSE2API_LIVE_URL": "http://127.0.0.1:18610",
    "MUSE2API_LIVE_KEY": KEY,
    "MUSE2API_LIVE_CONFIRM_SPEND": "1",
}


def _png(width: int = 2, height: int = 2) -> bytes:
    def chunk(kind: bytes, payload: bytes) -> bytes:
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + b"\xff\x00\x00" * width for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


# ------------------------------------------------------------------- config refusal paths


def test_offline_is_the_default_mode_and_never_needs_credentials() -> None:
    config = resolve_config({})
    assert config.mode == "offline" and not config.is_live and config.live_key is None
    # Live credentials in the environment do not turn an offline run into a paid one.
    assert resolve_config({k: v for k, v in LIVE_ENV.items() if k != "PIPELINE_E2E_MODE"}).mode == "offline"


def test_live_refuses_without_url_or_key() -> None:
    for missing in ("MUSE2API_LIVE_URL", "MUSE2API_LIVE_KEY"):
        env = {k: v for k, v in LIVE_ENV.items() if k != missing}
        with pytest.raises(ConfigError, match=missing):
            resolve_config(env)
    with pytest.raises(ConfigError, match="MUSE2API_LIVE_URL and MUSE2API_LIVE_KEY"):
        resolve_config({"PIPELINE_E2E_MODE": "live"})


@pytest.mark.parametrize("confirm", [None, "", "0", "true", "yes", "2"])
def test_live_refuses_to_spend_without_exact_confirmation(confirm: str | None) -> None:
    env = {k: v for k, v in LIVE_ENV.items() if k != "MUSE2API_LIVE_CONFIRM_SPEND"}
    if confirm is not None:
        env["MUSE2API_LIVE_CONFIRM_SPEND"] = confirm
    with pytest.raises(ConfigError, match="MUSE2API_LIVE_CONFIRM_SPEND=1") as excinfo:
        resolve_config(env)
    assert KEY not in str(excinfo.value)


@pytest.mark.parametrize(
    "url",
    [
        "ftp://gateway.example",
        "gateway.example:18610",
        "http://user:pw@gateway.example",
        "https://gateway.example/?token=abc",
        "https://gateway.example/#frag",
        "http://gateway.example:99999",
    ],
)
def test_live_rejects_urls_that_could_carry_credentials_or_are_malformed(url: str) -> None:
    with pytest.raises(ConfigError):
        resolve_config({**LIVE_ENV, "MUSE2API_LIVE_URL": url})


@pytest.mark.parametrize("timeout", ["abc", "0", "59", "99999", "nan"])
def test_live_rejects_unreasonable_timeouts(timeout: str) -> None:
    with pytest.raises(ConfigError):
        resolve_config({**LIVE_ENV, "MUSE2API_LIVE_TIMEOUT": timeout})


def test_live_rejects_unknown_mode_and_unsafe_model_ids() -> None:
    with pytest.raises(ConfigError, match="PIPELINE_E2E_MODE"):
        resolve_config({"PIPELINE_E2E_MODE": "prod"})
    with pytest.raises(ConfigError, match="MUSE2API_LIVE_VIDEO_MODEL"):
        resolve_config({**LIVE_ENV, "MUSE2API_LIVE_VIDEO_MODEL": "muse-video; rm -rf /"})


def test_live_defaults_and_overrides() -> None:
    config = resolve_config(LIVE_ENV)
    assert (config.mode, config.video_model, config.timeout_seconds) == ("live", "muse-video", 1500.0)
    assert config.live_url == "http://127.0.0.1:18610" and config.gateway_host == "127.0.0.1"
    custom = resolve_config(
        {**LIVE_ENV, "MUSE2API_LIVE_URL": "https://gw.example:8443/", "MUSE2API_LIVE_VIDEO_MODEL": "muse-video-2",
         "MUSE2API_LIVE_TIMEOUT": "1800"}
    )
    assert custom.live_url == "https://gw.example:8443" and custom.gateway_host == "gw.example"
    assert (custom.video_model, custom.timeout_seconds) == ("muse-video-2", 1800.0)


# ------------------------------------------------------------------- secrets


def test_secret_never_leaks_through_repr_or_format() -> None:
    secret = Secret(KEY)
    assert KEY not in repr(secret) and KEY not in str(secret) and KEY not in f"{secret!r} {secret}"
    assert KEY not in repr(resolve_config(LIVE_ENV))
    assert secret.reveal() == KEY


def test_redact_removes_known_secrets_bearer_and_sk_tokens() -> None:
    text = f"boom {KEY} Authorization: Bearer abc.DEF-123 other sk-another-token-9999"
    cleaned = redact(text, Secret(KEY), None, "")
    assert KEY not in cleaned and "abc.DEF-123" not in cleaned and "sk-another-token-9999" not in cleaned
    assert "boom" in cleaned


def test_report_is_written_without_secrets_and_with_required_fields(tmp_path: Path) -> None:
    report = RunReport(mode="live")
    with report.stage("generation"):
        pass
    report.data.update(
        {
            "result": "failed",
            "gateway_host": "gw.example",
            "gateway_readyz": {"ready": True, "driver": "browser", "accounts_available": 1},
            "model": "muse-video",
            "requested_duration_seconds": 4,
            "error": f"gateway said Bearer {KEY} and {KEY}",
        }
    )
    md_path, json_path = report.write(tmp_path / "nested" / "run", Secret(KEY))
    for path in (md_path, json_path):
        text = path.read_text(encoding="utf-8")
        assert KEY not in text and "Bearer abc" not in text
    doc = json.loads(json_path.read_text(encoding="utf-8"))
    assert doc["mode"] == "live" and doc["result"] == "failed" and "generation" in doc["stage_seconds"]
    assert set(doc["orchestrator_git"]) == {"sha", "dirty"} and doc["date_utc"].endswith("+00:00")
    assert "http" not in md_path.read_text(encoding="utf-8").lower().replace("https://", "x").replace("http://", "x")


def test_report_dir_defaults_under_git_ignored_folder_and_honours_override(tmp_path: Path) -> None:
    default = resolve_report_dir({}, "offline")
    assert default.parent.name == ".live-e2e-reports" and default.name.endswith("-offline")
    assert resolve_report_dir({"LIVE_E2E_REPORT_DIR": str(tmp_path)}, "live") == tmp_path


def test_public_readyz_fields_drop_account_details_and_cookie_data() -> None:
    payload = {
        "ready": True,
        "version": "0.2.0",
        "driver": {"driver": "browser", "ok": True, "cookies": ["hatch_sess=secret"], "capabilities": {"x": 1}},
        "accounts": {"total": 3, "available": 2, "invalid": 1, "items": [{"id": "acc_secret"}]},
        "account_id": "acc_secret",
    }
    assert public_readyz_fields(payload) == {
        "ready": True, "version": "0.2.0", "driver": "browser", "driver_ok": True, "accounts_available": 2,
    }
    assert public_readyz_fields("nope") == {}


# ------------------------------------------------------------------- media validators


def test_validate_png_accepts_real_png_and_rejects_corruption() -> None:
    assert validate_png(_png(3, 2)) == (3, 2)
    good = _png()
    with pytest.raises(AssertionError):
        validate_png(b"not a png")
    with pytest.raises(AssertionError, match="CRC"):
        at = good.index(b"IDAT") + 4
        validate_png(good[:at] + bytes([good[at] ^ 0xFF]) + good[at + 1 :])
    with pytest.raises(AssertionError):
        validate_png(good[:-12])  # no IEND


def test_ffprobe_rejects_the_gateway_mock_driver_placeholder(tmp_path: Path) -> None:
    if not (shutil.which("ffprobe") and shutil.which("ffmpeg")):
        if os.environ.get("REQUIRE_FFMPEG") == "1":
            pytest.fail("ffmpeg/ffprobe required (REQUIRE_FFMPEG=1)")
        pytest.skip("ffmpeg not installed")
    placeholder = tmp_path / "placeholder.mp4"
    placeholder.write_bytes(PLACEHOLDER_MP4)
    # The signature looks like MP4 (ftyp at offset 4) yet nothing is decodable.
    assert PLACEHOLDER_MP4[4:8] == b"ftyp"
    with pytest.raises(ProbeError):
        ffprobe_summary(placeholder)


# ------------------------------------------------------------------- fake gateway contract


def test_fake_video_gateway_speaks_the_www222fff_video_contract() -> None:
    gateway = FakeVideoGateway(key="k-fake-1234", media=b"REAL-MEDIA", processing_polls=1)
    gateway.start()
    try:
        client = httpx.Client(base_url=gateway.base_url, trust_env=False, timeout=10)
        auth = {"Authorization": "Bearer k-fake-1234"}
        assert client.get("/healthz").status_code == 200
        readyz = client.get("/readyz").json()
        assert readyz["ready"] is True and readyz["accounts"]["available"] == 1
        assert client.get("/v1/models").status_code == 401  # key required
        models = [m["id"] for m in client.get("/v1/models", headers=auth).json()["data"]]
        assert "muse-video" in models

        for bad in ({"model": "muse-video", "prompt": "p", "duration": 4.5, "size": "16:9"},
                    {"model": "muse-video", "prompt": "p", "duration": 4},
                    {"model": "muse-video", "prompt": "p", "duration": 0, "size": "16:9"}):
            assert client.post("/v1/videos", headers=auth, json=bad).status_code == 422

        body = {"model": "muse-video", "prompt": "p", "duration": 4, "size": "16:9"}
        created = client.post("/v1/videos", headers={**auth, "Idempotency-Key": "idem-1"}, json=body).json()
        assert created["status"] == "queued" and created["result"] is None
        task_id = created["id"]
        assert client.get(f"/v1/videos/{task_id}", headers=auth).json()["status"] == "processing"
        done = client.get(f"/v1/videos/{task_id}", headers=auth).json()
        assert done["status"] == "succeeded" and done["result"]["mime"] == "video/mp4"
        media = client.get(done["result"]["url"].removeprefix(gateway.base_url), headers=auth)
        assert media.content == b"REAL-MEDIA" and media.headers["content-type"] == "video/mp4"
        assert len(gateway.posts_for("idem-1")) == 1 and gateway.unauthorized_requests == 1

        placeholder = client.post(
            "/v1/videos", headers=auth, json={**body, "model": FakeVideoGateway.PLACEHOLDER_MODEL}
        ).json()
        url = f"/v1/media/{placeholder['id']}.mp4"
        assert client.get(url, headers=auth).content == PLACEHOLDER_MP4
    finally:
        gateway.stop()
