"""Check of the characters inside a take.

Revision ID: 0021_shot_take_clip_check
Revises: 0020_shot_take_seam_check
Create Date: 2026-12-10

Schema changes
--------------
* ``shot_takes.clip_check`` JSON NULL: the state and result of the check of frames sampled inside the
  clip against the cast's reference images (application/clip_check_service.py): ``state`` queued |
  running | done | failed, ``verdict`` pass | review, the samples with their issues, and the worst one.

NULL until a take is checked (``POST …/takes/{take_id}/clip-check``).

Downgrade
---------
Drops the column; nothing else depends on it.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021_shot_take_clip_check"
down_revision = "0020_shot_take_seam_check"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("shot_takes", sa.Column("clip_check", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("shot_takes") as batch_op:
        batch_op.drop_column("clip_check")
