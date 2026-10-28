"""Workflow run history, real execution and cancellation columns.

Revision ID: 0005_workflow_run_history
Revises: 0004_lease_owner_token
Create Date: 2026-10-26

Schema changes (all additive)
-----------------------------
* ``workflow_runs.error_message`` TEXT NULL: redacted reason of a failed/canceled run.
* ``workflow_runs.confirmation_json`` JSON NULL: the quota confirmation (preflight token and
  spending summary) the run was started with.
* ``workflow_runs.poll_count`` INTEGER NOT NULL DEFAULT 0: deferred advance jobs scheduled
  so far (backoff 5 -> 30 s and a stable ARQ job id).
* ``workflow_runs.lease_token`` VARCHAR(64) NULL and ``workflow_runs.lease_expires_at``
  NULL: the advance lease, so one advancer at a time executes nodes of a run.
* ``workflow_runs.cancel_tasks_requested`` BOOLEAN NOT NULL DEFAULT false: a cancel with
  ``cancel_tasks=true`` also cancels tasks an in-flight advancer had just created.
* Index ``ix_workflow_runs_workflow_created`` on ``(workflow_id, created_at)`` for the
  newest-first run history.

Existing runs get NULL / 0 / false: legacy runs are simulated runs that never hold a lease.

Downgrade
---------
Drops the index and the columns. Run rows are kept; their error messages, confirmations
and lease data are lost, which only affects the run history display.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0005_workflow_run_history"
down_revision = "0004_lease_owner_token"
branch_labels = None
depends_on = None

_INDEX = "ix_workflow_runs_workflow_created"


def upgrade() -> None:
    with op.batch_alter_table("workflow_runs") as batch_op:
        batch_op.add_column(sa.Column("error_message", sa.Text(), nullable=True))
        batch_op.add_column(sa.Column("confirmation_json", sa.JSON(), nullable=True))
        batch_op.add_column(
            sa.Column("poll_count", sa.Integer(), nullable=False, server_default=sa.text("0"))
        )
        batch_op.add_column(sa.Column("lease_token", sa.String(length=64), nullable=True))
        batch_op.add_column(
            sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True)
        )
        batch_op.add_column(
            sa.Column(
                "cancel_tasks_requested",
                sa.Boolean(),
                nullable=False,
                server_default=sa.text("false"),
            )
        )
    op.create_index(_INDEX, "workflow_runs", ["workflow_id", "created_at"])


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="workflow_runs")
    with op.batch_alter_table("workflow_runs") as batch_op:
        batch_op.drop_column("cancel_tasks_requested")
        batch_op.drop_column("lease_expires_at")
        batch_op.drop_column("lease_token")
        batch_op.drop_column("poll_count")
        batch_op.drop_column("confirmation_json")
        batch_op.drop_column("error_message")
