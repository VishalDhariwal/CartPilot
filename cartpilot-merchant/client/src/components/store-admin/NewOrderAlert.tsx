import React from "react";

interface NewOrderAlertProps {
  compact?: boolean;
}

export function NewOrderAlert({ compact = false }: NewOrderAlertProps) {
  // Disabled as per user request (no red banner at top of pages)
  return null;
}
