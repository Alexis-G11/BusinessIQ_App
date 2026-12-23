import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request

from app.plans import plan_guard
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import AsyncSessionLocal, engine, get_db
from app.services.business_data import purge_loop
from app.routers import (
    analytics,
    monitor,
    assistant,
    audit,
    auth,
    billing,
    business_data,
    currencies,
    bookkeeping,
    categories,
    customers,
    expenses,
    feedback,
    inventory,
    memberships,
    organizations,
    payments,
    products,
    purchases,
    reports,
    sales,
    suppliers,
    whatsapp,
    stock,
    documents,
)
from app.routers import health as business_health
from app.routers import contact_balances, contact_files, pos
from app.routers import report_docs
from app.routers import money as money_router
from app.routers import owed
from app.security import SecurityHeadersMiddleware

logging.basicConfig(
    level=logging.INFO if settings.is_production else logging.DEBUG,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
# Low-level HTTP libraries log request headers (including API keys) at DEBUG.
# Keep them quiet in every environment so secrets never reach the terminal or log files.
for _noisy in ("httpcore", "hpack", "h2", "httpx", "urllib3", "asyncio", "watchfiles", "multipart"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)
logger = logging.getLogger("businessiq")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting BusinessIQ API (%s)", settings.environment)
    # Businesses whose 7-day deletion grace period is over are removed in the background.
    purge_task = asyncio.create_task(purge_loop(AsyncSessionLocal))
    yield
    purge_task.cancel()
    await engine.dispose()  # close database connections cleanly on shutdown


app = FastAPI(
    title="BusinessIQ API",
    version="0.1.0",
    lifespan=lifespan,
    # Hide the interactive docs in production so the API surface isn't advertised.
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None,
    openapi_url=None if settings.is_production else "/openapi.json",
)

app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,  # we use Bearer tokens in a header, not cookies
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Organization-Id", "Idempotency-Key"],
)


from fastapi.exceptions import RequestValidationError
from app.validation_errors import validation_error_handler

app.add_exception_handler(RequestValidationError, validation_error_handler)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    # Log the full error for us; give the caller nothing that leaks internals.
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    from app.services.monitor import record_problem

    route = getattr(request.scope.get("route"), "path", None) or request.url.path
    await record_problem(
        "server", f"{request.method} {route}", type(exc).__name__, str(exc),
        organization_id=request.headers.get("x-organization-id"),
    )
    response = JSONResponse(status_code=500, content={"detail": "Internal server error"})
    # Server errors bypass the CORS middleware; without this header the browser
    # hides the real error and only says "Failed to fetch".
    origin = request.headers.get("origin")
    if origin and origin in settings.cors_origin_list:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
    return response


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/v1/config")
async def public_config():
    """Non-secret switches the app needs before sign-in."""
    return {
        "billing_enabled": settings.billing_enabled,
        "require_phone_verification": settings.require_phone_verification,
        "trial_days": settings.trial_days,
        "assistant_enabled": bool(settings.anthropic_api_key),
    }


@app.get("/health/db")
async def health_db(db: AsyncSession = Depends(get_db)):
    await db.execute(text("select 1"))
    return {"status": "ok"}


# Every business route lives under /api/v1. Add new routers here, one line each.
# Routers with plan-locked features: plan_guard refuses calls outside the business's plan (app/plans.py).
app.include_router(auth.router)
app.include_router(products.router)
app.include_router(categories.router)
app.include_router(contact_balances.router, dependencies=[Depends(plan_guard)])  # before /customers/{id}
app.include_router(pos.router, dependencies=[Depends(plan_guard)])
app.include_router(contact_files.customer_router, dependencies=[Depends(plan_guard)])
app.include_router(customers.router, dependencies=[Depends(plan_guard)])
app.include_router(contact_files.supplier_router, dependencies=[Depends(plan_guard)])
app.include_router(suppliers.router, dependencies=[Depends(plan_guard)])
app.include_router(inventory.router)
app.include_router(sales.router, dependencies=[Depends(plan_guard)])
app.include_router(bookkeeping.router)
app.include_router(payments.router, dependencies=[Depends(plan_guard)])
app.include_router(purchases.router, dependencies=[Depends(plan_guard)])
app.include_router(expenses.router)
app.include_router(organizations.router)
app.include_router(reports.router, dependencies=[Depends(plan_guard)])
app.include_router(memberships.router)
app.include_router(audit.router, dependencies=[Depends(plan_guard)])
app.include_router(analytics.router, dependencies=[Depends(plan_guard)])
app.include_router(assistant.router, dependencies=[Depends(plan_guard)])
app.include_router(billing.router)
app.include_router(feedback.router)
app.include_router(documents.router, dependencies=[Depends(plan_guard)])
app.include_router(monitor.router)
# Not behind plan_guard: Meta's webhook has no signed-in user. The plan is checked per message.
app.include_router(whatsapp.router)
app.include_router(stock.router, dependencies=[Depends(plan_guard)])
app.include_router(stock.cron_router)
app.include_router(business_health.router, dependencies=[Depends(plan_guard)])
app.include_router(report_docs.router, dependencies=[Depends(plan_guard)])
app.include_router(money_router.router)
app.include_router(owed.router, dependencies=[Depends(plan_guard)])
app.include_router(business_data.router)
app.include_router(currencies.router, dependencies=[Depends(plan_guard)])
