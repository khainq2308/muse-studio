"""Client cancel of async video/image tasks, through the API and on the TaskManager."""

from __future__ import annotations

import asyncio
import time

import pytest

from muse2api.errors import Conflict, NotFound, UpstreamError
from muse2api.services.tasks import TaskManager, TaskStatus

VIDEO = "/v1/videos"
IMAGE = "/v1/images/generations"


def _wait(predicate, timeout=3.0):
    deadline = time.time() + timeout
    while not predicate():
        if time.time() > deadline:
            return False
        time.sleep(0.02)
    return True


def _wait_status(client, auth, path, statuses):
    _wait(lambda: client.get(path, headers=auth).json()["status"] in statuses)
    return client.get(path, headers=auth).json()


def _create(client, auth, base, prompt):
    if base == VIDEO:
        r = client.post(VIDEO, headers=auth, json={"prompt": prompt})
    else:
        r = client.post(IMAGE, headers=auth, json={"prompt": prompt, "async": True})
    assert r.status_code == 200, r.text
    return r.json()["id"]


@pytest.mark.parametrize("base", [VIDEO, IMAGE])
def test_cancel_running_task_frees_the_account(client, auth, admin, base):
    client.post("/admin/accounts", headers=admin,
                json={"label": "c1", "cookies": {"hatch_sess": "secretvalue123"}})
    svc = client.app.state.services
    task_id = _create(client, auth, base, "MOCK_HOLD a long render")
    path = f"{base}/{task_id}"
    assert _wait(lambda: sum(svc.pool._inflight.values()) == 1)
    assert client.get(path, headers=auth).json()["status"] == "running"

    r = client.post(f"{path}/cancel", headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["id"] == task_id and body["status"] == "cancelled"
    assert body["question"] is None and body["result"] is None
    assert body["error"]["code"] == "cancelled"

    # The runner stops on the cancel event and checks the account back in.
    assert _wait(lambda: not svc.tasks._running)
    assert sum(svc.pool._inflight.values()) == 0
    assert client.get(path, headers=auth).json()["status"] == "cancelled"


@pytest.mark.parametrize("base", [VIDEO, IMAGE])
def test_cancel_needs_input_task_releases_the_waiter(client, auth, base):
    svc = client.app.state.services
    task_id = _create(client, auth, base, "MOCK_ASK waves")
    path = f"{base}/{task_id}"
    assert _wait_status(client, auth, path, {"needs_input"})["status"] == "needs_input"

    body = client.post(f"{path}/cancel", headers=auth).json()
    assert body["status"] == "cancelled" and body["question"] is None
    assert _wait(lambda: not svc.tasks._running)
    assert not svc.tasks._waiters
    task = client.get(path, headers=auth).json()
    assert task["status"] == "cancelled" and task["result"] is None
    # Nothing left to answer.
    assert client.post(f"{path}/reply", headers=auth, json={"text": "calm"}).status_code == 409


@pytest.mark.parametrize("base", [VIDEO, IMAGE])
def test_cancel_finished_or_unknown_task(client, auth, base):
    task_id = _create(client, auth, base, "waves")
    path = f"{base}/{task_id}"
    assert _wait_status(client, auth, path, {"succeeded"})["status"] == "succeeded"
    r = client.post(f"{path}/cancel", headers=auth)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"
    assert client.get(path, headers=auth).json()["status"] == "succeeded"

    r = client.post(f"{base}/task_missing/cancel", headers=auth)
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


def test_cancel_twice_is_a_conflict_and_kinds_do_not_mix(client, auth):
    task_id = _create(client, auth, VIDEO, "MOCK_HOLD")
    _wait_status(client, auth, f"{VIDEO}/{task_id}", {"running"})
    # A video task is not reachable through the image routes.
    assert client.post(f"{IMAGE}/{task_id}/cancel", headers=auth).status_code == 404
    assert client.post(f"{VIDEO}/{task_id}/cancel", headers=auth).status_code == 200
    assert client.post(f"{VIDEO}/{task_id}/cancel", headers=auth).status_code == 409


def test_cancel_requires_api_key(client):
    assert client.post(f"{VIDEO}/task_x/cancel").status_code == 401
    assert client.post(f"{IMAGE}/task_x/cancel").status_code == 401


# ---------------------------------------------------------------- TaskManager


async def _settle(manager: TaskManager) -> None:
    for _ in range(200):
        if not manager._running:
            return
        await asyncio.sleep(0.01)


async def test_cancel_queued_task_never_runs(tmp_path):
    manager = TaskManager(tmp_path / "tasks.json")
    ran = False

    async def runner(progress):
        nonlocal ran
        ran = True
        return {}

    task = manager.submit("video", {}, runner)
    assert task.status == TaskStatus.QUEUED
    manager.abort(task.id)  # before the runner got the loop
    await _settle(manager)
    assert not ran and task.status == TaskStatus.CANCELLED


@pytest.mark.parametrize("outcome", ["result", "error"])
async def test_late_runner_does_not_flip_a_cancelled_task(tmp_path, outcome):
    manager = TaskManager(tmp_path / "tasks.json", cancel_grace=60)
    release = asyncio.Event()

    async def runner(progress):
        await release.wait()  # ignores the cancel event, like a slow upstream call
        if outcome == "error":
            raise UpstreamError("late failure")
        return {"url": "late"}

    task = manager.submit("video", {}, runner)
    await asyncio.sleep(0.01)
    assert task.status == TaskStatus.RUNNING
    manager.abort(task.id)
    release.set()
    await _settle(manager)
    assert task.status == TaskStatus.CANCELLED
    assert task.result is None and task.error["code"] == "cancelled"
    with pytest.raises(Conflict):
        manager.abort(task.id)
    with pytest.raises(NotFound):
        manager.abort("task_missing")


async def test_runner_ignoring_the_event_is_cancelled_after_the_grace(tmp_path):
    manager = TaskManager(tmp_path / "tasks.json", cancel_grace=0.02)
    cancel = asyncio.Event()

    async def runner(progress):
        await asyncio.sleep(60)
        return {}

    task = manager.submit("video", {}, runner, cancel=cancel)
    await asyncio.sleep(0.01)
    manager.abort(task.id)
    assert cancel.is_set()
    await _settle(manager)
    assert not manager._running and task.status == TaskStatus.CANCELLED


async def test_reply_resumes_and_a_follow_up_question_shows_again(tmp_path):
    manager = TaskManager(tmp_path / "tasks.json")

    async def runner(progress, ask):
        first = await ask({"kind": "question", "text": "Mood?"})
        second = await ask({"kind": "question", "text": "Length?"})
        return {"answers": [first, second]}

    task = manager.submit("video", {}, runner, interactive=True)
    await asyncio.sleep(0.01)
    assert task.status == TaskStatus.NEEDS_INPUT

    replied = manager.reply(task.id, {"text": "calm"})
    assert replied.status == TaskStatus.RUNNING and replied.question is None
    await asyncio.sleep(0.01)
    assert task.status == TaskStatus.NEEDS_INPUT
    assert task.question["text"] == "Length?"

    manager.reply(task.id, {"text": "5s"})
    await _settle(manager)
    assert task.status == TaskStatus.SUCCEEDED
    assert [i["answer"] for i in task.interactions] == [{"text": "calm"}, {"text": "5s"}]
