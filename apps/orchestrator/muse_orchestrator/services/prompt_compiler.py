from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Literal

from muse_orchestrator.services.screen_direction import (
    direction_flips,
    is_partial_view,
    parse_direction,
    subject_key_for,
)
from muse_orchestrator.services.shot_logic import (
    SHELTER_WEATHER_RULE,
    entering_characters,
    hidden_props,
    props_coming_in,
    set_logic_issues,
    sheltered_and_wet,
)


@dataclass
class CharacterLock:
    character_id: str
    name: str
    immutable_traits: str
    current_outfit: str
    required_ref_asset_id: str | None = None
    voice: str = ""


@dataclass
class LocationLock:
    location_id: str
    name: str
    spatial_anchors: str
    lighting_rule: str
    time_of_day: str
    # Indoors: weather is seen through windows only (see ``location_is_interior``).
    interior: bool = False


_EXTERIOR_WORDS = re.compile(
    r"\b(exterior|outside|outdoors?|garden|street|road|forest|woods|yard|courtyard|gate|"
    r"park|beach|field|rooftop|bridge|harbou?r|platform|railway|railroad|terrace|balcony|porch|alley|"
    r"ngoài trời|bên ngoài|sân|vườn|đường|rừng|cổng)\b",
    re.IGNORECASE,
)
_INTERIOR_WORDS = re.compile(
    r"\b(interior|indoors?|inside|room|hallway|corridor|library|study|kitchen|bedroom|hall|"
    r"lobby|foyer|office|cellar|basement|attic|staircase|stairwell|bathroom|"
    r"phòng|hành lang|thư viện|nhà bếp|trong nhà|bên trong)\b",
    re.IGNORECASE,
)

INTERIOR_WEATHER_RULE = (
    "Interior space: the weather outside is seen only through the windows and heard; "
    "no rain falls indoors, the floor and furniture stay dry."
)
INTERIOR_NEGATIVE = "rain falling indoors, puddles or wet floor indoors"


# Shot fields as lint messages name them to the user.
_FIELD_WORDS = {
    "composition": "phần bố cục", "action": "phần hành động", "camera_motion": "phần chuyển động máy",
    "continuity_notes": "ghi chú nối cảnh", "emotion": "phần cảm xúc",
}

# Generation limits learned from Muse video work (docs/research/2026-12-muse-video-skills.md).
# One Muse video generation is about 10 s; a longer shot is compressed or cut by the model.
MUSE_MAX_CLIP_SECONDS = 10.0
# From this many characters in one shot, keeping each identity and costume is the weakest case.
ENSEMBLE_CHARACTERS = 5
_WIDE_SIZES = {
    "extreme_wide", "extreme_wide_shot", "wide", "wide_shot", "long_shot", "establishing",
    "establishing_shot",
}
# Facial detail that a wide frame cannot show: asking for it makes the model ignore it or push the
# framing into a close-up ("shot size is not visual emphasis", muse-video-prompt review round 2).
_FACE_DETAIL = re.compile(
    r"\b(teary|tearful|in tears|tears? (?:rolls?|runs?|streams?|falls?|wells?)|eyes?|eyelash(?:es)?|"
    r"pupils?|blinks?|winks?|lips?|"
    r"micro[- ]?expressions?|freckles?|smirks?|frowns?|eyebrows?|nước mắt|ánh mắt|đôi mắt|"
    r"chớp mắt|nheo mắt|liếc mắt|lông mày|bờ môi|khóe môi)\b",
    re.IGNORECASE,
)


def _lint_generation_limits(
    shot: "ShotSpec", characters: dict[str, "CharacterLock"], issues: list["LintIssue"]
) -> None:
    """Warnings for what Muse video handles badly: clips over ~10 s, facial detail asked of a
    wide frame, and crowded shots. None of them blocks generation."""
    if shot.duration_seconds > MUSE_MAX_CLIP_SECONDS:
        issues.append(LintIssue(
            "CLIP_TOO_LONG", "warning",
            f"Shot dài {shot.duration_seconds:g} giây: mỗi lần Muse chỉ sinh khoảng "
            f"{MUSE_MAX_CLIP_SECONDS:g} giây, phần dài hơn thường bị nén hoặc cắt. Hãy tách thành nhiều shot.",
            "duration_seconds",
        ))
    if shot.shot_size.strip().lower() in _WIDE_SIZES:
        for text_field, text in (("action", shot.action), ("emotion", shot.emotion)):
            match = _FACE_DETAIL.search(text)
            if match:
                issues.append(LintIssue(
                    "SIZE_DETAIL_MISMATCH", "warning",
                    f"Shot toàn cảnh nhưng {_FIELD_WORDS.get(text_field, text_field)} tả chi tiết khuôn mặt "
                    f"('{match.group(0)}'): ở khung rộng model khó thể hiện, hoặc tự đẩy thành cận cảnh. "
                    "Dùng cỡ cảnh gần hơn, hoặc tả bằng dáng người và cử động.",
                    "shot_size",
                ))
                break
    cast = [cid for cid in dict.fromkeys(shot.subject_ids) if cid in characters]
    if len(cast) >= ENSEMBLE_CHARACTERS:
        issues.append(LintIssue(
            "ENSEMBLE_SHOT", "info",
            f"Shot có {len(cast)} nhân vật: cảnh đông người là chỗ model video giữ mặt và trang phục kém nhất. "
            "Nếu take bị đổi mặt hoặc lẫn trang phục, cân nhắc tách shot hoặc bớt nhân vật trong khung.",
            "subject_ids",
        ))


def location_sheltered_and_wet(loc: LocationLock | None, shot: ShotSpec) -> bool:
    """A covered place in rain or snow: the motion prompt keeps the weather off the covered part."""
    if loc is None or loc.interior:
        return False
    weather = " ".join([loc.time_of_day, loc.lighting_rule, loc.spatial_anchors, shot.lighting, shot.action,
                        shot.action_start, shot.composition, shot.continuity_notes])
    return sheltered_and_wet(f"{loc.name} {loc.spatial_anchors}", weather)


