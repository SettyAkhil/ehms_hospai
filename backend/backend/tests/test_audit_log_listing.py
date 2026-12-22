"""The audit log screen: filtering must work, and no real user's entries may be hidden by their name."""
import os
import uuid

import pytest

from utils import database as db

pytestmark = pytest.mark.skipif(not os.getenv("DATABASE_URL"), reason="DATABASE_URL not set")


def test_filtered_listing_works_and_hides_nobody_by_name(hospital_one):
    tag = uuid.uuid4().hex[:8]
    actor = f"alex.manoj.{tag}"
    with db.get_connection(autocommit=True) as conn:
        conn.cursor().execute(
            "INSERT INTO audit_logs (hospital_id, actor_username, action, module_name) VALUES (?, ?, ?, ?)",
            (1, actor, "view", "test"),
        )
    rows = db.get_audit_logs(search=tag, hospital_id=1)
    assert actor in str(rows)
