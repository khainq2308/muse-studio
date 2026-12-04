"""Per-shot screen direction.

Revision ID: 0015_shot_screen_direction
Revises: 0014_shot_first_frame_qc
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.screen_direction`` TEXT NOT NULL DEFAULT '': each character's screen side and where they
  look or move (MuseFlow v2 "Hướng", ``subject: side, facing; …``). Carried within a scene like the
  continuity state (``services/screen_direction.py``) and written into the first-frame, full and
  image-to-video prompts; the first-frame check compares it with what the frame shows.

Existing shots keep '' and compile to the same prompts and hashes as before.

Downgrade
---------
Drops the column; the shots lose their screen directions.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015_shot_screen_direction"
down_revision = "0014_shot_first_frame_qc"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column(
        "shots", sa.Column("screen_direction", sa.Text(), nullable=False, server_default=sa.text("''"))
    )


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("screen_direction")