def location_is_interior(name: str, anchors: str, space: object = None) -> bool:
    """Whether a location is indoors: the Story Bible's ``space`` attribute
    (``interior``/``exterior``) when set, else inferred from the name, then the anchors.

    Without it, a scene's storm ("heavy storm, cold lightning") is drawn falling inside rooms.
    """
    if isinstance(space, str) and space.strip().lower() in ("interior", "exterior"):
        return space.strip().lower() == "interior"
    if _EXTERIOR_WORDS.search(name or ""):
        return False
    return bool(_INTERIOR_WORDS.search(name or "") or _INTERIOR_WORDS.search(anchors or ""))


@dataclass
class StyleBibleLock:
    medium: str
    art_direction: str
    color_palette: str
    negative_constraints: list[str] = field(default_factory=list)
    forbidden_terms: list[str] = field(default_factory=list)
    # MuseFlow v2: render dialogue and sound notes into the video prompt.
    audio_in_video: bool = False
    narrator_voice: str = ""
    spoken_language: str = "Vietnamese"


@dataclass
class ShotSpec:
    shot_id: str
    scene_id: str
    sequence_index: int
    subject_ids: list[str]
    location_id: str
    shot_size: str
    camera_angle: str
    camera_motion: str
    composition: str
    action: str
    action_start: str
    action_end: str
    continuity_notes: str
    duration_seconds: float
    aspect_ratio: str = "16:9"
    scene_context_before: str = ""
    requires_reference_lock: bool = False
    reference_asset_ids: list[str] = field(default_factory=list)
    # MuseFlow v2 fields; empty values compile to the pre-v2 prompt and hash.
    outfit_overrides: dict[str, str] = field(default_factory=dict)
    prop_ids: list[str] = field(default_factory=list)
    dialogue_lines: list[dict[str, Any]] = field(default_factory=list)
    audio_notes: str = ""
    # Emotion/expression and lighting of this shot; empty keeps the pre-0012 prompt and hash.
    emotion: str = ""
    lighting: str = ""
    # Effective continuity state (inherited within the scene, services/continuity_state.py).
    continuity_state: str = ""
    # "frame_chain" when the shot starts from the real last frame of ``previous_shot_id``; lint only.
    continuity_mode: str = "standard"
    previous_shot_id: str | None = None
    # "in"/"out" when the export makes the shot's push-in or pull-out (services/post_camera_move.py):
    # the video model then keeps the camera still.
    post_camera_move: str = ""
    # Effective screen direction (inherited within the scene, services/screen_direction.py) and
    # that of the scene's previous shot, to lint side flips between cuts.
    screen_direction: str = ""
    previous_screen_direction: str = ""
    own_screen_direction: str = ""
    negative_extra: str = ""
    # Shot state (services/shot_context.py, docs/CHARACTER_DNA_SPEC.md 8): empty values keep the
    # pre-1B prompt and hash. Each cast member's view sentence; each prop definition's state text.
    character_views: dict[str, str] = field(default_factory=dict)
    prop_states: dict[str, str] = field(default_factory=dict)
    # Character blocks and image-to-video locks from ready DNA version-2 profiles (none before 1C).
    dna_blocks: dict[str, str] = field(default_factory=dict)
    video_locks: list[str] = field(default_factory=list)


@dataclass
class LintIssue:
    code: str
    severity: Literal["blocker", "warning", "info"]
    message: str
    field: str | None = None


@dataclass
class CompiledPromptResult:
    shot_id: str
    prompt_final: str
    negative_prompt: str
    prompt_hash: str
    sections: dict[str, str]
    lint_issues: list[LintIssue]
    # Hash the same shot produced before action_start/action_end entered the prompt.
    # Equal to ``prompt_hash`` when the shot has no informative (non-generic) boundaries.
    # Computed, never persisted: batch ``only_changed`` accepts it so takes rendered
    # before the upgrade stay current.
    legacy_prompt_hash: str
    # Sent instead of ``prompt_final`` when the video starts from a first frame (see
    # ``motion_prompt``).
    motion_prompt: str = ""

    @property
    def has_blockers(self) -> bool:
        return any(issue.severity == "blocker" for issue in self.lint_issues)


# Camera-movement verbs including inflections (pan/pans/panned/panning, orbit*, dolly/
# dollies, track*, crane*, zoom* in, whip pan*, handheld run*).
_DYNAMIC_CAMERA_KEYWORDS = re.compile(
    r"\b(?:orbit(?:s|ed|ing)?|dolly|dollies|dollied|dollying|pan(?:s|ned|ning)?"
    r"|truck(?:s|ed|ing)?|crane(?:s|d)?|craning|whip[\s_-]*pan(?:s|ned|ning)?"
    r"|tracking[\s_-]*shot|track(?:s|ed|ing)?|handheld[\s_-]*run(?:s|ning)?"
    r"|zoom(?:s|ed|ing)?[\s_-]+in)\b",
    re.IGNORECASE,
)
# Words that name a camera move but are also nouns: "the track" (rails), "a truck", "a crane",
# "a frying pan". After one of these words they are the noun, not the move (2026-12-05: "both turn
# toward the track" blocked a static shot of a train platform).
_CAMERA_NOUN_SENSES = frozenset({"track", "tracks", "truck", "trucks", "crane", "cranes", "pan", "pans",
                                 "dolly", "orbit"})
_NOUN_LEADS = frozenset({
    "the", "a", "an", "this", "that", "these", "those", "its", "his", "her", "their", "our", "my", "your",
    "rail", "railway", "railroad", "train", "tram", "race", "running", "dirt", "single", "double",
    "old", "empty", "muddy", "wet", "frying", "cooking", "construction", "delivery", "pickup", "fire",
})


def _mentions_camera_move(text: str) -> bool:
    """Whether ``text`` describes the camera moving, ignoring the noun senses of move words."""
    for match in _DYNAMIC_CAMERA_KEYWORDS.finditer(text):
        first = re.split(r"[\s_-]+", match.group(0).lower())[0]
        if first in _CAMERA_NOUN_SENSES:
            before = re.findall(r"[a-z]+", text[: match.start()].lower())
            if before and before[-1] in _NOUN_LEADS:
                continue
        return True
    return False
