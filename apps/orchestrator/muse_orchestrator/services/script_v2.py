"""Strict MuseFlow Script v2 analyzer and validator (docs/SCRIPT_FORMAT_V2.md).

The analyzer never guesses: every character, set and camera choice is explicit in the
script, and anything missing or ambiguous is reported with its line number. Errors stop the
import (``ScriptValidationError``); warnings travel with the proposal.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from importlib import resources
from typing import Any

# The documented example script; also the normalizer's few-shot example and the UI template.
V2_EXAMPLE = resources.files("muse_orchestrator.resources").joinpath("museflow_v2_example.txt").read_text("utf-8")
V2_MARKER_RE = re.compile(r"^MUSEFLOW\s+2\s*$", re.IGNORECASE)
WORDS_PER_SECOND = 2.5
DURATION_TOLERANCE_SECONDS = 0.5
MAX_LOCK_TEXT_CHARS = 4000

_SECTION_RE = re.compile(r"^\[(STYLE|CHAR|SET|PROP|NEGATIVE|VIDEO SUFFIX)\]\s*:?\s*$", re.IGNORECASE)
_CODE_ENTRY_RE = re.compile(r"^([A-Z][A-Z0-9_]{1,63})\s*:\s*(.*)$")
_SCENE_RE = re.compile(
    r"^(?:CẢNH|SCENE)\s+(\d{1,4})\s*(?:\((\d{1,3}):(\d{2})\s*[–—-]\s*(\d{1,3}):(\d{2})\))?\s*:\s*(.+)$",
    re.IGNORECASE,
)
_SHOT_RE = re.compile(
    r"^SHOT\s+(\d{1,4})\.(\d{1,3})\s*\(\s*(\d{1,3}(?:\.\d{1,2})?)\s*s\s*\)\s*:\s*(.+)$", re.IGNORECASE
)
_FIELD_RE = re.compile(r"^([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ /_-]{0,40}?)\s*:\s*(.*)$")
_DIALOGUE_RE = re.compile(
    r"^(?:(\d{1,3}(?:\.\d{1,2})?)\s*s\s+)?([A-Z][A-Z0-9_]{1,63})\s*((?:\([^()]*\)\s*)*):\s*[\"“](.+)[\"”]\s*$"
)
_BEAT_RE = re.compile(r"(\d{1,3}(?:\.\d{1,2})?)\s*[–—-]\s*(\d{1,3}(?:\.\d{1,2})?)\s*s\b")
_NONE_VALUES = {"—", "-", "–", "none", "không"}
_OFF_SCREEN = {"ngoài khung", "off-screen", "offscreen", "v.o.", "vo"}

NARRATOR = "NARRATOR"


def _aliases(table: dict[str, tuple[str, ...]]) -> dict[str, str]:
    return {alias.casefold(): canonical for canonical, names in table.items() for alias in (canonical, *names)}


STYLE_KEYS = _aliases({
    "medium": ("chất liệu",),
    "art_direction": ("chỉ đạo hình ảnh", "art direction"),
    "palette": ("bảng màu",),
    "frame": ("khung hình",),
    "audio_in_video": ("âm thanh trong video", "audio in video"),
    "narrator_voice": ("giọng dẫn", "narrator voice"),
})
# Character DNA (docs/SCRIPT_FORMAT_V2.md): fixed identity attributes, compiled in this order and
# repeated verbatim in every prompt of the character. (key, Vietnamese name, prompt label)
CHAR_DNA_FIELDS = (
    ("face", "Khuôn mặt", "face"),
    ("eyes", "Mắt", "eyes"),
    ("hair", "Tóc", "hair"),
    ("build", "Vóc dáng", "build"),
    ("apparent_age", "Độ tuổi cảm nhận", "apparent age"),
    ("expression", "Biểu cảm", "signature expression"),
    ("signature_detail", "Phụ kiện nhận diện", "signature detail"),
)
CHAR_KEYS = _aliases({
    "face": ("khuôn mặt", "gương mặt"),
    "eyes": ("mắt", "đôi mắt"),
    "hair": ("tóc", "kiểu tóc"),
    "build": ("vóc dáng", "dáng người", "tỷ lệ cơ thể", "tỉ lệ cơ thể", "body"),
    "apparent_age": ("độ tuổi cảm nhận", "độ tuổi", "apparent age", "age"),
    "expression": ("biểu cảm", "phong cách biểu cảm", "signature expression"),
    "signature_detail": ("phụ kiện nhận diện", "dấu hiệu nhận diện", "signature detail", "signature"),
    "appearance": ("ngoại hình",),
    "outfit": ("trang phục",),
    "acting": ("diễn xuất",),
    "voice": ("giọng",),
    "reference": ("tham chiếu",),
})
SET_KEYS = _aliases({
    "layout": ("bố cục",),
    "lighting": ("ánh sáng",),
    "reference": ("tham chiếu",),
})
SCENE_KEYS = _aliases({
    "set": ("bối cảnh",),
    "narration": ("lời dẫn",),
    "summary": ("tóm tắt",),
})
SHOT_KEYS = _aliases({
    "cast": ("nhân vật",),
    "outfit": ("trang phục",),
    "props": ("đạo cụ",),
    "size": ("cỡ cảnh", "shot size"),
    "angle": ("góc máy", "camera angle"),
    "move": ("chuyển động máy", "camera move"),
    "framing": ("bố cục",),
    "start": ("khung đầu",),
    "end": ("khung cuối",),
    "action": ("hành động",),
    "dialogue": ("thoại",),
    "audio": ("âm thanh",),
    "music": ("nhạc",),
    "emotion": ("cảm xúc", "mood"),
    "lighting": ("ánh sáng",),
    "continuity_state": ("liên tục", "trạng thái", "continuity"),
    "screen_direction": ("hướng", "hướng màn hình", "hướng nhìn", "screen direction"),
    "negative": (),
    "link": ("nối khung",),
    "extra": ("prompt bổ sung",),
})
REQUIRED_SHOT_FIELDS = ("cast", "size", "angle", "move", "framing", "start", "end", "action")

SHOT_SIZES = _aliases({
    "extreme_wide": ("toàn cảnh rộng", "extreme wide"),
    "wide": ("toàn cảnh", "establishing"),
    "medium_wide": ("trung toàn", "medium-wide", "medium wide", "full shot"),
    "medium": ("trung cảnh",),
    "medium_close_up": ("cận trung", "medium close-up", "medium close up"),
    "close_up": ("cận cảnh", "close-up", "close up"),
    "extreme_close_up": ("đặc tả", "extreme close-up", "extreme close up", "macro", "insert"),
    "over_the_shoulder": ("qua vai", "over-the-shoulder", "ots"),
    "two_shot": ("hai người", "two-shot"),
})
CAMERA_ANGLES = _aliases({
    "eye_level": ("ngang tầm mắt", "eye-level", "eye level"),
    "low": ("góc thấp", "low angle"),
    "high": ("góc cao", "high angle"),
    "overhead": ("từ trên xuống", "top-down", "top down"),
    "dutch": ("nghiêng", "dutch angle"),
    "pov": ("góc nhìn nhân vật", "point of view"),
})
CAMERA_MOVES = _aliases({
    "static": ("tĩnh", "cố định", "locked-off", "locked off"),
    "pan": ("lia ngang",),
    "tilt": ("lia dọc",),
    "dolly": ("đẩy máy",),
    "push_in": ("đẩy vào chậm", "push-in", "push in"),
    "tracking": ("bám theo",),
    "crane": ("cẩu máy",),
    "orbit": ("xoay quanh",),
    "zoom": (),
    "handheld": ("cầm tay",),
})
_MOVE_DIRECTIONS: dict[str, frozenset[str]] = {
    "pan": frozenset({"left", "right"}),
    "tilt": frozenset({"up", "down"}),
    "dolly": frozenset({"in", "out"}),
    "tracking": frozenset({"left", "right", "forward", "backward"}),
    "crane": frozenset({"up", "down"}),
    "orbit": frozenset({"left", "right"}),
    "zoom": frozenset({"in", "out"}),
}
DIRECTIONS = _aliases({
    "left": ("trái", "sang trái"), "right": ("phải", "sang phải"), "up": ("lên",), "down": ("xuống",),
    "in": ("vào",), "out": ("ra",), "forward": ("tiến", "về trước"), "backward": ("lùi", "về sau"),
})
SPEEDS = _aliases({"slow": ("chậm",), "medium": ("vừa",), "fast": ("nhanh",)})
LINKS = _aliases({"cut": ("cắt",), "continue": ("nối tiếp",)})
YES_NO = _aliases({"yes": ("có", "bật", "on", "true"), "no": ("không", "tắt", "off", "false")})


@dataclass
class ScriptIssue:
    code: str
    level: str  # "error" | "warning"
    line: int | None
    message: str
    shot: str | None = None

    def render(self) -> str:
        where = ", ".join(part for part in (
            f"SHOT {self.shot}" if self.shot else "", f"line {self.line}" if self.line else "",
        ) if part)
        return f"{where + ': ' if where else ''}{self.message} [{self.code}]"

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "level": self.level, "line": self.line, "shot": self.shot, "message": self.message}


@dataclass
class _Entry:
    code: str
    name: str
    line: int
    fields: dict[str, tuple[str, int]] = field(default_factory=dict)


@dataclass
class _Shot:
    label: str
    scene: int
    number: int
    duration: float
    title: str
    line: int
    fields: dict[str, tuple[str, int]] = field(default_factory=dict)
    dialogue: list[tuple[str, int]] = field(default_factory=list)


@dataclass
class _Scene:
    index: int
    title: str
    line: int
    span: float | None
    fields: dict[str, tuple[str, int]] = field(default_factory=dict)
    shots: list[_Shot] = field(default_factory=list)


@dataclass(frozen=True)
class InheritedBible:
    """Story Bible entries a script may use without defining them: the next episode of a series.

    Codes are script codes (``KENJI_YAMADA``, not ``char_kenji_yamada``). A script that defines a
    code itself overrides the inherited entry.
    """

    # code -> (display name, has a voice)
    characters: dict[str, tuple[str, bool]] = field(default_factory=dict)
    sets: frozenset[str] = frozenset()
    props: frozenset[str] = frozenset()
    has_style: bool = False
    narrator_voice: bool = False

    @classmethod
    def from_entries(cls, entries: list[Any]) -> "InheritedBible":
        """Build from Story Bible rows (``entry_type``, ``code_name``, ``display_name``, attributes)."""
        characters: dict[str, tuple[str, bool]] = {}
        sets: set[str] = set()
        props: set[str] = set()
        has_style = narrator = False
        for entry in entries:
            attrs = entry.mutable_attributes or {}
            prefix, _, rest = str(entry.code_name).partition("_")
            code = rest.upper()
            if entry.entry_type == "character" and prefix == "char" and code:
                characters[code] = (entry.display_name, bool(str(attrs.get("voice") or "").strip()))
            elif entry.entry_type == "location" and prefix == "loc" and code:
                sets.add(code)
            elif entry.entry_type == "prop" and prefix == "prop" and code:
                props.add(code)
            elif entry.entry_type == "style":
                has_style = True
                narrator = narrator or bool(str(attrs.get("narrator_voice") or "").strip())
        return cls(characters, frozenset(sets), frozenset(props), has_style, narrator)


@dataclass
class V2Result:
    characters: list[dict[str, Any]]
    locations: list[dict[str, Any]]
    props: list[dict[str, Any]]
    # None: the script has no [STYLE] and keeps the inherited style entry.
    style: dict[str, Any] | None
    scenes: list[dict[str, Any]]
    shots: list[dict[str, Any]]
    issues: list[ScriptIssue]

    @property
    def errors(self) -> list[ScriptIssue]:
        return [issue for issue in self.issues if issue.level == "error"]

    @property
    def warnings(self) -> list[ScriptIssue]:
        return [issue for issue in self.issues if issue.level == "warning"]


def is_v2(raw_text: str) -> bool:
    for line in raw_text.splitlines():
        if line.strip():
            return bool(V2_MARKER_RE.match(line.strip()))
    return False


def _norm(value: str) -> str:
    return " ".join(value.casefold().split())


def _is_none(value: str) -> bool:
    return _norm(value) in _NONE_VALUES


def _words(text: str) -> int:
    return len(text.split())


class _Parser:
    def __init__(
        self, raw_text: str, frame: tuple[str, int] | None, inherited: InheritedBible | None = None
    ) -> None:
        self.lines = raw_text.splitlines()
        self.frame = frame
        self.inherited = inherited or InheritedBible()
        self.inherited_codes: set[str] = set()
        self.issues: list[ScriptIssue] = []
        self.style: dict[str, tuple[str, int]] = {}
        self.chars: dict[str, _Entry] = {}
        self.sets: dict[str, _Entry] = {}
        self.props: dict[str, _Entry] = {}
        self.negative: list[str] = []
        self.suffix: list[str] = []
        self.scenes: list[_Scene] = []

    # --- issue helpers ---------------------------------------------------------------------

    def error(self, code: str, line: int | None, message: str, shot: str | None = None) -> None:
        self.issues.append(ScriptIssue(code, "error", line, message, shot))

    def warn(self, code: str, line: int | None, message: str, shot: str | None = None) -> None:
        self.issues.append(ScriptIssue(code, "warning", line, message, shot))

    # --- reading ---------------------------------------------------------------------------

    def read(self) -> None:
        section: str | None = None
        entry: _Entry | None = None
        scene: _Scene | None = None
        shot: _Shot | None = None
        seen_marker = False
        for number, raw in enumerate(self.lines, start=1):
            text = raw.strip()
            if not text or text.startswith("//"):
                continue
            if not seen_marker:
                seen_marker = True
                if V2_MARKER_RE.match(text):
                    continue
            header = _SECTION_RE.match(text)
            if header:
                section, entry, scene, shot = header.group(1).upper(), None, None, None
                continue
            scene_match = _SCENE_RE.match(text)
            if scene_match:
                section, entry, shot = None, None, None
                index = int(scene_match.group(1))
                span = None
                if scene_match.group(2) is not None:
                    start = int(scene_match.group(2)) * 60 + int(scene_match.group(3))
                    end = int(scene_match.group(4)) * 60 + int(scene_match.group(5))
                    if end <= start:
                        self.error("V2_BAD_TIME", number, "The scene time range must move forward.")
                    else:
                        span = float(end - start)
                if self.scenes and index != self.scenes[-1].index + 1:
                    self.error("V2_ORDER", number, f"Scene {index} follows scene {self.scenes[-1].index}; scenes must be numbered 1, 2, 3 …")
                elif not self.scenes and index != 1:
                    self.error("V2_ORDER", number, "The first scene must be number 1.")
                scene = _Scene(index, scene_match.group(6).strip(), number, span)
                self.scenes.append(scene)
                continue
            shot_match = _SHOT_RE.match(text)
            if shot_match:
                section, entry = None, None
                label = f"{shot_match.group(1)}.{shot_match.group(2)}"
                if scene is None:
                    self.error("V2_ORDER", number, f"SHOT {label} is outside any scene.", label)
                    shot = None
                    continue
                scene_no, shot_no = int(shot_match.group(1)), int(shot_match.group(2))
                expected = len(scene.shots) + 1
                if scene_no != scene.index or shot_no != expected:
                    self.error(
                        "V2_ORDER", number,
                        f"Expected SHOT {scene.index}.{expected} here.", label,
                    )
                duration = float(shot_match.group(3))
                if duration <= 0:
                    self.error("V2_BAD_TIME", number, "Shot duration must be positive.", label)
                shot = _Shot(label, scene.index, shot_no, duration, shot_match.group(4).strip(), number)
                scene.shots.append(shot)
                continue
            if section is not None:
                entry = self._read_section_line(section, entry, text, number)
                continue
            if scene is None:
                self.warn("V2_UNKNOWN_KEY", number, "Text outside any section or scene was ignored.")
                continue
            field_match = _FIELD_RE.match(text)
            if field_match is None:
                self.warn("V2_UNKNOWN_KEY", number, "Line is not a 'Key: value' field and was ignored.",
                          shot.label if shot else None)
                continue
            key, value = field_match.group(1).strip(), field_match.group(2).strip()
            if shot is not None:
                canonical = SHOT_KEYS.get(_norm(key))
                if canonical is None:
                    self.warn("V2_UNKNOWN_KEY", number, f"Unknown shot field '{key}' was ignored.", shot.label)
                elif canonical == "dialogue":
                    shot.dialogue.append((value, number))
                else:
                    if canonical in shot.fields:
                        self.warn("V2_UNKNOWN_KEY", number, f"Field '{key}' repeated; the last value wins.", shot.label)
                    shot.fields[canonical] = (value, number)
            else:
                canonical = SCENE_KEYS.get(_norm(key))
                if canonical is None:
                    self.warn("V2_UNKNOWN_KEY", number, f"Unknown scene field '{key}' was ignored.")
                else:
                    scene.fields[canonical] = (value, number)

    def _read_section_line(self, section: str, entry: _Entry | None, text: str, number: int) -> _Entry | None:
        if section == "NEGATIVE":
            self.negative.append(text)
            return None
        if section == "VIDEO SUFFIX":
            self.suffix.append(text)
            return None
        if section == "STYLE":
            field_match = _FIELD_RE.match(text)
            canonical = STYLE_KEYS.get(_norm(field_match.group(1))) if field_match else None
            if canonical is None:
                self.warn("V2_UNKNOWN_KEY", number, "Unknown [STYLE] field was ignored.")
            else:
                self.style[canonical] = (field_match.group(2).strip(), number)
            return None
        code_match = _CODE_ENTRY_RE.match(text)
        if code_match:
            code, value = code_match.group(1), code_match.group(2).strip()
            target = {"CHAR": self.chars, "SET": self.sets, "PROP": self.props}[section]
            if code in self.chars or code in self.sets or code in self.props or code == NARRATOR:
                self.error("V2_DUPLICATE_CODE", number, f"Code {code} is already defined.")
                return None
            new_entry = _Entry(code, value, number)
            if section == "PROP":
                new_entry.fields["description"] = (value, number)
            target[code] = new_entry
            return new_entry
        keys = {"CHAR": CHAR_KEYS, "SET": SET_KEYS}.get(section)
        field_match = _FIELD_RE.match(text)
        if entry is None or keys is None or field_match is None:
            self.warn("V2_UNKNOWN_KEY", number, f"Line in [{section}] was ignored.")
            return entry
        canonical = keys.get(_norm(field_match.group(1)))
        if canonical is None:
            self.warn("V2_UNKNOWN_KEY", number, f"Unknown [{section}] field '{field_match.group(1)}' was ignored.")
        else:
            entry.fields[canonical] = (field_match.group(2).strip(), number)
        return entry

    # --- vocabularies ----------------------------------------------------------------------

    def _vocab(self, table: dict[str, str], value: str, line: int, label: str, what: str) -> str | None:
        canonical = table.get(_norm(value))
        if canonical is None:
            accepted = ", ".join(sorted(set(table.values())))
            self.error("V2_BAD_VOCAB", line, f"{what} '{value}' is not one of: {accepted}.", label)
        return canonical

    def _move(self, value: str, line: int, label: str) -> str | None:
        text = _norm(value)
        best: tuple[str, str] | None = None
        for alias, canonical in CAMERA_MOVES.items():
            if (text == alias or text.startswith(alias + " ") or text.startswith(alias + ",")) and (
                best is None or len(alias) > len(best[0])
            ):
                best = (alias, canonical)
        if best is None:
            accepted = ", ".join(sorted(set(CAMERA_MOVES.values())))
            self.error("V2_BAD_VOCAB", line, f"Camera move '{value}' is not one of: {accepted}.", label)
            return None
        move = best[1]
        direction = speed = None
        rest = text[len(best[0]):].replace(",", " ")
        tokens = rest.split()
        index = 0
        while index < len(tokens):
            matched = False
            for size in (2, 1):
                chunk = " ".join(tokens[index:index + size])
                if chunk in DIRECTIONS and direction is None:
                    direction, index, matched = DIRECTIONS[chunk], index + size, True
                    break
                if chunk in SPEEDS and speed is None:
                    speed, index, matched = SPEEDS[chunk], index + size, True
                    break
            if not matched:
                self.error("V2_BAD_VOCAB", line, f"'{tokens[index]}' in camera move '{value}' is not a direction or speed.", label)
                return None
        allowed = _MOVE_DIRECTIONS.get(move, frozenset())
        if direction is not None and direction not in allowed:
            self.error("V2_BAD_VOCAB", line, f"Camera move {move} takes no direction '{direction}'.", label)
            return None
        if direction is None and allowed:
            self.error("V2_BAD_VOCAB", line, f"Camera move {move} needs a direction: {', '.join(sorted(allowed))}.", label)
            return None
        if move == "static":
            return "static"
        words = [speed or "slow", move.replace("_", "-")]
        if direction:
            words.append(direction)
        return " ".join(words)

    # --- building --------------------------------------------------------------------------

    def _inherit(self) -> None:
        """Make inherited Story Bible codes usable; codes the script defines itself win."""
        for code, (name, has_voice) in self.inherited.characters.items():
            if code not in self.chars:
                fields = {"voice": ("inherited", 0)} if has_voice else {}
                self.chars[code] = _Entry(code, name, 0, fields)
                self.inherited_codes.add(code)
        for code in self.inherited.sets:
            if code not in self.sets:
                self.sets[code] = _Entry(code, _title_from_code(code), 0)
                self.inherited_codes.add(code)
        for code in self.inherited.props:
            if code not in self.props:
                self.props[code] = _Entry(code, _title_from_code(code), 0, {"description": ("", 0)})
                self.inherited_codes.add(code)

    def build(self) -> V2Result:
        self.read()
        self._inherit()
        keep_style = self.inherited.has_style and not self.style
        style = None if keep_style else self._build_style()
        characters = [self._build_char(e) for c, e in self.chars.items() if c not in self.inherited_codes]
        locations = [self._build_set(e) for c, e in self.sets.items() if c not in self.inherited_codes]
        props = [
            {"code_name": f"prop_{entry.code.lower()}", "display_name": _title_from_code(entry.code),
             "immutable_traits": entry.fields["description"][0], "mutable_attributes": {}}
            for code, entry in self.props.items()
            if code not in self.inherited_codes
        ]
        if not self.scenes:
            self.error("V2_MISSING_FIELD", None, "The script has no CẢNH / SCENE block.")
        scenes: list[dict[str, Any]] = []
        shots: list[dict[str, Any]] = []
        previous: dict[str, Any] | None = None
        sequence = 0
        for scene in self.scenes:
            set_code, state = self._scene_set(scene)
            scenes.append({
                "scene_index": scene.index,
                "title": scene.title,
                "location_code": f"loc_{set_code.lower()}" if set_code else "",
                "time_of_day": state,
                "lighting_mood": "",
                "summary": scene.fields.get("summary", (scene.title, 0))[0],
            })
            if not scene.shots:
                self.error("V2_MISSING_FIELD", scene.line, f"Scene {scene.index} has no SHOT.")
            if scene.span is not None and scene.shots:
                total = sum(shot.duration for shot in scene.shots)
                if abs(total - scene.span) > DURATION_TOLERANCE_SECONDS:
                    self.error(
                        "V2_DURATION_MISMATCH", scene.line,
                        f"Shots of scene {scene.index} last {total:g}s but the scene range is {scene.span:g}s.",
                    )
            for shot in scene.shots:
                sequence += 1
                built = self._build_shot(shot, sequence, set_code, state, previous)
                shots.append(built)
                previous = built
        return V2Result(characters, locations, props, style, scenes, shots, self.issues)

    def _build_style(self) -> dict[str, Any]:
        for key, name in (("medium", "Chất liệu"), ("art_direction", "Chỉ đạo hình ảnh")):
            if key not in self.style:
                self.error("V2_MISSING_FIELD", None, f"[STYLE] needs '{name}'.")
        medium = self.style.get("medium", ("", 0))[0]
        art = self.style.get("art_direction", ("", 0))[0]
        traits = " ".join(part for part in (art, " ".join(self.suffix)) if part)
        audio_value, audio_line = self.style.get("audio_in_video", ("yes", 0))
        audio = YES_NO.get(_norm(audio_value))
        if audio is None:
            self.error("V2_BAD_VOCAB", audio_line, "'Âm thanh trong video' must be có/không (yes/no).")
            audio = "yes"
        frame_value, frame_line = self.style.get("frame", ("", 0))
        if frame_value and self.frame is not None:
            aspect, fps = self.frame
            if aspect not in frame_value or not re.search(rf"\b{fps}\s*fps\b", frame_value, re.IGNORECASE):
                self.warn("V2_FRAME_MISMATCH", frame_line,
                          f"[STYLE] frame '{frame_value}' differs from the project ({aspect}, {fps}fps).")
        negatives = [term.strip()[:255] for term in re.split(r"[,;]", " ".join(self.negative)) if term.strip()]
        return {
            "code_name": "style_global",
            "display_name": medium[:255] or "Style",
            "immutable_traits": traits[:MAX_LOCK_TEXT_CHARS],
            "mutable_attributes": {
                "color_palette": self.style.get("palette", ("", 0))[0][:255],
                "negative_constraints": negatives[:64] or ["3d cgi", "deformed hands"],
                "forbidden_terms": [],
                "audio_in_video": audio == "yes",
                "narrator_voice": self.style.get("narrator_voice", ("", 0))[0],
            },
        }

    def _build_char(self, entry: _Entry) -> dict[str, Any]:
        dna = {key: entry.fields[key][0] for key, _name, _label in CHAR_DNA_FIELDS if entry.fields.get(key, ("", 0))[0]}
        if "appearance" not in entry.fields and not dna:
            self.error("V2_MISSING_FIELD", entry.line,
                       f"[CHAR] {entry.code} needs 'Ngoại hình' or the character DNA fields (Khuôn mặt, Mắt, Tóc, …).")
        if "outfit" not in entry.fields:
            self.error("V2_MISSING_FIELD", entry.line, f"[CHAR] {entry.code} needs 'Trang phục'.")
        missing = [name for key, name, _label in CHAR_DNA_FIELDS if key not in dna]
        if dna and missing:
            self.warn("V2_DNA_INCOMPLETE", entry.line,
                      f"[CHAR] {entry.code} character DNA lacks: {', '.join(missing)}.")
        appearance = entry.fields.get("appearance", ("", 0))[0]
        acting = entry.fields.get("acting", ("", 0))[0]
        parts = [appearance] if appearance else []
        parts += [f"{label}: {dna[key]}" for key, _name, label in CHAR_DNA_FIELDS if key in dna]
        traits = "; ".join(parts) + (f"; acting: {acting}" if acting else "")
        attributes: dict[str, Any] = {
            "current_outfit": entry.fields.get("outfit", ("", 0))[0],
            "voice": entry.fields.get("voice", ("", 0))[0],
        }
        if dna:
            attributes["dna"] = dna
        result = {
            "code_name": f"char_{entry.code.lower()}",
            "display_name": entry.name or _title_from_code(entry.code),
            "immutable_traits": traits[:MAX_LOCK_TEXT_CHARS],
            "mutable_attributes": attributes,
        }
        self._reference(entry, result)
        return result

    def _build_set(self, entry: _Entry) -> dict[str, Any]:
        if "layout" not in entry.fields:
            self.error("V2_MISSING_FIELD", entry.line, f"[SET] {entry.code} needs 'Bố cục'.")
        result = {
            "code_name": f"loc_{entry.code.lower()}",
            "display_name": entry.name or _title_from_code(entry.code),
            "immutable_traits": entry.fields.get("layout", ("", 0))[0][:MAX_LOCK_TEXT_CHARS],
            "mutable_attributes": {"time_of_day": "", "lighting_rule": entry.fields.get("lighting", ("", 0))[0]},
        }
        self._reference(entry, result)
        return result

    def _reference(self, entry: _Entry, result: dict[str, Any]) -> None:
        value, line = entry.fields.get("reference", ("", 0))
        if not value or _is_none(value):
            return
        ids = [part.strip() for part in value.split(",") if part.strip()]
        if all(re.fullmatch(r"ast_[A-Za-z0-9_]{4,60}", part) for part in ids):
            result["reference_asset_ids"] = ids
            result["requires_reference_lock"] = True
        else:
            self.warn("V2_REFERENCE_UNRESOLVED", line,
                      f"{entry.code}: reference '{value}' is not an asset id; upload it and link it in the Story Bible.")

    def _scene_set(self, scene: _Scene) -> tuple[str, str]:
        value, line = scene.fields.get("set", ("", scene.line))
        if not value:
            self.error("V2_MISSING_FIELD", scene.line, f"Scene {scene.index} needs 'Bối cảnh: SET_CODE | state'.")
            return "", ""
        code, _, state = value.partition("|")
        code = code.strip()
        if code not in self.sets:
            self.error("V2_UNKNOWN_CODE", line, f"Set {code} is not defined in [SET].")
            return "", state.strip()
        return code, state.strip()

    def _codes(self, value: str, line: int, label: str, table: dict[str, _Entry], what: str) -> list[str]:
        if _is_none(value):
            return []
        codes: list[str] = []
        for part in [p.strip() for p in value.split(",") if p.strip()]:
            if part not in table:
                self.error("V2_UNKNOWN_CODE", line, f"{what} {part} is not defined.", label)
            elif part not in codes:
                codes.append(part)
        return codes

    def _build_shot(
        self, shot: _Shot, sequence: int, set_code: str, state: str,
        previous: dict[str, Any] | None,
    ) -> dict[str, Any]:
        label = shot.label
        for key in REQUIRED_SHOT_FIELDS:
            if key not in shot.fields:
                name = next(alias for alias, canonical in SHOT_KEYS.items() if canonical == key and alias != key)
                self.error("V2_MISSING_FIELD", shot.line, f"Missing '{name.capitalize()}'.", label)
        get = lambda key: shot.fields.get(key, ("", shot.line))  # noqa: E731
        cast = self._codes(*get("cast"), label, self.chars, "Character") if "cast" in shot.fields else []
        size = self._vocab(SHOT_SIZES, *get("size"), label, "Shot size") if "size" in shot.fields else None
        angle = self._vocab(CAMERA_ANGLES, *get("angle"), label, "Camera angle") if "angle" in shot.fields else None
        move = self._move(*get("move"), label) if "move" in shot.fields else None
        start, start_line = get("start")
        end, end_line = get("end")
        for value, line, name in ((start, start_line, "Khung đầu"), (end, end_line, "Khung cuối")):
            if value and _is_none(value):
                self.warn("V2_FRAME_STATE_MISSING", line, f"'{name}' is not described.", label)
        start = "" if _is_none(start) else start
        end = "" if _is_none(end) else end

        link_value, link_line = shot.fields.get("link", ("cut", shot.line))
        link = LINKS.get(_norm(link_value))
        if link is None:
            self.error("V2_BAD_VOCAB", link_line, f"'Nối khung' must be cắt/cut or nối tiếp/continue, not '{link_value}'.", label)
            link = "cut"
        if link == "continue":
            if previous is None:
                self.error("V2_LINK_WITHOUT_PREVIOUS", link_line, "The first shot cannot continue a previous shot.", label)
            else:
                if not start or not previous["action_end"]:
                    self.error("V2_LINK_NEEDS_FRAMES", link_line,
                               "A continued shot needs 'Khung đầu' and the previous shot needs 'Khung cuối'.", label)
                if previous["location_code"] != (f"loc_{set_code.lower()}" if set_code else ""):
                    self.warn("V2_LINK_ACROSS_SET", link_line, "Continues a shot on a different set.", label)

        outfit_overrides: dict[str, str] = {}
        if "outfit" in shot.fields:
            value, line = shot.fields["outfit"]
            for part in [p.strip() for p in value.split(";") if p.strip()]:
                code, sep, outfit = part.partition("=")
                code = code.strip()
                if not sep or not outfit.strip():
                    self.error("V2_BAD_VOCAB", line, f"Outfit override '{part}' must be CODE=outfit.", label)
                elif code not in self.chars:
                    self.error("V2_UNKNOWN_CODE", line, f"Character {code} is not defined.", label)
                elif code not in cast:
                    self.warn("V2_UNKNOWN_CODE", line, f"Outfit given for {code}, who is not in the shot.", label)
                else:
                    outfit_overrides[f"char_{code.lower()}"] = outfit.strip()
        props = self._codes(*get("props"), label, self.props, "Prop") if "props" in shot.fields else []

        action, action_line = get("action")
        extra = shot.fields.get("extra", ("", 0))[0]
        beats = [(float(a), float(b)) for a, b in _BEAT_RE.findall(action)]
        if beats and max(b for _, b in beats) < shot.duration - DURATION_TOLERANCE_SECONDS:
            self.warn("V2_BEATS_GAP", action_line,
                      f"Action beats end at {max(b for _, b in beats):g}s; the shot lasts {shot.duration:g}s.", label)

        lines = self._dialogue(shot, cast)
        text_for_cast = " ".join((get("framing")[0], start, end, action)).casefold()
        for code in cast:
            name_words = [w for w in self.chars[code].name.split() if len(w) >= 3] or [code.split("_")[0]]
            if not any(word.casefold() in text_for_cast for word in name_words):
                self.warn("V2_CAST_NOT_IN_TEXT", get("cast")[1],
                          f"{code} is listed but not mentioned in framing, start, end or action.", label)

        audio = "; ".join(part for part in (
            shot.fields.get("audio", ("", 0))[0],
            f"music: {shot.fields['music'][0]}" if "music" in shot.fields else "",
        ) if part)
        location_code = f"loc_{set_code.lower()}" if set_code else ""
        return {
            "sequence_index": sequence,
            "scene_index": shot.scene,
            "label": label,
            "title": shot.title,
            "story_beat": shot.title,
            "subject_codes": [f"char_{code.lower()}" for code in cast],
            "prop_codes": [f"prop_{code.lower()}" for code in props],
            "location_code": location_code,
            "shot_size": size or "medium",
            "camera_angle": angle or "eye_level",
            "camera_motion": move or "static",
            "composition": get("framing")[0],
            "action": " ".join(part for part in (action, extra) if part),
            "action_start": start,
            "action_end": end,
            "dialogue": "\n".join(_render_line(line) for line in lines),
            "dialogue_lines": lines,
            "continuity_notes": f"Setting: {state}" if state else "",
            "continuity_mode": "frame_chain" if link == "continue" else "standard",
            "duration_seconds": shot.duration,
            "shot_negative_prompt": shot.fields.get("negative", ("", 0))[0],
            "audio_notes": audio,
            "emotion": shot.fields.get("emotion", ("", 0))[0],
            "lighting": shot.fields.get("lighting", ("", 0))[0],
            "continuity_state": shot.fields.get("continuity_state", ("", 0))[0],
            "screen_direction": shot.fields.get("screen_direction", ("", 0))[0],
            "outfit_overrides": outfit_overrides,
            "first_frame_prompt": "",
        }

    def _dialogue(self, shot: _Shot, cast: list[str]) -> list[dict[str, Any]]:
        lines: list[dict[str, Any]] = []
        cursor = 0.0
        for value, number in shot.dialogue:
            match = _DIALOGUE_RE.match(value)
            if match is None:
                self.error("V2_BAD_VOCAB", number,
                           'Dialogue must read: [time] SPEAKER [(ngoài khung)] [(delivery)]: "line".', shot.label)
                continue
            at = float(match.group(1)) if match.group(1) else cursor
            speaker, notes, text = match.group(2), match.group(3), match.group(4).strip()
            parts = [p.strip() for p in re.findall(r"\(([^()]*)\)", notes or "")]
            off_screen = any(_norm(p) in _OFF_SCREEN for p in parts)
            delivery = ", ".join(p for p in parts if _norm(p) not in _OFF_SCREEN)
            if speaker == NARRATOR:
                off_screen = True
                if not self.style.get("narrator_voice", ("", 0))[0] and not (
                    self.inherited.narrator_voice and not self.style
                ):
                    self.error("V2_VOICE_MISSING", number, "Narration needs 'Giọng dẫn' in [STYLE].", shot.label)
            elif speaker not in self.chars:
                self.error("V2_UNKNOWN_CODE", number, f"Speaker {speaker} is not defined.", shot.label)
            else:
                if not off_screen and speaker not in cast:
                    self.error("V2_SPEAKER_NOT_IN_CAST", number,
                               f"{speaker} speaks on screen but is not in 'Nhân vật'; add them or mark (ngoài khung).",
                               shot.label)
                if "voice" not in self.chars[speaker].fields:
                    self.error("V2_VOICE_MISSING", number, f"{speaker} speaks but has no 'Giọng' in [CHAR].", shot.label)
            spoken = _words(text) / WORDS_PER_SECOND
            if at >= shot.duration:
                self.error("V2_LINE_AFTER_END", number, f"Line starts at {at:g}s, after the shot ends ({shot.duration:g}s).", shot.label)
            elif at + spoken > shot.duration + DURATION_TOLERANCE_SECONDS:
                self.error("V2_LINE_TOO_LONG", number,
                           f"Line needs about {spoken:.1f}s from {at:g}s; the shot lasts {shot.duration:g}s.", shot.label)
            cursor = at + spoken
            lines.append({
                "speaker": speaker if speaker == NARRATOR else f"char_{speaker.lower()}",
                "at": at,
                "off_screen": off_screen,
                "delivery": delivery,
                "text": text,
            })
        return lines


def _render_line(line: dict[str, Any]) -> str:
    speaker = line["speaker"].removeprefix("char_").replace("_", " ").title()
    marks = " (ngoài khung)" if line["off_screen"] and line["speaker"] != NARRATOR else ""
    return f"{speaker}{marks}: {line['text']}"


def _title_from_code(code: str) -> str:
    return " ".join(part.capitalize() for part in code.split("_") if part)


def analyze_v2(
    raw_text: str, frame: tuple[str, int] | None = None, inherited: InheritedBible | None = None
) -> V2Result:
    """Parse and validate a ``MUSEFLOW 2`` script; ``frame`` = project (aspect ratio, fps).

    ``inherited``: Story Bible entries the script may use without defining them.
    """
    return _Parser(raw_text, frame, inherited).build()
