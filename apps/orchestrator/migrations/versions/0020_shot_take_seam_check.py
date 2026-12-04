"""Seam check of a take.

Revision ID: 0020_shot_take_seam_check
Revises: 0019_reference_image_job_sheet
Create Date: 2026-12-04

Schema changes
--------------
* ``shot_takes.seam_similarity`` FLOAT NULL: how closely the take's frame 0 matches the still the video
  was conditioned on (best grey SSIM over a few centre crops, 0..1; services/seam_check.py).
* ``shot_takes.seam_reference_asset_id`` VARCHAR(64) NULL: that still.

Both stay NULL for takes rendered without a first frame, mock takes, and takes made before this
revision until they are checked again (``POST …/takes/{take_id}/seam-check``).

Downgrade
---------
Drops both columns; nothing else depends on them.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020_shot_take_seam_check"
down_revision = "0019_reference_image_job_sheet"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Plain ADD COLUMN, never batch mode (see 0006).
    op.add_column("shot_takes", sa.Column("seam_similarity", sa.Float(), nullable=True))
    op.add_column("shot_takes", sa.Column("seam_reference_asset_id", sa.String(length=64), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("shot_takes") as batch_op:
        batch_op.drop_column("seam_reference_asset_id")
        batch_op.drop_column("seam_similarity")