_STATIC_CAMERA_TOKENS = ("static", "locked", "fixed")


def is_static_camera_motion(camera_motion: str) -> bool:
    """True for static/locked/fixed variants such as "Static shot" or "locked_off"."""
    tokens = [t for t in re.split(r"[^a-z]+", camera_motion.casefold()) if t]
    return any(token.startswith(_STATIC_CAMERA_TOKENS) for token in tokens)


def _contains_term(text: str, term: str) -> bool:
    if not term:
        return False
    return re.search(r"(?<!\w)" + re.escape(term) + r"(?!\w)", text, re.IGNORECASE) is not None


# Conservative inter-shot checks: warnings only unless a future policy explicitly
# upgrades them. These checks never infer that a location change is impossible.
_CONTINUITY_TRANSITION_HINTS = re.compile(
    r"\b(cutaway|establishing shot|transition|location change|new location|cut to|match cut|montage)\b"
    r"|chuyển cảnh|cắt sang|đổi bối cảnh|toàn cảnh mở đầu",
    re.IGNORECASE,
)
_GENERIC_HANDOFF_VALUES = {
    "",
    "in position",
    "neutral pose",
    "pose completed",
    "completes motion",
    "completes the motion",
    "motion completed",
    "same position",
    "same as prior",
    "no specific state",
}


def is_generic_handoff(value: str) -> bool:
    """True for empty or placeholder action boundaries such as "in position".

    Shared by the continuity lint and the prompt compiler: a generic boundary carries no
    information, so it is never placed in the prompt nor in its hash.
    """
    return re.sub(r"[\W_]+", " ", value.casefold()).strip() in _GENERIC_HANDOFF_VALUES


_CONTINUITY_STOP_WORDS = {
    "a", "an", "and", "at", "by", "from", "in", "into", "is", "it", "of", "on",
    "or", "the", "to", "was", "were", "with", "đang", "được", "là", "một",
    "vẫn", "bên", "trong", "ngoài", "của",
}
_STATE_PATTERNS = {
    "open": re.compile(r"\b(?:open|opened|opens|mở)\b", re.IGNORECASE),
    "closed": re.compile(r"\b(?:closed|shut|shuts|đóng|khép)\b", re.IGNORECASE),
    "inside": re.compile(r"\b(?:inside|indoors|bên\s+trong|trong\s+phòng)\b", re.IGNORECASE),
    "outside": re.compile(r"\b(?:outside|outdoors|bên\s+ngoài|ngoài\s+phòng)\b", re.IGNORECASE),
    "standing": re.compile(r"\b(?:standing|stands|stand|đứng)\b", re.IGNORECASE),
    "sitting": re.compile(r"\b(?:sitting|sits|sit|ngồi)\b", re.IGNORECASE),
    "lying": re.compile(r"\b(?:lying|lies|lay|nằm)\b", re.IGNORECASE),
}
_INCOMPATIBLE_STATES = (
    ("open", "closed"),
    ("inside", "outside"),
    ("standing", "sitting"),
    ("standing", "lying"),
    ("sitting", "lying"),
)


def _meaningful_tokens(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[^\W_]+", value.casefold(), flags=re.UNICODE)
        if len(token) > 1 and token not in _CONTINUITY_STOP_WORDS
    }


def _has_incompatible_handoff_state(previous_end: str, current_start: str) -> bool:
    previous_states = {name for name, pattern in _STATE_PATTERNS.items() if pattern.search(previous_end)}
    current_states = {name for name, pattern in _STATE_PATTERNS.items() if pattern.search(current_start)}
    incompatible = any(
        left in previous_states and right in current_states
        for left, right in _INCOMPATIBLE_STATES
    )
    if not incompatible:
        return False

    # Require a shared meaningful noun/entity token to avoid flagging unrelated
    # states that happen to appear in the two descriptions.
    return bool(_meaningful_tokens(previous_end) & _meaningful_tokens(current_start))


def _lint_inter_shot_continuity(
    shot: ShotSpec,
    previous_shot: ShotSpec | None,
    issues: list[LintIssue],
) -> None:
    if previous_shot is None:
        return
    if shot.scene_id != previous_shot.scene_id:
        # A scene boundary may intentionally reset location and physical state.
        return
    if shot.sequence_index != previous_shot.sequence_index + 1:
        # Do not compare across gaps in the shot sequence.
        return

    if shot.location_id != previous_shot.location_id:
        if not _CONTINUITY_TRANSITION_HINTS.search(shot.continuity_notes):
            issues.append(
                LintIssue(
                    "LOCATION_CONTINUITY_BREAK",
                    "warning",
                    (
                        f"Bối cảnh đổi từ '{previous_shot.location_id}' sang '{shot.location_id}' "
                        "trong cùng một cảnh; xác nhận là cố ý hoặc tách thành cảnh mới."
                    ),
                    "location_id",
                )
            )
        # Handoff checks are meaningful only when adjacent shots share a location.
        return

    previous_end = previous_shot.action_end.strip()
    current_start = shot.action_start.strip()
    if _has_incompatible_handoff_state(previous_end, current_start):
        issues.append(
            LintIssue(
                "ACTION_HANDOFF_CONFLICT",
                "warning",
                (
                    "Trạng thái cuối của shot trước mâu thuẫn với trạng thái đầu của shot này; "
                    "xem lại chỗ chuyển hoặc mô tả hành động xảy ra ở giữa."
                ),
                "action_start",
            )
        )
    elif (
        is_generic_handoff(previous_end) or is_generic_handoff(current_start)
    ):
        issues.append(
            LintIssue(
                "ACTION_HANDOFF_UNSPECIFIED",
                "warning",
                (
                    "Hai shot liền nhau chưa mô tả rõ chỗ nối hành động; ghi cụ thể hình ảnh lúc "
                    "shot trước kết thúc và lúc shot này bắt đầu."
                ),
                "action_start",
            )
        )


def _size_key(size: str) -> str:
    return re.sub(r"[\s-]+", "_", size.strip().lower())


