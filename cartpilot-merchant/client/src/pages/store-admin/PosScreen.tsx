import React, { useState, useEffect, useRef } from "react";
import {
  Scan,
  Search,
  Plus,
  Minus,
  Trash2,
  CheckCircle,
  CreditCard,
  Banknote,
  QrCode,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { saveOfflineSale } from "@/lib/offlineQueue";

interface CartLine {
  productId: string;
  name: string;
  brand?: string;
  ean?: string;
  pricePaise: number;
  qty: number;
  onHand: number;
}

export default function PosScreen() {
  const [storeId, setStoreId] = useState<string>("");
  const [barcodeInput, setBarcodeInput] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMode, setPaymentMode] = useState<"cash" | "upi" | "card">("cash");
  const [submitting, setSubmitting] = useState(false);

  const barcodeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const savedStoreId = localStorage.getItem("cartpilot_active_store") || "sto_indiranagar";
    setStoreId(savedStoreId);
  }, []);

  // Autofocus barcode input
  useEffect(() => {
    barcodeInputRef.current?.focus();
  }, [cart]);

  // Handle barcode scanner submission
  const handleBarcodeScan = async (e: React.FormEvent) => {
    e.preventDefault();
    const ean = barcodeInput.trim();
    if (!ean || !storeId) return;

    try {
      const res = await platformApi.posLookup(storeId, { ean });
      if (res.results && res.results.length > 0) {
        addToCart(res.results[0]);
        setBarcodeInput("");
        toast.success(`Scanned: ${res.results[0].name}`);
      } else {
        toast.error(`No product found for barcode: ${ean}`);
      }
    } catch (err: any) {
      toast.error(err.message || "Lookup failed");
    }
  };

  // Typeahead fallback search
  const handleSearch = async (query: string) => {
    setSearchQuery(query);
    if (!query.trim() || !storeId) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const res = await platformApi.posLookup(storeId, { q: query.trim() });
      setSearchResults(res.results || []);
    } catch {
      // Ignore typeahead error
    } finally {
      setSearching(false);
    }
  };

  const addToCart = (product: any) => {
    setCart((prev) => {
      const existing = prev.find((item) => item.productId === product.product_id);
      if (existing) {
        return prev.map((item) =>
          item.productId === product.product_id
            ? { ...item, qty: item.qty + 1 }
            : item
        );
      }
      return [
        ...prev,
        {
          productId: product.product_id,
          name: product.name,
          brand: product.brand,
          ean: product.ean,
          pricePaise: product.price_paise,
          qty: 1,
          onHand: product.on_hand,
        },
      ];
    });
    setSearchQuery("");
    setSearchResults([]);
    barcodeInputRef.current?.focus();
  };

  const updateQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.productId === productId) {
            const newQty = item.qty + delta;
            return newQty > 0 ? { ...item, qty: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as CartLine[]
    );
  };

  const removeLine = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.productId !== productId));
  };

  const totalPaise = cart.reduce((sum, item) => sum + item.pricePaise * item.qty, 0);
  const totalRupees = (totalPaise / 100).toFixed(2);

  // Complete Sale with Offline Sync Queue
  const handleCompleteSale = async () => {
    if (cart.length === 0 || !storeId) return;

    setSubmitting(true);
    const clientTxnId = crypto.randomUUID();
    const payload = {
      client_txn_id: clientTxnId,
      items: cart.map((item) => ({
        product_id: item.productId,
        qty: item.qty,
      })),
      payment_mode: paymentMode,
    };

    try {
      const res = await platformApi.createPosSale(storeId, payload);
      toast.success(`Sale completed! Amount: ₹${totalRupees}`, {
        description: `Txn ID: ${clientTxnId.slice(0, 8)}...`,
        icon: <CheckCircle className="h-4 w-4 text-emerald-500" />,
      });
      setCart([]);
    } catch (err: any) {
      // Offline fallback: save in IndexedDB
      console.warn("Network error during POS sale, queueing offline", err);
      try {
        await saveOfflineSale(storeId, payload);
        toast.warning(`Saved offline! Sale will sync when connection restores.`, {
          description: `Txn ID: ${clientTxnId.slice(0, 8)}...`,
        });
        setCart([]);
      } catch (idbErr) {
        toast.error("Failed to queue sale offline");
      }
    } finally {
      setSubmitting(false);
      barcodeInputRef.current?.focus();
    }
  };

  return (
    <StoreAdminLayout>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Scanner & Product Search (7 cols) */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="border-slate-200 dark:border-slate-800 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Scan className="h-4 w-4 text-emerald-600" /> Barcode Scanner & Lookup
                </span>
                <Badge variant="outline" className="text-xs font-mono">USB Scanner Ready</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Barcode scanner form */}
              <form onSubmit={handleBarcodeScan} className="flex gap-2">
                <div className="relative flex-1">
                  <Scan className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                  <Input
                    ref={barcodeInputRef}
                    placeholder="Scan EAN barcode or enter manually (e.g. 8901234000001)..."
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    className="pl-9 font-mono"
                    autoFocus
                  />
                </div>
                <Button type="submit" variant="default" className="bg-emerald-600 hover:bg-emerald-700">
                  Scan
                </Button>
              </form>

              {/* Typeahead Search Fallback */}
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Typeahead fallback: search by product name or brand..."
                  value={searchQuery}
                  onChange={(e) => handleSearch(e.target.value)}
                  className="pl-9"
                />
                {searchResults.length > 0 && (
                  <div className="absolute z-20 left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-lg max-h-60 overflow-y-auto">
                    {searchResults.map((item) => (
                      <div
                        key={item.product_id}
                        onClick={() => addToCart(item)}
                        className="px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer border-b border-slate-100 dark:border-slate-800/50 last:border-0"
                      >
                        <div>
                          <div className="font-medium text-sm text-slate-900 dark:text-slate-100">{item.name}</div>
                          <div className="text-xs text-slate-500 font-mono">EAN: {item.ean || "N/A"} • Stock: {item.on_hand}</div>
                        </div>
                        <div className="font-semibold text-emerald-600 text-sm">
                          ₹{(item.price_paise / 100).toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Quick Shortcuts */}
          <div className="bg-slate-100 dark:bg-slate-900/60 rounded-lg p-3 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>💡 USB handheld barcode scanner inputs enter automatically.</span>
            <span>Cart Pilot Web POS</span>
          </div>
        </div>

        {/* Right: POS Cart & Checkout (5 cols) */}
        <div className="lg:col-span-5">
          <Card className="border-slate-200 dark:border-slate-800 shadow-sm sticky top-20">
            <CardHeader className="pb-3 border-b border-slate-100 dark:border-slate-800">
              <CardTitle className="text-base flex items-center justify-between">
                <span>Current Sale</span>
                <Badge variant="secondary" className="font-mono text-xs">{cart.length} item{cart.length !== 1 ? "s" : ""}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              {/* Cart Table */}
              <div className="min-h-[220px] max-h-[340px] overflow-y-auto space-y-2 pr-1">
                {cart.length === 0 ? (
                  <div className="h-44 flex flex-col items-center justify-center text-slate-400 text-sm border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                    <Scan className="h-8 w-8 mb-2 opacity-50" />
                    <span>Scan item or search to start billing</span>
                  </div>
                ) : (
                  cart.map((line) => (
                    <div
                      key={line.productId}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 flex items-center justify-between text-sm"
                    >
                      <div className="flex-1 mr-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100 line-clamp-1">{line.name}</div>
                        <div className="text-xs text-slate-500">₹{(line.pricePaise / 100).toFixed(2)} each</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button variant="outline" size="sm" className="h-7 w-7 p-0" onClick={() => updateQty(line.productId, -1)}>
                          <Minus className="h-3 w-3" />
                        </Button>
                        <span className="w-6 text-center font-bold text-sm">{line.qty}</span>
                        <Button variant="outline" size="sm" className="h-7 w-7 p-0" onClick={() => updateQty(line.productId, 1)}>
                          <Plus className="h-3 w-3" />
                        </Button>
                      </div>
                      <div className="w-20 text-right font-bold text-slate-900 dark:text-white ml-2">
                        ₹{((line.pricePaise * line.qty) / 100).toFixed(2)}
                      </div>
                      <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-slate-400 hover:text-rose-600 ml-1" onClick={() => removeLine(line.productId)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))
                )}
              </div>

              {/* Total Summary */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between text-base font-semibold">
                  <span>Grand Total</span>
                  <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400">₹{totalRupees}</span>
                </div>

                {/* Payment Mode Selector */}
                <div>
                  <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 block">Payment Mode</label>
                  <div className="grid grid-cols-3 gap-2">
                    <Button
                      type="button"
                      variant={paymentMode === "cash" ? "default" : "outline"}
                      className={`gap-1.5 text-xs h-9 ${paymentMode === "cash" ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
                      onClick={() => setPaymentMode("cash")}
                    >
                      <Banknote className="h-3.5 w-3.5" /> Cash
                    </Button>
                    <Button
                      type="button"
                      variant={paymentMode === "upi" ? "default" : "outline"}
                      className={`gap-1.5 text-xs h-9 ${paymentMode === "upi" ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
                      onClick={() => setPaymentMode("upi")}
                    >
                      <QrCode className="h-3.5 w-3.5" /> UPI
                    </Button>
                    <Button
                      type="button"
                      variant={paymentMode === "card" ? "default" : "outline"}
                      className={`gap-1.5 text-xs h-9 ${paymentMode === "card" ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
                      onClick={() => setPaymentMode("card")}
                    >
                      <CreditCard className="h-3.5 w-3.5" /> Card
                    </Button>
                  </div>
                </div>

                {/* Complete Sale Button */}
                <Button
                  className="w-full h-11 text-base font-bold bg-emerald-600 hover:bg-emerald-700 shadow-md shadow-emerald-600/20"
                  disabled={cart.length === 0 || submitting}
                  onClick={handleCompleteSale}
                >
                  {submitting ? "Processing Sale..." : `Complete Sale (₹${totalRupees})`}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </StoreAdminLayout>
  );
}
