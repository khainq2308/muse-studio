from __future__ import annotations

from pathlib import Path

from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from muse_orchestrator.core.database import _run_alembic_upgrade
from muse_orchestrator.models.domain import Base as CurrentBase
from sqlalchemy import Column, String, Table, create_engine, inspect, text

HEAD_REVISION = "0022_project_logic_review"
ALEMBIC_INI = Path(__file__).resolve().parents[1] / "alembic.ini"


def test_alembic_bootstrap_is_idempotent_for_a_fresh_database(
    tmp_path: Path, monkeypatch,
) -> None:
    """Fresh installs create schema once and repeated startups stay at the same head."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    database_path = tmp_path / "alembic-bootstrap.sqlite3"
    async_url = f"sqlite+aiosqlite:///{database_path}"

    _run_alembic_upgrade(async_url)
    _run_alembic_upgrade(async_url)

    with create_engine(f"sqlite:///{database_path}").connect() as connection:
        inspector = inspect(connection)
        tables = set(inspector.get_table_names())
        assert {"projects", "shots", "generation_tasks", "shot_takes", "alembic_version"} <= tables

        constraints = inspector.get_unique_constraints("shot_takes")
        indexes = inspector.get_indexes("shot_takes")
        assert any(
            set(constraint.get("column_names") or ()) == {"shot_id", "take_number"}
            for constraint in constraints
        ) or any(
            index.get("unique")
            and set(index.get("column_names") or ()) == {"shot_id", "take_number"}
            for index in indexes
        )

        revisions = connection.execute(text("SELECT version_num FROM alembic_version")).scalars().all()
        assert revisions == [HEAD_REVISION]


def test_revision_history_is_linear_and_ends_at_expected_head() -> None:
    script = ScriptDirectory.from_config(Config(str(ALEMBIC_INI)))
    assert script.get_heads() == [HEAD_REVISION]
    history = [revision.revision for revision in script.walk_revisions(base="base", head="heads")]
    assert list(reversed(history)) == ["0001_bootstrap", "0002_uniqueness", "0003_awaiting_input", "0004_lease_owner_token", "0005_workflow_run_history", "0006_shot_script_v2_fields", "0007_script_normalization_jobs", "0008_reference_image_jobs", "0009_reference_image_job_batch", "0010_reference_image_job_question", "0011_shot_motion_prompt", "0012_shot_emotion_lighting", "0013_shot_continuity_state", "0014_shot_first_frame_qc", "0015_shot_screen_direction", "0016_shot_scene_master", "0017_shot_state_entry_state", "0018_reference_image_job_selection", "0019_reference_image_job_sheet", "0020_shot_take_seam_check", "0021_shot_take_clip_check", HEAD_REVISION]


def test_migrated_schema_matches_orm_metadata_without_drift(tmp_path: Path, monkeypatch) -> None:
    """TEST-004: alembic upgrade head on an empty DB must equal Base.metadata (create_all)."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    database_path = tmp_path / "alembic-drift.sqlite3"
    _run_alembic_upgrade(f"sqlite+aiosqlite:///{database_path}")

    engine = create_engine(f"sqlite:///{database_path}")
    try:
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_type": True})
            # No differences are ignored: SQLite reflection matches the models exactly.
            assert compare_metadata(context, CurrentBase.metadata) == []
    finally:
        engine.dispose()