def _lint_frame_chain_framing(
    shot: ShotSpec,
    previous_shot: ShotSpec | None,
    issues: list[LintIssue],
) -> None:
    """A chained shot opens on the previous shot's real last frame, so it opens at that shot's size.

    With a static camera it cannot reach another size: on the 2026-12-05 A/B run every take that kept
    the seam stayed at the previous size, and the only takes at the scripted size jumped at the seam
    (docs/evidence/muse2api/2026-12-05-skill-ab-test.md).
    """
    if shot.continuity_mode != "frame_chain" or previous_shot is None:
        return
    if shot.previous_shot_id and shot.previous_shot_id != previous_shot.shot_id:
        return
    size, before = _size_key(shot.shot_size), _size_key(previous_shot.shot_size)
    move = shot.camera_motion.strip().lower()
    if not size or not before or size == before or (move and not move.startswith("static")):
        return
    issues.append(
        LintIssue(
            "FRAME_CHAIN_SIZE_CHANGE",
            "warning",
            (
                f"Shot nối khung bắt đầu từ khung cuối của shot trước (cỡ '{previous_shot.shot_size}') "
                f"nhưng ghi cỡ '{shot.shot_size}' với máy đứng yên, nên không thể tới cỡ đó mà không "
                f"nhảy ở mối nối. Chọn một: đổi cỡ cảnh thành '{previous_shot.shot_size}', thêm chuyển "
                "động máy (ví dụ push_in), hoặc đổi Nối khung thành 'cắt' với khung đầu riêng."
            ),
            "shot_size",
        )
    )


def _lint_frame_chain_new_props(shot: ShotSpec, previous_shot: ShotSpec | None, issues: list[LintIssue]) -> None:
    """A prop that first appears in a frame-chained shot has no place in its first frame (the previous
    shot's last frame): the ticket "under the bench" of shot 1.2 came out of the air and fell in front of
    the bench (docs/evidence/muse2api/2026-12-11-shot-logic-real-flow.md)."""
    if shot.continuity_mode != "frame_chain" or previous_shot is None:
        return
    if shot.previous_shot_id and shot.previous_shot_id != previous_shot.shot_id:
        return
    new = [pid for pid in shot.prop_ids if pid not in previous_shot.prop_ids]
    for pid in new:
        name = _prop_name(pid)
        issues.append(
            LintIssue(
                "FRAME_CHAIN_NEW_PROP",
                "warning",
                (
                    f"'{name}' xuất hiện lần đầu trong shot nối khung: khung đầu là frame cuối của shot trước, nơi "
                    f"chưa có '{name}', nên model sẽ tự đặt nó vào. Cho '{name}' có mặt sẵn ở shot trước (ví dụ nằm "
                    "khuất dưới ghế), hoặc đổi Nối khung thành 'cắt' để vẽ khung đầu có nó."
                ),
                "prop_codes",
            )
        )


# Version of the compiled prompt format. 2 = informative action_start/action_end are part
# of the ACTION section and the hash. Recorded in each new task's request snapshot so batch
# ``only_changed`` can tell pre-upgrade takes (no marker) from current ones.
PROMPT_COMPILER_VERSION = 2

_SENTENCE_END = (".", "!", "?", "…")


def _boundary_text(value: str) -> str:
    """Normalise one action boundary; empty and generic placeholders become ""."""
    if is_generic_handoff(value):
        return ""
    return value.strip().rstrip("".join(_SENTENCE_END)).strip()


def _action_section(action: str, action_start: str, action_end: str) -> str:
    """Build the ACTION section; boundaries are appended only when informative.

    Empty and generic boundaries (``is_generic_handoff``, e.g. the script parser's
    "in position" / "completes motion" defaults) are left out of the prompt and hash.
    Dialogue is deliberately never part of the video prompt: video models do not speak
    and tend to render quoted dialogue as on-screen text.
    """
    start = _boundary_text(action_start)
    end = _boundary_text(action_end)
    if not start and not end:
        # Byte-identical to the pre-boundary prompt so existing hashes stay valid.
        return f"Action: {action}"
    parts = ["Action:"]
    action_text = action.strip()
    if action_text:
        parts.append(action_text if action_text.endswith(_SENTENCE_END) else f"{action_text}.")
    if start:
        parts.append(f"Starts: {start}.")
    if end:
        parts.append(f"Ends: {end}.")
    return " ".join(parts)


# Version of ``motion_prompt``; part of the request identity of image-to-video tasks.
# 3 = a top-priority block (framing, camera, cast) and an object block (2026-12-05 A/B).
# 4 = a depth move is short, even and names its end size; no invented writing; silent shots say so.
# 5 = a push-in or pull-out made at export (services/post_camera_move.py) asks for a still camera;
#     a prop's writing appears only on that prop, once.
# 6 = story logic (services/shot_logic.py): who comes in during the shot, props hidden at the start,
#     no rain under a roof.
# 7 = in a speaking shot, the on-screen characters without a line are told to stay silent.
MOTION_PROMPT_VERSION = 7
MOTION_PROMPT_OPENING = (
    "This is a new, independent request; do not rely on earlier clips. Animate the attached first frame. "
    "Keep every character, face, hair, outfit, the setting, the lighting and the drawing style exactly as "
    "they are in the frame; describe nothing new."
)
VIDEO_CONTINUITY_LINE = (
    "Keep each face, costume and prop exactly as in the frame; do not mirror the frame; no character or "
    "action beyond the shot's cast and action."
)
MOTION_PROMPT_RULES = (
    "Characters keep their screen positions and facing; nobody enters or leaves unless the action says so."
)
AXIS_FREE_ANGLES = {"overhead", "pov"}
SCREEN_DIRECTION_RULE = "never mirror or flip the picture; a character only changes side or facing when the action says so"


def screen_direction_sentence(direction: str) -> str:
    """The screen-direction line of the image-to-video and first-frame prompts ('' when unset)."""
    text = " ".join(direction.split()).strip(" .;")
    return f"Screen direction (hold it across cuts): {text}; {SCREEN_DIRECTION_RULE}." if text else ""


def _sentence(label: str, text: str) -> str:
    body = text.strip()
    return f"{label}: {body}" if body.endswith(_SENTENCE_END) else f"{label}: {body}."


