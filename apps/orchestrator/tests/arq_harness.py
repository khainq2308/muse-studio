"""Process harness shared by the real Redis/ARQ end-to-end modules (plain module, no tests).

``run_stack`` starts ``uvicorn muse_orchestrator.main:app`` and ``arq
muse_orchestrator.workers.queue_worker.WorkerSettings`` as two separate processes (as Compose
deploys them) on one throwaway SQLite file migrated by ``alembic upgrade head`` and one real
Redis, waits for readiness, and tears everything down again (including a ``FLUSHDB`` of the
Redis database, which must be empty when the stack starts).

Deliberately no ``muse_orchestrator`` import: the API and worker run in their own processes
with their own settings. Importing the app here would bind the pytest process's settings,
which other modules configure for in-memory SQLite.

Used by ``tests/test_arq_e2e.py`` and ``tests/test_pipeline_e2e.py``.
"""
from __future__ import annotations

import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

import httpx
import pytest
import redis

T = TypeVar("T")

ORCHESTRATOR_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = ORCHESTRATOR_DIR.parents[1]

ARQ_QUEUE = "arq:queue"
ARQ_JOB_PREFIX = "arq:job:"
ARQ_IN_PROGRESS_PREFIX = "arq:in-progress:"
ARQ_HEALTH_KEY = "arq:queue:health-check"
# Gateway keys of the live suites reach the API only through ``POST /connections`` (encrypted at
# rest); the child processes must not inherit them from the environment.
NEVER_INHERITED_ENV = frozenset({"MUSE2API_LIVE_KEY", "MUSE2API_CONTRACT_KEY"})
RECOVERY_CRON_PROGRESS_PATTERN = "arq:in-progress:cron:recover_pending_generation_tasks_job:*"


def redis_url_or_skip(*, require_env: str, suite: str) -> str:
    """Return ``TEST_REDIS_URL``; skip the calling module (or fail when ``require_env`` is 1).

    Must be called at module level of a test module: ``pytest.skip(allow_module_level=True)``
    and ``pytest.fail`` apply to the module being collected.
    """
    url = os.environ.get("TEST_REDIS_URL", "").strip()
    if not url:
        if os.environ.get(require_env) == "1":
            pytest.fail(
                f"{require_env}=1 but TEST_REDIS_URL is not set; the {suite} suite must not be "
                "silently skipped.",
                pytrace=False,
            )
        pytest.skip(
            f"TEST_REDIS_URL not set (redis://host:port/db); {suite} tests skipped.",
            allow_module_level=True,
        )
    if not url.startswith("redis://"):
        pytest.fail("TEST_REDIS_URL must be a redis:// URL.", pytrace=False)
    return url


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def tail(path: Path, lines: int = 40) -> str:
    try:
        return "\n".join(path.read_text(errors="replace").splitlines()[-lines:])
    except OSError:
        return "<no log>"


