"""
Tests for password reset and password change (routers.auth).

What is worth pinning is what an attacker would look for:
  1. Asking for a link says the same thing for every address, and does the
     account lookup only after responding.
  2. The link's host comes from configuration, never from the request.
  3. The token is single-purpose: hashed at rest, and never logged once a real
     email provider or a production environment is involved.
  4. An existing password cannot be replaced without knowing it.

Database access is faked; no live Postgres, Redis or email.
"""

import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

import app.routers.auth as auth
from app.config import Settings
from app.models.schemas import ChangePasswordRequest, ResetPasswordRequest
from app.services.auth import hash_password

NEUTRAL = "If that email has an account, a reset link is on its way."


class _FakeDb:
    def __init__(self, user=None):
        self.user = user
        self.commits = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def get(self, model, key):
        return self.user

    async def commit(self):
        self.commits += 1


def _user(password=None):
    return SimpleNamespace(
        id="u1", email="a@example.com", name="A", preferred_name="",
        password_hash=hash_password(password) if password else None,
    )


def _settings(**over):
    base = dict(
        environment="production", brevo_api_key="k", email_from="noreply@example.com",
        frontend_url="https://goon.example", cors_origins=["https://other.example"],
    )
    return Settings(_env_file=None, **{**base, **over})


@pytest.fixture
def env():
    """The auth router with its collaborators faked."""
    auth._local_buckets.clear()
    settings = _settings()
    db = _FakeDb()
    mocks = SimpleNamespace(
        settings=settings, db=db,
        find=AsyncMock(return_value=None),
        create=AsyncMock(return_value="tok-123"),
        send=AsyncMock(return_value=True),
        set_password=AsyncMock(),
        consume=AsyncMock(return_value=None),
    )
    app = FastAPI()
    app.include_router(auth.router)
    app.dependency_overrides[auth.get_current_user] = lambda: {"sub": "u1"}
    mocks.client = lambda: httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )
    with patch.object(auth, "get_settings", lambda: mocks.settings), \
         patch("app.services.email.get_settings", lambda: mocks.settings), \
         patch.object(auth, "get_redis", AsyncMock(return_value=None)), \
         patch.object(auth, "get_session_factory", lambda: (lambda: db)), \
         patch.object(auth, "_find_user_by_email", mocks.find), \
         patch.object(auth, "create_password_reset", mocks.create), \
         patch.object(auth, "send_password_reset", mocks.send), \
         patch.object(auth, "set_password", mocks.set_password), \
         patch.object(auth, "consume_password_reset", mocks.consume), \
         patch.object(auth, "_start_session", AsyncMock(return_value="jwt")):
        yield mocks
    auth._local_buckets.clear()


async def _post(env, path, body, **kw):
    async with env.client() as client:
        return await client.post(f"/api/auth/{path}", json=body, **kw)


@pytest.mark.asyncio
async def test_same_answer_whether_or_not_the_account_exists(env):
    missing = await _post(env, "forgot-password", {"email": "no@example.com"})
    env.send.assert_not_awaited()

    env.find.return_value = _user()
    found = await _post(env, "forgot-password", {"email": "a@example.com"})
    env.send.assert_awaited_once()

    assert missing.status_code == found.status_code == 200
    assert missing.json() == found.json() == {"message": NEUTRAL}


@pytest.mark.asyncio
async def test_link_host_ignores_the_request(env):
    env.find.return_value = _user()
    await _post(
        env, "forgot-password", {"email": "a@example.com"},
        headers={"Origin": "https://evil.example", "Host": "evil.example"},
    )
    to, link, _ = env.send.await_args.args
    assert to == "a@example.com"
    # In the fragment, so it never reaches a server log.
    assert link == "https://goon.example/reset-password#token=tok-123"


@pytest.mark.asyncio
async def test_unconfigured_email_says_so_and_issues_nothing(env):
    env.settings = _settings(brevo_api_key="")
    res = await _post(env, "forgot-password", {"email": "a@example.com"})
    assert res.status_code == 503
    env.create.assert_not_awaited()


@pytest.mark.asyncio
async def test_link_is_logged_only_in_unconfigured_development(env, caplog):
    env.find.return_value = _user()
    with caplog.at_level(logging.INFO):
        await _post(env, "forgot-password", {"email": "a@example.com"})
        assert "tok-123" not in caplog.text
        env.settings = _settings(environment="development", brevo_api_key="")
        await _post(env, "forgot-password", {"email": "a@example.com"})
        assert "tok-123" in caplog.text


@pytest.mark.asyncio
async def test_requests_are_limited_per_address(env):
    for _ in range(auth._RESET_REQUESTS_PER_EMAIL):
        assert (await _post(env, "forgot-password", {"email": "a@example.com"})).status_code == 200
    # Changing the capitals must not buy a fresh allowance.
    assert (await _post(env, "forgot-password", {"email": "A@Example.com"})).status_code == 429
    assert (await _post(env, "forgot-password", {"email": "b@example.com"})).status_code == 200


@pytest.mark.asyncio
async def test_bad_reset_token_changes_nothing(env):
    res = await _post(env, "reset-password", {"token": "x" * 43, "password": "NewPass123"})
    assert res.status_code == 400
    env.set_password.assert_not_awaited()


@pytest.mark.asyncio
async def test_existing_password_must_be_known(env):
    env.db.user = _user("OldPass123")
    body = {"new_password": "NewPass123"}
    assert (await _post(env, "password", body)).status_code == 400
    assert (await _post(env, "password", {**body, "current_password": "Nope12345"})).status_code == 400
    env.set_password.assert_not_awaited()

    ok = await _post(env, "password", {**body, "current_password": "OldPass123"})
    assert ok.status_code == 200
    env.set_password.assert_awaited_once()


@pytest.mark.asyncio
async def test_google_account_can_set_a_first_password(env):
    env.db.user = _user()
    assert (await _post(env, "password", {"new_password": "NewPass123"})).status_code == 200
    env.set_password.assert_awaited_once()


@pytest.mark.parametrize("weak", ["Sh0rt", "nouppercase1", "NoNumbersHere"])
def test_password_policy_applies_everywhere(weak):
    with pytest.raises(ValidationError):
        ResetPasswordRequest(token="x" * 43, password=weak)
    with pytest.raises(ValidationError):
        ChangePasswordRequest(new_password=weak)
