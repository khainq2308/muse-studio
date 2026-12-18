from __future__ import annotations

import time

import pytest

from muse2api.drivers.browser.driver import is_payment_request, looks_like_question


def _wait_status(client, auth, path, statuses, timeout=2.0):
    deadline = time.time() + timeout
    while True:
        task = client.get(path, headers=auth).json()
        if task["status"] in statuses or time.time() > deadline:
            return task
        time.sleep(0.02)


def test_video_question_waits_for_operator_answer(client, auth):
    task_id = client.post("/v1/videos", headers=auth, json={"prompt": "MOCK_ASK waves"}).json()["id"]
    path = f"/v1/videos/{task_id}"
    task = _wait_status(client, auth, path, {"needs_input"})
    assert task["status"] == "needs_input"
    assert task["question"]["kind"] == "question"
    assert task["question"]["text"] == "Which mood should the video have?"

    r = client.post(f"{path}/reply", headers=auth, json={"text": "calm and warm"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "running"
    assert r.json()["question"] is None
    task = _wait_status(client, auth, path, {"succeeded", "failed"})
    assert task["status"] == "succeeded", task
    assert task["question"] is None
    assert task["interactions"][0]["answer"] == {"text": "calm and warm"}


def test_approval_choice_must_be_one_of_the_options(client, auth):
    task_id = client.post("/v1/videos", headers=auth, json={"prompt": "MOCK_APPROVAL waves"}).json()["id"]
    path = f"/v1/videos/{task_id}"
    task = _wait_status(client, auth, path, {"needs_input"})
    assert task["question"] == {**task["question"], "kind": "approval", "options": ["Allow", "Deny"]}

    assert client.post(f"{path}/reply", headers=auth, json={"choice": "Maybe"}).status_code == 400
    assert client.post(f"{path}/reply", headers=auth, json={}).status_code == 400
    assert client.post(f"{path}/reply", headers=auth, json={"text": "x", "choice": "Allow"}).status_code == 400
    r = client.post(f"{path}/reply", headers=auth, json={"choice": "Deny"})
    assert r.status_code == 200
    assert r.json()["status"] == "running" and r.json()["question"] is None
    assert _wait_status(client, auth, path, {"succeeded", "failed"})["status"] == "succeeded"


def test_image_task_question_reply_returns_running(client, auth):
    r = client.post("/v1/images/generations", headers=auth, json={"prompt": "MOCK_ASK fox", "async": True})
    path = f"/v1/images/generations/{r.json()['id']}"
    assert _wait_status(client, auth, path, {"needs_input"})["question"]["text"] == \
        "Which mood should the image have?"
    r = client.post(f"{path}/reply", headers=auth, json={"text": "bright"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "running" and r.json()["question"] is None
    assert _wait_status(client, auth, path, {"succeeded", "failed"})["status"] == "succeeded"


def test_reply_to_a_task_that_is_not_waiting_is_a_conflict(client, auth):
    task_id = client.post("/v1/videos", headers=auth, json={"prompt": "waves"}).json()["id"]
    path = f"/v1/videos/{task_id}"
    _wait_status(client, auth, path, {"succeeded"})
    r = client.post(f"{path}/reply", headers=auth, json={"text": "hi"})
    assert r.status_code == 409
    assert client.post("/v1/videos/task_missing/reply", headers=auth, json={"text": "hi"}).status_code == 404


def test_unanswered_question_fails_with_input_timeout(client, auth):
    client.app.state.services.tasks.input_timeout = 0.05
    task_id = client.post("/v1/videos", headers=auth, json={"prompt": "MOCK_ASK waves"}).json()["id"]
    task = _wait_status(client, auth, f"/v1/videos/{task_id}", {"failed", "succeeded"})
    assert task["status"] == "failed"
    assert task["error"]["code"] == "input_timeout"
    assert task["question"] is None


@pytest.mark.parametrize(("text", "expected"), [
    ("Upgrade to Pro to continue", True),
    ("Buy 100 credits", True),
    ("Mua thêm credit để tiếp tục", True),
    ("Nâng cấp gói", True),
    ("Allow uploading the result to a public link?", False),
    ("Allow muse to access your files", False),
])
def test_payment_cards_are_detected(text, expected):
    assert is_payment_request(text) is expected


@pytest.mark.parametrize(("text", "expected"), [
    ("Bạn muốn video có phong cách nào?", True),
    ("Which mood should it have? Calm or energetic", True),
    ("Đã giao render free theo thứ tự Kling trước, PixVerse sau.", False),
    ("Đang tạo video 5 giây: Thu Hà lo lắng hỏi “Xe cuối đi chưa ông?” rồi chờ, máy đứng yên.", False),
    ('Rendering: she asks "Has the last bus gone?" and waits.', False),
    ("Thu Hà hỏi “Xe cuối đi chưa ông?” — Khải muốn giữ góc này không?", True),
    ("", False),
])
def test_question_detection(text, expected):
    assert looks_like_question(text) is expected
