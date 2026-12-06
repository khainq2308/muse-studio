"""Check a MuseFlow v2 script exactly as MuseStudio will, without a server or a database.

1. ``analyze_v2``: the parser and validator behind ``POST /api/v1/projects/{id}/scripts/validate``
   (format errors and warnings, by line).
2. ``PromptCompiler.compile_and_lint`` on every shot: the lints the Studio shows after import
   (CLIP_TOO_LONG, FRAME_CHAIN_SIZE_CHANGE, SIZE_DETAIL_MISMATCH, ENSEMBLE_SHOT,
   CAMERA_MOTION_CONFLICT, ...). Screen direction is carried within a scene like the Studio does.

Run from the repository root with the orchestrator's environment:

    apps/orchestrator/.venv/bin/python .agents/skills/museflow-script-writer/scripts/validate_museflow.py \
        my-film.museflow [--frame 16:9 24]

Exit code 0 when there is no error (warnings are listed but do not fail), 1 otherwise.
"""

from __future__ import annotations

import argparse
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "apps/orchestrator"))

from muse_orchestrator.services.continuity_state import carry_forward
from muse_orchestrator.services.prompt_compiler import (
    CharacterLock,
    LocationLock,
    PromptCompiler,
    ShotSpec,
    StyleBibleLock,
)
from muse_orchestrator.services.script_v2 import analyze_v2, is_v2


def _locks(result):
    characters = {
        c["code_name"]: CharacterLock(
            c["code_name"], c["display_name"], c.get("immutable_traits") or "",
            (c.get("mutable_attributes") or {}).get("current_outfit", ""),
            voice=(c.get("mutable_attributes") or {}).get("voice", ""),
        )
        for c in result.characters
    }
    locations = {
        loc["code_name"]: LocationLock(
            loc["code_name"], loc["display_name"], loc.get("immutable_traits") or "",
            (loc.get("mutable_attributes") or {}).get("lighting_rule", ""), "",
        )
        for loc in result.locations
    }
    props = {p["code_name"]: p.get("immutable_traits") or p["display_name"] for p in result.props}
    style = result.style or {}
    style_lock = StyleBibleLock(
        medium=str(style.get("medium", "")), art_direction=str(style.get("art_direction", "")),
        color_palette=str(style.get("color_palette", "")), audio_in_video=True,
    )
    return characters, locations, props, style_lock


def _lints(result) -> list[tuple[str, str, str, str]]:
    characters, locations, props, style = _locks(result)
    out: list[tuple[str, str, str, str]] = []
    previous: ShotSpec | None = None
    directions: dict[int, list[str]] = {}
    for index, shot in enumerate(result.shots):
        scene_dirs = directions.setdefault(shot["scene_index"], [])
        scene_dirs.append(shot.get("screen_direction") or "")
        effective = carry_forward(scene_dirs)
        spec = ShotSpec(
            shot_id=f"s{index}", scene_id=f"c{shot['scene_index']}", sequence_index=shot["sequence_index"],
            subject_ids=list(shot.get("subject_codes") or []), location_id=shot.get("location_code") or "",
            shot_size=shot.get("shot_size") or "", camera_angle=shot.get("camera_angle") or "",
            camera_motion=shot.get("camera_motion") or "", composition=shot.get("composition") or "",
            action=shot.get("action") or "", action_start=shot.get("action_start") or "",
            action_end=shot.get("action_end") or "", continuity_notes=shot.get("continuity_notes") or "",
            duration_seconds=float(shot.get("duration_seconds") or 0),
            prop_ids=list(shot.get("prop_codes") or []), dialogue_lines=list(shot.get("dialogue_lines") or []),
            audio_notes=shot.get("audio_notes") or "", emotion=shot.get("emotion") or "",
            lighting=shot.get("lighting") or "", screen_direction=effective[-1],
            previous_screen_direction=effective[-2] if len(effective) > 1 else "",
            own_screen_direction=shot.get("screen_direction") or "",
            continuity_mode=shot.get("continuity_mode") or "standard",
            previous_shot_id=previous.shot_id if previous is not None and shot.get("continuity_mode") == "frame_chain" else None,
        )
        compiled = PromptCompiler.compile_and_lint(
            shot=spec, style=style, characters=characters, locations=locations,
            available_assets=set(), previous_shot=previous, props=props,
        )
        for issue in compiled.lint_issues:
            # Reference images are attached in the Studio after import, not in the script.
            if issue.code in {"MISSING_REFERENCE_LOCK", "REFERENCE_ASSET_MISSING"}:
                continue
            out.append((shot["label"], issue.severity, issue.code, issue.message))
        previous = spec
    return out


# Words that describe a prop rather than name it: "silver" in SILVER_FLASHLIGHT must not match a silver collar.
_DESCRIPTORS = frozenset({
    "small", "big", "large", "tiny", "little", "old", "new", "silver", "golden", "gold", "brass", "wooden",
    "metal", "paper", "cream", "black", "white", "red", "blue", "green", "yellow", "brown", "pink", "grey",
    "gray", "dark", "light", "hand", "pocket", "folded", "cloth", "item", "object", "prop",
})
_SIDES = frozenset({"screen-left", "screen-right", "center", "centre", "screen-center", "screen-centre"})
_CLAUSE_SPLIT = re.compile(r"\band then\b|\bthen\b|\band\b|;", re.IGNORECASE)