def _model_camera_motion(shot: ShotSpec) -> str:
    """The camera move the video model is asked for: none when the export makes it."""
    return "static" if shot.post_camera_move else shot.camera_motion


def _motion_camera(shot: ShotSpec) -> str:
    move = _model_camera_motion(shot).strip().replace("_", " ")
    if not move or move.lower().startswith("static"):
        # A strict "locked-off, no zoom" made muse.ai decline the clip (2026-10-29 pilot).
        return "Camera: the camera stays still and keeps the framing of the first frame."
    return f"Camera: {move}."


_SIZE_PHRASES = {
    "extreme_wide": "an extreme wide shot", "establishing": "a wide establishing shot", "wide": "a wide shot",
    "full": "a full shot", "medium_wide": "a medium-wide shot", "medium": "a medium shot",
    "medium_close_up": "a medium close-up", "close_up": "a close-up", "extreme_close_up": "an extreme close-up",
    "insert": "an insert close-up",
}
_ANGLE_PHRASES = {
    "eye_level": "at eye level", "high": "from a high angle", "low": "from a low angle",
    "overhead": "from directly overhead", "pov": "from the character's point of view", "dutch": "at a tilted angle",
}
_SIDE_PHRASES = {"left": "at screen-left", "right": "at screen-right", "center": "in the centre"}
_COUNT_WORDS = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six"}


_DEPTH_MOVE = re.compile(r"\b(push|pull (?:in|out|back)|dolly (?:in|out|forward|back)|zoom|tracking (?:forward|backward))")


def _move_extent(move: str, size: str) -> str:
    """How far and how evenly the camera moves: "push in slow" alone came out as a fast push that more
    than doubled a close-up's subject (shot 1.3, 2026-12-05/06 runs), so a move toward or away from the
    subject is short and names the size the clip ends at.
    """
    if _DEPTH_MOVE.search(move.lower()):
        end = f", and the last frame is still {size}" if size else ""
        return f"moving only a short distance at one even speed over the whole clip{end}"
    return "at one even speed over the whole clip"


# Lips moved in silent shots; muse.ai's own long-form guidance says characters may talk unless told
# not to (obra/muse-skills media-generation/longform-video.md, 2026-12-10).
SILENT_SHOT_LINE = "Nobody speaks on screen; every mouth stays closed."
# The video invented a "18:45" ticket and fake kanji on signs (2026-12-05 post-fix run).
NO_INVENTED_TEXT_LINE = (
    "Add no captions, subtitles, logos or watermark, and invent no writing: signs, papers and screens "
    "show only the writing this prompt names."
)


def _speaks_on_screen(shot: ShotSpec) -> bool:
    return any(
        str(line.get("speaker", "")) != "NARRATOR" and not line.get("off_screen") for line in shot.dialogue_lines
    )


def _beat_texts(action: str) -> list[str]:
    beats = [b.strip() for b in re.split(r"\s*;\s*", action or "") if b.strip()]
    return beats or [action or ""]


def _cast_names(shot: ShotSpec, characters: dict[str, CharacterLock]) -> list[tuple[str, str]]:
    return [
        (code, characters[code].name if code in characters else code.removeprefix("char_").replace("_", " ").title())
        for code in shot.subject_ids
    ]


def entering_cast(shot: ShotSpec, characters: dict[str, CharacterLock]) -> dict[str, str]:
    """Cast members the action brings in during the shot (services/shot_logic.py).

    Only with a stated opening (``action_start``): without it nothing says who the first frame shows.
    """
    if not shot.action_start.strip():
        return {}
    return entering_characters(_cast_names(shot, characters), _beat_texts(shot.action), shot.action_start)


def hidden_shot_props(shot: ShotSpec) -> dict[str, str]:
    """Props the action finds hidden somewhere the opening does not show (services/shot_logic.py)."""
    if not shot.action_start.strip():
        return {}
    return hidden_props([(pid, _prop_name(pid)) for pid in shot.prop_ids], shot.action, shot.action_start)


def _motion_priority(shot: ShotSpec, characters: dict[str, CharacterLock]) -> str:
    """What must hold over the whole clip, stated first: framing, camera, cast and sides.

    On the 2026-12-05 A/B run (docs/evidence/muse2api/2026-12-05-full-size-and-motion-priority.md) the
    prompt without it tilted up to a face in a hands-only close-up (3 of 3 takes) and pushed in on
    static shots; with it, framing scored 4.67 against 2.67 and 5 of 9 takes were usable against 1.
    """
    size_key = re.sub(r"[\s-]+", "_", shot.shot_size.strip().lower())
    size = _SIZE_PHRASES.get(size_key) or (f"a {size_key.replace('_', ' ')} shot" if size_key else "")
    angle_key = re.sub(r"[\s-]+", "_", shot.camera_angle.strip().lower())
    angle = _ANGLE_PHRASES.get(angle_key) or (f"at a {angle_key.replace('_', ' ')} angle" if angle_key else "")
    move = _model_camera_motion(shot).strip().replace("_", " ")
    if not move or move.lower().startswith("static"):
        camera = "the camera does not move, zoom or push in"
    else:
        camera = f"the camera only does this: {move}, {_move_extent(move, size)}; it does not tilt or pan to anything else"
    framing = " ".join(part for part in (size, angle) if part)
    parts = [f"Top priority for this shot: {framing}; {camera}." if framing else f"Top priority for this shot: {camera}."]
    direction = parse_direction(shot.screen_direction)
    entering = entering_cast(shot, characters)
    cast: list[str] = []
    later: list[str] = []
    for code, name in _cast_names(shot, characters):
        key = subject_key_for(code, name, direction)
        side = _SIDE_PHRASES.get(direction[key][1] or "") if key else None
        if code in entering:
            # Listed as present, she was drawn already outside the door she was to come out of.
            later.append(f"{name} is not in the first frame and only comes in as the action says ({entering[code]})")
        else:
            cast.append(f"{name} {side}" if side else name)
    total = len(cast) + len(later)
    if total:
        count = _COUNT_WORDS.get(total, str(total))
        noun = "person" if total == 1 else "people"
        if later:
            start = ", ".join(cast) if cast else "nobody"
            parts.append(f"Exactly {count} {noun} in this shot by its end. At the start: {start}. {'; '.join(later)}.")
        else:
            parts.append(f"Exactly {count} {noun} in this shot: {', '.join(cast)}.")
    if is_partial_view(shot.composition):
        parts.append("Only the hands are seen: the camera stays on them and never tilts up to a face.")
    return " ".join(parts)


