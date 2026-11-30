import os
import subprocess
import time

import structlog
import pytest
import requests

from .conftest import API_PREFIX

curr_dir = os.path.dirname(os.path.realpath(__file__))

logger: structlog.stdlib.BoundLogger = structlog.get_logger(__name__)

# Every three minutes
SCHEDULE = "*/3 * * * *"

# Pull address to echo server running on host from CI env var.
# If not set, default to host.docker.internal (for local testing with
# Docker Desktop).
ECHO_SERVER_URL = (
    os.environ.get("ECHO_SERVER_HOST_URL", "http://host.docker.internal:18080")
    + "/rl-index.html"
)


@pytest.fixture(scope="session")
def echo_server():
    logger.info("echo_server_starting", unstructured_message="Echo server starting")
    p = subprocess.Popen(["python3", os.path.join(curr_dir, "echo_server.py")])
    logger.info("echo_server_started", unstructured_message="Echo server started")
    time.sleep(1)
    yield p
    time.sleep(10)
    logger.info(
        "echo_server_terminating", unstructured_message="Echo server terminating"
    )
    p.terminate()
    logger.info("echo_server_terminated", unstructured_message="Echo server terminated")


@pytest.fixture(scope="session")
def rl_config_id(admin_auth_headers, default_org_id, echo_server):
    # Start crawl
    crawl_data = {
        "runNow": False,
        "schedule": SCHEDULE,
        "name": "Rate Limited Scheduled crawl",
        "config": {
            "seeds": [{"url": ECHO_SERVER_URL}],
            "scopeType": "prefix",
        },
    }
    r = requests.post(
        f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/",
        headers=admin_auth_headers,
        json=crawl_data,
    )
    data = r.json()
    return data["id"]


def test_server(echo_server):
    r = requests.get("http://localhost:18080/rl-index.html")
    assert r.status_code == 200

    r = requests.get("http://localhost:18080/rl.html")
    assert r.status_code == 429


@pytest.mark.timeout(600)
def test_rate_limited_scheduled_crawl(
    admin_auth_headers, default_org_id, rl_config_id, echo_server
):
    # Ensure workflow exists with correct schedule, no crawls yet
    r = requests.get(
        f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/{rl_config_id}",
        headers=admin_auth_headers,
    )
    assert r.status_code == 200
    data = r.json()

    assert data["schedule"] == SCHEDULE
    assert data["crawlCount"] == 0
    assert data["crawlAttemptCount"] == 0

    # Wait until a crawl completes (up to 20 minutes)
    attempts = 0
    max_attempts = 120

    while True:
        attempts += 1

        if attempts > max_attempts:
            break

        r = requests.get(
            f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/{rl_config_id}",
            headers=admin_auth_headers,
        )
        assert r.status_code == 200
        data = r.json()

        if data.get("lastCrawlId") and data.get("lastCrawlState") in (
            "failed",
            "stopped_for_next_scheduled_crawl",
        ):
            break

        time.sleep(10)

    # Recheck workflow stats
    r = requests.get(
        f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/{rl_config_id}",
        headers=admin_auth_headers,
    )
    assert r.status_code == 200
    data = r.json()

    assert data["schedule"] == SCHEDULE

    assert data["crawlCount"] == 1
    assert data["crawlAttemptCount"] >= 1

    assert data["lastCrawlState"] == "stopped_for_next_scheduled_crawl"


def test_ensure_crawl_started(admin_auth_headers, default_org_id, rl_config_id):
    # Wait until next scheduled crawl starts
    attempts = 0
    max_attempts = 120

    while True:
        attempts += 1

        if attempts > max_attempts:
            break

        r = requests.get(
            f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/{rl_config_id}",
            headers=admin_auth_headers,
        )
        assert r.status_code == 200
        data = r.json()

        last_crawl_state = data.get("lastCrawlState")

        if last_crawl_state in ("failed", "stopped_for_next_scheduled_crawl"):
            time.sleep(10)
        else:
            break

    # Recheck workflow stats
    r = requests.get(
        f"{API_PREFIX}/orgs/{default_org_id}/crawlconfigs/{rl_config_id}",
        headers=admin_auth_headers,
    )
    assert r.status_code == 200
    data = r.json()

    assert data["crawlAttemptCount"] >= 2
