"""
Outgoing account email, sent through Brevo's HTTPS API.

An HTTP API rather than SMTP because Render blocks the SMTP ports on free web
services. Optional like every other integration here: with no key configured,
``email_enabled()`` is False and callers say so instead of pretending to send.
"""

import html
import logging

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)

_BREVO_URL = "https://api.brevo.com/v3/smtp/email"


def email_enabled() -> bool:
    settings = get_settings()
    return bool(settings.brevo_api_key and settings.email_from)


async def send_password_reset(to: str, link: str, minutes: int) -> bool:
    """Send the reset link. Returns False on failure; never raises."""
    settings = get_settings()
    safe_link = html.escape(link, quote=True)
    payload = {
        "sender": {"email": settings.email_from, "name": settings.email_from_name},
        "to": [{"email": to}],
        "subject": "Reset your goon.ai password",
        "textContent": (
            "Someone asked to set a new password for your goon.ai account.\n\n"
            f"Open this link to choose one:\n{link}\n\n"
            f"It works once and expires in {minutes} minutes. If this wasn't "
            "you, ignore this email and nothing will change.\n"
        ),
        "htmlContent": (
            "<p>Someone asked to set a new password for your goon.ai account.</p>"
            f'<p><a href="{safe_link}">Choose a new password</a></p>'
            f"<p>The link works once and expires in {minutes} minutes. If this "
            "wasn't you, ignore this email and nothing will change.</p>"
        ),
    }
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.post(
                _BREVO_URL,
                headers={"api-key": settings.brevo_api_key, "accept": "application/json"},
                json=payload,
            )
        if res.status_code >= 400:
            # The body names the cause (bad key, unverified sender) and does
            # not echo the message, so it is safe to log. The link is not.
            logger.error("Reset email rejected (%s): %s", res.status_code, res.text[:300])
            return False
        return True
    except Exception as e:
        logger.error("Reset email failed: %s", type(e).__name__)
        return False