# Quoted text in a prop definition is writing on the prop (a ticket's "21:47").
QUOTED_WRITING = re.compile(r'"[^"]+"|“[^”]+”|「[^」]+」')


def _prop_name(pid: str) -> str:
    return pid.removeprefix("prop_").split("#", 1)[0].split(".")[-1].replace("_", " ").strip()


def _motion_objects(
    shot: ShotSpec, props: dict[str, str] | None = None, characters: dict[str, CharacterLock] | None = None,
) -> str:
    """Objects keep their count, holder and place; writing on them does not change.

    Props vanishing or doubling (a bag, a lantern), a floating lantern and a ticket whose time changed
    were the most common faults of both arms on the 2026-12-05 runs. The first frame hides writing the
    shot reveals later (``reference_prompts``), so the video prompt says what it reads: without it the
    revealed ticket read "18:45" instead of "21:47" (docs/evidence/muse2api/2026-12-05-post-fix-real-flow.md).
    """
    counts: dict[str, int] = {}
    for pid in shot.prop_ids:
        name = _prop_name(pid)
        if name:
            counts[name] = counts.get(name, 0) + 1
    listed = ", ".join(
        f"{_COUNT_WORDS.get(n, str(n))} {name if n == 1 or name.endswith('s') else name + 's'}"
        for name, n in counts.items()
    )
    text = (
        "Objects stay as in the first frame: each keeps its count, its holder and its place unless the action "
        "moves it, including what each character wears and carries; nothing appears, disappears, doubles or "
        "floats, and any writing or numbers on an object stay exactly the same."
    )
    if listed:
        text = f"{text} In this shot: {listed}."
    entering = entering_cast(shot, characters or {})
    names = dict(_cast_names(shot, characters or {}))
    for pid, who in props_coming_in([(p, _prop_name(p)) for p in shot.prop_ids], entering, names).items():
        text = f"{text} The {_prop_name(pid)} is not in the first frame: it comes in with {who}."
    for pid, place in hidden_shot_props(shot).items():
        # The ticket "noticed under the bench" lay on the seat on the 2026-12-10 run.
        text = (
            f"{text} The {_prop_name(pid)} starts hidden {place}: it is not on any seat, table or hand and not "
            f"in view until the action reaches {place}."
        )
    writing: list[str] = []
    holders: list[str] = []
    for pid in dict.fromkeys([*shot.prop_ids, *shot.prop_states]):
        quoted = [m.group(0) for m in QUOTED_WRITING.finditer((props or {}).get(pid, ""))]
        if quoted and _prop_name(pid):
            writing.append(f"the {_prop_name(pid)} reads {' and '.join(quoted)}")
            holders.append(f"the {_prop_name(pid)}")
    if writing:
        text = f"{text} Whenever it can be read, {'; '.join(dict.fromkeys(writing))}, and nothing else is written on it."
        # Spelled out, "21:47" spread to a digital board, a card and four places on the ticket (2026-12-10 run).
        owners = " and ".join(dict.fromkeys(holders))
        text = (
            f"{text} This writing appears only on {owners}, once: no other object, sign, screen or card "
            "shows it or any other number."
        )
    return text


def motion_prompt(
    shot: ShotSpec,
    audio: str,
    negatives: list[str],
    interior: bool,
    characters: dict[str, CharacterLock] | None = None,
    props: dict[str, str] | None = None,
    sheltered: bool = False,
) -> str:
    """The image-to-video prompt: only what changes after the first frame.

    The first frame already shows the characters, setting, lighting and style; describing them again
    makes video models re-imagine the frame (Google Veo image-to-video guidance, and the 2026-10-29
    in-clip drift evidence in docs/evidence/muse2api/2026-10-29-consistency-p0-audit.md). The opening
    state (``action_start``) is the frame itself, and a stated end state made muse.ai cut straight to
    it, so only the action beats are kept. The gateway drops ``negative_prompt``, so the negatives
    are written into the prompt as an Avoid line.
    """
    parts = [MOTION_PROMPT_OPENING, _motion_priority(shot, characters or {}), _motion_camera(shot)]
    if shot.video_locks:
        # Identity, appearance and state per visible character (spec 8.5), behind a setting (D7).
        parts.append(f"Characters: {'; '.join(shot.video_locks)}.")
    action = _action_section(shot.action, "", "").strip()
    if action != "Action:":
        # End the beats with a full stop, so the next rule does not run on into the last beat.
        parts.append(action if action.endswith(_SENTENCE_END) else f"{action}.")
    # The performance changes over the clip, so it is described; the lighting is in the frame.
    if shot.emotion.strip():
        parts.append(_sentence("Emotion", shot.emotion))
    parts.append(_motion_objects(shot, props, characters))
    parts.append(NO_INVENTED_TEXT_LINE)
    if interior:
        parts.append(INTERIOR_WEATHER_RULE)
    elif sheltered:
        parts.append(SHELTER_WEATHER_RULE)
    parts.append(MOTION_PROMPT_RULES)
    if shot.video_locks:
        parts.append(VIDEO_CONTINUITY_LINE)
    if screen_direction_sentence(shot.screen_direction):
        parts.append(screen_direction_sentence(shot.screen_direction))
    if audio:
        parts.append(audio)
    if shot.subject_ids and not _speaks_on_screen(shot):
        parts.append(SILENT_SHOT_LINE)
    elif shot.subject_ids:
        listeners = _silent_listeners(shot, characters or {})
        if listeners:
            verb = "says" if len(listeners) == 1 else "say"
            parts.append(SILENT_LISTENERS_LINE.format(names=_join_names(listeners), verb=verb))
    if negatives:
        parts.append(f"Avoid: {', '.join(negatives)}.")
    return " ".join(parts)


