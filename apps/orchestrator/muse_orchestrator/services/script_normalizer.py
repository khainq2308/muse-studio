"""Normalizer: any script -> MuseFlow Script v2 text, with a chat model (layer 3 of the spec).

The chat model only drafts text. Everything that can be computed is computed here: scene and
shot numbers and scene time ranges are rewritten from the shot durations, and the draft is
checked by the strict v2 validator. Blocks with errors are sent back once with the error list.
The operator reviews the result before it is applied (docs/SCRIPT_FORMAT_V2.md).
"""
from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.services.script_v2 import InheritedBible, V2_EXAMPLE, ScriptIssue, analyze_v2

ChatFn = Callable[[list[dict[str, str]]], Awaitable[str]]
ProgressFn = Callable[[int, int], Awaitable[None]]

# Source text per scene request; a chat turn must finish inside the gateway's 300 s.
BATCH_SOURCE_CHARS = 6000
BATCH_MAX_SCENES = 4
# Source text sent with the header (Story Bible) request.
HEADER_SOURCE_CHARS = 30000

_SOURCE_SCENE_RE = re.compile(
    r"^\s*(?:#+\s*)?(?:\*\*)?(?:(?:CẢNH|Cảnh|SCENE|Scene)\b|(?:INT|EXT|INT/EXT)\.)", re.MULTILINE
)
_V2_SCENE_RE = re.compile(r"^(\s*)(?:CẢNH|SCENE)\s+\d{1,4}\s*(?:\([^)]*\))?\s*:\s*(.+)$", re.IGNORECASE)
_V2_SHOT_RE = re.compile(r"^(\s*)SHOT\s+\d{1,4}\.\d{1,3}\s*\(\s*(\d{1,3}(?:\.\d{1,2})?)\s*s\s*\)\s*:\s*(.+)$", re.IGNORECASE)
_HEADER_START_RE = re.compile(r"^\s*(MUSEFLOW\s+2|\[(?:STYLE|CHAR|SET|PROP|NEGATIVE|VIDEO SUFFIX)\])", re.IGNORECASE)

