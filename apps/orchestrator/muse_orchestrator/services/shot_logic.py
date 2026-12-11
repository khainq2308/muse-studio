"""Story logic a shot's prompts must respect: who is there at the start, where hidden props are, where
the weather falls, and which set elements exist.

Faults of the 2026-12 "Vé tàu" runs that no prompt rule covered:
- A woman who "steps out of the ticket office door" was drawn already outside in the first frame,
  because the first-frame prompt listed her among the people in the frame.
- A ticket the boy "notices under the bench" lay on the seat, and he then picked one up from below.
- Rain fell on a boy walking under the platform roof.
- The door she came out of was in no set description: the set had the ticket office on the LEFT and
  the shot put a door at screen-right.

Pure functions over the shot's own text; the compilers (``prompt_compiler``, ``reference_prompts``)
turn them into sentences and lints.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Sequence

# A character who comes into the shot during it (not one who leaves: they are there at the start).
_ENTERS = re.compile(
    r"\b(?:enter(?:s|ed|ing)?|steps? (?:out|in|into|through|onto)|comes? (?:out|in|into|through)|"
    r"walks? (?:in|into|out of)|emerges?|appears?|arrives?|runs? (?:in|into|out of)|bursts? (?:in|out|into)|"
    r"climbs? (?:in|out))\b|bước ra|bước vào|đi vào|đi ra|xuất hiện|chạy vào|chạy ra",
    re.I,
)
# A place something is hidden in at the start: "under the bench", "behind the door".
_HIDDEN_PLACE = re.compile(
    r"\b(under|beneath|below|behind|inside|in(?:side)? the drawer of|between)\s+(?:the|a|his|her|their)\s+"
    r"([a-z][a-z-]*(?:\s+(?!(?:and|or|to|with|as|while|then|but|for|of|at|on|in|from|he|she|they|it)\b)"
    r"[a-z][a-z-]*)?)",
    re.I,
)
_FINDS = re.compile(
    r"\b(?:notic(?:e|es|ed|ing)|find(?:s|ing)?|found|discover(?:s|ed|ing)?|spot(?:s|ted|ting)?|"
    r"reach(?:es|ed|ing)? (?:under|behind|into|for)|pulls? out|picks? up|takes? out)\b",
    re.I,
)
_SHELTER = re.compile(
    r"\b(?:roof|awning|canopy|shelter|covered|porch|eaves|overhang|veranda|arcade|carport|"
    r"under cover|mái che|mái hiên)\b",
    re.I,
)
_WET = re.compile(r"\b(?:rain\w*|snow\w*|storm\w*|drizzl\w*|downpour|sleet|hail|mưa|tuyết|bão)\b", re.I)
SHELTER_WEATHER_RULE = (
    "Covered area: the rain or snow falls only beyond the edge of the roof; under the roof no drop falls, "
    "the people, the bench and the floor under it stay dry, and an umbrella is only wet where it was held "
    "in the rain."
)
# Set elements a shot may name, each with the words that name it; each must be in the set's layout.
SET_ELEMENTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("door", ("door", "doorway")),
    ("gate", ("gate",)),
    ("window", ("window",)),
    ("stairs", ("stairs", "staircase", "stairway")),
    ("elevator", ("elevator",)),
    ("fence", ("fence",)),
    ("counter", ("counter",)),
    ("bench", ("bench",)),
    ("clock", ("clock",)),
    ("lamp post", ("lamp post", "lamppost", "street lamp")),
    ("track", ("track", "rail", "rails")),
    ("bridge", ("bridge",)),
    ("tunnel", ("tunnel",)),
    ("booth", ("booth",)),
    ("office", ("office",)),
    ("kiosk", ("kiosk",)),
    ("vending machine", ("vending machine",)),
)


def _names_any(text: str, words: Iterable[str]) -> bool:
    return any(re.search(rf"\b{re.escape(w)}s?\b", text or "", re.I) for w in words)
_SIDE_WORD = {"left": "left", "right": "right", "center": "center", "centre": "center", "middle": "center"}


def _name_words(name: str) -> list[str]:
    return [w for w in re.split(r"\W+", name) if len(w) > 2]


def _mentions(text: str, name: str, code: str) -> bool:
    lower = text.lower()
    return code.lower().removeprefix("char_") in lower.replace(" ", "_") or any(
        re.search(rf"\b{re.escape(w.lower())}\b", lower) for w in _name_words(name)
    )


_ABSENT = re.compile(
    r"\b(?:not (?:yet )?(?:visible|in (?:the )?(?:frame|shot)|seen|there|shown)|out of (?:sight|frame|view)|"
    r"hidden|absent|off[- ]?screen|unseen)\b|chưa (?:xuất hiện|thấy)|không thấy|ngoài khung",
    re.I,
)


def present_in(opening: str, name: str, code: str) -> bool:
    """The opening shows the character or prop: named in a part that does not say it is absent.

    Parts are split at commas too: "holding a white plastic bag in his left hand, his right hand near his
    pocket with the key hidden inside" hid the bag along with the key (2026-12-11). A short absent aside
    right after the name ("Hana, not yet visible, waits") still counts for it.
    """
    parts = [p for p in re.split(r"[;.,]", opening or "")]
    for i, part in enumerate(parts):
        if not _mentions(part, name, code) or _ABSENT.search(part):
            continue
        following = parts[i + 1] if i + 1 < len(parts) else ""
        if _ABSENT.search(following) and len(following.split()) <= 4:
            continue
        return True
    return False


def entering_characters(
    cast: Sequence[tuple[str, str]], beats: Sequence[str], opening: str,
) -> dict[str, str]:
    """``{code: beat}`` for each cast member a beat brings into the shot and the opening does not show.

    ``cast``: ``(code, display name)``; ``beats``: the action beats in order; ``opening``: the first
    frame's description (``action_start`` or the explicit first-frame prompt).
    """
    out: dict[str, str] = {}
    for code, name in cast:
        if present_in(opening, name, code):
            continue
        for beat in beats:
            if _mentions(beat, name, code) and _ENTERS.search(beat):
                out[code] = beat.strip()
                break
    return out


def props_coming_in(props: Sequence[tuple[str, str]], entering: dict[str, str], names: dict[str, str]) -> dict[str, str]:
    """``{prop code: character name}`` for a prop the beat of an entering character names: it comes in
    with them ("Hana steps out with the lantern"), so it is not in the opening frame either."""
    out: dict[str, str] = {}
    for code, name in props:
        for character, beat in entering.items():
            words = [w for w in _name_words(name) if w.lower() not in {"hand", "small", "old", "the"}] or _name_words(name)
            if any(re.search(rf"\b{re.escape(w.lower())}s?\b", beat.lower()) for w in words):
                out[code] = names.get(character, character)
                break
    return out


def hidden_props(props: Sequence[tuple[str, str]], action: str, opening: str) -> dict[str, str]:
    """``{prop code: place}`` for a prop the action finds somewhere hidden and the opening does not show.

    ``props``: ``(code, display name)``. "he notices something under the bench and reaches for it"
    with a ticket among the shot's props gives ``{"prop_train_ticket": "under the bench"}``: one hidden
    place per shot, given to every prop the opening does not name.
    """
    if not _FINDS.search(action or ""):
        return {}
    match = _HIDDEN_PLACE.search(action or "")
    if match is None:
        return {}
    place = f"{match.group(1).lower()} the {match.group(2).lower()}"
    return {code: place for code, name in props if not present_in(opening, name, code)}


def out_of_frame(items: Sequence[tuple[str, str]], opening: str) -> set[str]:
    """Codes of the props or characters the opening keeps out of the frame.

    ``items``: ``(code, display name)``. "the beam rests on the key, with the flashlight itself out of
    frame" gives the flashlight: a clause that names the thing (by its head noun) and says it is not seen.
    Drawn anyway on the 2026-12-11 run, with the hand holding it.
    """
    clauses = [c for c in re.split(r"[;.,]", opening or "") if _ABSENT.search(c)]
    out: set[str] = set()
    for code, name in items:
        words = _name_words(name)
        head = words[-1].lower() if words else code.split("_")[-1].lower()
        if any(re.search(rf"\b{re.escape(head)}s?\b", c.lower()) or (code.startswith("char_") and _mentions(c, name, code))
               for c in clauses):
            out.add(code)
    return out


def unnamed_in_insert(cast: Sequence[tuple[str, str]], texts: Iterable[str]) -> set[str]:
    """Codes of the cast an insert of hands never names: their hands are not in it.

    A hands-only shot listing two characters drew both pairs of hands although its text only had
    Minh's hand reaching in; the other was there only through her flashlight's beam (2026-12-11).
    """
    text = " ".join(t for t in texts if t)
    return {code for code, name in cast if not _mentions(text, name, code)}


def sheltered_and_wet(location_text: str, weather_text: str) -> bool:
    """A covered place (a roof, an awning) in rain or snow: the weather must stay off the covered part."""
    return bool(_SHELTER.search(location_text or "")) and bool(_WET.search(weather_text or ""))


def _element_side(layout: str, element: str) -> str | None:
    """The side the set layout gives an element: "ticket office window ... on the LEFT"."""
    for clause in re.split(r"[;\n]", layout):
        if re.search(rf"\b{re.escape(element)}s?\b", clause, re.I):
            side = re.search(r"\b(LEFT|RIGHT|CENTER|CENTRE|MIDDLE)\b", clause)
            if side:
                return _SIDE_WORD[side.group(1).lower()]
    return None


def set_logic_issues(layout: str, shot_texts: Iterable[str]) -> list[tuple[str, str]]:
    """``(code, message)`` for set elements a shot names that the set does not have, or puts on the
    other side. Side conflicts are warnings only: a reverse angle legitimately swaps sides."""
    text = " ".join(t for t in shot_texts if t)
    issues: list[tuple[str, str]] = []
    for element, words in SET_ELEMENTS:
        if not _names_any(text, words):
            continue
        if not _names_any(layout, words):
            issues.append((
                "SET_ELEMENT_UNDEFINED",
                f"Shot nhắc tới '{element}' nhưng Bố cục của bối cảnh không có; thêm '{element}' và vị trí của nó "
                "vào [SET], nếu không model sẽ tự đặt nó ở chỗ khác nhau giữa các shot.",
            ))
            continue
        set_side = next((side for w in words if (side := _element_side(layout, w))), None)
        shot_side = None
        for w in words:
            found = re.search(
                rf"\b{re.escape(w)}s?\b[^;.]*?\bscreen[- ](left|right|center)\b"
                rf"|\bscreen[- ](left|right|center)\b[^;.]*?\b{re.escape(w)}s?\b",
                text, re.I,
            )
            if found:
                shot_side = (found.group(1) or found.group(2)).lower()
                break
        if set_side and shot_side and shot_side != set_side and "center" not in (shot_side, set_side):
            issues.append((
                "SET_SIDE_CONFLICT",
                f"Bố cục bối cảnh đặt '{element}' bên {set_side.upper()}, shot lại đặt ở screen-{shot_side}. "
                "Nếu không phải góc máy ngược, sửa một trong hai cho khớp.",
            ))
    return issues
