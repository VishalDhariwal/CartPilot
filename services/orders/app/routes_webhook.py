import logging
from fastapi import APIRouter, HTTPException, Request
import razorpay
from cartpilot_common.db import system_transaction
from cartpilot_common.integrations.razorpay_client import verify_webhook_signature
from services.orders.app.service import handle_payment_captured, handle_payment_failed

logger = logging.getLogger("cartpilot.orders.webhook")

router = APIRouter(tags=["Payment Webhooks"])


@router.post("/webhook/razorpay")
@router.post("/webhook")
@router.post("/api/payments/webhook")
async def razorpay_webhook(request: Request):
    """
    Razorpay payment webhook handler with durable deduplication via orders.processed_webhooks (Spec 17 §2.1, §5).
    """
    body = await request.body()
    signature = request.headers.get("X-Razorpay-Signature")

    if not signature:
        # Check if running in bypass mode
        from cartpilot_common.integrations import razorpay_client
        if not razorpay_client.is_bypass_mode():
            raise HTTPException(status_code=400, detail="Missing signature")
    else:
        try:
            verify_webhook_signature(body.decode("utf-8"), signature)
        except razorpay.errors.SignatureVerificationError:
            logger.warning("Webhook signature verification failed")
            raise HTTPException(status_code=400, detail="Invalid signature")
        except Exception as e:
            logger.error(f"Error verifying webhook signature: {e}")
            raise HTTPException(status_code=400, detail="Error verifying signature")

    payload = await request.json()
    event = payload.get("event")

    # Deduplication key from header or payload
    event_id = request.headers.get("X-Razorpay-Event-Id")
    if not event_id:
        _ent = payload.get("payload", {})
        _entity_id = (
            _ent.get("payment", {}).get("entity", {}).get("id")
            or _ent.get("refund", {}).get("entity", {}).get("id")
            or _ent.get("payment_link", {}).get("entity", {}).get("id")
            or _ent.get("order", {}).get("entity", {}).get("id")
            or ""
        )
        event_id = f"{event}_{_entity_id}_{payload.get('created_at', '')}"

    # Durable Provider Event Idempotency Check using orders.processed_webhooks
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO orders.processed_webhooks (provider, event_id, received_at)
                VALUES ('razorpay', %s, now())
                ON CONFLICT (provider, event_id) DO NOTHING
                RETURNING event_id;
                """,
                (event_id,),
            )
            inserted = cur.fetchone()
            if not inserted:
                logger.info(f"Duplicate webhook event ignored: {event_id}")
                return {"status": "ok", "detail": "idempotent_duplicate"}

    if event in ("payment.captured", "payment_link.paid", "order.paid"):
        payment_entity = payload.get("payload", {}).get("payment", {}).get("entity", {})
        plink_entity = payload.get("payload", {}).get("payment_link", {}).get("entity", {})

        order_id = payment_entity.get("order_id")
        notes = payment_entity.get("notes", {}) or plink_entity.get("notes", {})
        custom_order_id = notes.get("order_id")
        payment_id = payment_entity.get("id")

        target_order_id = custom_order_id or order_id
        if target_order_id:
            with system_transaction() as conn:
                res = handle_payment_captured(
                    conn,
                    razorpay_order_id=order_id or target_order_id,
                    payment_id=payment_id or f"pay_{event_id}",
                    custom_order_id=target_order_id,
                )
            return {"status": "ok", "processed": "payment_captured", "result": res}

    elif event == "payment.failed":
        payment_entity = payload.get("payload", {}).get("payment", {}).get("entity", {})
        order_id = payment_entity.get("order_id")
        notes = payment_entity.get("notes", {})
        custom_order_id = notes.get("order_id")
        payment_id = payment_entity.get("id")
        error_desc = payment_entity.get("error_description", "Payment failed")

        target_order_id = custom_order_id or order_id
        if target_order_id:
            with system_transaction() as conn:
                handle_payment_failed(
                    conn,
                    razorpay_order_id=order_id or target_order_id,
                    payment_id=payment_id,
                    error_desc=error_desc,
                    custom_order_id=target_order_id,
                )
            return {"status": "ok", "processed": "payment_failed"}

    return {"status": "ok"}
