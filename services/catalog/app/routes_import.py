"""
services.catalog.app.routes_import
Catalog CSV/XLSX Import Endpoints (Spec 17 §5, Track C2)
"""

import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Query, Response, UploadFile
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from services.catalog.app.import_service import (
    commit_import_job,
    get_csv_template,
    parse_and_match_csv,
    resolve_import_rows,
)

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Catalog Import"])


class ResolveRowItem(BaseModel):
    row_id: str
    action: str = Field(..., pattern=r"^(accept_suggestion|create_new|skip)$")
    product_id: Optional[str] = None


class ResolveImportRowsRequest(BaseModel):
    resolutions: List[ResolveRowItem]


@router.get("/import/template")
def download_import_template(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns standard CSV template for catalog import."""
    csv_content = get_csv_template()
    return Response(
        content=csv_content,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=catalog_import_template.csv"},
    )


@router.post("/import/csv")
async def upload_catalog_csv(
    file: UploadFile = File(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Uploads and parses a CSV catalog file.
    Validates, matches with master catalog, and creates an import_jobs record.
    """
    if not file.filename.lower().endswith(".csv"):
        raise PlatformError("Only .csv files are supported", code="INVALID_FILE_TYPE")

    content = await file.read()
    try:
        csv_text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            csv_text = content.decode("latin-1")
        except Exception:
            raise PlatformError("Unable to decode CSV file. Please upload a UTF-8 encoded file.", code="DECODE_ERROR")

    job_id = new_id("job")
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (
                    id, tenant_id, store_id, source, filename, status, total_rows, summary,
                    created_at, updated_at
                ) VALUES (%s, %s, %s, 'csv_upload', %s, 'parsing', 0, '{}'::jsonb, now(), now());
                """,
                (job_id, store_ctx.tenant_id, store_id, file.filename or "uploaded.csv"),
            )

        summary = parse_and_match_csv(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            job_id=job_id,
            csv_text=csv_text,
        )

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE import_jobs
                SET status = 'awaiting_review', updated_at = now()
                WHERE id = %s
                RETURNING *;
                """,
                (job_id,),
            )
            job_record = cur.fetchone()

    job_data = dict(job_record) if job_record else {"id": job_id, "status": "awaiting_review", "summary": summary}
    return {"job_id": job_id, "summary": summary, "status": "awaiting_review", "job": job_data}


@router.get("/import/jobs/{job_id}")
def get_import_job(
    job_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns import job status and summary."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM import_jobs WHERE id = %s AND store_id = %s;",
                (job_id, store_id),
            )
            job = cur.fetchone()
            if not job:
                raise NotFoundError("Import job not found")
            return dict(job)


@router.get("/import/jobs/{job_id}/rows")
def list_import_job_rows(
    job_id: str = Path(...),
    store_id: str = Path(...),
    status: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns paginated rows for an import job with matching suggestions."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            query = "SELECT * FROM import_rows WHERE job_id = %s"
            params: List[Any] = [job_id]
            if status:
                query += " AND status = %s"
                params.append(status)
            query += " ORDER BY row_no ASC LIMIT %s OFFSET %s;"
            params.extend([limit, offset])

            cur.execute(query, tuple(params))
            rows = cur.fetchall()

            cur.execute("SELECT count(*) as total FROM import_rows WHERE job_id = %s;", (job_id,))
            total = cur.fetchone()["total"]

            return {"total": total, "limit": limit, "offset": offset, "rows": [dict(r) for r in rows]}


@router.post("/import/jobs/{job_id}/resolve")
def resolve_job_rows(
    req: ResolveImportRowsRequest,
    job_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Applies resolution decisions (accept_suggestion, create_new, skip) to import rows."""
    resolutions_list = [r.dict() for r in req.resolutions]
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        res = resolve_import_rows(conn, job_id=job_id, resolutions=resolutions_list)
    return {"status": "ok", "updated": res["updated"]}


@router.post("/import/jobs/{job_id}/commit")
def commit_job(
    job_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Commits valid and resolved rows of an import job into catalog.
    Emits catalog events for inventory opening stock and marketplace updates.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        result = commit_import_job(
            conn,
            job_id=job_id,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            user_id=store_ctx.user_id,
        )

        actor = store_ctx.user_name or "Staff"
        summary = result.get("summary") or {}
        p_count = summary.get("created_products", 0)
        log_activity(
            conn,
            store_ctx,
            action="import_commit",
            summary=f"{actor} committed import job '{result.get('filename')}' ({p_count} products added)",
            entity_type="import_job",
            entity_id=job_id,
        )

    return {"status": "committed", "job": result}