RULES = """You convert film scripts into MuseFlow Script v2, a strict plain-text format.
Output ONLY v2 text: no explanations, no Markdown, no code fences.

Format rules:
- Header: the line "MUSEFLOW 2", then sections [STYLE], [CHAR], [SET], optional [PROP], [NEGATIVE], [VIDEO SUFFIX].
- [STYLE] fields: "Chất liệu", "Chỉ đạo hình ảnh", "Bảng màu", "Khung hình" (e.g. 16:9, 24fps), "Âm thanh trong video: có", and "Giọng dẫn" when any narration exists.
- [CHAR] entry: "CODE: Display Name" then the character DNA, one field per line: "Khuôn mặt" (face shape and fixed marks), "Mắt" (shape, colour), "Tóc" (style, colour, length), "Vóc dáng" (height, build, body proportions), "Độ tuổi cảm nhận", "Biểu cảm" (signature expression), "Phụ kiện nhận diện" (one detail that identifies the character at a glance: glasses, a pendant, a scar, a hair tuft); then "Trang phục", optional "Diễn xuất", and "Giọng" for every character who speaks. Every DNA field is concrete and visual, never vague ("large round black-rimmed glasses", not "glasses"); the compiler repeats it verbatim in every shot, so it must hold in every scene.
- [SET] entry: "CODE: Display Name" then "Bố cục" naming fixed positions by wall or screen side (e.g. "door on the SOUTH wall"), optional "Ánh sáng".
- [PROP] entry: "CODE: description" on one line, only for props that recur or matter to the plot.
- CODE identifiers are UPPER_SNAKE_CASE and unique. Use the same code everywhere.
- Scene: "CẢNH n (m:ss–m:ss): Title", then "Bối cảnh: SET_CODE | state (time, weather, light)".
- Shot: "SHOT n.k (Ds): Title" with fields: Nhân vật, Cỡ cảnh, Góc máy, Chuyển động máy, Bố cục, Khung đầu, Khung cuối, Hành động; optional Trang phục (CODE=outfit; ...), Đạo cụ, Hướng, Cảm xúc, Ánh sáng, Liên tục, Thoại, Âm thanh, Nhạc, Negative, Nối khung.
- Liên tục: facts that start in this shot and must stay true in the later shots of the scene, as "subject: state; subject: state" (e.g. "Library door: broken open; KENJI: coil of fishing line in his vest pocket"). Later shots inherit them automatically; write only what changes, and "subject: -" when a fact ends.
- Hướng: the screen direction of each visible character as "CODE: screen-left|center|screen-right, looks|walks screen-left|screen-right|at camera|away; ..." (e.g. "CONAN: screen-right, looks screen-left at KENJI; KENJI: screen-left, looks screen-right"). Write it in the scene's first shot for everyone present and again whenever a character's side or facing changes; later shots inherit it. A change of side needs a shot whose Hướng says the character walks or moves there.
- Cảm xúc: the visible emotion and facial expression of each character in the shot (e.g. "Kenji: forced calm, sweat on his temple; Conan: sharp, narrowed eyes"). Write it for every shot with a character whose feeling matters.
- Ánh sáng: only when this shot's lighting differs from the set's default (a lightning flash, a flashlight beam, a sepia flashback); otherwise leave it out.
- Nhân vật: CHAR codes of characters VISIBLE in the frame, comma-separated, or "—". Never list someone who is only mentioned or only heard.
- Cỡ cảnh: one of extreme_wide, wide, medium_wide, medium, medium_close_up, close_up, extreme_close_up, over_the_shoulder, two_shot.
- Góc máy: one of eye_level, low, high, overhead, dutch, pov.
- Chuyển động máy: static | pan left/right | tilt up/down | dolly in/out | push_in | tracking left/right/forward/backward | crane up/down | orbit left/right | zoom in/out | handheld, then optional speed slow/medium/fast. ONE move per shot; a second move means a second shot.
- Durations are whole seconds, usually 4–8 s. When the source gives a scene length, the scene's shots must add up to it.
- Hành động: timed beats covering the whole shot, e.g. "0–2s ...; 2–5s ...".
- Khung đầu / Khung cuối: the exact first and last frame state; "—" only for pure atmosphere shots.
- Thoại: one line per field: [time] SPEAKER [(ngoài khung)] [(delivery)]: "line". SPEAKER is a CHAR code or NARRATOR. An on-screen speaker must be in Nhân vật; narration is NARRATOR (ngoài khung). About 2.5 spoken words per second must fit in the shot.
- Nối khung: "cắt" (default) or "nối tiếp" when the shot continues the previous one without a cut. A "nối tiếp" shot opens on the previous shot's real last frame, so it keeps that shot's Cỡ cảnh and Góc máy unless its Chuyển động máy (push_in, dolly, zoom) gets there; any other change of size or angle is a cut: write "cắt".

Directing rules (TV-anime cutting; each shot becomes one short generated clip):
- One shot is one cut with ONE main action. Small motion (lip movement, blinks, a glance, a nod) may accompany it; a second main action means a second shot.
- Screen direction: in Hướng (and in Bố cục), give each visible character's screen side (screen-left / center / screen-right) and where they face or look. Within a scene a character keeps the same side in every shot; a reverse shot mirrors framing and eyeline (A looks screen-right, B looks screen-left). A character only changes side when a shot shows them walking there.
- Start each scene with a wide or medium_wide establishing shot of the set and everyone present; after 4–6 closer shots, re-establish with a wide shot.
- Camera: dialogue and reaction shots are static. Otherwise use only a slow push_in, a slow pan, or tracking that follows a walking character. Avoid orbit, crane and handheld.
- Mark surprise, realisation and reveals with a short close_up or extreme_close_up reaction shot instead of extra motion.
- Keep weather where it belongs: for an indoor scene, say in Khung đầu where the rain or snow is seen (e.g. "rain visible only through the window"); under a roof or awning, say that it stays dry (e.g. "rain falls only beyond the roof edge").
- Every door, gate, window or stair a character uses must be in the set's Bố cục with its side, and the shot must use the same side unless the camera is reversed.
- A character who comes in during a shot is not in its Khung đầu: write where they come from and that it is closed or empty at the start (e.g. "the office door is still closed; Hana is not visible").
- A prop that is found during a shot: write in Khung đầu where it is hidden (e.g. "the ticket lies out of sight under the bench").

Language: write everything a video model reads (appearance, outfit, layout, framing, start/end frames, action, negatives, voice descriptions) in English. Keep titles, spoken lines and narration in {language}.
Keep every story beat of the source; do not invent plot, characters or places. Split long scenes into several shots.
Spoken lines come only from the source: narration or voice-over in the source stays NARRATOR (ngoài khung) with its original wording, and you never write new lines for a character that the source does not give them.

Example of a complete v2 script:
""" + V2_EXAMPLE


@dataclass
class NormalizationResult:
    content: str
    issues: list[dict[str, Any]]
    valid: bool
    requests: int
    batches: int
    repaired_batches: list[int] = field(default_factory=list)


