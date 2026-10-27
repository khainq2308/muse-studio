"""Group reference image jobs staged by one bulk request (ADR-020).

Revision ID: 0009_reference_image_job_batch
Revises: 0008_reference_image_jobs
Create Date: 2026-10-27

Schema changes
--------------
* ``reference_image_jobs.batch_id`` (nullable, indexed): the bulk request a job belongs to, so
  Studio can show a batch's progress after a reload. Existing rows keep null. Plain ADD COLUMN,
  no table rebuild (ADR-019).

Downgrade
---------
Drops the index and the column; batch grouping is lost, jobs stay.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0009_reference_image_job_batch"
down_revision = "0008_reference_image_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("reference_image_jobs", sa.Column("batch_id", sa.String(length=64), nullable=True))
    op.create_index("ix_reference_image_jobs_batch_id", "reference_image_jobs", ["batch_id"])


def downgrade() -> None:
    op.drop_index("ix_reference_image_jobs_batch_id", table_name="reference_image_jobs")
    with op.batch_alter_table("reference_image_jobs") as batch:
        batch.drop_column("batch_id")
