import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from app.intelligence.strategy import drafts_from_context
from app.intelligence import playbook, tools
from app.models import Brand


def context():
    return {"brand": {"id": str(uuid.uuid4()), "brand": "Example", "description": "A test brand"},
            "domains": [{"base_url": "https://example.com", "search_topics": []}], "target_keywords": []}


def test_sparse_data_produces_proposals_without_inventing_topics():
    drafts = drafts_from_context(context())
    assert [d.key for d in drafts] == ['strategy:content_hub', 'strategy:qa_library', 'strategy:discovery']
    assert all(d.section == 'strategy' and d.confidence < .5 for d in drafts)
    assert all(d.suggestions['success_criteria'] and d.suggestions['measurement'] for d in drafts)
    assert drafts[0].suggestions['topics'] == []
    assert 'not a claim' in drafts[0].why
    assert 'do not establish' in drafts[2].why


def test_topics_are_deduplicated_and_keep_search_evidence():
    c = context()
    rid = str(uuid.uuid4())
    c['domains'][0]['search_topics'] = [{'query': 'Python interview', 'impressions': 100, 'page': 'https://example.com/python', 'ids': [rid]}]
    c['target_keywords'] = [{'id': str(uuid.uuid4()), 'text': 'python interview'}]
    draft = drafts_from_context(c)[0]
    assert len(draft.suggestions['topics']) == 1
    assert draft.target_keywords == ['Python interview']
    assert draft.evidence[1]['record_ids'] == [rid]
    assert draft.confidence == .7


def test_no_website_waits_for_setup():
    c = context()
    c['domains'] = []
    assert drafts_from_context(c) == []


def runner_and_args():
    brand = Brand(id=uuid.uuid4(), name='Example', brand_name='Example', slug='example')
    db = MagicMock()
    db.get.return_value = brand
    db.scalar.return_value = None
    runner = tools.ToolRunner(db, brand)
    args = dict(title='Launch a Python topic hub', why='Proposed pilot based on brand context',
                steps=['Validate topics', 'Publish the pilot'], impact=70, confidence=.9, effort=3,
                evidence=[{'table': 'brands', 'record_ids': [str(brand.id)], 'summary': 'Brand context'}],
                section='strategy', initiative='content_hub', success_criteria=['A reviewed pilot is live'],
                measurement='Compare page clicks and conversions after 8 weeks')
    return runner, args


def test_ai_personalizes_stable_initiative_and_caps_declared_confidence(monkeypatch):
    runner, args = runner_and_args()
    captured = []
    def save(db, pid, draft):
        captured.append(draft)
        return SimpleNamespace(id=uuid.uuid4(), priority=10)
    monkeypatch.setattr(tools, 'sync_one', save)
    assert runner.tool_add_plan_item(**args)['ok']
    assert captured[0].key == 'strategy:content_hub'
    assert captured[0].confidence == .5
    assert captured[0].suggestions['measurement'] == args['measurement']


def test_ai_rejects_other_brand_evidence_and_unmeasurable_programs():
    runner, args = runner_and_args()
    runner.db.get.return_value = Brand(id=uuid.uuid4())
    assert 'no valid evidence' in runner.tool_add_plan_item(**args)['error']
    args.pop('measurement')
    assert 'measurement' in runner.tool_add_plan_item(**args)['error']


def test_ai_respects_completed_and_skipped_initiatives():
    runner, args = runner_and_args()
    for status in ('done', 'skipped'):
        runner.db.scalar.return_value = SimpleNamespace(status=status)
        assert 'completed or skipped' in runner.tool_add_plan_item(**args)['error']


def test_refresh_preserves_expert_personalization_and_status(monkeypatch):
    draft = drafts_from_context(context())[0]
    item = SimpleNamespace(key=draft.key, section='strategy', origin='ai', title='Personalized hub', status='in_progress')
    db = MagicMock()
    db.scalars.return_value.all.return_value = [item]
    db.scalar.return_value = 1
    monkeypatch.setattr(playbook, 'build_drafts', lambda db, brand: [draft])
    playbook.sync_plan(db, SimpleNamespace(id=uuid.uuid4()))
    assert item.title == 'Personalized hub' and item.status == 'in_progress'
    # A strategic initiative is never marked completed just because a later collection has less data.
    monkeypatch.setattr(playbook, 'build_drafts', lambda db, brand: [])
    playbook.sync_plan(db, SimpleNamespace(id=uuid.uuid4()))
    assert item.status == 'in_progress'


def test_personalizing_existing_initiative_preserves_user_progress():
    draft = drafts_from_context(context())[0]
    draft.origin, draft.source, draft.title = 'ai', 'ai_analyst', 'A tailored topic hub'
    item = SimpleNamespace(id=uuid.uuid4(), seq=7, status='in_progress', note='Keep this note')
    db = MagicMock()
    db.scalar.return_value = item
    result = playbook.sync_one(db, uuid.uuid4(), draft)
    assert result is item and item.seq == 7 and item.status == 'in_progress'
    assert item.note == 'Keep this note'
    assert item.origin == 'ai' and item.source == 'ai_analyst'
    assert item.title == 'A tailored topic hub' and item.section == 'strategy'