@dataclass
class Stack:
    api_url: str
    api: httpx.Client
    redis: redis.Redis
    gateway: Any
    media_root: Path
    api_log: Path
    worker_log: Path
    # The migrated SQLite file, for read-only observations the public API does not expose.
    db_path: Path | None = None
    worker_process: subprocess.Popen[bytes] | None = None
    worker_processes: list[subprocess.Popen[bytes]] | None = None
    worker_env: dict[str, str] | None = None
    worker_cwd: Path | None = None
    worker_output: Any = None

    def diagnostics(self) -> str:
        return (
            f"\n--- worker log tail ---\n{tail(self.worker_log)}"
            f"\n--- api log tail ---\n{tail(self.api_log)}"
        )

    def kill_worker(self) -> None:
        """Hard-kill the ARQ process without running its graceful shutdown hooks."""
        process = self.worker_process
        if process is None:
            raise AssertionError("The stack does not expose its ARQ worker process.")
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        # The previous worker's key may remain in Redis after SIGKILL; do not mistake it
        # for the restarted worker's readiness signal.
        self.redis.delete(ARQ_HEALTH_KEY)

    def start_worker(self) -> None:
        """Start a fresh ARQ process and wait until it publishes its health-check key."""
        previous = self.worker_process
        if previous is not None and previous.poll() is None:
            raise AssertionError("The previous ARQ worker is still running.")
        if self.worker_env is None or self.worker_cwd is None or self.worker_output is None:
            raise AssertionError("The stack does not expose the worker launch configuration.")

        process = subprocess.Popen(
            [sys.executable, "-m", "arq", "muse_orchestrator.workers.queue_worker.WorkerSettings"],
            cwd=self.worker_cwd,
            env=self.worker_env,
            stdout=self.worker_output,
            stderr=subprocess.STDOUT,
        )
        self.worker_process = process
        if self.worker_processes is not None:
            try:
                self.worker_processes[self.worker_processes.index(previous)] = process
            except (ValueError, TypeError):
                self.worker_processes.append(process)

        self.wait_for(
            lambda: process.poll() is None and bool(self.redis.exists(ARQ_HEALTH_KEY)),
            30,
            "restarted ARQ worker health-check key",
            interval=0.2,
        )

    def wait_for(self, predicate: Callable[[], T], timeout: float, what: str, interval: float = 0.1) -> T:
        deadline = time.monotonic() + timeout
        while True:
            value = predicate()
            if value:
                return value
            if time.monotonic() > deadline:
                raise AssertionError(f"Timed out after {timeout}s waiting for {what}.{self.diagnostics()}")
            time.sleep(interval)

    def task(self, project_id: str, task_id: str) -> dict[str, Any]:
        response = self.api.get("/api/v1/queue/tasks", params={"project_id": project_id, "limit": 100})
        assert response.status_code == 200, response.text
        matches = [item for item in response.json()["items"] if item["id"] == task_id]
        assert len(matches) == 1
        return matches[0]

    def wait_state(self, project_id: str, task_id: str, state: str, timeout: float) -> dict[str, Any]:
        def check() -> dict[str, Any] | None:
            task = self.task(project_id, task_id)
            if task["state"] == state:
                return task
            if task["state"] in ("failed", "poll_timeout", "canceled") and task["state"] != state:
                raise AssertionError(f"Task ended in {task['state']} instead of {state}: {task}")
            return None

        return self.wait_for(check, timeout, f"task {task_id} to reach {state}", interval=0.2)

    # -- Redis helpers -------------------------------------------------------
    def step_jobs(self, task_id: str) -> dict[str, float]:
        """Pending (queued or in-progress) ``process_generation_task_step`` jobs of a task."""
        prefix = f"generation-step:{task_id}:"
        jobs = {
            member.decode(): score
            for member, score in self.redis.zrange(ARQ_QUEUE, 0, -1, withscores=True)
            if member.decode().startswith(prefix)
        }
        return jobs

    def job_alive(self, job_id: str) -> bool:
        return bool(
            self.redis.exists(ARQ_JOB_PREFIX + job_id)
            or self.redis.exists(ARQ_IN_PROGRESS_PREFIX + job_id)
            or self.redis.zscore(ARQ_QUEUE, job_id) is not None
        )