# A prop word followed by one of these is part of another noun: "ticket office", "lantern post".
_COMPOUND_HEADS = frozenset({
    "office", "window", "booth", "counter", "machine", "gate", "stand", "shop", "desk", "line", "station",
    "post", "holder", "case", "box", "rack", "track", "tracks", "light", "headlight", "stop",
})


def _prop_words(code: str) -> set[str]:
    """The head noun of a prop code: TRAIN_TICKET -> ticket, TOWEL_CLOTH -> towel."""
    words = [w for w in code.lower().removeprefix("prop_").split("_") if len(w) >= 3]
    nouns = [w for w in words if w not in _DESCRIPTORS]
    return {(nouns or words)[-1]} if words else set()


def _mentions(word: str, text: str) -> bool:
    for match in re.finditer(rf"\b{re.escape(word)}s?\b", text):
        following = re.match(r"\s+([a-z]+)", text[match.end():])
        if following is None or following.group(1) not in _COMPOUND_HEADS:
            return True
    return False


def _skill_checks(result) -> list[tuple[str, str, str, str]]:
    """Checks the Studio does not make but that broke real takes (see references/format.md)."""
    out: list[tuple[str, str, str, str]] = []
    props = {p["code_name"]: _prop_words(p["code_name"]) for p in result.props}
    for shot in result.shots:
        label = shot["label"]
        text = " ".join(shot.get(k) or "" for k in ("composition", "action", "action_start", "action_end")).lower()
        listed = set(shot.get("prop_codes") or [])
        for code, words in props.items():
            if code in listed:
                continue
            hit = next((w for w in words if _mentions(w, text)), None)
            if hit:
                out.append((label, "warning", "PROP_NOT_LISTED",
                            (f"'{hit}' is in this shot's framing, frames or action, but {code.removeprefix('prop_').upper()} "
                             "is not in its 'Đạo cụ'. List every prop that is visible or mentioned.")))
        for part in (shot.get("screen_direction") or "").split(";"):
            if ":" not in part:
                continue
            who, value = part.split(":", 1)
            side = value.split(",", 1)[0].strip().lower()
            if side and side not in _SIDES:
                out.append((label, "warning", "DIRECTION_VOCAB",
                            f"Hướng gives {who.strip()} the side '{side}'; use screen-left, center or screen-right."))
        action = shot.get("action") or ""
        clauses = [c for c in _CLAUSE_SPLIT.split(re.sub(r"\d+(?:\.\d+)?\s*[–-]\s*\d+(?:\.\d+)?\s*s", "", action)) if c.strip()]
        limit = max(2, math.ceil(float(shot.get("duration_seconds") or 0) / 2))
        if len(clauses) > limit:
            out.append((label, "info", "BUSY_SHOT",
                        (f"The beats hold {len(clauses)} clauses in {float(shot.get('duration_seconds') or 0):g} s "
                         f"(about {limit} fit); keep one main action and move the rest to the shots around it.")))
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("script", type=Path)
    parser.add_argument("--frame", nargs=2, metavar=("ASPECT", "FPS"), default=("16:9", "24"))
    args = parser.parse_args()
    text = args.script.read_text(encoding="utf-8")
    if not is_v2(text):
        print("ERROR: the first non-empty line must be exactly: MUSEFLOW 2")
        return 1
    result = analyze_v2(text, (args.frame[0], int(args.frame[1])))
    errors = [i for i in result.issues if i.level == "error"]
    for issue in result.issues:
        where = f"line {issue.line}" if issue.line else (f"shot {issue.shot}" if issue.shot else "script")
        print(f"{issue.level.upper():7} {issue.code:28} {where:10} {issue.message}")
    # Lint whatever parsed, so one run shows every problem; a broken shot may not compile.
    try:
        lints = _lints(result) if result.shots else []
    except Exception as exc:  # noqa: BLE001 - report and keep the parser's findings
        print(f"NOTE    lints skipped until the format errors are fixed ({type(exc).__name__}: {exc})")
        lints = []
    lints += _skill_checks(result) if result.shots else []
    blocking = [lint for lint in lints if lint[1] == "blocker"]
    infos = [lint for lint in lints if lint[1] == "info"]
    for label, severity, code, message in lints:
        print(f"{severity.upper():7} {code:28} shot {label:5} {message}")
    print(
        f"\n{len(result.characters)} characters, {len(result.locations)} sets, {len(result.props)} props, "
        f"{len(result.scenes)} scenes, {len(result.shots)} shots, "
        f"{sum(float(s.get('duration_seconds') or 0) for s in result.shots):g} s; "
        f"{len(errors)} format errors, {len(blocking)} blocking lints, "
        f"{len(result.issues) - len(errors) + len(lints) - len(blocking) - len(infos)} warnings, {len(infos)} hints"
    )
    return 1 if errors or blocking else 0


if __name__ == "__main__":
    raise SystemExit(main())
