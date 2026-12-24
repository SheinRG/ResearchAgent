"""
Auth router — register, login, Google OAuth, /me endpoint.
Also exports get_current_user and check_rate_limit for use by other routers.
"""

import hashlib
import time
import uuid
import logging
from dataclasses import dataclass

from fastapi import APIRouter, BackgroundTasks, HTTPException, Depends, Request, Response
from sqlalchemy import func, select

from app.config import get_settings
from app.models.schemas import (
    RegisterRequest,
    LoginRequest,
    GoogleAuthRequest,
    AuthResponse,
    ForgotPasswordRequest,
    ResetPasswordRequest,
    ChangePasswordRequest,
    ProfileUpdateRequest,
)
from app.models.database import User, get_session_factory
from app.services.auth import (
    hash_password,
    verify_password,
    create_token,
    validate_token,
    verify_google_token,
    create_refresh_token,
    store_refresh_token,
    validate_and_rotate_refresh_token,
    revoke_refresh_token,
    create_password_reset,
    consume_password_reset,
    set_password,
)
from app.services.anonymous import client_ip, new_anon_id, read_anon_id
from app.services.cache import get_redis
from app.services.email import email_enabled, send_password_reset

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _refresh_expiry() -> int:
    return get_settings().refresh_token_expiry_days * 86400


def _set_refresh_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    secure = settings.environment == "production"
    response.set_cookie(
        key="refresh_token",
        value=token,
        max_age=_refresh_expiry(),
        httponly=True,
        secure=secure,
        samesite="none" if secure else "lax",
        path="/api/auth",
    )


def _clear_refresh_cookie(response: Response) -> None:
    settings = get_settings()
    secure = settings.environment == "production"
    response.delete_cookie(
        key="refresh_token",
        path="/api/auth",
        secure=secure,
        samesite="none" if secure else "lax",
    )


def _user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "preferred_name": user.preferred_name or "",
        "has_password": bool(user.password_hash),
    }


async def _start_session(user: User, response: Response) -> str:
    """Issue a refresh cookie and return a new access token."""
    refresh_tok = create_refresh_token()
    await store_refresh_token(user.id, refresh_tok, _refresh_expiry())
    _set_refresh_cookie(response, refresh_tok)
    return create_token(user.id, user.email, user.name)


async def _find_user_by_email(db, email: str) -> User | None:
    """
    Look an account up by email, ignoring capitals: phone keyboards capitalise
    the first letter, and that must not read as a different person. Accounts
    created before this may differ only by case, so an exact match wins.
    """
    email = email.strip()
    result = await db.execute(
        select(User)
        .where(func.lower(User.email) == email.lower())
        .order_by((User.email == email).desc(), User.created_at)
        .limit(1)
    )
    return result.scalars().first()


async def get_current_user(request: Request) -> dict:
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid authorization header")
    token = auth_header[7:]
    payload = validate_token(token)
    if payload is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return payload


@dataclass(frozen=True)
class Principal:
    """Who is making a request — a signed-in user or a demo visitor."""

    user_id: str = ""
    email: str = ""
    name: str = ""
    is_anonymous: bool = False
    anon_id: str = ""

    @property
    def label(self) -> str:
        """Something safe to put in a log line — never a full visitor id."""
        if self.is_anonymous:
            return f"anon:{self.anon_id[:8]}" if self.anon_id else "anon"
        return self.email or self.user_id or "user"


async def get_principal(request: Request) -> Principal:
    """
    Resolve the caller, allowing logged-out demo visitors through.

    A *missing* Authorization header means a demo visitor. A *present but
    invalid* one is still a 401: someone whose access token just expired should
    get the silent-refresh path, not a quiet demotion into the demo's three-query
    allowance — that would look like the app randomly forgetting their session.
    """
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        payload = validate_token(auth_header[7:])
        if payload is None:
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        return Principal(
            user_id=payload.get("sub", ""),
            email=payload.get("email", ""),
            name=payload.get("name", ""),
        )

    if not get_settings().anonymous_demo_enabled:
        raise HTTPException(
            status_code=401, detail="Missing or invalid authorization header"
        )

    return Principal(
        is_anonymous=True,
        anon_id=read_anon_id(request) or new_anon_id(),
    )


_RATE_WINDOW_SECONDS = 3600

# Registrations are counted over a rolling day rather than an hour: signup abuse
# is a script left running, not a burst, and an hourly window of the same size
# would let it mint 24x the accounts.
_REGISTRATION_WINDOW_SECONDS = 86400

