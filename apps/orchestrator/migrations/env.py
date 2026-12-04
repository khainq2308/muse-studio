from __future__ import annotations

import asyncio
import os

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_engine_from_config

from muse_orchestrator.core.config import settings
from muse_orchestrator.models.domain import Base

config = context.config
target_metadata = Base.metadata

# Environment variables take precedence for CLI deployments. If the ini file still
# has its local default, honor settings loaded from .env as the API does.
_configured_url = os.environ.get("DATABASE_URL")
if not _configured_url:
    _configured_url = config.get_main_option("sqlalchemy.url")
    _default_url = "sqlite+aiosqlite:///./musestudio_dev.db"
    if _configured_url == _default_url:
        _configured_url = settings.database_url
config.set_main_option("sqlalchemy.url", _configured_url.replace("%", "%%"))


# Alembic creates ``alembic_version.version_num`` as VARCHAR(32), but revision ids such as
# 0010_reference_image_job_question (33 characters) and 0018_reference_image_job_selection (34)
# are longer. SQLite ignores the length; PostgreSQL rejects Alembic's ``UPDATE alembic_version``
# with "value too long", so every PostgreSQL upgrade stopped at 0009. Committed revisions are
# never edited, and a new revision could not run before 0010, so the version table is made
# wide here, before any revision runs. This covers a fresh database and one stuck at 0009 alike,
# online and in rendered (--sql) scripts.
VERSION_NUM_LENGTH = 64
WIDEN_VERSION_NUM = f"ALTER TABLE alembic_version ALTER COLUMN version_num TYPE VARCHAR({VERSION_NUM_LENGTH})"


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    postgres = make_url(url).get_backend_name() == "postgresql"
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        # Rendering from base is not possible anyway (0001 inspects a live database), so a
        # rendered script always starts from an existing revision whose version table exists.
        if postgres and context.get_starting_revision_argument() not in (None, "base"):
            context.execute(WIDEN_VERSION_NUM)
        context.run_migrations()


def _widen_postgres_version_table(connection) -> None:
    connection.exec_driver_sql(
        "CREATE TABLE IF NOT EXISTS alembic_version ("
        f"version_num VARCHAR({VERSION_NUM_LENGTH}) NOT NULL, "
        "CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num))"
    )
    length = connection.exec_driver_sql(
        "SELECT character_maximum_length FROM information_schema.columns "
        "WHERE table_schema = current_schema() AND table_name = 'alembic_version' "
        "AND column_name = 'version_num'"
    ).scalar()
    if length is not None and length < VERSION_NUM_LENGTH:
        # Widening a VARCHAR does not rewrite the table; the lock is held only for this statement.
        connection.exec_driver_sql(WIDEN_VERSION_NUM)


def do_run_migrations(connection) -> None:
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        # The application enables foreign keys on every SQLite connection. A batch migration
        # rebuilds a table by dropping it, which would then cascade-delete every child row
        # (it deleted all tasks and takes of a development database once). The pragma only
        # applies outside a transaction; the driver does not open one for a PRAGMA.
        connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
        # End SQLAlchemy's autobegun transaction so Alembic owns (and commits) its own.
        connection.commit()
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
    )
    with context.begin_transaction():
        if connection.dialect.name == "postgresql":
            _widen_postgres_version_table(connection)
        context.run_migrations()
    if sqlite:
        violations = connection.exec_driver_sql("PRAGMA foreign_key_check").fetchall()
        if violations:
            raise RuntimeError(f"Migration left {len(violations)} foreign key violation(s): {violations[:5]}")


async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    try:
        async with connectable.connect() as connection:
            await connection.run_sync(do_run_migrations)
    finally:
        await connectable.dispose()


def run_migrations_online() -> None:
    # Alembic CLI is synchronous. Application startup invokes it in a worker thread,
    # so asyncio.run never competes with FastAPI's already-running event loop.
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
