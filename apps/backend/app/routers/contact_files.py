"""Receipts, invoices and other papers kept on a customer's or supplier's page.

The owner photographs or uploads the PDF a supplier gave them (or any paper about a customer), and finds it again on
that person's page. Files live in the database next to the business's other records, like expense receipts.
"""
import uuid
from datetime import date

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.permissions import OrgContext, require_permission
from app.models import Customer, Supplier
from app.models.money import ContactFile
from app.services.audit import record_audit_event

ALLOWED = {"image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"}
MAX_FILE = 5 * 1024 * 1024
MAX_PER_CONTACT = 2000


def _out(f: ContactFile) -> dict:
    return {"id": str(f.id), "title": f.title, "doc_date": f.doc_date.isoformat() if f.doc_date else None,
            "filename": f.filename, "content_type": f.content_type, "size": f.size,
            "created_at": f.created_at.isoformat() + "Z"}


def _make(kind: str, model, column: str, view: str, manage: str) -> APIRouter:
    router = APIRouter(prefix=f"/api/v1/{kind}s", tags=[f"{kind}s"])

    async def _contact(db: AsyncSession, ctx: OrgContext, contact_id: uuid.UUID) -> None:
        found = await db.scalar(select(model.id).where(model.id == contact_id, model.organization_id == ctx.organization_id))
        if found is None:
            raise HTTPException(404, f"{kind.title()} not found")

    async def _file(db: AsyncSession, ctx: OrgContext, file_id: uuid.UUID) -> ContactFile:
        f = await db.scalar(select(ContactFile).where(ContactFile.id == file_id,
                                                      ContactFile.organization_id == ctx.organization_id,
                                                      getattr(ContactFile, column).is_not(None)))
        if f is None:
            raise HTTPException(404, "File not found")
        return f

    @router.post("/{contact_id}/files", status_code=201)
    async def add_file(
        contact_id: uuid.UUID,
        file: UploadFile = File(...),
        title: str | None = Form(default=None, max_length=200),
        doc_date: date | None = Form(default=None),
        ctx: OrgContext = Depends(require_permission(manage)),
        db: AsyncSession = Depends(get_db),
    ):
        """Keep a photo or PDF of a receipt or invoice (up to 5 MB)."""
        await _contact(db, ctx, contact_id)
        ctype = (file.content_type or "").lower()
        if ctype not in ALLOWED:
            raise HTTPException(422, "Choose a photo (JPG, PNG) or a PDF.")
        data = await file.read(MAX_FILE + 1)
        if not data:
            raise HTTPException(422, "That file is empty. Choose it again.")
        if len(data) > MAX_FILE:
            raise HTTPException(422, "The file is too big: up to 5 MB. Take the photo again at a lower size, or save the PDF smaller.")
        count = await db.scalar(select(ContactFile.id).where(getattr(ContactFile, column) == contact_id).limit(1).offset(MAX_PER_CONTACT))
        if count is not None:
            raise HTTPException(422, f"This {kind} already has {MAX_PER_CONTACT:,} files. Delete old ones first.")
        f = ContactFile(organization_id=ctx.organization_id, **{column: contact_id},
                        title=(title or "").strip()[:200] or None, doc_date=doc_date,
                        filename=(file.filename or "receipt")[:200], content_type=ctype, size=len(data), data=data,
                        created_by=ctx.user.id)
        db.add(f)
        await db.flush()
        record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id,
                           action="contact_file.added", target_type=kind, target_id=contact_id,
                           details={"file_id": str(f.id), "size": len(data)})
        await db.commit()
        return _out(f)

    @router.get("/{contact_id}/files")
    async def list_files(
        contact_id: uuid.UUID,
        ctx: OrgContext = Depends(require_permission(view)),
        db: AsyncSession = Depends(get_db),
    ):
        await _contact(db, ctx, contact_id)
        rows = (await db.execute(
            select(ContactFile.id, ContactFile.title, ContactFile.doc_date, ContactFile.filename,
                   ContactFile.content_type, ContactFile.size, ContactFile.created_at)
            .where(ContactFile.organization_id == ctx.organization_id, getattr(ContactFile, column) == contact_id)
            .order_by(ContactFile.doc_date.desc().nulls_last(), ContactFile.created_at.desc())
        )).all()
        return {"files": [{"id": str(r.id), "title": r.title, "doc_date": r.doc_date.isoformat() if r.doc_date else None,
                           "filename": r.filename, "content_type": r.content_type, "size": r.size,
                           "created_at": r.created_at.isoformat() + "Z"} for r in rows]}

    @router.get("/files/{file_id}")
    async def get_file(
        file_id: uuid.UUID,
        ctx: OrgContext = Depends(require_permission(view)),
        db: AsyncSession = Depends(get_db),
    ):
        f = await _file(db, ctx, file_id)
        safe = f.filename.replace('"', "")
        return Response(content=f.data, media_type=f.content_type,
                        headers={"Content-Disposition": f'inline; filename="{safe}"', "Cache-Control": "private, max-age=300"})

    @router.delete("/files/{file_id}")
    async def delete_file(
        file_id: uuid.UUID,
        ctx: OrgContext = Depends(require_permission(manage)),
        db: AsyncSession = Depends(get_db),
    ):
        f = await _file(db, ctx, file_id)
        record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id,
                           action="contact_file.deleted", target_type=kind, target_id=getattr(f, column),
                           details={"file_id": str(f.id)})
        await db.delete(f)
        await db.commit()
        return {"deleted": True}

    return router


customer_router = _make("customer", Customer, "customer_id", "customers.view", "customers.manage")
supplier_router = _make("supplier", Supplier, "supplier_id", "suppliers.view", "suppliers.manage")
