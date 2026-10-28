"""Shot fields for MuseFlow Script v2 (docs/SCRIPT_FORMAT_V2.md).

Revision ID: 0006_shot_script_v2_fields
Revises: 0005_workflow_run_history
Create Date: 2026-10-26

Schema changes (all additive)
-----------------------------
* ``shots.shot_negative_prompt`` TEXT NOT NULL DEFAULT '': shot-specific negative terms,
  appended to the style negatives in the compiled negative prompt.
* ``shots.audio_notes`` TEXT NOT NULL DEFAULT '': sound effects and music of the shot.
* ``shots.first_frame_prompt`` TEXT NOT NULL DEFAULT '': image prompt for the first frame.
* ``shots.dialogue_lines`` JSON NOT NULL DEFAULT '[]': structured lines
  ``{speaker, at, off_screen, delivery, text}``; ``shots.dialogue`` keeps the rendered text.
* ``shots.outfit_overrides`` JSON NOT NULL DEFAULT '{}': ``{character code: outfit}`` for
  this shot.

Existing shots get the empty defaults, which compile to the same prompt and hash as before.

Downgrade
---------
Drops the columns; the v2 detail of imported shots is lost (their compiled prompts are kept).
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0006_shot_script_v2_fields"
down_revision = "0005_workflow_run_history"
branch_labels = None
depends_on = None

_TEXT_COLUMNS = ("shot_negative_prompt", "audio_notes", "first_frame_prompt")


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode: on SQLite a batch rebuild drops ``shots``, and the
    # ON DELETE CASCADE foreign keys of generation_tasks and shot_takes then delete every task
    # and take of every project (this happened on a development database).
    for name in _TEXT_COLUMNS:
        op.add_column("shots", sa.Column(name, sa.Text(), nullable=False, server_default=sa.text("''")))
    op.add_column(
        "shots", sa.Column("dialogue_lines", sa.JSON(), nullable=False, server_default=sa.text("'[]'"))
    )
    op.add_column(
        "shots", sa.Column("outfit_overrides", sa.JSON(), nullable=False, server_default=sa.text("'{}'"))
    )


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("outfit_overrides")
        batch_op.drop_column("dialogue_lines")
        for name in reversed(_TEXT_COLUMNS):
            batch_op.drop_column(name)