# Process-local fallback counters used only when Redis is unavailable, so a
# Redis outage bounds abuse per-instance instead of removing the limit entirely
# (each research query spends real money on Groq + Serper). Maps key ->
# (window_start_epoch, count, window_seconds). Not shared across instances —
# acceptable as a degraded mode; the single Render instance behaves the same as
# with Redis.
#
# The window rides along with each entry because two limits with different
# windows now share this dict. Pruning against a single global window would
# expire a day-long signup bucket after an hour, quietly resetting the count
# that the limit depends on.
_local_buckets: dict[str, tuple[float, int, int]] = {}


def _rate_limit_exceeded(limit: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail=f"Rate limit exceeded. Maximum {limit} queries per hour.",
    )


def _registration_limit_exceeded() -> HTTPException:
    """
    Deliberately vague, matching the 409 on a duplicate email above: neither
    response should tell a script anything about which addresses exist.
    """
    return HTTPException(
        status_code=429,
        detail="Too many accounts created from this network. Please try again later.",
    )


def _hit_local_window(key: str, window: int) -> int:
    """Bump one fixed-window counter in process memory (the Redis-down path)."""
    now = time.time()

    # Opportunistically prune expired buckets so memory can't grow unbounded.
    if len(_local_buckets) > 10_000:
        for k, (start, _, entry_window) in list(_local_buckets.items()):
            if now - start >= entry_window:
                _local_buckets.pop(k, None)

    window_start, count, _ = _local_buckets.get(key, (now, 0, window))
    if now - window_start >= window:
        window_start, count = now, 0  # window rolled over

    count += 1
    _local_buckets[key] = (window_start, count, window)
    return count


async def _hit_window(key: str, window: int) -> int:
    """
    Bump one fixed-window counter and return its new value.

    Atomic in Redis (INCR-then-read, so concurrent requests can't both see "one
    left"), with a process-local fallback when Redis is unavailable so callers
    fail closed instead of wide open.
    """
    redis = await get_redis()
    if redis is None:
        return _hit_local_window(key, window)

    try:
        # INCR first, then check the returned value — this is atomic, unlike a
        # GET-then-INCR which races under concurrency. Set the TTL only on the
        # first hit of the window (nx) so abuse can't keep pushing it forward.
        pipe = redis.pipeline()
        pipe.incr(key)
        pipe.expire(key, window, nx=True)
        results = await pipe.execute()
        return int(results[0])
    except Exception as e:
        # Redis errored mid-flight — degrade to the local limiter rather than
        # letting the request through uncounted.
        logger.warning("Window counter (redis) failed, using local fallback: %s", e)
        return _hit_local_window(key, window)


async def check_rate_limit(user_id: str) -> None:
    """Fixed-window per-user limit on research queries."""
    limit = get_settings().rate_limit_per_hour
    if await _hit_window(f"ratelimit:{user_id}", _RATE_WINDOW_SECONDS) > limit:
        raise _rate_limit_exceeded(limit)


async def check_registration_limit(ip: str) -> None:
    """
    Fixed-window per-IP limit on new accounts.

    Counts *attempts*, not successes: a script hammering /register with
    addresses that already exist is the behaviour being limited, and it never
    creates a row to count. Checked before any database work, so a blocked
    attempt costs a Redis INCR rather than a query and a bcrypt hash.
    """
    limit = get_settings().registrations_per_ip_per_day
    if limit <= 0:  # explicitly disabled
        return
    if await _hit_window(f"signup:ip:{ip}", _REGISTRATION_WINDOW_SECONDS) > limit:
        logger.warning("Registration limit hit for ip=%s (limit %d/day)", ip, limit)
        raise _registration_limit_exceeded()


@router.post("/register")
async def register(request: RegisterRequest, response: Response, http_request: Request):
    # `request` is the body model here, so the ASGI request comes in under its
    # own name. Limit first: the point is to stop the attempt before it costs a
    # database round-trip and a bcrypt hash.
    await check_registration_limit(client_ip(http_request))

    factory = get_session_factory()
    async with factory() as db:
        email = request.email.strip().lower()
        if await _find_user_by_email(db, email):
            raise HTTPException(
                status_code=409,
                detail="Couldn't create that account. If you already have one, log in or reset your password.",
            )
        user = User(
            id=str(uuid.uuid4()),
            email=email,
            name=request.name or email.split("@")[0],
            password_hash=hash_password(request.password),
        )
        db.add(user)
        await db.commit()
        token = await _start_session(user, response)
        logger.info("New user registered: %s", user.email)
        return AuthResponse(token=token, user=_user_payload(user))