def stop_process(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    process.send_signal(signal.SIGTERM)
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


@contextmanager
def run_stack(
    redis_url: str,
    *,
    gateway: Any,
    admin_token: str,
    extra_env: dict[str, str] | None = None,
    stack_factory: Callable[..., Stack] = Stack,
    workdir_prefix: str = "muse_arq_e2e_",
    keep_env_keys: frozenset[str] = frozenset(),
) -> Iterator[Stack]:
    """Start API + ARQ worker on a migrated throwaway SQLite and yield a ``Stack``.

    ``gateway`` is passed through untouched (the caller owns its lifecycle). ``extra_env``
    overrides the default process environment (for example the muse2api payload profile).
    Proxy variables are dropped from the child environment unless named in ``keep_env_keys``.
    """
    client = redis.Redis.from_url(redis_url, socket_timeout=5, socket_connect_timeout=5)
    try:
        client.ping()
    except redis.RedisError as exc:
        pytest.fail(f"TEST_REDIS_URL is set but Redis is unreachable ({type(exc).__name__}).", pytrace=False)
    if client.dbsize() != 0:
        pytest.fail(
            "The Redis database in TEST_REDIS_URL is not empty; point the suite at a dedicated, "
            "empty database (it is flushed after the run).",
            pytrace=False,
        )

    workdir = Path(tempfile.mkdtemp(prefix=workdir_prefix))
    media_root = workdir / "media"
    media_root.mkdir()
    db_path = workdir / "e2e.db"
    api_port = free_port()
    api_log = workdir / "api.log"
    worker_log = workdir / "worker.log"

    env = {
        key: value
        for key, value in os.environ.items()
        if key not in NEVER_INHERITED_ENV
        and (key.lower() not in {"http_proxy", "https_proxy", "all_proxy"} or key in keep_env_keys)
    }
    env.update(
        {
            "ENVIRONMENT": "development",
            # A configured token also exercises the product-route admin dependency.
            "STUDIO_ADMIN_TOKEN": admin_token,
            "SECRET_ENCRYPTION_KEY": "e2e-only-encryption-key-" + uuid.uuid4().hex,
            # Two processes share the file; wait for SQLite's write lock instead of failing.
            "DATABASE_URL": f"sqlite+aiosqlite:///{db_path}?timeout=30",
            "REDIS_URL": redis_url,
            "MEDIA_ROOT": str(media_root),
            "ORPHAN_CLEANUP_ENABLED": "false",
            "MUSE2API_VIDEO_PAYLOAD_PROFILE": "compat",
            "LOG_LEVEL": "INFO",
            "NO_PROXY": "127.0.0.1,localhost",
            "no_proxy": "127.0.0.1,localhost",
            "PYTHONUNBUFFERED": "1",
            "PYTHONPATH": os.pathsep.join(
                [str(ORCHESTRATOR_DIR), str(REPO_ROOT / "apps" / "media-engine")]
            ),
        }
    )
    env.update(extra_env or {})

    processes: list[subprocess.Popen[bytes]] = []
    api_out = None
    worker_out = None
    api_client: httpx.Client | None = None
    try:
        # The working directory is the temp dir so no developer .env is picked up.
        migrate = subprocess.run(
            [sys.executable, "-m", "alembic", "-c", str(ORCHESTRATOR_DIR / "alembic.ini"), "upgrade", "head"],
            cwd=workdir,
            env=env,
            capture_output=True,
            timeout=120,
        )
        assert migrate.returncode == 0, migrate.stderr.decode(errors="replace")[-2000:]
        with sqlite3.connect(db_path) as conn:
            versions = [row[0] for row in conn.execute("SELECT version_num FROM alembic_version")]
            tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert len(versions) == 1 and versions[0]
        assert {"generation_tasks", "generation_dispatch_leases", "shot_takes"} <= tables

        api_out = api_log.open("wb")
        worker_out = worker_log.open("wb")
        api_client = httpx.Client(
            base_url=f"http://127.0.0.1:{api_port}",
            headers={"X-Studio-Admin-Token": admin_token},
            timeout=30.0,
            trust_env=False,
        )
        processes.append(
            subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "muse_orchestrator.main:app",
                 "--host", "127.0.0.1", "--port", str(api_port), "--log-level", "warning"],
                cwd=workdir, env=env, stdout=api_out, stderr=subprocess.STDOUT,
            )
        )
        worker_process = subprocess.Popen(
            [sys.executable, "-m", "arq", "muse_orchestrator.workers.queue_worker.WorkerSettings"],
            cwd=workdir, env=env, stdout=worker_out, stderr=subprocess.STDOUT,
        )
        processes.append(worker_process)
        built = stack_factory(
            api_url=f"http://127.0.0.1:{api_port}",
            api=api_client,
            redis=client,
            gateway=gateway,
            media_root=media_root,
            api_log=api_log,
            worker_log=worker_log,
            db_path=db_path,
            worker_process=worker_process,
            worker_processes=processes,
            worker_env=env,
            worker_cwd=workdir,
            worker_output=worker_out,
        )

        def api_ready() -> bool:
            for process in processes:
                if process.poll() is not None:
                    raise AssertionError(f"A stack process exited early.{built.diagnostics()}")
            try:
                return api_client.get("/readyz").status_code == 200
            except httpx.TransportError:
                return False

        built.wait_for(api_ready, 60, "API /readyz (database + Redis)", interval=0.2)
        # The worker records its health-check key on its first loop iteration.
        built.wait_for(lambda: client.exists(ARQ_HEALTH_KEY), 60, "ARQ worker health-check key", interval=0.2)
        yield built
    finally:
        for process in reversed(processes):
            stop_process(process)
        if api_client is not None:
            api_client.close()
        if api_out is not None:
            api_out.close()
        if worker_out is not None:
            worker_out.close()
        try:
            # Verified empty at start, so this only removes keys created by this run.
            client.flushdb()
        finally:
            client.close()
        shutil.rmtree(workdir, ignore_errors=True)