# 2026-12-18: in a two-shot where only one character has a line, the listener answered "Ừ"
# although the script gave him only a nod.
SILENT_LISTENERS_LINE = (
    "Only the quoted lines are spoken; {names} {verb} nothing at all: no reply, no \"yes\", no hum or "
    "laugh, mouths closed, and any agreement is a silent nod."
)


def _silent_listeners(shot: ShotSpec, characters: dict[str, CharacterLock]) -> list[str]:
    """Names of on-screen characters of a speaking shot who have no line of their own."""
    speakers = {str(line.get("speaker", "")) for line in shot.dialogue_lines}
    return [characters[c].name if c in characters else c for c in shot.subject_ids if c not in speakers]


def _join_names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


DIALOGUE_NOT_ON_SCREEN = "the spoken words are sound only: no subtitle, caption or speech text of them appears in the picture"


def _audio_section(shot: ShotSpec, style: StyleBibleLock, characters: dict[str, CharacterLock]) -> str:
    """Spoken lines (with each speaker's voice lock) and sound notes, for audio-capable models."""
    parts: list[str] = []
    for line in shot.dialogue_lines:
        speaker = str(line.get("speaker", ""))
        if speaker == "NARRATOR":
            who = f"Narrator ({style.narrator_voice})" if style.narrator_voice else "Narrator"
        else:
            lock = characters.get(speaker)
            name = lock.name if lock else speaker
            who = f"{name} ({lock.voice})" if lock and lock.voice else name
        how = f", {line['delivery']}" if line.get("delivery") else ""
        mode = "voice-over, no lip sync" if line.get("off_screen") else "on screen, lip-synced"
        parts.append(f'at {float(line.get("at", 0)):g}s {who} says in {style.spoken_language}{how} ({mode}): "{line.get("text", "")}"')
    if shot.dialogue_lines:
        # The words were burned in as a subtitle although the prompt's general rule said no subtitles
        # (shot 2.3 of the 2026-12-11 Gemini film): say it beside the quoted line itself.
        parts.append(DIALOGUE_NOT_ON_SCREEN)
    if shot.audio_notes.strip():
        parts.append(f"Sound: {shot.audio_notes.strip()}")
    return f"Audio: {'; '.join(parts)}." if parts else ""


def _location_text(loc: LocationLock) -> str:
    """Render a location, omitting clauses the script/Story Bible left empty.

    Non-empty values keep the exact historical text (``"{name}, {time}. Anchors: {anchors}."``)
    so prompt hashes of existing locations are unchanged.
    """
    head = loc.name
    if loc.time_of_day.strip():
        head = f"{head}, {loc.time_of_day}"
    text = f"{head}."
    if loc.spatial_anchors.strip():
        text = f"{text} Anchors: {loc.spatial_anchors}."
    # Only indoor locations get it, so outdoor locations keep their historical text and hash.
    if loc.interior:
        text = f"{text} {INTERIOR_WEATHER_RULE}"
    return text


def _prompt_hash(sections: dict[str, str], negative_prompt: str) -> str:
    return hashlib.sha256(
        json.dumps({"s": sections, "n": negative_prompt}, sort_keys=True).encode()
    ).hexdigest()


