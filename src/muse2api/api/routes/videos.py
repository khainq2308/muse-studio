from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request

from ...core.media import load_image_ref
from ...core.models import resolve_model
from ...drivers.base import InputImage, ProgressCallback, VideoRequest
from ...errors import InvalidRequest, NotFound
from ...services.container import Services
from ...services.tasks import Task
from ..deps import get_services, public_base, require_api_key
from ..schemas import TaskReply, VideoCreateRequest

router = APIRouter(tags=["videos"], dependencies=[Depends(require_api_key)])

# With the first frame this keeps a request at 4 attachments, like an image request.
MAX_VIDEO_REFERENCES = 3


def _task_view(task: Task) -> dict[str, Any]:
    return {
        "id": task.id,
        "object": "video",
        "status": task.status.value,
        "progress": task.progress,
        "created_at": int(task.created_at),
        "model": task.request.get("model"),
        "result": task.result,
        "error": task.error,
        "question": task.question,
        "interactions": task.interactions,
    }


@router.post("/v1/videos")
async def create_video(body: VideoCreateRequest, request: Request,
                       svc: Annotated[Services, Depends(get_services)]) -> dict[str, Any]:
    request.state.model = body.model  # logged even if it does not resolve
    spec = resolve_model(body.model, "video")
    request.state.model = body.model or spec.id
    frame_ref = body.image or body.input_reference
    first_frame = InputImage(*(await load_image_ref(frame_ref))) if frame_ref else None
    ref_values = body.reference_images or []
    if len(ref_values) > MAX_VIDEO_REFERENCES:
        raise InvalidRequest(f"at most {MAX_VIDEO_REFERENCES} reference images are supported")
    if ref_values and not svc.driver.capabilities.video_references:
        raise InvalidRequest("this driver cannot attach reference images to a video")
    references = [InputImage(*(await load_image_ref(ref))) for ref in ref_values]
    base = public_base(request)
    cancel = asyncio.Event()

    async def runner(progress: ProgressCallback, ask: Any) -> dict[str, Any]:
        req = VideoRequest(prompt=body.prompt, model=spec.id, size=body.size,
                           duration=body.duration or body.seconds, first_frame=first_frame,
                           reference_images=references,
                           timeout=svc.settings.video_timeout, on_progress=progress,
                           on_question=ask, cancel=cancel)
        result = await svc.gateway.generate_video(req)
        name = svc.media.save(result.data, result.mime, prefix="vid")
        return {"url": f"{base}/v1/media/{name}", "mime": result.mime,
                "width": result.width, "height": result.height}

    request_meta: dict[str, Any] = {"model": spec.id, "prompt": body.prompt, "size": body.size,
                                    "duration": body.duration or body.seconds,
                                    "has_first_frame": bool(first_frame),
                                    "reference_count": len(references)}
    task = svc.tasks.submit("video", request_meta, runner, interactive=True, cancel=cancel)
    request.state.task_id = task.id
    return _task_view(task)


@router.get("/v1/videos/{task_id}")
async def get_video(task_id: str, request: Request,
                    svc: Annotated[Services, Depends(get_services)]) -> dict[str, Any]:
    task = svc.tasks.get(task_id)
    if task is None or task.kind != "video":
        message = f"video task '{task_id}' not found"
        raise NotFound(message)
    request.state.model = task.request.get("model")
    return _task_view(task)


@router.post("/v1/videos/{task_id}/reply")
async def reply_video(task_id: str, body: TaskReply, request: Request,
                      svc: Services = Depends(get_services)) -> dict:
    """Answer the question muse.ai asked while this video task is ``needs_input``."""
    task = svc.tasks.get(task_id)
    if task is None or task.kind != "video":
        raise NotFound(f"video task '{task_id}' not found")
    request.state.model = task.request.get("model")
    return _task_view(svc.tasks.reply(task_id, body.model_dump(exclude_none=True)))


@router.post("/v1/videos/{task_id}/cancel")
async def cancel_video(task_id: str, request: Request,
                       svc: Services = Depends(get_services)) -> dict:
    """Stop a queued, running or ``needs_input`` video task; 409 once it is finished."""
    task = svc.tasks.get(task_id)
    if task is None or task.kind != "video":
        raise NotFound(f"video task '{task_id}' not found")
    request.state.model = task.request.get("model")
    return _task_view(svc.tasks.abort(task_id))