@router.post("/login")
async def login(request: LoginRequest, response: Response):
    factory = get_session_factory()
    async with factory() as db:
        user = await _find_user_by_email(db, request.email)
        if (
            not user
            or not user.password_hash
            or not verify_password(request.password, user.password_hash)
        ):
            # One message for all three cases, so it cannot be used to find out
            # which addresses exist or which of them joined with Google.
            raise HTTPException(
                status_code=401,
                detail="Wrong email or password. If you joined with Google, use the Google button or reset your password to set one.",
            )
        token = await _start_session(user, response)
        logger.info("User logged in: %s", user.email)
        return AuthResponse(token=token, user=_user_payload(user))


@router.post("/google")
async def google_auth(request: GoogleAuthRequest, response: Response):
    google_info = await verify_google_token(request.credential)
    if not google_info:
        raise HTTPException(status_code=401, detail="Invalid Google credential")
    factory = get_session_factory()
    async with factory() as db:
        result = await db.execute(
            select(User).where(
                (User.google_id == google_info["google_id"]) | (User.email == google_info["email"])
            )
        )
        user = result.scalar_one_or_none()
        if user:
            if not user.google_id:
                user.google_id = google_info["google_id"]
            if google_info.get("picture"):
                user.picture = google_info["picture"]
            if google_info.get("name") and not user.name:
                user.name = google_info["name"]
            await db.commit()
        else:
            user = User(
                id=str(uuid.uuid4()),
                email=google_info["email"],
                name=google_info.get("name", google_info["email"].split("@")[0]),
                google_id=google_info["google_id"],
                picture=google_info.get("picture", ""),
            )
            db.add(user)
            await db.commit()
        token = await _start_session(user, response)
        logger.info("Google auth: %s", user.email)
        return AuthResponse(token=token, user=_user_payload(user))


_RESET_REQUESTS_PER_IP = 10
_RESET_REQUESTS_PER_EMAIL = 3
_PASSWORD_CHANGES_PER_USER = 10


async def _limit_hourly(key: str, limit: int) -> None:
    if await _hit_window(key, _RATE_WINDOW_SECONDS) > limit:
        raise HTTPException(
            status_code=429, detail="Too many attempts. Please try again in an hour."
        )


async def _deliver_reset_link(email: str) -> None:
    """Runs after the response, so timing cannot reveal whether the account exists."""
    settings = get_settings()
    try:
        async with get_session_factory()() as db:
            user = await _find_user_by_email(db, email)
        if user is None:
            return
        token = await create_password_reset(user.id)
        base = (settings.frontend_url or settings.cors_origins[0]).rstrip("/")
        # In the fragment, which browsers never send to a server, so the token
        # stays out of access logs and Referer headers.
        link = f"{base}/reset-password#token={token}"
        if email_enabled():
            await send_password_reset(user.email, link, settings.password_reset_expiry_minutes)
        elif settings.environment == "development":
            logger.info("[dev] Password reset link: %s", link)
    except Exception as e:
        logger.error("Could not issue a password reset: %s", e)


@router.post("/forgot-password")
async def forgot_password(
    request: ForgotPasswordRequest,
    http_request: Request,
    background: BackgroundTasks,
):
    """Email a reset link. The answer is the same whether or not the account exists."""
    settings = get_settings()
    has_address = bool(settings.frontend_url or settings.cors_origins)
    if not has_address or not (email_enabled() or settings.environment == "development"):
        raise HTTPException(
            status_code=503,
            detail="Reset emails aren't available yet. If you joined with Google, sign in with Google and set a password in Settings.",
        )
    await _limit_hourly(f"reset:ip:{client_ip(http_request)}", _RESET_REQUESTS_PER_IP)
    email = request.email.strip().lower()
    digest = hashlib.sha256(email.encode()).hexdigest()
    await _limit_hourly(f"reset:email:{digest}", _RESET_REQUESTS_PER_EMAIL)
    background.add_task(_deliver_reset_link, request.email)
    return {"message": "If that email has an account, a reset link is on its way."}


