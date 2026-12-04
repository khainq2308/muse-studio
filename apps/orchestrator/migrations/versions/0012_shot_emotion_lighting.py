"""Per-shot emotion and lighting.

Revision ID: 0012_shot_emotion_lighting
Revises: 0011_shot_motion_prompt
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.emotion`` TEXT NOT NULL DEFAULT '': the emotion and expression of the shot (MuseFlow v2
  "Cảm xúc"), compiled into the first-frame, full and motion prompts.
* ``shots.lighting`` TEXT NOT NULL DEFAULT '': lighting of this shot (MuseFlow v2 "Ánh sáng"); it
  replaces the location's default lighting in the first-frame prompt and is added to the full
  prompt.

Existing shots keep '' and compile to the same prompts and hashes as before.

Downgrade
---------
Drops the columns; the shots lose their emotion and lighting notes.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012_shot_emotion_lighting"
down_revision = "0011_shot_motion_prompt"
branch_labels = None
depends_on = None

_COLUMNS = ("emotion", "lighting")


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode: a batch rebuild of ``shots`` on SQLite cascades into
    # generation_tasks and shot_takes (see 0006).
    for name in _COLUMNS:
        op.add_column("shots", sa.Column(name, sa.Text(), nullable=False, server_default=sa.text("''")))


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        for name in reversed(_COLUMNS):
            batch_op.drop_column(name)
