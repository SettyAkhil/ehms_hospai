"""Locust load-test script for critical HospAI paths (never run against production data).

Usage:
    LOAD_BASE_URL=http://127.0.0.1:8010 LOAD_USERNAME=admin LOAD_PASSWORD=... locust -f tests/load/locustfile.py
"""
import os

from locust import HttpUser, between, task


class HospAiUser(HttpUser):
    wait_time = between(0.5, 2.0)
    host = os.getenv("LOAD_BASE_URL", "http://127.0.0.1:8010")

    def on_start(self):
        username = os.getenv("LOAD_USERNAME", "admin")
        password = os.getenv("LOAD_PASSWORD", "")
        if not password:
            raise RuntimeError("Set LOAD_PASSWORD to a throwaway/test account password before running load tests.")
        self.client.post(
            "/api/auth/login",
            json={"username": username, "password": password},
            name="POST /api/auth/login",
        )

    @task(3)
    def search_patients(self):
        self.client.get("/api/patients?q=a&limit=50", name="GET /api/patients")

    @task(2)
    def list_billing_invoices(self):
        self.client.get("/api/billing/invoices?limit=50&offset=0", name="GET /api/billing/invoices")

    @task(2)
    def list_appointments(self):
        self.client.get("/api/appointments", name="GET /api/appointments")
