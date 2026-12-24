"""Settings that must survive a stale or sensitive deployment environment."""

import pytest

from app.config import Settings, redact_url


@pytest.mark.parametrize(
    "configured, expected",
    [
        ("llama-3.1-8b-instant", "openai/gpt-oss-20b"),
        ("llama-3.3-70b-versatile", "openai/gpt-oss-120b"),
        ("some/other-model", "some/other-model"),
    ],
)
def test_retired_models_from_env_are_replaced(monkeypatch, configured, expected):
    monkeypatch.setenv("GROQ_MODEL", configured)
    monkeypatch.setenv("GROQ_SYNTH_MODEL", configured)
    settings = Settings(_env_file=None)
    assert settings.groq_model == expected
    assert settings.groq_synth_model == expected


@pytest.mark.parametrize(
    "url, expected",
    [
        ("redis://redis:6379/0", "redis://redis:6379/0"),
        ("rediss://default:s3cret@host.example:6379", "rediss://host.example:6379"),
        ("redis://:p@ss@host:6379/0", "redis://host:6379/0"),
    ],
)
def test_redact_url_drops_credentials(url, expected):
    assert redact_url(url) == expected