class PromptCompiler:
    @staticmethod
    def compile_and_lint(
        shot: ShotSpec,
        style: StyleBibleLock,
        characters: dict[str, CharacterLock],
        locations: dict[str, LocationLock],
        available_assets: set[str],
        previous_shot: ShotSpec | None = None,
        props: dict[str, str] | None = None,
    ) -> CompiledPromptResult:
        issues: list[LintIssue] = []
        _lint_inter_shot_continuity(shot, previous_shot, issues)
        _lint_frame_chain_framing(shot, previous_shot, issues)
        _lint_frame_chain_new_props(shot, previous_shot, issues)
        _lint_generation_limits(shot, characters, issues)
        if shot.post_camera_move:
            issues.append(
                LintIssue(
                    "POST_CAMERA_MOVE",
                    "info",
                    (
                        f"Chuyển động máy '{shot.camera_motion}' sẽ được làm ở bước xuất video (phóng đều 15% "
                        "trong cả clip); video được sinh với máy đứng yên, vì muse.ai không giữ đúng tốc độ đẩy máy."
                    ),
                    "camera_motion",
                )
            )

        if shot.requires_reference_lock and not shot.reference_asset_ids:
            issues.append(
                LintIssue(
                    "BLOCKED_REFERENCE",
                    "blocker",
                    "Shot bắt buộc có ảnh tham chiếu nhưng chưa có ảnh nào.",
                    "reference_asset_ids",
                )
            )

        for asset_id in shot.reference_asset_ids:
            if asset_id not in available_assets:
                issues.append(
                    LintIssue(
                        "BLOCKED_REFERENCE",
                        "blocker",
                        f"Ảnh tham chiếu '{asset_id}' không còn tồn tại.",
                        "reference_asset_ids",
                    )
                )

        char_descriptions: list[str] = []
        for cid in shot.subject_ids:
            if cid not in characters:
                issues.append(
                    LintIssue(
                        "UNKNOWN_CHARACTER",
                        "blocker",
                        f"Nhân vật '{cid}' chưa có trong Story Bible.",
                        "subject_ids",
                    )
                )
                continue
            c = characters[cid]
            if c.required_ref_asset_id and c.required_ref_asset_id not in available_assets:
                issues.append(
                    LintIssue(
                        "BLOCKED_REFERENCE",
                        "blocker",
                        f"{c.name} bắt buộc có ảnh tham chiếu nhưng chưa có ảnh ('{c.required_ref_asset_id}').",
                        "subject_ids",
                    )
                )
            if shot.dna_blocks.get(cid):
                char_descriptions.append(shot.dna_blocks[cid])
                continue
            outfit = shot.outfit_overrides.get(cid, c.current_outfit)
            # The view sentence exists only when the shot state sets a body view.
            view = f"; {shot.character_views[cid]}" if shot.character_views.get(cid) else ""
            if outfit.strip():
                char_descriptions.append(f"{c.name} ({c.immutable_traits}, wearing {outfit}{view})")
            else:
                # The lock describes the costume itself (no separate outfit text).
                char_descriptions.append(f"{c.name} ({c.immutable_traits}{view})")

        loc = locations.get(shot.location_id)
        loc_text = _location_text(loc) if loc else shot.location_id
        if loc is not None:
            for code, message in set_logic_issues(
                loc.spatial_anchors, [shot.composition, shot.action, shot.action_start, shot.action_end]
            ):
                issues.append(LintIssue(code, "warning", message, "composition"))

        if is_static_camera_motion(shot.camera_motion):
            for text_field, val in [("composition", shot.composition), ("action", shot.action)]:
                if _mentions_camera_move(val):
                    issues.append(
                        LintIssue(
                            "CAMERA_MOTION_CONFLICT",
                            "blocker",
                            f"Máy quay đứng yên ('{shot.camera_motion}') nhưng {_FIELD_WORDS[text_field]} lại tả máy quay chuyển động.",
                            text_field,
                        )
                    )

        # Style-bible forbidden terms are a review warning: the operator decides whether
        # the wording is intentional (they are never silently stripped from the prompt).
        reported_terms: set[str] = set()
        for term in style.forbidden_terms:
            normalized_term = term.strip()
            if not normalized_term or normalized_term.casefold() in reported_terms:
                continue
            for text_field, val in [
                ("composition", shot.composition),
                ("action", shot.action),
                ("camera_motion", shot.camera_motion),
                ("continuity_notes", shot.continuity_notes),
            ]:
                if _contains_term(val, normalized_term):
                    reported_terms.add(normalized_term.casefold())
                    issues.append(
                        LintIssue(
                            "FORBIDDEN_TERM",
                            "warning",
                            f"{_FIELD_WORDS[text_field][:1].upper()}{_FIELD_WORDS[text_field][1:]} có từ Style Bible cấm dùng: '{normalized_term}'.",
                            text_field,
                        )
                    )
                    break

        sections = {
            "GLOBAL_STYLE_LOCK": f"Style: {style.medium}, {style.art_direction}.",
            "CHARACTER_LOCKS": f"Subjects: {'; '.join(char_descriptions)}." if char_descriptions else "Subjects: Environment.",
            "LOCATION_LOCK": f"Environment: {loc_text}",
            "CAMERA_AND_COMPOSITION": f"Camera: {shot.shot_size}, {shot.camera_angle}, {shot.camera_motion}. {shot.composition}.",
            "ACTION": _action_section(shot.action, shot.action_start, shot.action_end),
            "CONTINUITY": f"Continuity: {shot.continuity_notes}"
            + (f" State that must hold: {shot.continuity_state}." if shot.continuity_state.strip() else ""),
            "TECHNICAL_OUTPUT": f"Technical: {shot.duration_seconds:.1f}s, {shot.aspect_ratio}.",
        }
        prop_texts: list[str] = []
        for pid in shot.prop_ids:
            state = f": {shot.prop_states[pid]}" if shot.prop_states.get(pid) else ""
            if pid in (props or {}):
                prop_texts.append(f"{pid.removeprefix('prop_').replace('_', ' ')} ({props[pid]}){state}")
            else:
                issues.append(LintIssue("UNKNOWN_PROP", "warning", f"Đạo cụ '{pid}' chưa có trong Story Bible.", "prop_codes"))
        # Props a cast member holds although the shot does not list them (spec 8.3).
        for pid, state in shot.prop_states.items():
            if pid not in shot.prop_ids:
                description = f" ({props[pid]})" if pid in (props or {}) else ""
                prop_texts.append(f"{pid.removeprefix('prop_').replace('_', ' ').replace('.', ' ')}{description}: {state}")
        # Sections exist only when the shot uses them, so pre-v2 shots keep their hash.
        if shot.emotion.strip():
            sections["EMOTION"] = _sentence("Emotion", shot.emotion)
        if shot.lighting.strip():
            sections["LIGHTING"] = _sentence("Lighting", shot.lighting)
        if shot.screen_direction.strip():
            sections["SCREEN_DIRECTION"] = screen_direction_sentence(shot.screen_direction)
        # Overhead and POV shots have no left/right relation to the axis, so they are not linted.
        angles = {shot.camera_angle} | ({previous_shot.camera_angle} if previous_shot is not None
                                        and previous_shot.scene_id == shot.scene_id else set())
        flips = [] if angles & AXIS_FREE_ANGLES else direction_flips(
            shot.previous_screen_direction, shot.screen_direction, shot.own_screen_direction
        )
        for flip in flips:
            issues.append(
                LintIssue(
                    "SCREEN_DIRECTION_FLIP",
                    "warning",
                    f"Nhân vật đổi phía khung hình giữa hai shot mà không có hành động di chuyển ({flip}); "
                    "vi phạm trục 180°.",
                    "screen_direction",
                )
            )
        if prop_texts:
            sections["PROP_LOCKS"] = f"Props: {'; '.join(prop_texts)}."
        audio = _audio_section(shot, style, characters) if style.audio_in_video else ""
        if audio:
            sections["AUDIO"] = audio
        prompt_final = " ".join(v for v in sections.values() if v)
        negatives = list(style.negative_constraints)
        if loc is not None and loc.interior:
            negatives.append(INTERIOR_NEGATIVE)
        if shot.negative_extra.strip():
            negatives.append(shot.negative_extra.strip())
        negative_prompt = ", ".join(negatives)
        prompt_hash = _prompt_hash(sections, negative_prompt)
        legacy_prompt_hash = _prompt_hash(
            {**sections, "ACTION": f"Action: {shot.action}"}, negative_prompt
        )

        return CompiledPromptResult(
            shot_id=shot.shot_id,
            prompt_final=prompt_final,
            negative_prompt=negative_prompt,
            prompt_hash=prompt_hash,
            sections=sections,
            lint_issues=issues,
            legacy_prompt_hash=legacy_prompt_hash,
            motion_prompt=motion_prompt(
                shot, audio, negatives, bool(loc is not None and loc.interior), characters, props,
                sheltered=location_sheltered_and_wet(loc, shot),
            ),
        )