def split_source(raw: str) -> tuple[str, list[str]]:
    """Split a source script into (preamble, scenes). Without scene headings, by paragraphs."""
    starts = [m.start() for m in _SOURCE_SCENE_RE.finditer(raw)]
    if starts:
        preamble = raw[: starts[0]].strip()
        scenes = [raw[a:b].strip() for a, b in zip(starts, [*starts[1:], len(raw)], strict=True)]
        return preamble, [s for s in scenes if s]
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", raw) if p.strip()]
    chunks: list[str] = []
    current = ""
    for paragraph in paragraphs:
        if current and len(current) + len(paragraph) > BATCH_SOURCE_CHARS // 2:
            chunks.append(current)
            current = ""
        current = f"{current}\n\n{paragraph}".strip()
    if current:
        chunks.append(current)
    return "", chunks


def batch_scenes(scenes: list[str]) -> list[list[str]]:
    batches: list[list[str]] = []
    current: list[str] = []
    size = 0
    for scene in scenes:
        if current and (len(current) >= BATCH_MAX_SCENES or size + len(scene) > BATCH_SOURCE_CHARS):
            batches.append(current)
            current, size = [], 0
        current.append(scene)
        size += len(scene)
    if current:
        batches.append(current)
    return batches


def clean_reply(text: str, *, header: bool) -> str:
    """Drop code fences and chatter before the first v2 line; a header keeps only lock sections."""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").split("\n") if not line.strip().startswith("```")]
    start = next(
        (i for i, line in enumerate(lines)
         if (_HEADER_START_RE.match(line) if header else _V2_SCENE_RE.match(line))),
        None,
    )
    if start is None:
        return ""
    lines = lines[start:]
    if header:
        end = next((i for i, line in enumerate(lines) if _V2_SCENE_RE.match(line)), len(lines))
        lines = lines[:end]
        if not lines or not lines[0].strip().upper().startswith("MUSEFLOW"):
            lines = ["MUSEFLOW 2", "", *lines]
    return "\n".join(lines).strip()


def _clock(seconds: float) -> str:
    total = int(round(seconds))
    return f"{total // 60}:{total % 60:02d}"


def renumber(blocks: list[str]) -> list[str]:
    """Number scenes 1..n and shots n.1..n.k across blocks; scene ranges from shot durations."""
    out: list[str] = []
    scene_no = 0
    clock = 0.0
    for block in blocks:
        lines = block.split("\n")
        # Durations per scene in this block, to write the header range before its shots.
        scene_lines: list[int] = [i for i, line in enumerate(lines) if _V2_SCENE_RE.match(line)]
        bounds = [*scene_lines, len(lines)]
        for index, start in enumerate(scene_lines):
            stop = bounds[index + 1]
            scene_no += 1
            durations = [
                float(m.group(2)) for line in lines[start + 1:stop] if (m := _V2_SHOT_RE.match(line))
            ]
            begin, clock = clock, clock + sum(durations)
            head = _V2_SCENE_RE.match(lines[start])
            assert head is not None
            lines[start] = f"{head.group(1)}CẢNH {scene_no} ({_clock(begin)}–{_clock(clock)}): {head.group(2).strip()}"
            shot_no = 0
            for i in range(start + 1, stop):
                shot = _V2_SHOT_RE.match(lines[i])
                if shot:
                    shot_no += 1
                    lines[i] = f"{shot.group(1)}SHOT {scene_no}.{shot_no} ({shot.group(2)}s): {shot.group(3).strip()}"
        out.append("\n".join(lines))
    return out


def _assemble(header: str, blocks: list[str]) -> tuple[str, list[tuple[int, int]]]:
    """Join header and blocks; return the text and each block's 1-based line range."""
    text = header.strip()
    ranges: list[tuple[int, int]] = []
    for block in blocks:
        first = text.count("\n") + 3  # two newlines separate blocks
        text = f"{text}\n\n{block.strip()}"
        ranges.append((first, text.count("\n") + 1))
    return text + "\n", ranges


def _issues_by_block(issues: list[ScriptIssue], ranges: list[tuple[int, int]], header_end: int) -> dict[int, list[ScriptIssue]]:
    """Errors grouped by block index; -1 is the header (and errors without a line)."""
    grouped: dict[int, list[ScriptIssue]] = {}
    for issue in issues:
        if issue.level != "error":
            continue
        index = -1
        if issue.line and issue.line > header_end:
            index = next((i for i, (a, b) in enumerate(ranges) if a <= issue.line <= b), -1)
        grouped.setdefault(index, []).append(issue)
    return grouped


def _settings_note(language: str, aspect_ratio: str, fps: int) -> str:
    return f"Project settings: frame {aspect_ratio}, {fps}fps; spoken language: {language}."


def series_note(inherited: InheritedBible | None) -> str:
    """Tell the model which Story Bible codes an episode reuses instead of defining again."""
    if inherited is None or not (inherited.characters or inherited.sets or inherited.props or inherited.has_style):
        return ""
    parts = []
    if inherited.characters:
        parts.append("CHAR: " + ", ".join(f"{code} ({name})" for code, (name, _voice) in sorted(inherited.characters.items())))
    if inherited.sets:
        parts.append("SET: " + ", ".join(sorted(inherited.sets)))
    if inherited.props:
        parts.append("PROP: " + ", ".join(sorted(inherited.props)))
    style = " The [STYLE] already exists: omit [STYLE], [NEGATIVE] and [VIDEO SUFFIX]." if inherited.has_style else ""
    return (
        "\nThis script is a new episode of a series. These Story Bible codes already exist and must be "
        "reused exactly, never defined again: " + "; ".join(parts) + "." + style +
        " Define in the header only NEW characters, places and props; omit a section that would be empty."
    )


async def normalize_script(
    raw: str,
    chat: ChatFn,
    *,
    language: str = "Vietnamese",
    aspect_ratio: str = "16:9",
    fps: int = 24,
    progress: ProgressFn | None = None,
    inherited: InheritedBible | None = None,
) -> NormalizationResult:
    """Convert ``raw`` to v2 text with ``chat``; validate and repair once per failing block.

    ``inherited``: the Story Bible of the series an episode reuses (codes are not defined again).
    """
    system = {"role": "system", "content": RULES.replace("{language}", language)}
    settings_note = _settings_note(language, aspect_ratio, fps) + series_note(inherited)
    preamble, scenes = split_source(raw)
    batches = batch_scenes(scenes) if scenes else [[raw]]
    total = 1 + len(batches)
    requests = 0

    async def ask(prompt: str) -> str:
        nonlocal requests
        requests += 1
        return await chat([system, {"role": "user", "content": prompt}])

    source_for_header = raw if len(raw) <= HEADER_SOURCE_CHARS else (
        raw[:HEADER_SOURCE_CHARS] + "\n[... script truncated; include every character and place named above ...]"
    )
    header = clean_reply(await ask(
        f"{settings_note}\nWrite ONLY the header (the MUSEFLOW 2 line and the lock sections) covering "
        f"every character, location and recurring prop of this script. No scenes.\n\nSCRIPT:\n{source_for_header}"
    ), header=True)
    if progress:
        await progress(1, total)

    blocks: list[str] = []
    for done, batch in enumerate(batches, start=2):
        reply = clean_reply(await ask(
            f"{settings_note}\nHEADER (use exactly these codes):\n{header}\n\n"
            "Convert the following source scene(s) into CẢNH blocks with their SHOT blocks. Output only "
            f"the CẢNH blocks.\n\nSOURCE:\n" + "\n\n".join(batch)
        ), header=False)
        blocks.append(reply)
        if progress:
            await progress(done, total)

    blocks = renumber(blocks)
    text, ranges = _assemble(header, blocks)
    header_end = header.count("\n") + 1
    result = analyze_v2(text, (aspect_ratio, fps), inherited)
    failing = _issues_by_block(result.issues, ranges, header_end)
    repaired: list[int] = []
    if failing:
        if -1 in failing:
            errors = "\n".join(f"- {issue.render()}" for issue in failing[-1])
            fixed = clean_reply(await ask(
                f"{settings_note}\nThis v2 header failed validation:\n{header}\n\nErrors:\n{errors}\n\n"
                "Return the corrected header only."
            ), header=True)
            if fixed:
                header = fixed
        for index, issues in sorted(failing.items()):
            if index < 0:
                continue
            errors = "\n".join(f"- {issue.render()}" for issue in issues)
            fixed = clean_reply(await ask(
                f"{settings_note}\nHEADER:\n{header}\n\nThese CẢNH blocks failed validation:\n{blocks[index]}\n\n"
                f"Errors (line numbers refer to the whole script):\n{errors}\n\nReturn the corrected CẢNH blocks only."
            ), header=False)
            if fixed:
                blocks[index] = fixed
                repaired.append(index)
        blocks = renumber(blocks)
        text, _ranges = _assemble(header, blocks)
        result = analyze_v2(text, (aspect_ratio, fps), inherited)
    return NormalizationResult(
        content=text,
        issues=[issue.as_dict() for issue in result.issues],
        valid=not result.errors,
        requests=requests,
        batches=len(batches),
        repaired_batches=repaired,
    )
