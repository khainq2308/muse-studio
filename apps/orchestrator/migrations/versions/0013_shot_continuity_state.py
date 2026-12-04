"""Per-shot continuity state.

Revision ID: 0013_shot_continuity_state
Revises: 0012_shot_emotion_lighting
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.continuity_state`` TEXT NOT NULL DEFAULT '': facts that hold until a later shot of the
  scene changes them (MuseFlow v2 "Liên tục", ``subject: state; …``). Each shot inherits the facts
  of the earlier shots of its scene (``services/continuity_state.py``); the effective state is
  written into the first-frame and full prompts.

Existing shots keep '' and compile to the same prompts and hashes as before.

Downgrade
---------
Drops the column; the shots lose their continuity notes.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0013_shot_continuity_state"
down_revision = "0012_shot_emotion_lighting"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode: a batch rebuild of ``shots`` on SQLite cascades into
    # generation_tasks and shot_takes (see 0006).
    op.add_column(
        "shots", sa.Column("continuity_state", sa.Text(), nullable=False, server_default=sa.text("''"))
    )


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("continuity_state")