def test_bootstrap_uses_frozen_schema_not_future_live_models(
    tmp_path: Path, monkeypatch,
) -> None:
    """A future ORM table must wait for its own Alembic revision, not appear in 0001."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    database_path = tmp_path / "alembic-frozen-baseline.sqlite3"
    async_url = f"sqlite+aiosqlite:///{database_path}"
    probe = Table(
        "future_model_probe",
        CurrentBase.metadata,
        Column("id", String(64), primary_key=True),
    )

    try:
        _run_alembic_upgrade(async_url)
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            assert "future_model_probe" not in set(inspect(connection).get_table_names())
    finally:
        CurrentBase.metadata.remove(probe)


def test_0005_workflow_run_history_round_trip_keeps_existing_runs(tmp_path: Path, monkeypatch) -> None:
    """0005 is additive: legacy runs get NULL/0/false and survive downgrade -> upgrade."""
    from alembic import command
    from sqlalchemy import insert

    monkeypatch.delenv("DATABASE_URL", raising=False)
    database_path = tmp_path / "alembic-0005.sqlite3"
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{database_path}")
    command.upgrade(config, "0004_lease_owner_token")
    engine = create_engine(f"sqlite:///{database_path}")
    new_columns = {
        "error_message", "confirmation_json", "poll_count", "lease_token",
        "lease_expires_at", "cancel_tasks_requested",
    }

    def run_columns(connection) -> set[str]:  # noqa: ANN001
        return {row[1] for row in connection.execute(text("PRAGMA table_info(workflow_runs)"))}

    def run_indexes(connection) -> set[str]:  # noqa: ANN001
        return {index["name"] for index in inspect(connection).get_indexes("workflow_runs")}

    try:
        with engine.begin() as connection:
            assert not new_columns & run_columns(connection)
            # projects/workflows are unchanged by 0005: the ORM tables apply column defaults.
            connection.execute(insert(CurrentBase.metadata.tables["projects"]).values(id="prj_old", name="Old"))
            connection.execute(
                insert(CurrentBase.metadata.tables["workflows"]).values(id="wf_old", project_id="prj_old", name="W")
            )
            connection.execute(text(
                "INSERT INTO workflow_runs (id, project_id, workflow_id, workflow_version, run_mode, status, "
                "execution_plan_order, created_at) VALUES ('run_old', 'prj_old', 'wf_old', 1, 'full', "
                "'succeeded', '[]', '2026-01-01 00:00:00')"
            ))

        command.upgrade(config, "head")
        with engine.begin() as connection:
            assert new_columns <= run_columns(connection)
            assert "ix_workflow_runs_workflow_created" in run_indexes(connection)
            row = connection.execute(text(
                "SELECT error_message, confirmation_json, poll_count, lease_token, lease_expires_at, "
                "cancel_tasks_requested FROM workflow_runs WHERE id = 'run_old'"
            )).one()
            assert tuple(row) == (None, None, 0, None, None, 0)

        command.downgrade(config, "0004_lease_owner_token")
        with engine.begin() as connection:
            assert not new_columns & run_columns(connection)
            assert "ix_workflow_runs_workflow_created" not in run_indexes(connection)
            assert connection.execute(text("SELECT count(*) FROM workflow_runs")).scalar_one() == 1

        command.upgrade(config, "head")
        with engine.connect() as connection:
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == HEAD_REVISION
            assert new_columns <= run_columns(connection)
    finally:
        engine.dispose()


def _insert_row(connection, table: str, **values) -> None:  # noqa: ANN001
    """Insert a row filling every NOT NULL column without a default with a typed dummy."""
    filled = dict(values)
    for _cid, name, col_type, notnull, default, pk in connection.execute(text(f"PRAGMA table_info({table})")):
        if name in filled or not notnull or default is not None or pk:
            continue
        kind = (col_type or "").upper()
        if "INT" in kind or "BOOL" in kind:
            filled[name] = 0
        elif "FLOAT" in kind or "REAL" in kind or "NUMERIC" in kind:
            filled[name] = 0.0
        elif "JSON" in kind:
            filled[name] = "[]"
        elif "DATE" in kind or "TIME" in kind:
            filled[name] = "2026-01-01 00:00:00"
        else:
            filled[name] = "x"
    columns = ", ".join(filled)
    params = ", ".join(f":{name}" for name in filled)
    connection.execute(text(f"INSERT INTO {table} ({columns}) VALUES ({params})"), filled)


def test_0006_keeps_tasks_and_takes_of_existing_shots(tmp_path: Path, monkeypatch) -> None:
    """Regression: a SQLite table rebuild of ``shots`` cascade-deleted every task and take.

    Runs with foreign keys enforced (the application's connect listener applies to every
    engine), through upgrade, a batch-mode downgrade and upgrade again.
    """
    from alembic import command

    monkeypatch.delenv("DATABASE_URL", raising=False)
    database_path = tmp_path / "alembic-0006.sqlite3"
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{database_path}")
    command.upgrade(config, "0005_workflow_run_history")
    engine = create_engine(f"sqlite:///{database_path}")

    def counts() -> tuple[int, int, int]:
        with engine.connect() as connection:
            assert connection.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
            return tuple(
                connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
                for table in ("shots", "generation_tasks", "shot_takes")
            )

    try:
        with engine.begin() as connection:
            _insert_row(connection, "projects", id="prj_1", name="P")
            _insert_row(connection, "scenes", id="scn_1", project_id="prj_1", scene_index=1, title="S",
                        location_code="loc_a")
            _insert_row(connection, "shots", id="sht_1", project_id="prj_1", scene_id="scn_1", sequence_index=1,
                        title="T", location_code="loc_a", approval_state="NEEDS_REVIEW",
                        generation_state="SUCCEEDED")
            _insert_row(connection, "provider_connections", id="conn_1", name="C", provider_type="mock",
                        base_url="http://x", health_state="HEALTHY")
            _insert_row(connection, "generation_tasks", id="tsk_1", project_id="prj_1", shot_id="sht_1",
                        connection_id="conn_1", state="SUCCEEDED", task_type="video")
            _insert_row(connection, "assets", id="ast_1", project_id="prj_1")
            _insert_row(connection, "shot_takes", id="tke_1", project_id="prj_1", shot_id="sht_1", take_number=1,
                        task_id="tsk_1", asset_id="ast_1")
        assert counts() == (1, 1, 1)

        command.upgrade(config, "head")
        assert counts() == (1, 1, 1)
        with engine.connect() as connection:
            row = connection.execute(text(
                "SELECT shot_negative_prompt, audio_notes, first_frame_prompt, dialogue_lines, outfit_overrides "
                "FROM shots WHERE id = 'sht_1'"
            )).one()
            assert tuple(row) == ("", "", "", "[]", "{}")

        command.downgrade(config, "0005_workflow_run_history")  # batch mode: rebuilds ``shots``
        assert counts() == (1, 1, 1)
        command.upgrade(config, "head")
        assert counts() == (1, 1, 1)
    finally:
        engine.dispose()


def test_every_revision_id_fits_the_widened_postgres_version_column() -> None:
    """PostgreSQL enforces the length of alembic_version.version_num (SQLite does not).

    migrations/env.py widens it from Alembic's VARCHAR(32) because 0010 and 0018 have longer
    ids; a revision id beyond the widened length would stop every PostgreSQL upgrade again.
    """
    import re

    env_source = (ALEMBIC_INI.parent / "migrations" / "env.py").read_text()
    match = re.search(r"^VERSION_NUM_LENGTH = (\d+)$", env_source, re.MULTILINE)
    assert match, "migrations/env.py must define VERSION_NUM_LENGTH"
    limit = int(match.group(1))
    script = ScriptDirectory.from_config(Config(str(ALEMBIC_INI)))
    too_long = [rev.revision for rev in script.walk_revisions() if len(rev.revision) > limit]
    assert too_long == []
    assert any(len(rev.revision) > 32 for rev in script.walk_revisions()), "widening is still needed"