@router.post("/reset-password")
async def reset_password(request: ResetPasswordRequest, response: Response):
    """Spend a reset link, set the new password and sign the user in."""
    async with get_session_factory()() as db:
        user_id = await consume_password_reset(db, request.token)
        user = await db.get(User, user_id) if user_id else None
        if user is None:
            await db.commit()  # drop the row if the link had expired
            raise HTTPException(
                status_code=400,
                detail="This reset link has expired or was already used. Please request a new one.",
            )
        await set_password(db, user, request.password)
        await db.commit()
    token = await _start_session(user, response)
    logger.info("Password reset for user: %s", user.id)
    return AuthResponse(token=token, user=_user_payload(user))


@router.post("/password")
async def change_password(
    request: ChangePasswordRequest,
    response: Response,
    principal: dict = Depends(get_current_user),
):
    """
    Set or change the signed-in user's password. Accounts created through Google
    have none, so this is also how they gain email/password sign-in.
    """
    user_id = principal.get("sub", "")
    await _limit_hourly(f"password:{user_id}", _PASSWORD_CHANGES_PER_USER)
    async with get_session_factory()() as db:
        user = await db.get(User, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        if user.password_hash and not verify_password(
            request.current_password, user.password_hash
        ):
            # 400, not 401: the client treats 401 as an expired session.
            raise HTTPException(status_code=400, detail="Your current password is wrong.")
        await set_password(db, user, request.new_password)
        await db.commit()
    token = await _start_session(user, response)
    logger.info("Password changed for user: %s", user.id)
    return AuthResponse(token=token, user=_user_payload(user))


@router.get("/me")
async def get_me(user: dict = Depends(get_current_user)):
    user_id = user.get("sub", "")
    extra = {"preferred_name": ""}
    try:
        factory = get_session_factory()
        async with factory() as db:
            db_user = await db.get(User, user_id)
            if db_user:
                extra = {
                    "preferred_name": db_user.preferred_name or "",
                    "has_password": bool(db_user.password_hash),
                }
    except Exception as e:
        logger.warning("Failed to load preferred_name for %s: %s", user_id, e)
    return {
        "id": user_id,
        "email": user.get("email"),
        "name": user.get("name"),
        **extra,
    }


@router.patch("/profile")
async def update_profile(
    request: ProfileUpdateRequest,
    user: dict = Depends(get_current_user),
):
    """Update the current user's personalization settings (preferred name)."""
    user_id = user.get("sub", "")
    factory = get_session_factory()
    async with factory() as db:
        db_user = await db.get(User, user_id)
        if db_user is None:
            raise HTTPException(status_code=404, detail="User not found")
        db_user.preferred_name = request.preferred_name
        await db.commit()
        logger.info("Updated preferred_name for %s", db_user.email)
        return {
            "id": db_user.id,
            "email": db_user.email,
            "name": db_user.name,
            "preferred_name": db_user.preferred_name or "",
        }


@router.post("/refresh")
async def refresh_tokens(request: Request, response: Response):
    """
    Exchange a valid refresh token cookie for a new access token + rotated refresh token.
    The old refresh token is deleted atomically — reuse of a stolen token is detected here.
    """
    old_tok = request.cookies.get("refresh_token")
    if not old_tok:
        raise HTTPException(status_code=401, detail="No refresh token")
    result = await validate_and_rotate_refresh_token(old_tok)
    if result is None:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=401, detail="Refresh token invalid or expired")
    user_id, new_tok = result
    factory = get_session_factory()
    async with factory() as db:
        user = await db.get(User, user_id)
        if not user:
            _clear_refresh_cookie(response)
            raise HTTPException(status_code=401, detail="User not found")
    _set_refresh_cookie(response, new_tok)
    token = create_token(user.id, user.email, user.name)
    logger.info("Token refreshed for user: %s", user.email)
    return AuthResponse(token=token, user=_user_payload(user))


@router.post("/logout")
async def logout_user(request: Request, response: Response):
    """Revoke the refresh token and clear the cookie."""
    old_tok = request.cookies.get("refresh_token")
    if old_tok:
        await revoke_refresh_token(old_tok)
    _clear_refresh_cookie(response)
    return {"message": "Logged out"}


@router.get("/rate-limit")
async def get_rate_limit(user: dict = Depends(get_current_user)):
    """Return the current user's hourly query usage and remaining quota."""
    user_id = user.get("sub", "")
    settings = get_settings()
    limit = settings.rate_limit_per_hour
    redis = await get_redis()
    used = 0
    if redis:
        try:
            count = await redis.get(f"ratelimit:{user_id}")
            used = int(count) if count else 0
        except Exception:
            pass
    return {"used": used, "limit": limit, "remaining": max(0, limit - used)}
