"""Quality check of a shot's first frame.

Revision ID: 0014_shot_first_frame_qc
Revises: 0013_shot_continuity_state
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.first_frame_qc`` JSON NULL: the latest check of the first frame by a vision chat model
  (``application/frame_qc_service.py``): state, the checked asset id, verdict (pass/review), the
  per-character result and the issues. It describes ``asset_id`` only; a new first frame makes it
  stale.

Downgrade
---------
Drops the column; the checks are lost, the frames stay.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014_shot_first_frame_qc"
down_revision = "0013_shot_continuity_state"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("shots", sa.Column("first_frame_qc", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("first_frame_qc")
