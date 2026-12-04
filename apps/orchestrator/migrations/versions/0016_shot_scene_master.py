"""Scene master frame.

Revision ID: 0016_shot_scene_master
Revises: 0015_shot_screen_direction
Create Date: 2026-10-30

Schema changes
--------------
* ``shots.is_scene_master`` BOOLEAN NOT NULL DEFAULT false: this shot's approved first frame is the
  master frame of its scene. The first frames of the other shots of the scene are rendered with it
  as their set reference, and the first-frame check compares them with it, so a room keeps its
  furniture, colours and windows across cuts. At most one shot per scene (enforced by the service).

Downgrade
---------
Drops the column; scenes lose their master frame, the frames stay.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0016_shot_scene_master"
down_revision = "0015_shot_screen_direction"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column(
        "shots", sa.Column("is_scene_master", sa.Boolean(), nullable=False, server_default=sa.false())
    )


def downgrade() -> None:
    with op.batch_alter_table("shots") as batch_op:
        batch_op.drop_column("is_scene_master")
