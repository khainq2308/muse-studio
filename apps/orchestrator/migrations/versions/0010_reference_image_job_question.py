"""Keep the provider's question on a reference image job (ADR-020).

Revision ID: 0010_reference_image_job_question
Revises: 0009_reference_image_job_batch
Create Date: 2026-10-27

Schema changes
--------------
* ``reference_image_jobs.question_json`` (nullable JSON): the question and options the provider
  answered with instead of an image, so Studio can offer them to the operator. Plain ADD COLUMN,
  no table rebuild (ADR-019).

Downgrade
---------
Drops the column; stored questions are lost, jobs stay.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010_reference_image_job_question"
down_revision = "0009_reference_image_job_batch"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("reference_image_jobs", sa.Column("question_json", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("reference_image_jobs") as batch:
        batch.drop_column("question_json")
