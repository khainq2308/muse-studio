from __future__ import annotations

import difflib
import enum
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.services.script_v2 import InheritedBible, analyze_v2, is_v2


@dataclass
class ParsedScriptProposal:
    characters: list[dict[str, Any]] = field(default_factory=list)
    locations: list[dict[str, Any]] = field(default_factory=list)
    # Empty when a MuseFlow v2 script has no [STYLE] and keeps the inherited style entry.
    style: dict[str, Any] = field(default_factory=dict)
    scenes: list[dict[str, Any]] = field(default_factory=list)
    shots: list[dict[str, Any]] = field(default_factory=list)
    props: list[dict[str, Any]] = field(default_factory=list)
    diff_summary: str = ""
    warnings: list[str] = field(default_factory=list)


class ScriptParseError(ValueError):
    """The script cannot be turned into a safe structured proposal."""


class ScriptValidationError(ScriptParseError):
    """A MuseFlow v2 script failed validation; ``issues`` lists every error and warning."""

    def __init__(self, issues: list[dict[str, Any]], summary: str) -> None:
        super().__init__(summary)
        self.issues = issues


# Bounds shared with the API layer.
MAX_SCRIPT_CHARS = 1_000_000
MAX_SCRIPT_LINE_CHARS = 10_000
MAX_SCENE_INDEX = 10_000
MAX_SHOT_DURATION_SECONDS = 600.0
DEFAULT_SHOT_DURATION_SECONDS = 5.0
# Formats the analyzer really parses. There is one grammar: MuseFlow SCENE/SHOT blocks, which
# also accepts Markdown heading/bold markers. Revisions stored before this list existed may hold
# other strings (the old ORM default was "markdown"); they stay readable but cannot be written.
class ScriptSourceFormat(str, enum.Enum):
    MUSEFLOW = "museflow"


SCRIPT_SOURCE_FORMATS: tuple[str, ...] = tuple(item.value for item in ScriptSourceFormat)
DEFAULT_SCRIPT_SOURCE_FORMAT = ScriptSourceFormat.MUSEFLOW.value


_SCENE_HEADER_RE = re.compile(r"^(?:#+\s*)?(?:SCENE|CẢNH)\s*(\d+)\s*[:\-–—]?\s*(.*)$", re.IGNORECASE)
# "(0:00–0:10): Title" after the scene number: the scene's span on the film timeline.
_SCENE_TIMECODE_RE = re.compile(r"^\((\d{1,3}):(\d{2})\s*[–—-]\s*(\d{1,3}):(\d{2})\)\s*:?\s*")
# Story Bible lock sections ("[CHAR LOCK]:"), each followed by its lines up to the next header.
_LOCK_HEADER_RE = re.compile(
    r"^\[(STYLE LOCK|CHAR LOCK|SET LOCK|VIDEO SUFFIX|NEGATIVE)\]\s*:?\s*(.*)$", re.IGNORECASE
)
_LOCK_ENTRY_RE = re.compile(r"^([A-Z][A-Z0-9_]{1,63})\s*:\s*(.+)$")
# A trailing "(tiếng Việt)"-style note on a key is not part of the key name.
_KEY_NOTE_RE = re.compile(r"\s*\([^()]{0,40}\)\s*$")
# Keys of a scene block written without SHOT lines: the scene becomes one shot.
_SCENE_BLOCK_KEYS = frozenset({
    "prompt video", "khung đầu", "khung cuối", "diễn biến", "voice", "audio",
    "negative prompt", "prompt ảnh khung đầu", "first frame prompt",
})
_CHARACTER_KEYS = frozenset({"character", "characters", "nhân vật", "subject"})
# Camera moves named in a prompt, in priority order, mapped to the shot's camera_motion.
_CAMERA_MOVES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bdoll(?:y|ies|ied|ying)\b", re.IGNORECASE), "slow dolly"),
    (re.compile(r"\btracking\b|\btracks?\b", re.IGNORECASE), "tracking"),
    (re.compile(r"\bpush(?:es|ed|ing)?[\s-]+(?:in|into)\b", re.IGNORECASE), "slow push-in"),
    (re.compile(r"\bpan(?:s|ned|ning)?\b", re.IGNORECASE), "slow pan"),
    (re.compile(r"\borbit(?:s|ed|ing)?\b", re.IGNORECASE), "orbit"),
    (re.compile(r"\bcran(?:e|es|ed|ing)\b", re.IGNORECASE), "crane"),
    (re.compile(r"\bzoom(?:s|ed|ing)?\s+in\b", re.IGNORECASE), "zoom in"),
)
# Framing words of a first-frame prompt mapped to shot_size; the first match wins.
_SHOT_SIZES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bextreme close[\s-]?up\b|\bmacro\b", re.IGNORECASE), "extreme_close_up"),
    (re.compile(r"\bmedium close[\s-]?up\b", re.IGNORECASE), "medium_close_up"),
    (re.compile(r"\bclose[\s-]?up\b", re.IGNORECASE), "close_up"),
    (re.compile(r"\bover[\s-]the[\s-]shoulder\b", re.IGNORECASE), "over_the_shoulder"),
    (re.compile(r"\bmedium[\s-]wide\b", re.IGNORECASE), "medium_wide_shot"),
    (re.compile(r"\bwide\b|\bestablishing\b|\blong hallway\b", re.IGNORECASE), "wide_shot"),
    (re.compile(r"\btwo[\s-]shot\b|\bmedium\b", re.IGNORECASE), "medium_shot"),
)
_SHOT_HEADER_RE = re.compile(r"^(?:#+\s*|\*\*)?(?:SHOT|NODE|CÚ MÁY)\s*(\d+)\s*(?:\*\*)?[:\-–—]?\s*(.*)$", re.IGNORECASE)
# Keys are validated with a single character class (no nested/overlapping repetition);
# the line itself is split with str methods so parsing is linear in the line length.
_KV_KEY_RE = re.compile(r"[A-Za-zÀ-ỹ_ ]+")
_DURATION_RE = re.compile(r"\d{1,7}(?:\.\d{1,6})?")
# The script grammar has no syntax for time of day, lighting or location traits, so the parser
# stores them as explicitly empty instead of inventing values that would reach the provider prompt.
# Keys stay present (empty) so the prompt compiler does not substitute its own "day" defaults.
_UNSPECIFIED_LOCATION_ATTRIBUTES: dict[str, str] = {"time_of_day": "", "lighting_rule": ""}


