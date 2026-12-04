"""Shot state and scene entry state.

Revision ID: 0017_shot_state_entry_state
Revises: 0016_shot_scene_master
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.shot_state`` JSON NULL: what the operator set for the shot (docs/CHARACTER_DNA_SPEC.md 8.1):
  intent, point of view, each character's camera view, head turn, screen position, eyeline,
  movement and planned regions, prop instance states and role tags of the shot's own references.
  Everything not set is derived at compile time (``services/shot_state.py``); NULL is an empty state.
* ``scenes.entry_state`` JSON NULL: how the scene starts (spec 8.2): its link to the previous scene
  (``story_start``, ``continues_previous``, ``new_sequence``), prop states and outfits. NULL means
  the default link (``story_start`` for the first scene, else ``continues_previous``).

Both are nullable with no backfill: existing shots and scenes compile exactly as before.

Downgrade
---------
Drops both columns; operator-set shot and entry states are lost, nothing else changes.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017_shot_state_entry_state"
down_revision = "0016_shot_scene_master"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("shots", sa.Column("shot_state", sa.JSON(), nullable=True))
    op.add_column("scenes", sa.Column("entry_state", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("scenes") as batch_op:
        batch_op.drop_column("entry_state")
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("shot_state")
