import React, { useState, useEffect } from "react";
import { AlertCircle, Trash2, ArrowRight } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { useCart } from "@/contexts/CartContext";

export function StoreConflictDialog() {
  const { clearAndAddToCart, clearAndReplaceItems } = useCart();
  const [open, setOpen] = useState(false);
  const [conflictData, setConflictData] = useState<{
    currentStore?: string;
    newStore?: string;
    store?: any;
    item?: any;
    items?: any[];
  } | null>(null);

  useEffect(() => {
    const handleConflict = (e: CustomEvent) => {
      setConflictData(e.detail);
      setOpen(true);
    };

    window.addEventListener("cartpilot-store-conflict" as any, handleConflict);
    return () => {
      window.removeEventListener("cartpilot-store-conflict" as any, handleConflict);
    };
  }, []);

  const handleConfirm = () => {
    if (!conflictData || !conflictData.store) {
      setOpen(false);
      return;
    }

    if (conflictData.items && conflictData.items.length > 0) {
      // Replaced whole basket
      clearAndReplaceItems(conflictData.store, conflictData.items);
    } else if (conflictData.item) {
      // Added single item
      clearAndAddToCart(conflictData.store, conflictData.item, 1);
    }

    setOpen(false);
    setConflictData(null);
  };

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent className="bg-white rounded-2xl max-w-md p-6">
        <AlertDialogHeader>
          <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 mb-3">
            <AlertCircle className="w-6 h-6" />
          </div>
          <AlertDialogTitle className="text-lg font-bold text-slate-900">
            Switch Store & Clear Cart?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-xs text-slate-600 space-y-2 leading-relaxed">
            <p>
              Your cart currently contains items from{" "}
              <strong className="text-slate-900 font-semibold">
                {conflictData?.currentStore || "another store"}
              </strong>
              .
            </p>
            <p>
              CartPilot orders are fulfilled from one store at a time to guarantee fastest delivery.
              Adding items from{" "}
              <strong className="text-slate-900 font-semibold">
                {conflictData?.newStore || "this store"}
              </strong>{" "}
              will clear your existing cart.
            </p>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <AlertDialogFooter className="mt-5 flex gap-2 sm:gap-0">
          <AlertDialogCancel
            onClick={() => setConflictData(null)}
            className="text-xs font-semibold rounded-lg border-slate-300 hover:bg-slate-50"
          >
            Keep Existing Cart
          </AlertDialogCancel>

          <AlertDialogAction
            onClick={handleConfirm}
            className="text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white flex items-center gap-1.5 shadow-sm"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Cart & Switch</span>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