def _parse_kv_line(line: str) -> tuple[str, str] | None:
    """Parse ``- **Key**: value`` style lines; return None for anything else."""
    text = line.strip()
    if text[:1] in ("-", "*"):
        text = text[1:].lstrip()
    if ":" not in text:
        return None
    raw_key, raw_value = text.split(":", 1)
    key = _KEY_NOTE_RE.sub("", raw_key.strip().strip("*").strip())
    value = raw_value.strip()
    # Bold markers may wrap the colon ("**Key:** value").
    if value.startswith("**"):
        value = value[2:].strip()
    if not key or not value or not _KV_KEY_RE.fullmatch(key):
        return None
    return key, value


def _slugify(prefix: str, text: str) -> str:
    # Vietnamese "đ" does not decompose under NFKD, so transliterate it first.
    normalized = text.strip().lower().replace("đ", "d")
    ascii_text = unicodedata.normalize("NFKD", normalized).encode("ascii", "ignore").decode("ascii")
    clean = re.sub(r"[^a-z0-9]+", "_", ascii_text).strip("_")
    return f"{prefix}_{clean[:24]}" if clean else f"{prefix}_default"


class _CodeRegistry:
    """Deterministic display-name -> code mapping with collision disambiguation.

    The same (case-insensitive) name always maps to the same code; two different names
    whose slugs collide (punctuation-only differences, 24-character truncation) get
    ``_2``, ``_3`` ... suffixes in first-seen order instead of silently merging.
    """

    def __init__(self, prefix: str) -> None:
        self.prefix = prefix
        self._by_name: dict[str, str] = {}
        self._taken: set[str] = set()

    @staticmethod
    def _name_key(name: str) -> str:
        return " ".join(name.casefold().split())

    def reserve(self, name: str, code: str) -> str:
        self._by_name.setdefault(self._name_key(name), code)
        self._taken.add(code)
        return self._by_name[self._name_key(name)]

    def code_for(self, name: str) -> tuple[str, bool]:
        """Return (code, is_new)."""
        key = self._name_key(name)
        if key in self._by_name:
            return self._by_name[key], False
        base = _slugify(self.prefix, name)
        code = base
        suffix = 2
        while code in self._taken:
            code = f"{base}_{suffix}"
            suffix += 1
        self._by_name[key] = code
        self._taken.add(code)
        return code, True


