"""Background task manager for long-running jobs (video generation, batch images, ...)."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from enum import Enum
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from ..errors import Conflict, InputTimeout, InvalidRequest, Muse2APIError, NotFound

log = logging.getLogger(__name__)

Runner = Callable[..., Awaitable[dict[str, Any]]]
Ask = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]

# How long a task waits for an operator answer before failing with input_timeout.
DEFAULT_INPUT_TIMEOUT = 1800.0
# After a cancel, how long the runner gets to stop on its own (driver honours the
# cancel event, the browser frees its tab) before its asyncio task is cancelled.
DEFAULT_CANCEL_GRACE = 15.0


class TaskStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    NEEDS_INPUT = "needs_input"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class Task(BaseModel):
    id: str = Field(default_factory=lambda: "task_" + uuid.uuid4().hex[:16])
    kind: str
    status: TaskStatus = TaskStatus.QUEUED
    progress: int = 0
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)
    request: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    # Pending question while status is needs_input; answered ones go to interactions.
    question: dict[str, Any] | None = None
    interactions: list[dict[str, Any]] = Field(default_factory=list)

    @property
    def finished(self) -> bool:
        return self.status in (TaskStatus.SUCCEEDED, TaskStatus.FAILED, TaskStatus.CANCELLED)


class TaskManager:
    def __init__(self, path: Path, *, max_kept: int = 500,
                 on_finish: Callable[[Task], Awaitable[None]] | None = None,
                 input_timeout: float = DEFAULT_INPUT_TIMEOUT,
                 cancel_grace: float = DEFAULT_CANCEL_GRACE) -> None:
        self.path = path
        self.max_kept = max_kept
        self.input_timeout = input_timeout
        self.cancel_grace = cancel_grace
        self._waiters: dict[str, asyncio.Future] = {}
        self._cancels: dict[str, asyncio.Event] = {}
        # Runs in the task's own context, so it still sees the submitting request's state.
        self.on_finish = on_finish
        self._tasks: dict[str, Task] = {}
        self._running: dict[str, asyncio.Task] = {}

    async def load(self) -> None:
        if not self.path.is_file():
            return
        try:
            items = json.loads(self.path.read_text(encoding="utf-8") or "[]")
        except json.JSONDecodeError:
            log.warning("tasks file corrupted, starting empty")
            return
        for item in items:
            task = Task.model_validate(item)
            if not task.finished:
                task.status = TaskStatus.FAILED
                task.error = {"message": "interrupted by server restart", "code": "interrupted"}
            self._tasks[task.id] = task

    def _persist(self) -> None:
        tasks = sorted(self._tasks.values(), key=lambda t: t.created_at)[-self.max_kept :]
        self._tasks = {t.id: t for t in tasks}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps([t.model_dump(mode="json") for t in tasks], ensure_ascii=False),
            encoding="utf-8",
        )
        tmp.replace(self.path)

    def get(self, task_id: str) -> Task | None:
        return self._tasks.get(task_id)

    def list(self, limit: int = 100) -> list[Task]:
        return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)[:limit]

    def submit(self, kind: str, request: dict[str, Any], runner: Runner, *,
               interactive: bool = False, cancel: asyncio.Event | None = None) -> Task:
        """Run ``runner(progress)``; interactive runners get ``runner(progress, ask)``.

        ``cancel`` is the event the runner hands to the driver; ``abort`` sets it.
        """
        task = Task(kind=kind, request=request)
        self._tasks[task.id] = task
        self._cancels[task.id] = cancel or asyncio.Event()
        self._persist()
        self._running[task.id] = asyncio.create_task(self._run(task, runner, interactive))
        return task

    def _asker(self, task: Task) -> Ask:
        async def ask(question: dict[str, Any]) -> dict[str, Any]:
            if task.status == TaskStatus.CANCELLED:
                raise asyncio.CancelledError
            options = [str(o)[:200] for o in question.get("options") or []][:10]
            pending = {"kind": str(question.get("kind") or "question"),
                       "text": str(question.get("text") or "")[:4000],
                       "options": options, "asked_at": time.time()}
            future = asyncio.get_running_loop().create_future()
            self._waiters[task.id] = future
            task.status, task.question, task.updated_at = TaskStatus.NEEDS_INPUT, pending, time.time()
            self._persist()
            try:
                answer = await asyncio.wait_for(future, self.input_timeout)
            except asyncio.TimeoutError as exc:
                raise InputTimeout(
                    f"no answer to muse.ai within {self.input_timeout:.0f}s: {pending['text'][:200]}"
                ) from exc
            finally:
                self._waiters.pop(task.id, None)
                task.question = None
                if task.status == TaskStatus.NEEDS_INPUT:
                    task.status = TaskStatus.RUNNING
                task.updated_at = time.time()
            task.interactions.append({**pending, "answer": answer, "answered_at": time.time()})
            self._persist()
            return answer

        return ask

    def reply(self, task_id: str, answer: dict[str, Any]) -> Task:
        """Deliver an operator answer to a task waiting in needs_input."""
        task = self._tasks.get(task_id)
        future = self._waiters.get(task_id)
        if task is None or future is None or future.done() or task.question is None:
            raise Conflict(f"task '{task_id}' is not waiting for input")
        text, choice = answer.get("text"), answer.get("choice")
        if (text is None) == (choice is None):
            raise InvalidRequest("send exactly one of 'text' or 'choice'")
        options = task.question.get("options") or []
        if choice is not None:
            if choice not in options:
                raise InvalidRequest(f"choice must be one of {options}")
            result: dict[str, Any] = {"choice": choice}
        else:
            if not str(text).strip():
                raise InvalidRequest("text must not be empty")
            result = {"text": str(text).strip()[:4000]}
        # Resume before the runner gets the loop back, so the reply response already
        # shows "running"; a follow-up question sets needs_input again from ask().
        task.status, task.question, task.updated_at = TaskStatus.RUNNING, None, time.time()
        future.set_result(result)
        self._persist()
        return task

    def abort(self, task_id: str) -> Task:
        """Cancel a queued, running or needs_input task; terminal tasks are a conflict."""
        task = self._tasks.get(task_id)
        if task is None:
            raise NotFound(f"task '{task_id}' not found")
        if task.finished:
            raise Conflict(f"task '{task_id}' is already {task.status.value}")
        task.status, task.question, task.updated_at = TaskStatus.CANCELLED, None, time.time()
        task.error = {"message": "cancelled by client", "code": "cancelled"}
        if event := self._cancels.get(task_id):
            event.set()  # the driver stops waiting and checks its tab/account back in
        if (future := self._waiters.get(task_id)) and not future.done():
            future.cancel()  # unblocks ask() with CancelledError
        if self._running.get(task_id):
            # Fallback for runners that never look at the event (e.g. still queued
            # for an account): cancel the asyncio task once the grace period is over.
            asyncio.get_running_loop().call_later(self.cancel_grace, self._hard_cancel, task_id)
        self._persist()
        return task

    def _hard_cancel(self, task_id: str) -> None:
        if running := self._running.get(task_id):
            running.cancel()

    async def _run(self, task: Task, runner: Runner, interactive: bool = False) -> None:
        def progress(p: int) -> None:
            task.progress = max(task.progress, min(99, int(p)))
            task.updated_at = time.time()

        def cancelled() -> bool:
            return task.status == TaskStatus.CANCELLED

        try:
            if cancelled():  # aborted before the runner got the loop
                return
            task.status = TaskStatus.RUNNING
            if interactive:
                result = await runner(progress, self._asker(task))
            else:
                result = await runner(progress)
            if not cancelled():  # a late result never revives an aborted task
                task.result, task.status, task.progress = result, TaskStatus.SUCCEEDED, 100
        except asyncio.CancelledError:
            task.status = TaskStatus.CANCELLED
        except Muse2APIError as exc:
            if not cancelled():
                task.status = TaskStatus.FAILED
                task.error = {"message": exc.message, "code": exc.code}
        except Exception as exc:  # noqa: BLE001
            if not cancelled():
                log.exception("task %s crashed", task.id)
                task.status = TaskStatus.FAILED
                task.error = {"message": str(exc), "code": "internal_error"}
        finally:
            task.updated_at = time.time()
            self._running.pop(task.id, None)
            self._cancels.pop(task.id, None)
            self._persist()
            if self.on_finish:
                try:
                    await self.on_finish(task)
                except Exception:  # noqa: BLE001
                    log.exception("on_finish hook failed for task %s", task.id)

    async def cancel(self, task_id: str) -> bool:
        """Admin variant of ``abort``: True if the task was cancelled."""
        try:
            self.abort(task_id)
        except (NotFound, Conflict):
            return False
        return True

    async def shutdown(self) -> None:
        for t in list(self._running.values()):
            t.cancel()
        if self._running:
            await asyncio.gather(*self._running.values(), return_exceptions=True)
