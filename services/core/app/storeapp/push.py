import json
import logging
import os
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id

logger = logging.getLogger("cartpilot.push")
router = APIRouter(tags=["Push Notifications"])


class PushSubscriptionRequest(BaseModel):
    endpoint: str = Field(..., min_length=10)
    p256dh: str = Field(..., min_length=5)
    auth: str = Field(..., min_length=5)
    user_agent: Optional[str] = None


class PushUnsubscribeRequest(BaseModel):
    endpoint: str = Field(..., min_length=10)


@router.get("/api/push/vapid-public-key")
def get_vapid_public_key():
    """Returns VAPID public key for Web Push if configured in environment."""
    key = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
    return {"public_key": key if key else None}


@router.post("/api/stores/{store_id}/push/subscribe")
def subscribe_push(
    req: PushSubscriptionRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Subscribes the device to order push notifications for this store."""
    sub_id = new_id("push")
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO push_subscriptions (
                    id, tenant_id, store_id, user_id, endpoint, p256dh, auth, user_agent, created_at, disabled_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now(), NULL)
                ON CONFLICT (endpoint) DO UPDATE SET
                    tenant_id = EXCLUDED.tenant_id,
                    store_id = EXCLUDED.store_id,
                    user_id = EXCLUDED.user_id,
                    p256dh = EXCLUDED.p256dh,
                    auth = EXCLUDED.auth,
                    user_agent = EXCLUDED.user_agent,
                    disabled_at = NULL;
                """,
                (
                    sub_id,
                    store_ctx.tenant_id,
                    store_id,
                    store_ctx.staff.user_id,
                    req.endpoint,
                    req.p256dh,
                    req.auth,
                    req.user_agent,
                ),
            )
    return {"ok": True, "message": "Subscribed to order notifications"}


@router.delete("/api/stores/{store_id}/push/subscribe")
def unsubscribe_push(
    req: PushUnsubscribeRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Disables the device push subscription."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE push_subscriptions
                SET disabled_at = now()
                WHERE endpoint = %s AND store_id = %s;
                """,
                (req.endpoint, store_id),
            )
    return {"ok": True, "message": "Unsubscribed"}


def send_store_push_notification(store_id: str, title: str, body: str, url: str = "/store-admin/orders?tab=new") -> int:
    """
    Sends Web Push to all active subscriptions of the store.
    No-op if VAPID keys are unset. Never throws to caller.
    """
    vapid_private_key = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
    vapid_public_key = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
    vapid_subject = os.environ.get("VAPID_SUBJECT", "mailto:admin@cartpilot.internal").strip()

    if not vapid_private_key or not vapid_public_key:
        return 0

    try:
        from pywebpush import webpush, WebPushException
    except ImportError:
        logger.debug("pywebpush not installed. Skipping web push delivery.")
        return 0

    # Read active subscriptions
    from cartpilot_common.db import system_transaction

    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, endpoint, p256dh, auth
                FROM push_subscriptions
                WHERE store_id = %s AND disabled_at IS NULL;
                """,
                (store_id,),
            )
            subs = cur.fetchall()

    if not subs:
        return 0

    payload_str = json.dumps({"title": title, "body": body, "url": url})
    sent_count = 0
    endpoints_to_disable = []
    endpoints_ok = []

    for sub in subs:
        sub_info = {
            "endpoint": sub["endpoint"],
            "keys": {
                "p256dh": sub["p256dh"],
                "auth": sub["auth"],
            },
        }
        try:
            webpush(
                subscription_info=sub_info,
                data=payload_str,
                vapid_private_key=vapid_private_key,
                vapid_claims={"sub": vapid_subject},
            )
            sent_count += 1
            endpoints_ok.append(sub["endpoint"])
        except WebPushException as ex:
            logger.warning(f"WebPush failed for {sub['id']}: {ex}")
            # If 404 or 410 Gone, unsubscribe
            response_code = getattr(ex.response, "status_code", None) if hasattr(ex, "response") else None
            if response_code in (404, 410):
                endpoints_to_disable.append(sub["endpoint"])
        except Exception as e:
            logger.warning(f"Unexpected WebPush error for {sub['id']}: {e}")

    if endpoints_to_disable or endpoints_ok:
        try:
            with system_transaction() as conn:
                with conn.cursor() as cur:
                    if endpoints_to_disable:
                        cur.execute(
                            "UPDATE push_subscriptions SET disabled_at = now() WHERE endpoint = ANY(%s);",
                            (endpoints_to_disable,),
                        )
                    if endpoints_ok:
                        cur.execute(
                            "UPDATE push_subscriptions SET last_ok_at = now() WHERE endpoint = ANY(%s);",
                            (endpoints_ok,),
                        )
        except Exception as e:
            logger.error(f"Failed to update push subscription statuses: {e}")

    return sent_count
