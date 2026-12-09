"""Locust load-test script for EHMS (D2-5).

Covers login, patient search, OP billing, and appointment booking.
Reads LOAD_BASE_URL, LOAD_USERNAME, LOAD_PASSWORD, and LOAD_HOSPITAL_CODE from env.
Never point this script at production data.

Usage:
    LOAD_BASE_URL=http://localhost:8443/hms-api LOAD_USERNAME=admin LOAD_PASSWORD=... \\
      locust -f backend/backend/tests/load/locustfile.py --headless -u 10 -r 2 -t 1m
"""

from __future__ import annotations

import os
import random

from locust import HttpUser, between, task


def _guard_non_production() -> None:
    if os.getenv("APP_ENV", "").strip().lower() == "production":
        raise RuntimeError("Refusing to run load tests when APP_ENV=production.")


class EhmsStaffUser(HttpUser):
    wait_time = between(1, 3)
    host = os.getenv("LOAD_BASE_URL", "http://127.0.0.1:8010")

    def on_start(self) -> None:
        _guard_non_production()
        username = os.getenv("LOAD_USERNAME", "").strip()
        password = os.getenv("LOAD_PASSWORD", "").strip()
        hospital_code = os.getenv("LOAD_HOSPITAL_CODE", "hosp-default").strip()
        if not username or not password:
            raise RuntimeError("LOAD_USERNAME and LOAD_PASSWORD environment variables are required.")

        self.headers = {"X-Hospital-Code": hospital_code}
        resp = self.client.post(
            "/api/auth/login",
            json={"username": username, "password": password, "hospital_code": hospital_code},
            headers=self.headers,
            name="/api/auth/login",
        )
        if resp.status_code == 200:
            csrf = resp.cookies.get("csrf_token")
            if csrf:
                self.headers["X-CSRF-Token"] = csrf

    @task(3)
    def search_patients(self) -> None:
        self.client.get(
            "/api/patients?q=test&limit=50",
            headers=self.headers,
            name="/api/patients?q=",
        )

    @task(2)
    def list_op_billing(self) -> None:
        self.client.get(
            "/api/billing/invoices?module=OP",
            headers=self.headers,
            name="/api/billing/invoices",
        )

    @task(1)
    def list_and_book_appointment(self) -> None:
        self.client.get(
            "/api/appointments?limit=50&page=1",
            headers=self.headers,
            name="/api/appointments [GET]",
        )
        if os.getenv("LOAD_ALLOW_WRITES", "").strip() == "1":
            self.client.post(
                "/api/appointments",
                json={
                    "patient_name": f"Load Test {random.randint(1000, 9999)}",
                    "visit_type": "OP",
                    "appointment_date": "2026-12-08",
                    "department": "General Medicine",
                },
                headers=self.headers,
                name="/api/appointments [POST]",
            )
