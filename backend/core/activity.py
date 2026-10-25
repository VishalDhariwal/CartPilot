"""
backend.core.activity: Forwarding shim to cartpilot_common.activity (Spec 17 Track C0).
"""

from cartpilot_common.activity import emit, log_activity

__all__ = ["emit", "log_activity"]
