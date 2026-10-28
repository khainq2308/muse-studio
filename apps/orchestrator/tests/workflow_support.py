"""Helpers for workflow-run tests: quota-confirmed runs and an applied demo project."""

from __future__ import annotations

from typing import Any

from httpx import AsyncClient, Response

APPLIED_SCRIPT = """SCENE 1: Snow forest
SHOT 1: Fox runs
- Action: The red fox runs through fresh snow
SHOT 2: Fox stops
- Action: The red fox stops and looks back
"""


def runs_url(project_id: str, workflow_id: str) -> str:
    return f"/api/v1/projects/{project_id}/workflows/{workflow_id}/runs"


async def preflight(client: AsyncClient, url: str, body: dict[str, Any] | None = None) -> Response:
    payload = {"run_mode": "full", **(body or {})}
    payload.pop("quota_confirmation", None)
    return await client.post(f"{url}/preflight", json=payload)


async def confirmed_run(client: AsyncClient, url: str, body: dict[str, Any] | None = None) -> Response:
    """POST a run after a preflight, echoing its quota_confirmation (the confirmed UI flow)."""
    payload = {"run_mode": "full", **(body or {})}
    pre = await preflight(client, url, payload)
    assert pre.status_code == 200, pre.text
    return await client.post(url, json={**payload, "quota_confirmation": pre.json()["quota_confirmation"]})


async def applied_project(client: AsyncClient, name: str = "Workflow project", script: str = APPLIED_SCRIPT) -> str:
    """A project whose script revision is imported AND applied (Story Bible, scenes, shots)."""
    project = await client.post("/api/v1/projects", json={"name": name})
    assert project.status_code == 201, project.text
    project_id = project.json()["id"]
    imported = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": script, "auto_apply_proposal": True},
    )
    assert imported.status_code in (200, 201), imported.text
    return project_id


async def mock_connection(client: AsyncClient, name: str = "mock-wf") -> str:
    created = await client.post(
        "/api/v1/connections",
        json={"name": name, "provider_type": "mock", "base_url": "http://localhost:8080", "max_concurrency": 4},
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]
