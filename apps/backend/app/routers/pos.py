"""Fast product finding for the till: best sellers and recent items first, categories, word-by-word search
that also forgives spelling mistakes, and the details that tell similar products apart."""
import difflib
import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.product import Product, ProductCategory
from app.models.sales import Sale, SaleItem
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today

router = APIRouter(prefix="/api/v1/pos", tags=["pos"])


def _out(p: Product, cat: str | None, sold: int | None = None) -> dict:
    return {"id": str(p.id), "name": p.name, "sku": p.sku, "barcode": p.barcode, "unit": p.unit,
            "category": cat, "category_id": str(p.category_id) if p.category_id else None,
            "selling_price_cents": int(p.selling_price_cents or 0), "price_currency": p.price_currency,
            "stock_quantity": int(p.stock_quantity or 0), "description": p.description, "sold_30": sold}


@router.get("/products")
async def pos_products(
    q: str | None = Query(default=None, max_length=100),
    category_id: uuid.UUID | None = None,
    mode: str = Query(default="search", pattern="^(search|top|recent)$"),
    limit: int = Query(default=40, ge=1, le=200),
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    org = ctx.organization_id
    base = (select(Product, ProductCategory.name).outerjoin(ProductCategory, ProductCategory.id == Product.category_id)
            .where(Product.organization_id == org, Product.is_active.is_(True)))
    if category_id:
        base = base.where(Product.category_id == category_id)

    if mode in ("top", "recent") and not (q and q.strip()):
        today = await business_today(db, org)
        recent_sales = and_(Sale.organization_id == org, Sale.status == "completed",
                            Sale.sale_date >= today - timedelta(days=30))
        if mode == "top":
            ranked = (select(SaleItem.product_id, func.sum(SaleItem.quantity).label("n"))
                      .join(Sale, Sale.id == SaleItem.sale_id).where(recent_sales)
                      .group_by(SaleItem.product_id).subquery())
            rows = (await db.execute(base.add_columns(ranked.c.n).join(ranked, ranked.c.product_id == Product.id)
                                     .order_by(ranked.c.n.desc()).limit(limit))).all()
            return {"items": [_out(p, c, int(n)) for p, c, n in rows]}
        last = (select(SaleItem.product_id, func.max(Sale.created_at).label("at"))
                .join(Sale, Sale.id == SaleItem.sale_id).where(recent_sales)
                .group_by(SaleItem.product_id).subquery())
        rows = (await db.execute(base.join(last, last.c.product_id == Product.id)
                                 .order_by(last.c.at.desc()).limit(limit))).all()
        return {"items": [_out(p, c) for p, c in rows]}

    words = [w for w in (q or "").lower().split() if w]
    stmt = base
    for w in words:   # every word must appear somewhere: "bread 1kg" finds "Bread white 1kg"
        like = f"%{w}%"
        stmt = stmt.where(or_(Product.name.ilike(like), Product.sku.ilike(like), Product.barcode.ilike(like),
                              ProductCategory.name.ilike(like), Product.description.ilike(like)))
    rows = (await db.execute(stmt.order_by(func.length(Product.name), Product.name).limit(limit))).all()
    if rows or not words or len(" ".join(words)) < 3:
        return {"items": [_out(p, c) for p, c in rows], "close": False}

    # Nothing matched exactly: look for names that are close, to forgive spelling ("suger" finds "Sugar").
    names = (await db.execute(select(Product.id, Product.name).where(
        Product.organization_id == org, Product.is_active.is_(True)).limit(20000))).all()
    text = " ".join(words)

    def score(name: str) -> float:
        n = name.lower()
        parts = n.split()
        word_scores = [max((difflib.SequenceMatcher(None, w, p).ratio() for p in parts), default=0) for w in words]
        return min(word_scores) if word_scores else difflib.SequenceMatcher(None, text, n).ratio()

    best = sorted(((score(n), i) for i, n in names), reverse=True)[:limit]
    ids = [i for s, i in best if s >= 0.72]
    if not ids:
        return {"items": [], "close": True}
    found = {p.id: (p, c) for p, c in (await db.execute(base.where(Product.id.in_(ids)))).all()}
    return {"items": [_out(*found[i]) for i in ids if i in found], "close": True}


@router.get("/categories")
async def pos_categories(
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    rows = (await db.execute(
        select(ProductCategory.id, ProductCategory.name, func.count(Product.id))
        .join(Product, and_(Product.category_id == ProductCategory.id, Product.is_active.is_(True)))
        .where(ProductCategory.organization_id == ctx.organization_id)
        .group_by(ProductCategory.id, ProductCategory.name).order_by(ProductCategory.name))).all()
    return {"items": [{"id": str(i), "name": n, "count": int(c)} for i, n, c in rows]}
