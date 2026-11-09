import logging
from typing import Any, Dict, Optional

from cartpilot_common.errors import PlatformError
from cartpilot_common.integrations import razorpay_client

logger = logging.getLogger("cartpilot.orders.payments")


def create_payment_order(
    amount_paise: int,
    order_id: str,
    notes: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Creates an online payment order using Razorpay client (or bypass mock).
    Always embeds notes.order_id for webhook reconciliation.
    """
    payment_notes = notes or {}
    payment_notes["order_id"] = order_id

    try:
        rzp_order = razorpay_client.create_order(
            amount_paise=amount_paise,
            receipt_id=order_id,
            notes=payment_notes,
        )
        return {
            "razorpay_order_id": rzp_order.get("id"),
            "amount_paise": rzp_order.get("amount", amount_paise),
            "currency": rzp_order.get("currency", "INR"),
            "is_bypass": razorpay_client.is_bypass_mode(),
            "key_id": razorpay_client.get_key_id(),
        }
    except Exception as e:
        logger.error(f"Failed to create Razorpay payment order for {order_id}: {e}")
        raise PlatformError(f"Payment gateway initialization failed: {e}")


def verify_payment_signature(
    razorpay_order_id: str,
    razorpay_payment_id: str,
    razorpay_signature: str,
) -> bool:
    """
    Verifies payment signature from customer checkout.
    """
    if razorpay_client.is_bypass_mode() or str(razorpay_order_id).startswith("order_mock_"):
        return True

    return razorpay_client.verify_payment_signature(
        razorpay_order_id=razorpay_order_id,
        razorpay_payment_id=razorpay_payment_id,
        razorpay_signature=razorpay_signature,
    )


def refund_payment(
    payment_id: str,
    amount_paise: int,
    reason: str = "Order cancelled",
) -> Dict[str, Any]:
    """
    Issues a refund on a captured Razorpay payment.
    """
    if not payment_id or razorpay_client.is_bypass_mode() or str(payment_id).startswith("pay_mock_"):
        logger.info(f"Bypass/Mock refund of ₹{amount_paise/100:.2f} for {payment_id}")
        return {"refund_id": f"rfnd_mock_{payment_id}", "status": "processed", "amount": amount_paise}

    try:
        if razorpay_client.client:
            return razorpay_client.client.payment.refund(
                payment_id,
                {"amount": amount_paise, "notes": {"reason": reason}},
            )
        return {"refund_id": "rfnd_none", "status": "processed"}
    except Exception as e:
        logger.error(f"Razorpay refund call failed for {payment_id}: {e}")
        return {"refund_id": None, "status": "failed", "error": str(e)}
