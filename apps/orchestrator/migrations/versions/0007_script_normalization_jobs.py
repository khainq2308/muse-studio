"""Script normalization jobs (MuseFlow v2 normalizer, docs/SCRIPT_FORMAT_V2.md layer 3).

Revision ID: 0007_script_normalization_jobs
Revises: 0006_shot_script_v2_fields
Create Date: 2026-10-27

Schema changes
--------------
* New table ``script_normalization_jobs``: one chat-model conversion of a script into v2
  text (state, progress, result, validation issues). No existing table is altered.

Downgrade
---------
Drops the table; normalization drafts that were not imported are lost.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007_script_normalization_jobs"
down_revision = "0006_shot_script_v2_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "script_normalization_jobs",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("project_id", sa.String(length=64), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("connection_id", sa.String(length=64), nullable=False),
        sa.Column("model_id", sa.String(length=128), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("source_content", sa.Text(), nullable=False),
        sa.Column("result_content", sa.Text(), nullable=False),
        sa.Column("issues_json", sa.JSON(), nullable=False),
        sa.Column("valid", sa.Boolean(), nullable=False),
        sa.Column("progress_done", sa.Integer(), nullable=False),
        sa.Column("progress_total", sa.Integer(), nullable=False),
        sa.Column("requests", sa.Integer(), nullable=False),
        sa.Column("error_message_redacted", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_script_normalization_jobs_project_id", "script_normalization_jobs", ["project_id"])
    op.create_index("ix_script_normalization_jobs_state", "script_normalization_jobs", ["state"])


def downgrade() -> None:
    op.drop_index("ix_script_normalization_jobs_state", table_name="script_normalization_jobs")
    op.drop_index("ix_script_normalization_jobs_project_id", table_name="script_normalization_jobs")
    op.drop_table("script_normalization_jobs")