def _title_from_code(code: str) -> str:
    return " ".join(part.capitalize() for part in code.split("_") if part)


def _first_clause(text: str, limit: int = 80) -> str:
    """Leading clause of a description (up to the first comma/semicolon/period), bounded."""
    head = re.split(r"[,;.]", text, maxsplit=1)[0].strip()
    return (head or text.strip())[:limit]


def _split_terms(text: str) -> list[str]:
    return [term.strip()[:255] for term in re.split(r"[,;]", text) if term.strip()][:64]


@dataclass
class _Locks:
    """Story Bible lock sections of a script ("[CHAR LOCK]:" ...), in document order."""

    style: list[str] = field(default_factory=list)
    suffix: list[str] = field(default_factory=list)
    negative: list[str] = field(default_factory=list)
    characters: dict[str, str] = field(default_factory=dict)
    sets: dict[str, str] = field(default_factory=dict)

    @property
    def present(self) -> bool:
        return bool(self.style or self.suffix or self.negative or self.characters or self.sets)


def _extract_locks(lines: list[str], warnings: list[str]) -> tuple[_Locks, list[str]]:
    """Split lock sections out of the script; return them and the remaining lines.

    A section runs from its "[NAME]:" header to the next lock header or SCENE/SHOT header.
    """
    locks = _Locks()
    body: list[str] = []
    section: str | None = None
    for line in lines:
        stripped = line.strip()
        header = _LOCK_HEADER_RE.match(stripped)
        if header:
            section = header.group(1).upper()
            stripped = header.group(2).strip()
            if not stripped:
                continue
        elif _SCENE_HEADER_RE.match(stripped) or _SHOT_HEADER_RE.match(stripped):
            section = None
        if section is None:
            body.append(line)
            continue
        if not stripped:
            continue
        if section in ("CHAR LOCK", "SET LOCK"):
            entry = _LOCK_ENTRY_RE.match(stripped)
            if entry is None:
                warnings.append(f"[{section}] line without a CODE: description was ignored.")
                continue
            target = locks.characters if section == "CHAR LOCK" else locks.sets
            target[entry.group(1)] = entry.group(2).strip()
        elif section == "STYLE LOCK":
            locks.style.append(stripped)
        elif section == "VIDEO SUFFIX":
            locks.suffix.append(stripped)
        else:
            locks.negative.append(stripped)
    return locks, body


class _CharacterMatcher:
    """Find CHAR LOCK characters named in free text by the words of their codes.

    A word used by one code only (CONAN, KENJI) names that character. A shared word (MORI in
    KOGORO_MORI and RAN_MORI) names the candidate not already named in the same text; if
    several remain, the one whose own words appear least in the whole script, i.e. the one
    the script usually calls by the shared word. A tie is reported instead of guessed.
    """

    def __init__(self, codes: list[str], script_text: str) -> None:
        self.codes = codes
        words: dict[str, list[str]] = {}
        for code in codes:
            for word in {part for part in code.split("_") if len(part) >= 2}:
                words.setdefault(word, []).append(code)
        self.unique = {word: owners[0] for word, owners in words.items() if len(owners) == 1}
        self.shared = {word: owners for word, owners in words.items() if len(owners) > 1}
        own_mentions: dict[str, int] = {code: 0 for code in codes}
        for word, code in self.unique.items():
            own_mentions[code] += len(self._pattern(word).findall(script_text))
        self.own_mentions = own_mentions

    @staticmethod
    def _pattern(word: str) -> re.Pattern[str]:
        # Names are capitalised in prose; matching case keeps "Ran" apart from English "ran".
        return re.compile(rf"(?<![\wÀ-ỹ]){re.escape(word.capitalize())}(?![\wÀ-ỹ])")

    def find(self, text: str) -> tuple[list[str], list[str]]:
        """Return (codes in order of first mention, ambiguous words)."""
        positions: dict[str, int] = {}
        for word, code in self.unique.items():
            match = self._pattern(word).search(text)
            if match and (code not in positions or match.start() < positions[code]):
                positions[code] = match.start()
        ambiguous: list[str] = []
        for word, owners in self.shared.items():
            match = self._pattern(word).search(text)
            if not match:
                continue
            remaining = [code for code in owners if code not in positions]
            if not remaining:
                continue
            if len(remaining) > 1:
                fewest = min(self.own_mentions[code] for code in remaining)
                remaining = [code for code in remaining if self.own_mentions[code] == fewest]
            if len(remaining) == 1:
                positions[remaining[0]] = match.start()
            else:
                ambiguous.append(word.capitalize())
        ordered = sorted(positions, key=lambda code: (positions[code], self.codes.index(code)))
        return ordered, ambiguous


