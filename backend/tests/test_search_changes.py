from datetime import date

from app.intelligence.search_changes import compare_groups, windows


def test_equal_windows_do_not_overlap():
    start, end, previous_start, previous_end = windows(28, date(2026, 11, 12))
    assert (start, end) == (date(2026, 10, 13), date(2026, 11, 9))
    assert (previous_start, previous_end) == (date(2026, 9, 15), date(2026, 10, 12))
    assert (end - start).days == (previous_end - previous_start).days == 27


def test_new_lost_and_weighted_metrics():
    rows = compare_groups({
        'lost': [[10, 100, 500], [0, 0, 0]],
        'new': [[0, 0, 0], [3, 200, 6000]],
        'existing': [[5, 100, 200], [6, 300, 1200]],
    })
    assert [r['key'] for r in rows] == ['lost', 'new', 'existing']
    assert rows[0]['click_change'] == -10
    assert rows[0]['status'] == 'no longer observed'
    assert rows[0]['current']['position'] is None
    assert rows[1]['status'] == 'newly observed'
    assert rows[1]['current']['position'] == 30
    assert rows[2]['current']['ctr'] == .02
    assert rows[2]['current']['position'] == 4
