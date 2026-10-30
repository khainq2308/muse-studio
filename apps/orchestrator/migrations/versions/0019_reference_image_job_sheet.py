"""Character sheet of an image job.

Revision ID: 0019_reference_image_job_sheet
Revises: 0018_reference_image_job_selection
Create Date: 2026-10-31

Schema changes
--------------
* ``reference_image_jobs.sheet`` JSON NULL: on a Story Bible job that draws one of a character's typed
  references (docs/CHARACTER_DNA_SPEC.md 6.2, 6.5): ``{"kind", "outfit_id", "prop_id", "panels"}``.
  The result joins the profile's ``references[]`` as a candidate of that kind instead of the entry's
  ``reference_asset_ids``. NULL on every other job.

Downgrade
---------
Drops the column; finished sheets stay in the profiles.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0019_reference_image_job_sheet"
down_revision = "0018_reference_image_job_selection"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("reference_image_jobs", sa.Column("sheet", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("reference_image_jobs") as batch_op:
        batch_op.drop_column("sheet")