def _infer_camera_motion(text: str) -> str | None:
    for pattern, motion in _CAMERA_MOVES:
        if pattern.search(text):
            return motion
    return None


def _infer_shot_size(text: str) -> str | None:
    for pattern, size in _SHOT_SIZES:
        if pattern.search(text):
            return size
    return None


class ScriptAnalyzerService:
    """
    Phân tích kịch bản đầu vào (Markdown / MuseFlow Node Blocks / Plaintext) thành đề xuất
    Story Bible + Scenes + Shots mà KHÔNG ghi đè kịch bản gốc (Mục 3.2 & 3.3 PRD).

    Two shapes are read: MuseFlow SCENE/SHOT blocks with "- Key: value" lines, and scene
    blocks with lock sections ("[CHAR LOCK]:", "[SET LOCK]:" ...) where each
    "CẢNH N (0:00–0:10): Title" block without SHOT lines becomes one shot.
    """

    @staticmethod
    def analyze_script(
        raw_text: str,
        default_style: str = "2D Anime Detective Cinema",
        frame: tuple[str, int] | None = None,
        inherited: InheritedBible | None = None,
    ) -> ParsedScriptProposal:
        """Parse a script deterministically. CPU-bound: call via ``asyncio.to_thread``.

        Raises ScriptParseError for inputs that cannot be represented safely (oversized
        script, out-of-range SCENE numbers) and ScriptValidationError when a ``MUSEFLOW 2``
        script fails validation. ``frame`` is the project (aspect ratio, fps). ``inherited``: Story
        Bible entries a v2 script may use without defining them (ignored by the lenient analyzer).
        """
        if len(raw_text) > MAX_SCRIPT_CHARS:
            raise ScriptParseError(f"Script exceeds {MAX_SCRIPT_CHARS} characters.")
        if is_v2(raw_text):
            return _analyze_strict(raw_text, frame, inherited)
        warnings: list[str] = []
        all_lines: list[str] = []
        for line_no, line in enumerate(raw_text.splitlines(), start=1):
            if len(line) > MAX_SCRIPT_LINE_CHARS:
                warnings.append(
                    f"Line {line_no} exceeds {MAX_SCRIPT_LINE_CHARS} characters and was truncated for analysis."
                )
                line = line[:MAX_SCRIPT_LINE_CHARS]
            all_lines.append(line.rstrip())
        locks, lines = _extract_locks(all_lines, warnings)

        characters_map: dict[str, dict[str, Any]] = {}
        locations_map: dict[str, dict[str, Any]] = {}
        character_codes = _CodeRegistry("char")
        location_codes = _CodeRegistry("loc")
        scenes: list[dict[str, Any]] = []
        shots: list[dict[str, Any]] = []
        used_scene_indexes: set[int] = set()

        # Lock entries keep their script code (CONAN_EDOGAWA -> char_conan_edogawa).
        lock_character_codes: dict[str, str] = {}
        for code, description in locks.characters.items():
            name = _title_from_code(code)
            c_code = character_codes.reserve(name, f"char_{code.lower()}")
            lock_character_codes[code] = c_code
            characters_map[c_code] = {
                "code_name": c_code,
                "display_name": name,
                "immutable_traits": description,
                # The lock describes the costume in its own words: no separate outfit text.
                "mutable_attributes": {"current_outfit": ""},
            }
        lock_location_codes: dict[str, str] = {}
        for code, description in locks.sets.items():
            l_code = location_codes.reserve(code, f"loc_{code.lower()}")
            lock_location_codes[code] = l_code
            locations_map[l_code] = {
                "code_name": l_code,
                "display_name": _first_clause(description),
                "immutable_traits": description,
                "mutable_attributes": dict(_UNSPECIFIED_LOCATION_ATTRIBUTES),
            }
        matcher = (
            _CharacterMatcher(list(locks.characters), "\n".join(lines)) if locks.characters else None
        )

        current_scene: dict[str, Any] | None = None
        current_shot: dict[str, Any] | None = None
        shot_seq = 0

        def ensure_location(name: str, defaults: dict[str, Any]) -> str:
            code, is_new = location_codes.code_for(name)
            if is_new:
                locations_map[code] = {"code_name": code, **defaults}
            return code

        def named_location(name: str) -> str:
            return ensure_location(name, {
                "display_name": name,
                "immutable_traits": "",
                "mutable_attributes": dict(_UNSPECIFIED_LOCATION_ATTRIBUTES),
            })

        def resolve_setting(value: str) -> tuple[str, str]:
            """Location code and the remaining setting note of a "Bối cảnh:" value."""
            for code, l_code in lock_location_codes.items():
                if re.search(rf"(?<![A-Z0-9_]){re.escape(code)}(?![A-Z0-9_])", value):
                    note = re.sub(rf"(?<![A-Z0-9_]){re.escape(code)}(?![A-Z0-9_])", "", value, count=1)
                    return l_code, note.strip(" ,;:-–—")
            if lock_location_codes:
                # Lock-style script naming a place that is not a SET code: "Name, note".
                name, *note = re.split(r"[,;]", value, maxsplit=1)
                return named_location(name.strip() or value), (note[0].strip() if note else "")
            return named_location(value), ""

        def scene_location(scene: dict[str, Any]) -> str:
            """The scene's location; its header-derived location is created on first use."""
            if scene["location_code"] is None:
                scene["location_code"] = named_location(scene["_header_location"])
            return scene["location_code"]

        def ensure_default_scene() -> dict[str, Any]:
            nonlocal current_scene
            if current_scene is None:
                loc_code = location_codes.reserve("Main Stage", "loc_main_stage")
                locations_map.setdefault(loc_code, {
                    "code_name": loc_code,
                    "display_name": "Main Stage",
                    "immutable_traits": "",
                    "mutable_attributes": dict(_UNSPECIFIED_LOCATION_ATTRIBUTES),
                })
                scene_index = 1
                while scene_index in used_scene_indexes:
                    scene_index += 1
                used_scene_indexes.add(scene_index)
                current_scene = {
                    "scene_index": scene_index,
                    "title": f"Scene {scene_index}",
                    "location_code": loc_code,
                    "time_of_day": "",
                    "lighting_mood": "",
                    "summary": "Auto-detected opening scene",
                    "_header_location": "Main Stage",
                    "_setting": "",
                    "_duration": None,
                }
                scenes.append(current_scene)
            return current_scene

        def new_shot(scene: dict[str, Any], title: str) -> dict[str, Any]:
            nonlocal shot_seq
            shot_seq += 1
            shot = {
                "sequence_index": shot_seq,
                "scene_index": scene["scene_index"],
                "title": title or f"Shot {shot_seq}",
                "story_beat": title or f"Shot {shot_seq}",
                "subject_codes": [],
                # None = inherit the scene location (Mục 3.3 PRD), resolved after parsing.
                "location_code": None,
                "shot_size": "medium_shot",
                "camera_angle": "eye_level",
                "camera_motion": "static",
                "composition": "balanced rule of thirds",
                "action": title or f"Shot {shot_seq}",
                "action_start": "in position",
                "action_end": "completes motion",
                "dialogue": "",
                "continuity_notes": "inherit lighting and screen direction from scene",
                "duration_seconds": DEFAULT_SHOT_DURATION_SECONDS,
                "shot_negative_prompt": "",
                "audio_notes": "",
                "first_frame_prompt": "",
                "_explicit_size": False,
                "_explicit_camera": False,
                "_explicit_subjects": False,
            }
            shots.append(shot)
            return shot

        def add_character(shot: dict[str, Any], name: str) -> None:
            c_code, is_new = character_codes.code_for(name)
            if is_new:
                characters_map[c_code] = {
                    "code_name": c_code,
                    "display_name": name,
                    "immutable_traits": f"consistent 2D anime character design for {name}",
                    "mutable_attributes": {"current_outfit": "signature outfit"},
                }
            if c_code not in shot["subject_codes"]:
                shot["subject_codes"].append(c_code)

        def set_characters(shot: dict[str, Any], value: str) -> None:
            """Apply an explicit character list; lock codes and lock names map to lock entries."""
            shot["_explicit_subjects"] = True
            for name in [n.strip() for n in value.split(",") if n.strip()]:
                lock_code = lock_character_codes.get(name.upper().replace(" ", "_"))
                if lock_code is None and matcher is not None:
                    found, _ambiguous = matcher.find(name.title())
                    if len(found) == 1:
                        lock_code = lock_character_codes[found[0]]
                if lock_code is None:
                    add_character(shot, name)
                elif lock_code not in shot["subject_codes"]:
                    shot["subject_codes"].append(lock_code)

        for raw_line in lines:
            stripped = raw_line.strip()
            if not stripped:
                continue

            scene_match = _SCENE_HEADER_RE.match(stripped)
            if scene_match:
                digits = scene_match.group(1)
                if len(digits) > len(str(MAX_SCENE_INDEX)) or int(digits) > MAX_SCENE_INDEX:
                    raise ScriptParseError(
                        f"SCENE number '{digits[:12]}' is out of range (1-{MAX_SCENE_INDEX})."
                    )
                idx = int(digits)
                rest = scene_match.group(2).strip()
                duration: float | None = None
                timecode = _SCENE_TIMECODE_RE.match(rest)
                if timecode:
                    start = int(timecode.group(1)) * 60 + int(timecode.group(2))
                    end = int(timecode.group(3)) * 60 + int(timecode.group(4))
                    if end > start:
                        duration = float(min(end - start, MAX_SHOT_DURATION_SECONDS))
                    else:
                        warnings.append(f"SCENE {idx}: time range does not move forward; ignored.")
                    rest = rest[timecode.end():].strip()
                title = rest or f"Scene {idx}"
                if idx in used_scene_indexes:
                    # Duplicate SCENE numbers: keep document order and renumber the later
                    # scene after the highest index so shots never attach to the wrong scene.
                    new_idx = max(used_scene_indexes) + 1
                    warnings.append(f"Duplicate SCENE {idx} renumbered to SCENE {new_idx}.")
                    idx = new_idx
                used_scene_indexes.add(idx)
                current_scene = {
                    "scene_index": idx,
                    "title": title,
                    # Created lazily: a header whose shots all name their own location must
                    # not add a location nobody uses.
                    "location_code": None,
                    "time_of_day": "",
                    "lighting_mood": "",
                    "summary": title,
                    "_header_location": title.split("-")[0].strip() or f"Location {idx}",
                    "_setting": "",
                    "_duration": duration,
                }
                scenes.append(current_scene)
                current_shot = None
                continue

            shot_match = _SHOT_HEADER_RE.match(stripped)
            if shot_match:
                sc = ensure_default_scene()
                current_shot = new_shot(sc, shot_match.group(2).strip())
                continue

            kv = _parse_kv_line(stripped)
            if kv is None:
                continue
            key = kv[0].strip().lower()
            val = kv[1]
            if current_shot is None and current_scene is not None:
                if key in ("location", "bối cảnh"):
                    l_code, note = resolve_setting(val)
                    current_scene["location_code"] = l_code
                    current_scene["_setting"] = note
                    continue
                if key in _CHARACTER_KEYS:
                    # Applies to the scene's implicit shot once its block starts.
                    current_scene["_characters"] = val
                    continue
                if key in _SCENE_BLOCK_KEYS:
                    # A scene block without SHOT lines: the scene is one shot.
                    current_shot = new_shot(current_scene, current_scene["title"])
                    current_shot["_implicit"] = True
                    if current_scene.get("_characters"):
                        set_characters(current_shot, current_scene["_characters"])
            if current_shot is None:
                continue
            if key in _CHARACTER_KEYS:
                set_characters(current_shot, val)
            elif key in ("location", "bối cảnh"):
                l_code, note = resolve_setting(val)
                current_shot["location_code"] = l_code
                if note:
                    current_shot["continuity_notes"] = f"Setting: {note}"
            elif key in ("camera", "camera_motion", "chuyển động máy"):
                current_shot["camera_motion"] = val.lower()[:64]
                current_shot["_explicit_camera"] = True
            elif key in ("shot_size", "cỡ cảnh"):
                current_shot["shot_size"] = val.lower()[:64]
                current_shot["_explicit_size"] = True
            elif key in ("composition", "bố cục"):
                current_shot["composition"] = val
            elif key in ("action", "hành động", "prompt video"):
                current_shot["action"] = val
            elif key in ("action_start", "bắt đầu", "khung đầu"):
                current_shot["action_start"] = val
            elif key in ("action_end", "kết thúc", "khung cuối"):
                current_shot["action_end"] = val
            elif key in ("dialogue", "thoại", "voice"):
                current_shot["dialogue"] = val
            elif key == "diễn biến":
                current_shot["story_beat"] = val
            elif key in ("prompt ảnh khung đầu", "first frame prompt"):
                current_shot["first_frame_prompt"] = val
                # The first-frame framing is the shot's composition unless one was given.
                if current_shot["composition"] == "balanced rule of thirds":
                    current_shot["composition"] = val
            elif key == "audio":
                current_shot["audio_notes"] = val
            elif key == "negative prompt":
                current_shot["shot_negative_prompt"] = val
            elif key in ("duration", "thời lượng"):
                num_match = _DURATION_RE.search(val)
                if num_match:
                    duration = float(num_match.group(0))
                    if duration <= 0:
                        warnings.append(
                            f"SHOT {current_shot['sequence_index']}: non-positive Duration replaced "
                            f"by {DEFAULT_SHOT_DURATION_SECONDS:g}s."
                        )
                        duration = DEFAULT_SHOT_DURATION_SECONDS
                    elif duration > MAX_SHOT_DURATION_SECONDS:
                        warnings.append(
                            f"SHOT {current_shot['sequence_index']}: Duration {duration:g}s clamped "
                            f"to {MAX_SHOT_DURATION_SECONDS:g}s."
                        )
                        duration = MAX_SHOT_DURATION_SECONDS
                    current_shot["duration_seconds"] = duration
                    current_shot["_explicit_duration"] = True

        scenes_by_index = {scene["scene_index"]: scene for scene in scenes}
        for shot in shots:
            scene = scenes_by_index[shot["scene_index"]]
            if shot["location_code"] is None:
                shot["location_code"] = scene_location(scene)
                if scene["_setting"] and shot["continuity_notes"].startswith("inherit"):
                    shot["continuity_notes"] = f"Setting: {scene['_setting']}"
            implicit = shot.pop("_implicit", False)
            if implicit and scene["_duration"] and not shot.get("_explicit_duration"):
                shot["duration_seconds"] = scene["_duration"]
            # Scene-block scripts state the camera only in prose; MuseFlow shots keep the
            # explicit "Camera:" key (or static), whose conflicts the linter reports.
            if (implicit or locks.present) and not shot["_explicit_camera"]:
                motion = _infer_camera_motion(shot["action"])
                if motion:
                    shot["camera_motion"] = motion
            if not shot["_explicit_size"] and shot["first_frame_prompt"]:
                size = _infer_shot_size(shot["first_frame_prompt"])
                if size:
                    shot["shot_size"] = size
            if matcher is not None and not shot["_explicit_subjects"]:
                text = " ".join(
                    shot[k] for k in ("action", "action_start", "action_end", "first_frame_prompt")
                )
                found, ambiguous = matcher.find(text)
                shot["subject_codes"] = [lock_character_codes[code] for code in found]
                for word in ambiguous:
                    warnings.append(
                        f"SHOT {shot['sequence_index']}: '{word}' may name several characters; "
                        "add a 'Nhân vật:' line to choose."
                    )
            for private in ("_explicit_size", "_explicit_camera", "_explicit_subjects", "_explicit_duration"):
                shot.pop(private, None)
        for scene in scenes:
            if scene["location_code"] is None:
                first = next((s for s in shots if s["scene_index"] == scene["scene_index"]), None)
                scene["location_code"] = first["location_code"] if first else scene_location(scene)
            for private in ("_header_location", "_setting", "_duration", "_characters"):
                scene.pop(private, None)

        # Fallback: Nếu kịch bản là văn xuôi thuần chưa có thẻ SHOT, tách mỗi đoạn văn thành 1 Shot
        if not shots:
            sc = ensure_default_scene()
            for private in ("_header_location", "_setting", "_duration", "_characters"):
                sc.pop(private, None)
            body_text = "\n".join(lines)
            paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body_text) if p.strip()]
            for idx, para in enumerate(paragraphs, start=1):
                shots.append({
                    "sequence_index": idx,
                    "scene_index": sc["scene_index"],
                    "title": f"Shot {idx}",
                    "story_beat": para[:120],
                    "subject_codes": [],
                    "location_code": sc["location_code"],
                    "shot_size": "medium_shot",
                    "camera_angle": "eye_level",
                    "camera_motion": "static",
                    "composition": "cinematic framing",
                    "action": para,
                    "action_start": "neutral pose",
                    "action_end": "pose completed",
                    "dialogue": "",
                    "continuity_notes": "maintain scene lighting",
                    "duration_seconds": 5.0,
                    "shot_negative_prompt": "",
                    "audio_notes": "",
                    "first_frame_prompt": "",
                })

        reconstructed_lines = [f"# Structured Breakdown ({len(scenes)} scenes, {len(shots)} shots)"]
        for s in shots:
            reconstructed_lines.append(
                f"SHOT {s['sequence_index']} [{s['location_code']}] ({s['camera_motion']}): {s['action']}"
            )
        diff_text = "\n".join(
            difflib.unified_diff(
                raw_text.splitlines(),
                reconstructed_lines,
                fromfile="original_script.md",
                tofile="ai_structured_proposal.md",
                lineterm="",
            )
        )

        style: dict[str, Any] = {
            "code_name": "style_global",
            "display_name": default_style,
            "immutable_traits": "sharp lineart, cinematic lighting, consistent anime proportions",
            "mutable_attributes": {
                "color_palette": "moody teal and warm amber",
                "negative_constraints": ["3d cgi", "photorealistic", "deformed fingers", "extra limbs"],
                "forbidden_terms": ["live action", "tokusatsu"],
            },
        }
        if locks.style or locks.suffix:
            style_text = " ".join(locks.style).strip()
            medium = _first_clause(style_text, 120) if style_text else default_style
            traits = style_text[len(medium):].lstrip(" ,;.") if style_text.startswith(medium) else style_text
            style["display_name"] = medium
            style["immutable_traits"] = " ".join(part for part in (traits, *locks.suffix) if part)
            # The script's locks define the look: no house palette or forbidden terms are added.
            style["mutable_attributes"] = {
                "color_palette": "",
                "negative_constraints": style["mutable_attributes"]["negative_constraints"],
                "forbidden_terms": [],
            }
        if locks.negative:
            style["mutable_attributes"]["negative_constraints"] = _split_terms(" ".join(locks.negative))

        return ParsedScriptProposal(
            characters=list(characters_map.values()),
            locations=list(locations_map.values()),
            style=style,
            scenes=scenes,
            shots=shots,
            diff_summary=diff_text,
            warnings=warnings,
        )


