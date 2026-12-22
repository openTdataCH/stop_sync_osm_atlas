"""Add inactive_reason column to atlas_stops.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-22
"""
from alembic import op
import sqlalchemy as sa

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('atlas_stops', sa.Column('inactive_reason', sa.String(length=40), nullable=True))


def downgrade():
    op.drop_column('atlas_stops', 'inactive_reason')
