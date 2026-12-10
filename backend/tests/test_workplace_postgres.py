"""Workplace writes are atomic under the production database role."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import base64
import threading

import pytest

from app.adapters import workplace_store as ws
from app.adapters.lifecycle_pg import PgLifecycleStore
from app.adapters.postgres import current_org
from app.api import workplace
from tests.test_postgres import ADMIN, db, engine, store, _org
from tests.test_lifecycle_postgres import _container

FIXTURES = (db, engine, store)
pytestmark = pytest.mark.skipif(not ADMIN, reason="set TEST_PG_ADMIN_URL to run the Postgres integration tests")


def test_simultaneous_leave_requests_cannot_bypass_overlap(engine, store):
    admin, project = _org(store, "workplace-leave")
    c = _container(engine, store, PgLifecycleStore(engine))
    start = date.today() + timedelta(days=70)
    while start.weekday() >= 5:
        start += timedelta(days=1)
    body = workplace.LeaveCreateIn(project_id=project.id, leave_type="annual", start_date=start, end_date=start)
    barrier = threading.Barrier(2)

    def submit(_):
        current_org.set(admin.org_id)
        barrier.wait()
        try:
            workplace.request_leave(body, user=admin, c=c)
            return 200
        except workplace.HTTPException as exc:
            return exc.status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(submit, range(2))) == [200, 409]
    current_org.set(admin.org_id)
    assert len(ws.list_leave_requests(store, admin.org_id, project.id)) == 1


def test_simultaneous_bills_cannot_spend_the_same_allowance(engine, store, monkeypatch):
    admin, project = _org(store, "workplace-wallet")
    c = _container(engine, store, PgLifecycleStore(engine))
    monkeypatch.setattr(workplace.bf, "analyze_bill", lambda *args, **kwargs: {
        "analysis": {"receipt_hash": "test", "verdict": "authentic", "score": 99}})
    body = workplace.ClaimCreateIn(project_id=project.id, category="equipment", merchant="QA", amount_cents=100_000,
                                  incurred_on=date.today(), file_name="qa.txt", file_mime="text/plain",
                                  file_base64=base64.b64encode(b"QA receipt").decode())
    barrier = threading.Barrier(2)

    def submit(_):
        current_org.set(admin.org_id)
        barrier.wait()
        try:
            workplace.submit_reimbursement(body, user=admin, c=c)
            return 200
        except workplace.HTTPException as exc:
            return exc.status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(submit, range(2))) == [200, 409]
    current_org.set(admin.org_id)
    assert len(ws.list_claims(store, admin.org_id, project.id)) == 1


def test_simultaneous_huddle_joins_preserve_both_participants(engine, store):
    admin, project = _org(store, "workplace-huddle")
    channel = ws.ensure_channel(store, org_id=admin.org_id, project_id=project.id, kind="project", name="QA",
                                slug="qa", created_by=admin.id)
    import uuid
    email = f"second-{uuid.uuid4().hex}@example.com"
    store.create_invitation(admin.org_id, project.id, email, "expert", "Second", None, admin.id)
    current_org.set(None)
    second = store.accept_invitations("uid-" + email, email, "Second", admin.org_id)
    current_org.set(admin.org_id)
    ids = [admin.id, second.id]
    barrier = threading.Barrier(2)

    def join(uid):
        current_org.set(admin.org_id)
        barrier.wait()
        return ws.update_huddle_member(store, org_id=admin.org_id, project_id=project.id, channel_id=channel['id'],
                                       user_id=uid, user_name=second.name, user_role="expert", action="join")

    with ThreadPoolExecutor(2) as pool:
        list(pool.map(join, ids))
    current_org.set(admin.org_id)
    assert {p['user_id'] for p in ws.get_huddle(store, channel['id'])['participants']} == set(ids)
