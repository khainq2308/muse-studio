"""Script normalizer (any script -> MuseFlow v2) with a scripted fake chat model."""
from __future__ import annotations

from muse_orchestrator.services.script_normalizer import (
    BATCH_MAX_SCENES,
    batch_scenes,
    clean_reply,
    normalize_script,
    renumber,
    split_source,
)
from muse_orchestrator.services.script_v2 import V2_EXAMPLE

HEADER = V2_EXAMPLE.split("CẢNH 1", 1)[0].strip()
SCENE = "CẢNH 1" + V2_EXAMPLE.split("CẢNH 1", 1)[1]

SOURCE = """[CHAR LOCK]: CONAN: a boy

CẢNH 1 (0:00–0:10): Đồng hồ
Đồng hồ điểm chín giờ.

CẢNH 2 (0:10–0:20): Cầu thang
Yuka hét.
"""


def test_split_source_by_scene_headings_and_by_paragraphs() -> None:
    preamble, scenes = split_source(SOURCE)
    assert preamble == "[CHAR LOCK]: CONAN: a boy"
    assert [s.split("\n")[0] for s in scenes] == ["CẢNH 1 (0:00–0:10): Đồng hồ", "CẢNH 2 (0:10–0:20): Cầu thang"]
    assert split_source("INT. KITCHEN - NIGHT\nA kettle.\n\nEXT. ROAD\nRain.")[1][1].startswith("EXT. ROAD")
    preamble, chunks = split_source("One paragraph.\n\nAnother paragraph.")
    assert preamble == "" and chunks == ["One paragraph.\n\nAnother paragraph."]


def test_batches_respect_scene_count_and_size() -> None:
    batches = batch_scenes([f"scene {i}" for i in range(BATCH_MAX_SCENES * 2 + 1)])
    assert [len(b) for b in batches] == [BATCH_MAX_SCENES, BATCH_MAX_SCENES, 1]
    assert [len(b) for b in batch_scenes(["x" * 5000, "y" * 5000])] == [1, 1]


def test_clean_reply_drops_fences_chatter_and_scenes_in_a_header() -> None:
    reply = f"Sure! Here is the header:\n```\n{HEADER}\n\nCẢNH 1 (0:00–0:04): extra\n```"
    cleaned = clean_reply(reply, header=True)
    assert cleaned.startswith("MUSEFLOW 2") and "CẢNH" not in cleaned
    assert clean_reply("no v2 here", header=False) == ""
    assert clean_reply("[STYLE]\nChất liệu: x", header=True).startswith("MUSEFLOW 2\n\n[STYLE]")


def test_renumber_rewrites_numbers_and_time_ranges_from_durations() -> None:
    blocks = [
        "CẢNH 7 (0:00–9:99): A\n  SHOT 3.4 (4s): a\n  SHOT 9.9 (6s): b",
        "CẢNH 1: B\n  SHOT 1.1 (5s): c",
    ]
    assert renumber(blocks) == [
        "CẢNH 1 (0:00–0:10): A\n  SHOT 1.1 (4s): a\n  SHOT 1.2 (6s): b",
        "CẢNH 2 (0:10–0:15): B\n  SHOT 2.1 (5s): c",
    ]


class FakeChat:
    def __init__(self, replies: list[str]) -> None:
        self.replies = list(replies)
        self.prompts: list[str] = []

    async def __call__(self, messages: list[dict[str, str]]) -> str:
        assert messages[0]["role"] == "system" and "MuseFlow Script v2" in messages[0]["content"]
        self.prompts.append(messages[1]["content"])
        return self.replies.pop(0)


async def test_normalize_drafts_validates_and_repairs_a_failing_block() -> None:
    misnumbered = SCENE.replace("CẢNH 1 (0:00–0:10)", "CẢNH 5 (1:00–1:30)").replace("SHOT 1.2", "SHOT 5.7")
    broken = misnumbered.replace("Cỡ cảnh: close-up", "Cỡ cảnh: giant")
    chat = FakeChat([
        f"Here you go:\n```text\n{HEADER}\n```",
        broken,
        "Fixed:\n" + misnumbered,
    ])
    steps: list[tuple[int, int]] = []

    async def progress(done: int, total: int) -> None:
        steps.append((done, total))

    result = await normalize_script("CẢNH 1: Clock\nThe clock strikes nine.\n", chat, progress=progress)
    assert result.valid, result.issues
    assert result.requests == 3 and result.batches == 1 and result.repaired_batches == [0]
    assert steps == [(1, 2), (2, 2)]
    assert "CẢNH 1 (0:00–0:10): Tiếng động lúc chín giờ" in result.content
    assert "SHOT 1.2 (6s)" in result.content
    assert "V2_BAD_VOCAB" in chat.prompts[2] and "HEADER:" in chat.prompts[2]
    assert "spoken language: Vietnamese" in chat.prompts[0]


async def test_normalize_reports_errors_that_survive_the_repair() -> None:
    broken = SCENE.replace("Cỡ cảnh: close-up", "Cỡ cảnh: giant")
    chat = FakeChat([HEADER, broken, broken])
    result = await normalize_script("CẢNH 1: Clock\nx\n", chat)
    assert not result.valid
    assert any(issue["code"] == "V2_BAD_VOCAB" and issue["level"] == "error" for issue in result.issues)
    assert result.requests == 3
