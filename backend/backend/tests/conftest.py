"""Shared test fixtures.

Row-level security (deploy/db/02_row_level_security.sql) lets the runtime database role see and write only the rows of the hospital
named by the request. Tests that go through the HTTP client get that from the request, exactly like production. Tests that call the
data layer directly have no request, so they say which hospital they act for with the `hospital_one` fixture. On a database without
row-level security (a single-role development database) this changes nothing.
"""
import pytest


@pytest.fixture
def hospital_one():
    """Run the test as a request for hospital 1 would: its database work belongs to that hospital."""
    from utils.database import tenant_scope

    with tenant_scope(1):
        yield
