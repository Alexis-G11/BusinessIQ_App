"""Request-level protections: rate limiting and security headers."""
import threading
import time
from collections import deque

from fastapi import HTTPException, Request
from starlette.middleware.base import BaseHTTPMiddleware

from app.config import settings


class SlidingWindowLimiter:
    """Simple in-process limiter: at most `limit` hits per `window` seconds per key.

    It protects a single API instance. When you run several instances, put a
    shared limiter (your host's WAF / API gateway, or Redis) in front as well.
    """

    def __init__(self, limit: int, window: float = 60.0, max_keys: int = 50_000):
        self.limit = limit
        self.window = window
        self.max_keys = max_keys
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, now: float | None = None) -> bool:
        current = time.monotonic() if now is None else now
        with self._lock:
            if len(self._hits) > self.max_keys:
                self._hits.clear()  # bounded memory under an address-spraying attack
            hits = self._hits.setdefault(key, deque())
            while hits and current - hits[0] >= self.window:
                hits.popleft()
            if len(hits) >= self.limit:
                return False
            hits.append(current)
            return True


_auth_limiter = SlidingWindowLimiter(settings.auth_rate_limit_per_minute)
_import_limiter = SlidingWindowLimiter(120)  # import batches per minute per user
_assistant_limiter = SlidingWindowLimiter(20)  # assistant messages per minute per user


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


async def auth_rate_limit(request: Request) -> None:
    """Dependency for unauthenticated auth endpoints (signup, resend, onboarding)."""
    if not _auth_limiter.allow(f"{request.url.path}:{client_ip(request)}"):
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Please wait a minute and try again.",
            headers={"Retry-After": "60"},
        )


def check_user_limit(kind: str, user_key: str) -> None:
    limiter = _import_limiter if kind == "import" else _assistant_limiter
    if not limiter.allow(f"{kind}:{user_key}"):
        raise HTTPException(
            status_code=429,
            detail="You're going a little fast. Please wait a moment and try again.",
            headers={"Retry-After": "30"},
        )


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        if request.url.path.startswith("/api/"):
            headers.setdefault("Cache-Control", "no-store")
        if settings.is_production:
            headers.setdefault("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
        return response