def _analyze_strict(
    raw_text: str, frame: tuple[str, int] | None, inherited: InheritedBible | None = None
) -> ParsedScriptProposal:
    result = analyze_v2(raw_text, frame, inherited)
    if result.errors:
        first = result.errors[0].render()
        more = len(result.errors) - 1
        raise ScriptValidationError(
            [issue.as_dict() for issue in result.issues],
            f"{first}" + (f" (+{more} more error(s))" if more else ""),
        )
    reconstructed = [f"# Structured Breakdown ({len(result.scenes)} scenes, {len(result.shots)} shots)"]
    reconstructed += [
        f"SHOT {s['label']} [{s['location_code']}] ({s['camera_motion']}): {s['action']}" for s in result.shots
    ]
    diff_text = "\n".join(difflib.unified_diff(
        raw_text.splitlines(), reconstructed,
        fromfile="original_script.md", tofile="ai_structured_proposal.md", lineterm="",
    ))
    for shot in result.shots:
        shot.pop("label", None)
    return ParsedScriptProposal(
        characters=result.characters,
        locations=result.locations,
        style=result.style or {},
        scenes=result.scenes,
        shots=result.shots,
        props=result.props,
        diff_summary=diff_text,
        warnings=[issue.render() for issue in result.warnings],
    )
