"""Logic review of a project's script by the chat model.

Revision ID: 0022_project_logic_review
Revises: 0021_shot_take_clip_check
Create Date: 2026-12-11

Schema changes
--------------
* ``projects.logic_review`` JSON NULL: the state and result of the latest review of the whole script
  for story-logic faults (application/script_logic_service.py): ``state`` queued | running | done |
  failed, the issues per shot, and the hash of the script it read, so a later edit shows it stale.

NULL until a review is requested (``POST /api/v1/projects/{project_id}/logic-review``).

Downgrade
---------
Drops the column; nothing else depends on it.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022_project_logic_review"
down_revision = "0021_shot_take_clip_check"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("projects", sa.Column("logic_review", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("projects") as batch_op:
        batch_op.drop_column("logic_review")
