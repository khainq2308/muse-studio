"""Chat-model review of a project's script for story-logic faults, before generation (advisory)."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field

from muse_orchestrator.api.arq_dispatch import schedule_logic_review
from muse_orchestrator.api.dependencies import get_script_logic_service
from muse_orchestrator.application.script_logic_service import ScriptLogicService
from muse_orchestrator.core.security import verify_single_admin

router = APIRouter(prefix="/api/v1/projects/{project_id}", tags=["Script Logic Review"])


class LogicReviewIn(BaseModel):
    connection_id: str = Field(min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)


class LogicIssueOut(BaseModel):
    shot_id: str
    shot_number: int = Field(description="The shot's place in the film, 1-based, as the review numbered it.")
    category: Literal[
        "weather", "set", "entrance", "presence", "prop", "character_state", "time", "causality", "continuity",
        "editing", "dialogue", "other",
    ]
    severity: Literal["blocker", "warning", "info"]
    problem: str
    fix: str = Field(description="Suggested script text; the review never edits the script.")


class LogicReviewOut(BaseModel):
    state: Literal["none", "queued", "running", "done", "failed"]
    current: bool = Field(
        default=False, description="The script is still the one the review read; false after any script edit."
    )
    issues: list[LogicIssueOut] = Field(default_factory=list)
    shots: int | None = None
    model_id: str | None = None
    checked_at: str | None = None
    error: str | None = None


def _out(review: dict[str, Any] | None) -> dict[str, Any]:
    if not review:
        return {"state": "none"}
    return {
        "state": review.get("state") if review.get("state") in ("queued", "running", "done", "failed") else "failed",
        "current": bool(review.get("current")),
        "issues": [i for i in review.get("issues") or [] if isinstance(i, dict)],
        "shots": review.get("shots"),
        "model_id": review.get("model_id"),
        "checked_at": review.get("checked_at"),
        "error": review.get("error"),
    }


@router.get("/logic-review", response_model=LogicReviewOut)
async def get_logic_review(
    project_id: str,
    service: ScriptLogicService = Depends(get_script_logic_service),
    actor: str = Depends(verify_single_admin),
) -> LogicReviewOut:
    """The latest logic review of the script, with ``current`` false once the script changed."""
    return _out(await service.get(project_id))


@router.post("/logic-review", response_model=LogicReviewOut, status_code=status.HTTP_202_ACCEPTED)
async def start_logic_review(
    project_id: str,
    payload: LogicReviewIn,
    request: Request,
    service: ScriptLogicService = Depends(get_script_logic_service),
    actor: str = Depends(verify_single_admin),
) -> LogicReviewOut:
    """Review the whole script for story-logic faults with the chat model (advisory).

    The chat model reads the set, character and prop definitions and every shot in film order, about
    12 shots per chat turn, and reports faults the fixed lints do not cover: weather under cover, set
    elements and sides, entrances, props that appear or move without a cause, character state across
    cuts, clocks and times, payoffs shown too early, continuous shots that cannot continue, lines that do
    not fit. Each issue names its shot and a suggested fix. Chat turns only, no generation; the script is
    never changed. 409 while a review runs, 422 without shots or without an enabled muse2api connection.
    """
    review = await service.stage(project_id, connection_id=payload.connection_id, model_id=payload.model_id)
    if not await schedule_logic_review(request, project_id):
        review = await service.release_unscheduled(project_id)
    return _out(review)
