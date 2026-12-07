"""Rename the project entity to brand: tables, columns, indexes and constraints.

Revision ID: 71c9d84e2f06
Revises: f9a0b1c2d3e4
"""
from alembic import op

revision = "71c9d84e2f06"
down_revision = "f9a0b1c2d3e4"
branch_labels = None
depends_on = None

# Every table that carried a project_id column at this revision. Each had `ix_<table>_project_id` and
# `<table>_project_id_fkey`, both renamed so later autogenerate runs see the names the models declare.
CHILD_TABLES = [
    "action_records", "ai_answer_mentions", "ai_answer_observations", "analytics_events", "audit_findings",
    "backlink_profile_snapshots", "backlinks", "bing_search_observations", "brand_mentions", "collection_jobs",
    "competitor_observations", "competitors", "content_drafts", "crawl_runs", "domains", "keyword_metrics",
    "keywords", "notifications", "oauth_states", "outcome_measurements", "page_snapshots",
    "performance_observations", "plan_items", "prompt_definitions", "provider_connections", "provider_usage",
    "rank_observations", "ranked_keywords", "raw_artifacts", "referring_domains", "schedules",
    "scorecard_snapshots", "search_observations",
]

# Names that did not follow the `ix_<table>_<column>` pattern.
RENAMED = [
    ("index", "ix_ai_obs_project_run", "ix_ai_obs_brand_run"),
    ("index", "ix_notifications_project", "ix_notifications_brand"),
    ("constraint", "domains", "uq_domain_project_hostname", "uq_domain_brand_hostname"),
]


def _rename_index(old: str, new: str) -> None:
    op.execute(f'ALTER INDEX IF EXISTS "{old}" RENAME TO "{new}"')


def _rename_constraint(table: str, old: str, new: str) -> None:
    op.execute(f'ALTER TABLE "{table}" RENAME CONSTRAINT "{old}" TO "{new}"')


def upgrade() -> None:
    op.rename_table("projects", "brands")
    _rename_constraint("brands", "projects_pkey", "brands_pkey")
    _rename_constraint("brands", "projects_slug_key", "brands_slug_key")

    op.rename_table("project_members", "brand_members")
    _rename_constraint("brand_members", "project_members_pkey", "brand_members_pkey")
    _rename_constraint("brand_members", "project_members_user_id_fkey", "brand_members_user_id_fkey")
    _rename_constraint("brand_members", "uq_project_member", "uq_brand_member")
    _rename_index("ix_project_members_user_id", "ix_brand_members_user_id")
    # Its project_id column, index and fkey are handled below under the new table name.
    _rename_index("ix_project_members_project_id", "ix_brand_members_project_id")
    _rename_constraint("brand_members", "project_members_project_id_fkey", "brand_members_project_id_fkey")

    for table in CHILD_TABLES + ["brand_members"]:
        op.alter_column(table, "project_id", new_column_name="brand_id")
        _rename_index(f"ix_{table}_project_id", f"ix_{table}_brand_id")
        _rename_constraint(table, f"{table}_project_id_fkey", f"{table}_brand_id_fkey")

    for item in RENAMED:
        if item[0] == "index":
            _rename_index(item[1], item[2])
        else:
            _rename_constraint(item[1], item[2], item[3])


def downgrade() -> None:
    for item in RENAMED:
        if item[0] == "index":
            _rename_index(item[2], item[1])
        else:
            _rename_constraint(item[1], item[3], item[2])

    for table in CHILD_TABLES + ["brand_members"]:
        _rename_constraint(table, f"{table}_brand_id_fkey", f"{table}_project_id_fkey")
        _rename_index(f"ix_{table}_brand_id", f"ix_{table}_project_id")
        op.alter_column(table, "brand_id", new_column_name="project_id")

    _rename_constraint("brand_members", "brand_members_project_id_fkey", "project_members_project_id_fkey")
    _rename_index("ix_brand_members_project_id", "ix_project_members_project_id")
    _rename_index("ix_brand_members_user_id", "ix_project_members_user_id")
    _rename_constraint("brand_members", "uq_brand_member", "uq_project_member")
    _rename_constraint("brand_members", "brand_members_user_id_fkey", "project_members_user_id_fkey")
    _rename_constraint("brand_members", "brand_members_pkey", "project_members_pkey")
    op.rename_table("brand_members", "project_members")

    _rename_constraint("brands", "brands_slug_key", "projects_slug_key")
    _rename_constraint("brands", "brands_pkey", "projects_pkey")
    op.rename_table("brands", "projects")
