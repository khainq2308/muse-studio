"""Image-to-video prompt on shots.

Revision ID: 0011_shot_motion_prompt
Revises: 0010_reference_image_job_question
Create Date: 2026-10-29

Schema changes
--------------
* ``shots.motion_prompt`` TEXT NOT NULL DEFAULT '': the compiled prompt sent instead of
  ``prompt_final`` when a first frame conditions the video (only motion, camera, audio and
  avoid terms; the frame already shows characters, setting and style). Existing shots keep ''
  and fall back to ``prompt_final`` until they are recompiled.

Downgrade
---------
Drops the column; videos then always get ``prompt_final``.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011_shot_motion_prompt"
down_revision = "0010_reference_image_job_question"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode: a batch rebuild of ``shots`` on SQLite cascades into
    # generation_tasks and shot_takes (see 0006).
    op.add_column("shots", sa.Column("motion_prompt", sa.Text(), nullable=False, server_default=sa.text("''")))


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("motion_prompt")
