"""Reference image jobs: generated Story Bible references and shot first frames (ADR-020).

Revision ID: 0008_reference_image_jobs
Revises: 0007_script_normalization_jobs
Create Date: 2026-10-27

Schema changes
--------------
* New table ``reference_image_jobs``: one image generation for a Story Bible entry or a
  shot's first frame (state, upstream task id, result asset). No existing table is altered.

Downgrade
---------
Drops the table; the job history is lost. Generated assets and the references or first
frames they were attached to stay in place.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0008_reference_image_jobs"
down_revision = "0007_script_normalization_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "reference_image_jobs",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("project_id", sa.String(length=64), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("target_kind", sa.String(length=32), nullable=False),
        sa.Column("target_id", sa.String(length=64), nullable=False),
        sa.Column("connection_id", sa.String(length=64), nullable=False),
        sa.Column("model_id", sa.String(length=128), nullable=False),
        sa.Column("aspect_ratio", sa.String(length=16), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("reference_asset_ids", sa.JSON(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("external_task_id", sa.String(length=255), nullable=True),
        sa.Column("result_asset_id", sa.String(length=64), nullable=True),
        sa.Column("error_message_redacted", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_reference_image_jobs_project_id", "reference_image_jobs", ["project_id"])
    op.create_index("ix_reference_image_jobs_target_id", "reference_image_jobs", ["target_id"])
    op.create_index("ix_reference_image_jobs_state", "reference_image_jobs", ["state"])


def downgrade() -> None:
    op.drop_index("ix_reference_image_jobs_state", table_name="reference_image_jobs")
    op.drop_index("ix_reference_image_jobs_target_id", table_name="reference_image_jobs")
    op.drop_index("ix_reference_image_jobs_project_id", table_name="reference_image_jobs")
    op.drop_table("reference_image_jobs")
