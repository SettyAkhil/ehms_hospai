"""The production deployment files keep the promises the architecture makes (deploy/ARCHITECTURE_SECTION_1.md).

These read the files only; no Docker is needed. They exist so a later edit cannot quietly put owner credentials in the web tier, publish a
database port, or shrink the connection pool below the number of threads.
"""
import re
from pathlib import Path

import pytest

yaml = pytest.importorskip("yaml")

DEPLOY = Path(__file__).resolve().parents[3] / "deploy"
COMPOSE = DEPLOY / "docker-compose.prod.yml"


@pytest.fixture(scope="module")
def stack():
    return yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]


def _env(service):
    env = service.get("environment") or {}
    return dict(e.split("=", 1) for e in env) if isinstance(env, list) else {k: str(v) for k, v in env.items()}


def test_only_nginx_publishes_a_port(stack):
    assert {name for name, svc in stack.items() if svc.get("ports")} == {"nginx"}


def test_owner_credentials_exist_only_in_the_maintenance_jobs(stack):
    holders = {name for name, svc in stack.items() if any(k == "DATABASE_ADMIN_URL" or "ehms_owner" in v for k, v in _env(svc).items())}
    assert holders == {"migrate", "audit-maintenance"}, holders


def test_the_web_tier_runs_as_the_limited_role_and_never_bootstraps(stack):
    for name in ("backend", "celery-worker"):
        env = _env(stack[name])
        assert "ehms_app_user" in env["DATABASE_URL"] and "pgbouncer:6432" in env["DATABASE_URL"], name       # through the pooler, as the limited role
        assert "DATABASE_ADMIN_URL" not in env, name
        assert env["EHMS_SKIP_BOOTSTRAP"] == "true", name
        assert env["CELERY_TASK_ALWAYS_EAGER"] == "false", name


def test_the_pool_is_at_least_as_large_as_the_threads_one_worker_runs(stack):
    dockerfile = (DEPLOY / "backend.Dockerfile").read_text(encoding="utf-8")
    threads = int(re.search(r'"--threads",\s*"(\d+)"', dockerfile).group(1))
    assert int(_env(stack["backend"])["PG_POOL_MAX"]) >= threads              # the pool raises when empty; it does not wait
    assert int(_env(stack["backend"])["PG_POOL_MIN"]) == 1


def test_startup_is_ordered_roles_then_schema_then_policies_then_the_application(stack):
    def needs(name):
        return set((stack[name].get("depends_on") or {}))

    assert "db-roles" in needs("migrate")
    assert "migrate" in needs("db-rls")
    assert "db-rls" in needs("backend") and "db-rls" in needs("celery-worker")
    for job in ("db-roles", "migrate", "db-rls"):
        assert stack[job].get("restart") == "no", job                          # one-shot jobs, not services that restart forever
    conditions = {n: (stack["backend"]["depends_on"][n] or {}).get("condition") for n in ("db-rls",)}
    assert conditions["db-rls"] == "service_completed_successfully"


def test_the_primary_archives_wal_and_the_standby_and_backups_use_it(stack):
    command = " ".join(str(c) for c in stack["db-primary"]["command"])
    assert "archive_mode=on" in command and "archive_command=" in command and "wal_level=replica" in command
    assert any("wal_archive" in v for v in stack["db-primary"]["volumes"]) and any("wal_archive" in v for v in stack["db-backup"]["volumes"])
    assert "db-primary" in stack["db-replica"]["depends_on"]


def test_the_ai_settings_reach_the_backend(stack):
    env = _env(stack["backend"])
    for key in ("AI_REVIEW_TIMEOUT_SECONDS", "AI_MAX_CONCURRENT", "AI_BREAKER_FAILURES", "AI_BREAKER_COOLDOWN_SECONDS", "REDIS_URL", "VLLM_BASE_URL"):
        assert key in env, key


def test_pgbouncer_is_configured_as_specified():
    ini = (DEPLOY / "pgbouncer" / "pgbouncer.ini").read_text(encoding="utf-8")
    settings = dict(re.findall(r"^([a-z_]+)[ 	]*=[ 	]*(\S*)", ini, re.M))      # [ 	], not \s: an empty value must not swallow the next line
    assert settings["pool_mode"] == "transaction"
    assert (settings["max_client_conn"], settings["default_pool_size"], settings["reserve_pool_size"]) == ("1000", "25", "5")
    assert settings["auth_type"] == "scram-sha-256"


def test_nginx_limits_uploads_rates_and_does_not_trust_a_client_forwarded_for():
    conf = (DEPLOY / "nginx" / "nginx.conf").read_text(encoding="utf-8")
    common = (DEPLOY / "nginx" / "proxy_common.conf").read_text(encoding="utf-8")
    assert "client_max_body_size 64m" in conf and "client_max_body_size 200m" in conf
    assert all(f"zone={z}" in conf for z in ("api", "login", "ai"))
    assert "ssl_protocols       TLSv1.2 TLSv1.3" in conf and "Strict-Transport-Security" in conf
    assert re.search(r"proxy_set_header X-Forwarded-For\s+\$remote_addr;", common)          # overwritten, never appended to
    assert "$proxy_add_x_forwarded_for" not in conf + common
    # proxy_read_timeout may be set once per location (a duplicate stops nginx from starting)
    for block in re.split(r"\n\s*location ", conf)[1:]:
        assert len(re.findall(r"proxy_read_timeout", block.split("\n        }")[0])) <= 1


def test_shell_scripts_have_unix_line_endings():
    for path in list(DEPLOY.rglob("*.sh")) + [DEPLOY / "nginx" / "nginx.conf", COMPOSE]:
        assert b"\r" not in path.read_bytes(), f"{path.name} has CR characters; Linux containers cannot run it"


def test_the_env_template_lists_every_required_variable():
    template = (DEPLOY / ".env.prod.example").read_text(encoding="utf-8")
    required = set(re.findall(r"\$\{([A-Z_]+):\?", COMPOSE.read_text(encoding="utf-8")))
    missing = {name for name in required if not re.search(rf"^{name}=", template, re.M)}
    assert not missing, f"add to deploy/.env.prod.example: {sorted(missing)}"
