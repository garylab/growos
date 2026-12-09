"""Give every existing tracked action a Growth Plan task without changing its outcome history."""
from alembic import op

revision = "ab71b0f236e4"
down_revision = "c1bfe256d320"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("LOCK TABLE plan_items, action_records IN SHARE ROW EXCLUSIVE MODE")
    # Repair old stable-key links within the action's brand. An invalid cross-brand link must
    # never import the other brand's plan data.
    op.execute("""
        UPDATE action_records a SET plan_item_id = NULL
        FROM plan_items p WHERE a.plan_item_id = p.id AND a.brand_id <> p.brand_id
    """)
    op.execute("""
        UPDATE action_records a SET plan_item_id = p.id FROM plan_items p
        WHERE a.plan_item_id IS NULL AND a.brand_id = p.brand_id AND a.plan_item_key = p.key
    """)
    op.execute("""
        UPDATE action_records a SET plan_item_key = p.key FROM plan_items p
        WHERE a.plan_item_id = p.id AND a.plan_item_key IS DISTINCT FROM p.key
    """)

    # Old clients could create several actions for a single task. Keep the oldest on that
    # task and give each additional record its own place in the plan. IDs of action records
    # and their measurements stay intact.
    op.execute("""
        WITH ranked AS (
            SELECT a.*, row_number() OVER (PARTITION BY plan_item_id ORDER BY created_at, id) AS link_number
            FROM action_records a
        ), pending AS (
            SELECT r.*, row_number() OVER (PARTITION BY brand_id ORDER BY created_at, id) AS new_number
            FROM ranked r WHERE plan_item_id IS NULL OR link_number > 1
        ), previous AS (
            SELECT brand_id, max(seq) AS last_number FROM plan_items GROUP BY brand_id
        )
        INSERT INTO plan_items
            (id, key, seq, brand_id, section, category, cadence, source, origin, title, why, status,
             target_urls, target_keywords, suggestions, note, assignee_id, last_done_at, last_seen_at, created_at, updated_at)
        SELECT gen_random_uuid(), 'legacy-action:' || a.id, coalesce(p.last_number, 0) + a.new_number,
               a.brand_id, 'manual', 'general', 'once', 'manual', 'user', a.title, coalesce(a.description, ''),
               CASE a.status WHEN 'done' THEN 'done' WHEN 'in_progress' THEN 'in_progress'
                             WHEN 'cancelled' THEN 'skipped' ELSE 'todo' END,
               a.target_urls, a.target_keywords, jsonb_build_object('target_prompt_ids', a.target_prompt_ids), a.notes,
               (SELECT u.id FROM users u JOIN brand_members bm ON bm.user_id = u.id
                WHERE bm.brand_id = a.brand_id AND lower(u.email) = lower(a.owner)
                ORDER BY u.id LIMIT 1),
               CASE WHEN a.status = 'done' THEN a.completed_at END,
               a.updated_at, a.created_at, a.updated_at
        FROM pending a LEFT JOIN previous p ON p.brand_id = a.brand_id
    """)
    op.execute("""
        UPDATE action_records a SET plan_item_id = p.id, plan_item_key = p.key FROM plan_items p
        WHERE p.brand_id = a.brand_id AND p.key = 'legacy-action:' || a.id
    """)
    op.drop_index("ix_action_records_plan_item_id", table_name="action_records")
    op.create_index("ix_action_records_plan_item_id", "action_records", ["plan_item_id"], unique=True)
    op.execute("""
        INSERT INTO schedules (id, brand_id, task_type, params, interval_minutes, is_enabled, next_run_at, label)
        SELECT gen_random_uuid(), b.id, 'measure_outcomes', '{}', 1440, true, now() + interval '28 minutes',
               'measure_outcomes (auto)'
        FROM brands b WHERE NOT EXISTS (
            SELECT 1 FROM schedules s WHERE s.brand_id = b.id AND s.task_type = 'measure_outcomes'
        )
    """)


def downgrade():
    # Tasks may have been edited or reassigned after migration. Preserve them and their history.
    op.drop_index("ix_action_records_plan_item_id", table_name="action_records")
    op.create_index("ix_action_records_plan_item_id", "action_records", ["plan_item_id"])
