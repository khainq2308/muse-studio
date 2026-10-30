"""Reference selection of an image job.

Revision ID: 0018_reference_image_job_selection
Revises: 0017_shot_state_entry_state
Create Date: 2026-10-31

Schema changes
--------------
* ``reference_image_jobs.reference_selection`` JSON NULL: which images the request sent and why
  (docs/CHARACTER_DNA_SPEC.md 6.4, 6.6): each image's slot class and reason, each cast member's
  coverage (full_reference, group_reference, text_only) and the budget warning. NULL on jobs staged
  before this revision and on Story Bible reference jobs.

Downgrade
---------
Drops the column; the records are lost, the jobs stay.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0018_reference_image_job_selection"
down_revision = "0017_shot_state_entry_state"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("reference_image_jobs", sa.Column("reference_selection", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("reference_image_jobs") as batch_op:
        batch_op.drop_column("reference_selection")
