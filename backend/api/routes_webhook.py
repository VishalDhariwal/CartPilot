from fastapi import APIRouter, Request, HTTPException
import razorpay
from backend.integrations.razorpay_client import verify_webhook_signature
from backend.engine.mandates import update_payment_mandate_status
from backend.shared.queue.service_bus import publish_event

router = APIRouter()

# In-memory deduplication set for fast idempotency check
_processed_event_ids = set()

@router.post("/razorpay")
async def razorpay_webhook(request: Request):
    body = await request.body()
    signature = request.headers.get("X-Razorpay-Signature")

    if not signature:
        raise HTTPException(status_code=400, detail="Missing signature")

    try:
        verify_webhook_signature(body.decode("utf-8"), signature)
    except razorpay.errors.SignatureVerificationError:
        print("⚠️ Webhook signature verification failed!")
        raise HTTPException(status_code=400, detail="Invalid signature")
    except Exception as e:
        print(f"⚠️ Error verifying signature: {e}")
        raise HTTPException(status_code=400, detail="Error verifying signature")

    payload = await request.json()
    event = payload.get("event")
    # Razorpay sends a unique id per event in the X-Razorpay-Event-Id header; use it for dedupe.
    # Fallback (header missing): event + the entity id, so two different payments never collide.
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

    # Durable Provider Event Idempotency Check using processed_webhooks (§9.4)
    from backend.core.db import transaction
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO processed_webhooks (provider, event_id)
                VALUES ('razorpay', %s)
                ON CONFLICT (provider, event_id) DO NOTHING
                RETURNING event_id;
                """,
                (event_id,),
            )
            inserted = cur.fetchone()
            if not inserted:
                print(f"ℹ️ Duplicate webhook event ignored: {event_id}")
                return {"status": "ok", "detail": "idempotent_duplicate"}

    # Durable Service Bus Event Enqueue
    publish_event("webhook-events", {
        "event_type": event,
        "event_id": event_id,
        "payload": payload
    })

    if event in ["payment.captured", "payment.failed", "payment_link.paid", "order.paid"]:
        payment_entity = payload.get('payload', {}).get('payment', {}).get('entity', {})
        plink_entity = payload.get('payload', {}).get('payment_link', {}).get('entity', {})
        
        order_id = payment_entity.get('order_id')
        notes = payment_entity.get('notes', {}) or plink_entity.get('notes', {})
        custom_order_id = notes.get('order_id')
        cart_id = notes.get('cart_id') or plink_entity.get('reference_id')
        payment_id = payment_entity.get('id')
        
        target_order_id = custom_order_id or order_id

        # Route platform orders (ord_...) to platform orders service (§9.4)
        if target_order_id and str(target_order_id).startswith("ord_"):
            if event in ["payment.captured", "payment_link.paid", "order.paid"]:
                from backend.orders.service import handle_payment_captured
                with transaction(bypass_rls=True) as conn:
                    handle_payment_captured(
                        conn,
                        razorpay_order_id=order_id or target_order_id,
                        payment_id=payment_id or f"pay_{event_id}",
                        custom_order_id=target_order_id,
                    )
                return {"status": "ok", "processed": "platform_order_captured"}
            elif event == "payment.failed":
                from backend.orders.service import handle_payment_failed
                with transaction(bypass_rls=True) as conn:
                    handle_payment_failed(
                        conn,
                        razorpay_order_id=order_id or target_order_id,
                        payment_id=payment_id,
                        error_desc=payment_entity.get('error_description', 'Payment failed'),
                        custom_order_id=target_order_id,
                    )
                return {"status": "ok", "processed": "platform_order_failed"}

        if event in ["payment.captured", "payment_link.paid", "order.paid"]:
            print(f"✅ Webhook Event: {event} for order {target_order_id} / cart {cart_id}")
            publish_event("order-paid", {
                "event_type": "order.paid",
                "order_id": target_order_id,
                "cart_id": cart_id,
                "payment_id": payment_id,
                "amount_paise": payment_entity.get("amount", 0)
            })
            update_payment_mandate_status(
                razorpay_order_id=target_order_id,
                cart_id=cart_id,
                status="succeeded",
                payment_id=payment_id
            )
            
        elif event == "payment.failed":
            failure_reason = payment_entity.get('error_description', 'Payment failed')
            print(f"❌ Webhook Event: payment.failed for order {target_order_id} / cart {cart_id} - Reason: {failure_reason}")
            
            from backend.agents.recovery_agent import analyze_failure
            recovery_data = analyze_failure(failure_reason)
            recommendation = recovery_data["recommendation"]
            
            update_payment_mandate_status(
                razorpay_order_id=target_order_id,
                cart_id=cart_id,
                status="failed",
                failure_reason=failure_reason,
                payment_id=payment_id,
                recovery_action=recommendation
            )

    elif event in ["refund.processed", "refund.created", "refund.failed", "refund.speed_changed"]:
        refund_entity = payload.get('payload', {}).get('refund', {}).get('entity', {})
        refund_id = refund_entity.get('id')
        print(f"🔄 Webhook Event: {event} for refund {refund_id}")
        
        from backend.engine.resolution_engine import settle_refund_webhook
        settle_refund_webhook(
            razorpay_refund_id=refund_id,
            event_type=event,
            refund_entity=refund_entity
        )

    return {"status": "ok"}
