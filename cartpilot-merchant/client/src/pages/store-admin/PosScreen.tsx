import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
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
  Scale,
  IndianRupee,
  Share2,
  Printer,
  Sparkles,
  ShoppingBag,
  ArrowRight,
  X,
  History,
  AlertTriangle,
  Undo2,
  Mic,
  MicOff,
  Volume2,
  Radio,
  ListPlus,
} from "lucide-react";
import QRCode from "qrcode";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { saveOfflineSale, getFailedSales, retryFailedSale, removePendingSale, type QueuedSale } from "@/lib/offlineQueue";
import { amountLineTotal, formatQty, lineTotal, roundToRupee, rupees } from "@/lib/pricing";
import { NewOrderAlert } from "@/components/store-admin/NewOrderAlert";

interface HeldBill {
  id: string;
  heldAt: string;
  cart: CartLine[];
  discountRupees: string;
  paymentMode: "cash" | "upi" | "card";
  estimatedTotalPaise: number;
}

interface CartLine {
  lineId: string;
  productId: string;
  name: string;
  brand?: string;
  ean?: string;
  sku?: string;
  unit: string;
  priceUnitQty: number;
  pricePaise: number;
  priceOverridden?: boolean;
  qty: number;
  lineTotalPaise: number;
  enteredAs?: "qty" | "weight" | "amount" | "scale";
  requestedAmountPaise?: number;
  onHand: number;
}

interface ServerBill {
  sig: string;
  lines: Array<{ line_no: number; unit_price_paise: number; qty: number; line_total_paise: number; discount_paise: number }>;
  items_total_paise: number;
  discount_paise: number;
  round_off_paise: number;
  total_paise: number;
}

interface CompletedSale {
  txnId: string;
  offline: boolean;
  paymentMode: string;
  lines: Array<{ name: string; sku?: string; qty: number; unit: string; line_total_paise: number }>;
  itemsTotalPaise: number;
  discountPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  needsReview?: boolean;
  soldAt: string;
}

const DEFAULT_QUICK_WEIGHTS = [250, 500, 1000, 2000];
const newLineId = () => crypto.randomUUID();
const cartSig = (cart: CartLine[], discountPaise: number) =>
  JSON.stringify([
    discountPaise,
    cart.map((l) => [l.productId, l.qty, l.enteredAs, l.requestedAmountPaise, l.priceOverridden ? l.pricePaise : null]),
  ]);

function toSaleItems(cart: CartLine[], snapshotPrices: boolean) {
  return cart.map((l) => ({
    product_id: l.productId,
    qty: l.enteredAs === "amount" ? undefined : l.qty,
    entered_as: l.enteredAs || "qty",
    requested_amount_paise: l.enteredAs === "amount" ? l.requestedAmountPaise : undefined,
    price_override: !!l.priceOverridden,
    // Live bills send a price only for a manager's override; offline bills keep the price used at the counter.
    unit_price_paise: l.priceOverridden || snapshotPrices ? l.pricePaise : undefined,
  }));
}

export default function PosScreen() {
  const [storeId, setStoreId] = useState<string>("");
  const [storeConfig, setStoreConfig] = useState<{
    store_name?: string;
    name?: string;
    address?: string;
    phone?: string;
    gstin?: string;
    upi_vpa: string | null;
    upi_payee_name?: string;
    max_staff_discount_paise: number;
    print_sku_on_receipt?: boolean;
    settings?: Record<string, any>;
    role?: string;
  }>({ upi_vpa: null, max_staff_discount_paise: 500 });
  const isManager = storeConfig.role === "owner" || storeConfig.role === "manager";

  // Scanner & Search
  const [barcodeInput, setBarcodeInput] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);

  // Voice Recognition (Speech-to-Cart) State
  const [isListening, setIsListening] = useState<boolean>(false);
  const [speechTranscript, setSpeechTranscript] = useState<string>("");
  const [interimTranscript, setInterimTranscript] = useState<string>("");
  const [speechLanguage, setSpeechLanguage] = useState<"en-IN" | "hi-IN">("en-IN");
  const [voiceParsedItems, setVoiceParsedItems] = useState<
    Array<{ name: string; qty: number; unit?: string; priceRupees: number; timestamp: string }>
  >([]);
  const [voiceInputText, setVoiceInputText] = useState<string>("");
  const [isProcessingVoice, setIsProcessingVoice] = useState<boolean>(false);
  const recognitionRef = useRef<any>(null);

  // Bill
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountRupees, setDiscountRupees] = useState<string>("");
  const [paymentMode, setPaymentMode] = useState<"cash" | "upi" | "card">("cash");
  const [submitting, setSubmitting] = useState(false);
  const [quote, setQuote] = useState<ServerBill | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteOffline, setQuoteOffline] = useState(false);

  // Cash / UPI
  const [tenderedAmount, setTenderedAmount] = useState<string>("");
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string>("");
  const [upiConfirmed, setUpiConfirmed] = useState(false);
  const [upiRef, setUpiRef] = useState("");

  // Loose goods dialog
  const [weighingProduct, setWeighingProduct] = useState<any | null>(null);
  const [weighingTab, setWeighingTab] = useState<"weight" | "amount">("weight");
  const [customWeightGrams, setCustomWeightGrams] = useState<string>("1000");
  const [targetAmountRupees, setTargetAmountRupees] = useState<string>("50");

  // After-sale, recent bills, returns, failed offline bills
  const [lastCompletedSale, setLastCompletedSale] = useState<CompletedSale | null>(null);
  const [customerPhone, setCustomerPhone] = useState<string>("");
  const [showRecent, setShowRecent] = useState(false);
  const [recentSales, setRecentSales] = useState<any[]>([]);
  const [returnSale, setReturnSale] = useState<any | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState("");
  const [returnRefundMode, setReturnRefundMode] = useState<"cash" | "upi" | "card" | "none">("cash");
  const [returnRestock, setReturnRestock] = useState(true);
  const [returnBusy, setReturnBusy] = useState(false);
  const [failedSales, setFailedSales] = useState<QueuedSale[]>([]);
  const [showFailed, setShowFailed] = useState(false);

  // Held bills state
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  const [showHeldBills, setShowHeldBills] = useState(false);

  // Discount approval state
  const [waitingDiscountApproval, setWaitingDiscountApproval] = useState(false);
  const [discountApprovalId, setDiscountApprovalId] = useState<string | null>(null);

  const barcodeInputRef = useRef<HTMLInputElement>(null);

  const loadHeldBills = useCallback((sId: string) => {
    try {
      const raw = localStorage.getItem(`cartpilot_held_bills:${sId}`);
      if (raw) setHeldBills(JSON.parse(raw));
      else setHeldBills([]);
    } catch {
      setHeldBills([]);
    }
  }, []);

  useEffect(() => {
    const savedStoreId = localStorage.getItem("cartpilot_active_store") || "";
    setStoreId(savedStoreId);
    if (savedStoreId) {
      loadStoreConfig(savedStoreId);
      refreshFailed(savedStoreId);
      loadHeldBills(savedStoreId);
      if (new URLSearchParams(window.location.search).get("failed") === "1") setShowFailed(true);
    }
  }, [loadHeldBills]);

  const handleHoldBill = () => {
    if (cart.length === 0 || !storeId) return;
    try {
      const raw = localStorage.getItem(`cartpilot_held_bills:${storeId}`);
      let current: HeldBill[] = raw ? JSON.parse(raw) : [];
      if (current.length >= 5) {
        current.shift();
        toast.warning("Oldest held bill dropped (maximum 5 bills held)");
      }
      const newHeld: HeldBill = {
        id: crypto.randomUUID(),
        heldAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        cart: [...cart],
        discountRupees,
        paymentMode,
        estimatedTotalPaise: billTotal,
      };
      current.push(newHeld);
      localStorage.setItem(`cartpilot_held_bills:${storeId}`, JSON.stringify(current));
      setHeldBills(current);
      resetBill();
      toast.success("Bill put on hold");
    } catch {
      toast.error("Could not hold bill");
    }
  };

  const handleResumeHeldBill = (b: HeldBill) => {
    setCart(b.cart);
    setDiscountRupees(b.discountRupees);
    setPaymentMode(b.paymentMode);
    handleDeleteHeldBill(b.id);
    setShowHeldBills(false);
    toast.success("Resumed held bill");
  };

  const handleDeleteHeldBill = (id: string) => {
    if (!storeId) return;
    try {
      const updated = heldBills.filter((b) => b.id !== id);
      localStorage.setItem(`cartpilot_held_bills:${storeId}`, JSON.stringify(updated));
      setHeldBills(updated);
    } catch {}
  };

  const handleAskDiscountApproval = async () => {
    if (!storeId || discountPaise <= 0) return;
    try {
      setWaitingDiscountApproval(true);
      const req = await platformApi.createApprovalRequest(storeId, {
        kind: "discount_over_limit",
        amount_paise: discountPaise,
        payload: {
          cart_sig: sig,
          discount_paise: discountPaise,
          items_count: cart.length,
        },
      });
      toast.info("Approval requested from owner. Waiting for decision...");
      const reqId = req.id;

      const timer = setInterval(async () => {
        try {
          const check = await platformApi.getApprovalRequest(storeId, reqId);
          if (check.status === "approved") {
            clearInterval(timer);
            setWaitingDiscountApproval(false);
            setDiscountApprovalId(reqId);
            toast.success("Discount approved by owner!");
          } else if (check.status === "rejected") {
            clearInterval(timer);
            setWaitingDiscountApproval(false);
            toast.error(
              check.decision_note
                ? `Discount rejected: ${check.decision_note}`
                : "Discount rejected by owner"
            );
          } else if (check.status === "expired") {
            clearInterval(timer);
            setWaitingDiscountApproval(false);
            toast.error("Approval request expired");
          }
        } catch {}
      }, 5000);
    } catch (err: any) {
      setWaitingDiscountApproval(false);
      toast.error(err.message || "Could not create approval request");
    }
  };

  const loadStoreConfig = async (sId: string) => {
    try {
      setStoreConfig(await platformApi.posGetConfig(sId));
    } catch {
      /* keep safe defaults: no UPI QR without a configured UPI ID */
    }
  };

  const refreshFailed = async (sId: string) => {
    try {
      setFailedSales(await getFailedSales(sId));
    } catch {
      setFailedSales([]);
    }
  };

  // Clean up speech recognition on component unmount
  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
    };
  }, []);

  // Voice Billing - Process spoken phrase into cart items on the fly
  const processSpokenPhrase = async (rawPhrase: string) => {
    const text = rawPhrase.trim();
    if (!text || !storeId) return;

    setIsProcessingVoice(true);

    // Normalize connectors into commas: "parle g 20 wale aur dettol sabun and 2 ltr amul taja milk"
    const cleanedText = text
      .replace(/\s+(?:aur|and|plus|phir|then|also)\s+/gi, ", ")
      .replace(/[\n\r]+/g, ", ");

    const rawSegments = cleanedText
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1);

    const addedItems: Array<{ name: string; qty: number; unit?: string; priceRupees: number; timestamp: string }> = [];

    for (const segment of rawSegments) {
      try {
        // 1. Detect target price / variant (e.g. "20 wale", "10 wala", "50 rupaye ka")
        let priceHint: number | null = null;
        const priceMatch = segment.match(/(\d+)\s*(?:wale|wala|wali|rupaye|rs|ka|wali)/i);
        if (priceMatch) {
          priceHint = parseInt(priceMatch[1], 10);
        }

        // 2. Detect quantity and unit (e.g., "2 ltr", "500 g", "3 packet", "do packet", "ek")
        let qty = 1;
        let unitDetected: string | null = null;

        const wordNumberMap: Record<string, number> = {
          ek: 1,
          one: 1,
          do: 2,
          two: 2,
          teen: 3,
          three: 3,
          char: 4,
          chaar: 4,
          four: 4,
          paanch: 5,
          panch: 5,
          five: 5,
          che: 6,
          chhah: 6,
          six: 6,
          saat: 7,
          seven: 7,
          aath: 8,
          eight: 8,
          nau: 9,
          nine: 9,
          das: 10,
          ten: 10,
          aadha: 0.5,
          half: 0.5,
        };

        const qtyUnitRegex = /\b(\d+(?:\.\d+)?)\s*(kg|kilo|g|gram|gm|ltr|liter|litre|l|packet|pkt|pc|pcs|bottle|can|box|bar|pouch)\b/i;
        const qtyUnitMatch = segment.match(qtyUnitRegex);

        let strippedSegment = segment;

        if (qtyUnitMatch) {
          qty = parseFloat(qtyUnitMatch[1]);
          unitDetected = qtyUnitMatch[2].toLowerCase();
          strippedSegment = strippedSegment.replace(qtyUnitMatch[0], " ");
        } else {
          const numMatch = segment.match(/\b(\d+)\b/);
          if (numMatch) {
            const val = parseInt(numMatch[1], 10);
            if (!priceHint || val !== priceHint) {
              qty = val;
              strippedSegment = strippedSegment.replace(numMatch[0], " ");
            }
          } else {
            for (const [w, n] of Object.entries(wordNumberMap)) {
              const r = new RegExp(`\\b${w}\\b`, "i");
              if (r.test(strippedSegment)) {
                qty = n;
                strippedSegment = strippedSegment.replace(r, " ");
                break;
              }
            }
          }
        }

        // Clean up colloquial fillers
        let queryTerm = strippedSegment
          .replace(/\b(?:packet|pkt|wale|wala|wali|ka|de\s*do|chahiye|bhaiya|dena|lo|please|item)\b/gi, " ")
          .replace(/\s+/g, " ")
          .trim();

        // Common Indian grocery spoken normalizations
        queryTerm = queryTerm
          .replace(/\bbiscut\b/gi, "biscuit")
          .replace(/\bsabun\b/gi, "soap")
          .replace(/\bdoodh\b/gi, "milk")
          .replace(/\btaja\b/gi, "taaza")
          .replace(/\bcheeni\b/gi, "sugar")
          .replace(/\bnamak\b/gi, "salt")
          .replace(/\bchawal\b/gi, "rice")
          .replace(/\bata\b/gi, "atta")
          .replace(/\baloo\b/gi, "potato")
          .replace(/\bpyaaz\b/gi, "onion")
          .replace(/\btel\b/gi, "oil");

        if (!queryTerm) continue;

        // 3. Query catalog using existing posLookup
        const res = await platformApi.posLookup(storeId, { q: queryTerm });
        const results = res.results || [];

        if (results.length > 0) {
          let best = results[0];
          if (priceHint != null) {
            const targetPaise = priceHint * 100;
            let closest = results[0];
            let minDiff = Math.abs((closest.price_paise || closest.mrp_paise || 0) - targetPaise);
            for (const p of results) {
              const diff = Math.abs((p.price_paise || p.mrp_paise || 0) - targetPaise);
              if (diff < minDiff) {
                minDiff = diff;
                closest = p;
              }
            }
            best = closest;
          }

          // 4. Add product to cart
          if (best.unit && best.unit !== "piece") {
            // Loose goods
            let weightGrams = qty * 1000;
            if (unitDetected === "g" || unitDetected === "gm" || unitDetected === "gram") {
              weightGrams = qty;
            }
            const price = best.price_paise;
            const unitQty = best.price_unit_qty || 1000;
            const lineTotalPaise = lineTotal(weightGrams, price, unitQty);

            setCart((prev) => [
              ...prev,
              {
                lineId: newLineId(),
                productId: best.product_id,
                name: best.name,
                brand: best.brand,
                ean: best.ean,
                sku: best.store_sku || best.sku,
                unit: best.unit || "g",
                priceUnitQty: unitQty,
                pricePaise: price,
                qty: weightGrams,
                lineTotalPaise,
                enteredAs: "weight",
                onHand: best.on_hand,
              },
            ]);

            addedItems.push({
              name: best.name,
              qty: weightGrams,
              unit: "g",
              priceRupees: Math.round(lineTotalPaise / 100),
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            });
          } else {
            // Packaged item
            const itemQty = Math.max(1, Math.round(qty));
            setCart((prev) => {
              const existing = prev.find((l) => l.productId === best.product_id && l.unit === "piece" && !l.priceOverridden);
              if (existing) {
                return prev.map((l) =>
                  l.lineId === existing.lineId
                    ? {
                        ...l,
                        qty: l.qty + itemQty,
                        lineTotalPaise: lineTotal(l.qty + itemQty, l.pricePaise, 1),
                      }
                    : l
                );
              }
              return [
                ...prev,
                {
                  lineId: newLineId(),
                  productId: best.product_id,
                  name: best.name,
                  brand: best.brand,
                  ean: best.ean,
                  sku: best.store_sku || best.sku,
                  unit: "piece",
                  priceUnitQty: 1,
                  pricePaise: best.price_paise,
                  qty: itemQty,
                  lineTotalPaise: best.price_paise * itemQty,
                  enteredAs: "qty",
                  onHand: best.on_hand,
                },
              ];
            });

            addedItems.push({
              name: best.name,
              qty: itemQty,
              unit: "pc",
              priceRupees: Math.round((best.price_paise * itemQty) / 100),
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            });
          }
        } else {
          toast.warning(`Could not find item matching: "${queryTerm}"`);
        }
      } catch (err: any) {
        console.error("Voice recognition lookup error:", err);
      }
    }

    if (addedItems.length > 0) {
      setVoiceParsedItems((prev) => [...addedItems, ...prev].slice(0, 8));
      toast.success(
        `Added ${addedItems.length} item${addedItems.length > 1 ? "s" : ""} via voice to cart!`
      );
    }

    setIsProcessingVoice(false);
  };

  // Toggle continuous speech recognition
  const toggleListening = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("Your browser does not support the Web Speech API. You can type/paste spoken items in the box below.");
      return;
    }

    if (isListening) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
      setIsListening(false);
      return;
    }

    try {
      const recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = speechLanguage;

      recognition.onstart = () => {
        setIsListening(true);
        setInterimTranscript("");
        toast.info("Voice Billing active! Start speaking items freely...");
      };

      recognition.onresult = (event: any) => {
        let interim = "";
        let final = "";

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const chunk = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            final += chunk;
          } else {
            interim += chunk;
          }
        }

        setInterimTranscript(interim);

        if (final.trim()) {
          setSpeechTranscript((prev) => (prev ? `${prev}, ${final.trim()}` : final.trim()));
          processSpokenPhrase(final.trim());
          setInterimTranscript("");
        }
      };

      recognition.onerror = (event: any) => {
        console.warn("Speech recognition error:", event.error);
        if (event.error === "not-allowed") {
          toast.error("Microphone access denied. Please allow microphone permissions in your browser.");
          setIsListening(false);
        }
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err: any) {
      console.error("Could not start speech recognition:", err);
      toast.error("Could not activate microphone: " + (err.message || String(err)));
      setIsListening(false);
    }
  };

  useEffect(() => {
    barcodeInputRef.current?.focus();
  }, [cart.length]);

  const handleBarcodeScan = async (e: React.FormEvent) => {
    e.preventDefault();
    const ean = barcodeInput.trim();
    if (!ean || !storeId) return;
    try {
      const res = await platformApi.posLookup(storeId, { ean });
      if (res.results && res.results.length > 0) {
        handleProductSelection(res.results[0]);
        setBarcodeInput("");
      } else {
        toast.error(`No product with barcode ${ean} in this store`);
      }
    } catch (err: any) {
      toast.error(err.status ? err.message : "No internet. Pick the item from the grid instead.");
    }
  };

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
      /* ignore */
    } finally {
      setSearching(false);
    }
  };

  const handleProductSelection = (product: any) => {
    setSearchQuery("");
    setSearchResults([]);
    if (product.unit && product.unit !== "piece") {
      setWeighingProduct(product);
      const presets: number[] = Array.isArray(product.quick_weights) && product.quick_weights.length ? product.quick_weights : DEFAULT_QUICK_WEIGHTS;
      setCustomWeightGrams(String(presets.includes(1000) ? 1000 : presets[0]));
      setTargetAmountRupees("50");
      setWeighingTab("weight");
    } else {
      addPackToCart(product);
    }
  };

  const addPackToCart = (product: any) => {
    setCart((prev) => {
      const existing = prev.find((l) => l.productId === product.product_id && l.unit === "piece" && !l.priceOverridden);
      if (existing) {
        return prev.map((l) =>
          l.lineId === existing.lineId ? { ...l, qty: l.qty + 1, lineTotalPaise: lineTotal(l.qty + 1, l.pricePaise, 1) } : l
        );
      }
      return [
        ...prev,
        {
          lineId: newLineId(),
          productId: product.product_id,
          name: product.name,
          brand: product.brand,
          ean: product.ean,
          sku: product.store_sku || product.sku,
          unit: "piece",
          priceUnitQty: 1,
          pricePaise: product.price_paise,
          qty: 1,
          lineTotalPaise: product.price_paise,
          enteredAs: "qty",
          onHand: product.on_hand,
        },
      ];
    });
    barcodeInputRef.current?.focus();
  };

  // Loose goods: every weighing is its own line ("1 kg atta… aur 500 g" = two lines, both counted).
  const handleAddLooseItem = () => {
    if (!weighingProduct) return;
    const price = weighingProduct.price_paise;
    const unitQty = weighingProduct.price_unit_qty || 1000;
    let qty: number;
    let total: number;
    let enteredAs: "weight" | "amount" = "weight";
    let requested: number | undefined;

    if (weighingTab === "amount") {
      const r = Math.round((parseFloat(targetAmountRupees) || 0) * 100);
      if (r <= 0) return toast.error("Enter the amount the customer asked for");
      const res = amountLineTotal(r, price, unitQty);
      if (res.qty <= 0) return toast.error("That amount buys less than 1 g");
      qty = res.qty;
      total = res.total;
      enteredAs = "amount";
      requested = r;
    } else {
      qty = parseInt(customWeightGrams, 10) || 0;
      if (qty <= 0) return toast.error("Enter the weight in grams");
      total = lineTotal(qty, price, unitQty);
    }

    setCart((prev) => [
      ...prev,
      {
        lineId: newLineId(),
        productId: weighingProduct.product_id,
        name: weighingProduct.name,
        brand: weighingProduct.brand,
        ean: weighingProduct.ean,
        sku: weighingProduct.store_sku || weighingProduct.sku,
        unit: weighingProduct.unit || "g",
        priceUnitQty: unitQty,
        pricePaise: price,
        qty,
        lineTotalPaise: total,
        enteredAs,
        requestedAmountPaise: requested,
        onHand: weighingProduct.on_hand,
      },
    ]);
    setWeighingProduct(null);
    barcodeInputRef.current?.focus();
  };

  const updateCartLineQty = (lineId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((l) => {
          if (l.lineId !== lineId) return l;
          if (l.unit !== "piece") {
            const grams = l.qty + delta * 50; // ±50 g fine-tuning after weighing
            if (grams <= 0) return null;
            return { ...l, qty: grams, lineTotalPaise: lineTotal(grams, l.pricePaise, l.priceUnitQty), enteredAs: "weight" as const, requestedAmountPaise: undefined };
          }
          const q = l.qty + delta;
          if (q <= 0) return null;
          return { ...l, qty: q, lineTotalPaise: lineTotal(q, l.pricePaise, 1) };
        })
        .filter(Boolean) as CartLine[]
    );
  };

  const removeLine = (lineId: string) => setCart((prev) => prev.filter((l) => l.lineId !== lineId));

  // ---- Totals: the server's quote when online; the same formulas locally when offline
  const discountPaise = Math.max(0, Math.round((parseFloat(discountRupees) || 0) * 100));
  const localItemsTotal = cart.reduce((s, l) => s + l.lineTotalPaise, 0);
  const localNet = Math.max(0, localItemsTotal - Math.min(discountPaise, localItemsTotal));
  const sig = useMemo(() => cartSig(cart, discountPaise), [cart, discountPaise]);
  const quoteValid = !!quote && quote.sig === sig;
  const billItemsTotal = quoteValid ? quote!.items_total_paise : localItemsTotal;
  const billDiscount = quoteValid ? quote!.discount_paise : Math.min(discountPaise, localItemsTotal);
  const billTotal = quoteValid ? quote!.total_paise : roundToRupee(localNet);
  const billRoundOff = quoteValid ? quote!.round_off_paise : roundToRupee(localNet) - localNet;
  const billReady = cart.length > 0 && (quoteValid || quoteOffline) && !quoteError;

  useEffect(() => {
    if (!storeId || cart.length === 0) {
      setQuote(null);
      setQuoteError(null);
      return;
    }
    const mySig = sig;
    const t = setTimeout(async () => {
      try {
        const res = await platformApi.posQuote(storeId, { items: toSaleItems(cart, false), discount_paise: discountPaise });
        setQuote({ sig: mySig, ...res });
        setQuoteError(null);
        setQuoteOffline(false);
        // Show the server's per-line amounts (today's prices) on the bill.
        setCart((prev) =>
          cartSig(prev, discountPaise) !== mySig
            ? prev
            : prev.map((l, i) => {
                const sl = res.lines?.[i];
                return sl ? { ...l, pricePaise: sl.unit_price_paise, qty: sl.qty, lineTotalPaise: sl.line_total_paise } : l;
              })
        );
      } catch (err: any) {
        if (err?.status) {
          setQuoteError(err.message || "This bill can't be completed");
          setQuoteOffline(false);
        } else {
          setQuoteOffline(true); // no internet: bill is worked out locally and queued
          setQuoteError(null);
        }
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, storeId]);

  useEffect(() => {
    setUpiConfirmed(false);
    setUpiRef("");
  }, [billTotal, paymentMode]);

  const tenderedPaise = Math.round((parseFloat(tenderedAmount) || 0) * 100);
  const changeDuePaise = tenderedPaise > 0 ? Math.max(0, tenderedPaise - billTotal) : 0;

  // UPI QR only for the owner's own UPI ID, with the exact bill amount
  useEffect(() => {
    if (paymentMode === "upi" && billTotal > 0 && storeConfig.upi_vpa) {
      const payee = storeConfig.upi_payee_name || storeConfig.store_name || "Store";
      const upiUri = `upi://pay?pa=${encodeURIComponent(storeConfig.upi_vpa)}&pn=${encodeURIComponent(payee)}&am=${(billTotal / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent("Bill")}`;
      QRCode.toDataURL(upiUri, { width: 240, margin: 1 })
        .then(setQrCodeDataUrl)
        .catch(() => setQrCodeDataUrl(""));
    } else {
      setQrCodeDataUrl("");
    }
  }, [paymentMode, billTotal, storeConfig]);

  const resetBill = () => {
    setCart([]);
    setDiscountRupees("");
    setTenderedAmount("");
    setUpiConfirmed(false);
    setUpiRef("");
    setQuote(null);
    setDiscountApprovalId(null);
    setWaitingDiscountApproval(false);
  };

  const handleCompleteSale = async () => {
    if (cart.length === 0 || !storeId || submitting) return;
    if (paymentMode === "upi" && !storeConfig.upi_vpa) return toast.error("Add your UPI ID in Settings first");
    if (paymentMode === "upi" && !upiConfirmed) return toast.error("Confirm the UPI payment arrived first");

    setSubmitting(true);
    const clientTxnId = crypto.randomUUID();
    const base = {
      client_txn_id: clientTxnId,
      payment_mode: paymentMode,
      discount_paise: billDiscount,
      approval_id: discountApprovalId || undefined,
      upi_confirmed: paymentMode === "upi" ? upiConfirmed : false,
      payment_ref: paymentMode === "upi" ? upiRef.trim() || undefined : undefined,
    };

    try {
      const res = await platformApi.createPosSale(storeId, {
        ...base,
        items: toSaleItems(cart, false),
        expected_total_paise: billTotal,
      });
      const sale = res.sale;
      setLastCompletedSale({
        txnId: clientTxnId,
        offline: false,
        paymentMode,
        lines: (sale.items || []).map((it: any, idx: number) => ({
          name: it.product_name,
          sku: cart[idx]?.sku || it.sku || it.store_sku,
          qty: it.qty,
          unit: it.unit,
          line_total_paise: it.line_total_paise,
        })),
        itemsTotalPaise: sale.items_total_paise ?? sale.total_paise,
        discountPaise: sale.discount_paise || 0,
        roundOffPaise: sale.round_off_paise || 0,
        totalPaise: sale.total_paise,
        needsReview: res.needs_review,
        soldAt: sale.sold_at || new Date().toISOString(),
      });
      resetBill();
    } catch (err: any) {
      if (err?.status) {
        // The server answered: show the problem and keep the bill on screen. Never queue it.
        if (err.code === "PRICE_CHANGED" && err.details?.bill) {
          const b = err.details.bill;
          const updated = cart.map((l, i) => {
            const sl = b.lines?.[i];
            return sl ? { ...l, pricePaise: sl.unit_price_paise, qty: sl.qty, lineTotalPaise: sl.line_total_paise } : l;
          });
          setCart(updated);
          setQuote({ sig: cartSig(updated, discountPaise), ...b });
          setUpiConfirmed(false);
          toast.warning(`Prices changed. New total ${rupees(b.total_paise)}. Tell the customer before completing.`);
        } else {
          toast.error(err.message || "The sale wasn't recorded");
        }
      } else {
        // No internet: keep the bill exactly as shown, with the time it was made.
        const soldAt = new Date().toISOString();
        try {
          await saveOfflineSale(storeId, {
            ...base,
            items: toSaleItems(cart, true),
            expected_total_paise: billTotal,
            offline: true,
            sold_at: soldAt,
          });
          setLastCompletedSale({
            txnId: clientTxnId,
            offline: true,
            paymentMode,
            lines: cart.map((l) => ({
              name: l.name,
              sku: l.sku,
              qty: l.qty,
              unit: l.unit,
              line_total_paise: l.lineTotalPaise,
            })),
            itemsTotalPaise: billItemsTotal,
            discountPaise: billDiscount,
            roundOffPaise: billRoundOff,
            totalPaise: billTotal,
            soldAt,
          });
          resetBill();
        } catch {
          toast.error("No internet and this device can't store the bill. Write it down and enter it later.");
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  // ---- Recent bills, returns & voids
  const openRecent = async () => {
    setShowRecent(true);
    try {
      const res = await platformApi.posListSales(storeId, { limit: 30 });
      setRecentSales(res.sales || []);
    } catch (err: any) {
      toast.error(err.status ? err.message : "Recent bills need an internet connection");
    }
  };

  const startReturn = (sale: any) => {
    setReturnSale(sale);
    setReturnQty({});
    setReturnReason("");
    setReturnRefundMode(sale.payment_mode === "upi" ? "upi" : "cash");
    setReturnRestock(true);
  };

  const submitReturn = async (kind: "return" | "void") => {
    if (!returnSale) return;
    if (returnReason.trim().length < 3) return toast.error("Write a short reason");
    const items =
      kind === "void"
        ? undefined
        : Object.entries(returnQty)
            .map(([id, q]) => ({ pos_sale_item_id: id, qty: parseInt(q, 10) || 0 }))
            .filter((x) => x.qty > 0);
    if (kind === "return" && (!items || items.length === 0)) return toast.error("Enter what's coming back");
    setReturnBusy(true);
    try {
      const res = await platformApi.posReturn(storeId, returnSale.id, {
        client_txn_id: crypto.randomUUID(),
        kind,
        reason: returnReason.trim(),
        refund_mode: returnRefundMode,
        restock: returnRestock,
        items,
      });
      toast.success(`${kind === "void" ? "Bill voided" : "Return recorded"}. Refund ${rupees(res.refund_paise || 0)}.`);
      setReturnSale(null);
      openRecent();
    } catch (err: any) {
      toast.error(err.status ? err.message : "Returns need an internet connection");
    } finally {
      setReturnBusy(false);
    }
  };

  const retryFailed = async (s: QueuedSale) => {
    const r = await retryFailedSale(storeId, s);
    toast[r === "synced" ? "success" : "error"](
      r === "synced" ? "Bill saved" : r === "offline" ? "Still no internet" : "Still refused. Check the reason shown."
    );
    refreshFailed(storeId);
  };

  const discardFailed = async (s: QueuedSale) => {
    if (!window.confirm("Discard this bill? Its sale will NOT be recorded and stock won't go down. Only do this if it was entered again by hand.")) return;
    await removePendingSale(s.client_txn_id);
    refreshFailed(storeId);
  };

  // ---- Receipt
  const sendWhatsAppBill = () => {
    if (!lastCompletedSale) return;
    const cleanPhone = customerPhone.replace(/[^\d]/g, "").slice(-10);
    if (cleanPhone.length !== 10) return toast.error("Enter the customer's 10-digit mobile number");
    const s = lastCompletedSale;
    const dateStr = new Date(s.soldAt).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    let t = `*${storeConfig.store_name || "Bill"}*\n${dateStr}\nBill #${s.txnId.slice(0, 8).toUpperCase()}\n--------------------------------\n`;
    s.lines.forEach((it, i) => {
      t += `${i + 1}. ${it.name} (${formatQty(it.qty, it.unit)})  ${rupees(it.line_total_paise)}\n`;
    });
    t += `--------------------------------\n`;
    if (s.discountPaise) t += `Discount: -${rupees(s.discountPaise)}\n`;
    if (s.roundOffPaise) t += `Round off: ${s.roundOffPaise > 0 ? "+" : "-"}${rupees(Math.abs(s.roundOffPaise))}\n`;
    t += `*Total: ${rupees(s.totalPaise)}*\nPaid by ${s.paymentMode.toUpperCase()}\n\nThank you!`;
    window.open(`https://wa.me/91${cleanPhone}?text=${encodeURIComponent(t)}`, "_blank");
  };

  const printThermalBill = () => {
    document.body.classList.add("printing-receipt");
    window.print();
    setTimeout(() => {
      document.body.classList.remove("printing-receipt");
    }, 1000);
  };

  const weighPresets: number[] =
    Array.isArray(weighingProduct?.quick_weights) && weighingProduct.quick_weights.length
      ? weighingProduct.quick_weights
      : DEFAULT_QUICK_WEIGHTS;
  const weighUnit = weighingProduct?.unit || "g";
  const weighUnitQty = weighingProduct?.price_unit_qty || 1000;
  const weighPrice = weighingProduct?.price_paise || 0;
  const weighPerLabel = weighUnit === "ml" ? "L" : "kg";
  const weighGrams = parseInt(customWeightGrams || "0", 10) || 0;
  const amountPreview = amountLineTotal(Math.round((parseFloat(targetAmountRupees) || 0) * 100), weighPrice, weighUnitQty);
  const priceLabel = (p: any) => `${rupees(p.price_paise)}${p.unit && p.unit !== "piece" ? `/${p.unit === "ml" ? "L" : "kg"}` : ""}`;
  const stockLabel = (p: any) => formatQty(p.on_hand || 0, p.unit || "piece");
  const tenderPresets = Array.from(new Set([100, 200, 500, Math.ceil(billTotal / 50000) * 500].filter((a) => a * 100 >= billTotal))).slice(0, 4);
  const completeDisabled =
    cart.length === 0 || submitting || !!quoteError || !billReady || (paymentMode === "upi" && (!storeConfig.upi_vpa || !upiConfirmed));

  return (
    <StoreAdminLayout>
      <div className="space-y-4 pb-12">
        <NewOrderAlert compact={true} />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Voice Billing & Barcode/Manual Item Entry */}
        <div className="lg:col-span-7 space-y-4">
          {/* 1. Continuous Voice Recognition System (Speech-to-Cart) */}
          <Card className="border-emerald-200 dark:border-emerald-900 shadow-sm bg-gradient-to-b from-emerald-50/40 to-white dark:from-slate-900 dark:to-slate-900 overflow-hidden">
            <CardHeader className="pb-3 border-b border-emerald-100 dark:border-slate-800">
              <CardTitle className="text-base flex items-center justify-between">
                <div className="flex items-center gap-2 font-extrabold text-slate-900 dark:text-slate-100">
                  <div className="p-1.5 rounded-lg bg-emerald-600 text-white shadow-xs">
                    <Mic className="h-4 w-4" />
                  </div>
                  <span>Voice Billing (Speech-to-Cart)</span>
                  {isListening ? (
                    <Badge className="bg-rose-500 hover:bg-rose-600 text-white animate-pulse text-[10px] font-bold uppercase tracking-wider px-2 py-0.5">
                      ● Live Listening
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-emerald-700 dark:text-emerald-400 border-emerald-300 text-[10px] font-semibold">
                      Ready to Speak
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <Button
                    size="sm"
                    variant={speechLanguage === "en-IN" ? "default" : "outline"}
                    className={`h-7 px-2.5 text-[11px] font-bold rounded-lg ${
                      speechLanguage === "en-IN" ? "bg-emerald-700 text-white" : "text-slate-600"
                    }`}
                    onClick={() => setSpeechLanguage("en-IN")}
                  >
                    Hinglish / English
                  </Button>
                  <Button
                    size="sm"
                    variant={speechLanguage === "hi-IN" ? "default" : "outline"}
                    className={`h-7 px-2.5 text-[11px] font-bold rounded-lg ${
                      speechLanguage === "hi-IN" ? "bg-emerald-700 text-white" : "text-slate-600"
                    }`}
                    onClick={() => setSpeechLanguage("hi-IN")}
                  >
                    हिन्दी (Hindi)
                  </Button>
                </div>
              </CardTitle>
            </CardHeader>

            <CardContent className="pt-4 space-y-4">
              {/* Mic Activation Studio Banner */}
              <div
                className={`p-4 rounded-2xl border transition-all flex flex-col sm:flex-row items-center justify-between gap-4 ${
                  isListening
                    ? "bg-rose-50/80 border-rose-300 dark:bg-rose-950/30 dark:border-rose-800 ring-2 ring-rose-400/40"
                    : "bg-white border-slate-200 dark:bg-slate-800/60 dark:border-slate-700"
                }`}
              >
                <div className="flex items-center gap-3.5">
                  <button
                    type="button"
                    onClick={toggleListening}
                    className={`relative w-14 h-14 rounded-2xl flex items-center justify-center transition-all shadow-md group ${
                      isListening
                        ? "bg-rose-600 text-white hover:bg-rose-700 scale-105 ring-4 ring-rose-400/30"
                        : "bg-emerald-600 text-white hover:bg-emerald-700 hover:scale-105"
                    }`}
                  >
                    {isListening ? (
                      <MicOff className="w-6 h-6 animate-pulse" />
                    ) : (
                      <Mic className="w-6 h-6 group-hover:scale-110 transition-transform" />
                    )}
                    {isListening && (
                      <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-rose-500"></span>
                      </span>
                    )}
                  </button>

                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isListening ? "Listening Continuously..." : "Start Continuous Voice Billing"}
                      </span>
                      {isListening && (
                        <div className="flex items-end gap-0.5 h-3">
                          <span className="w-0.5 h-2 bg-rose-500 animate-bounce" style={{ animationDelay: "0ms" }} />
                          <span className="w-0.5 h-3 bg-rose-500 animate-bounce" style={{ animationDelay: "150ms" }} />
                          <span className="w-0.5 h-1.5 bg-rose-500 animate-bounce" style={{ animationDelay: "300ms" }} />
                          <span className="w-0.5 h-2.5 bg-rose-500 animate-bounce" style={{ animationDelay: "75ms" }} />
                        </div>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {isListening
                        ? "Speak items freely. System matches and adds them to cart on the fly!"
                        : "Tap microphone and speak items like 'Parle G 20 wale, Dettol sabun, 2 ltr Amul milk'"}
                    </p>
                  </div>
                </div>

                <Button
                  onClick={toggleListening}
                  size="sm"
                  className={`font-bold text-xs h-9 px-4 rounded-xl shrink-0 transition-all ${
                    isListening
                      ? "bg-rose-600 hover:bg-rose-700 text-white shadow-xs"
                      : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs"
                  }`}
                >
                  {isListening ? "Stop Listening" : "Tap to Speak"}
                </Button>
              </div>

              {/* Real-time Speech Transcript Bubble */}
              {(isListening || interimTranscript || isProcessingVoice) && (
                <div className="p-3 bg-slate-900 text-white rounded-xl text-xs space-y-1.5 border border-slate-700 shadow-md">
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold uppercase tracking-wider">
                    <span className="flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
                      Live Audio Stream
                    </span>
                    {isProcessingVoice && (
                      <span className="text-emerald-400 font-mono text-[10px]">Processing items...</span>
                    )}
                  </div>
                  <div className="font-mono text-emerald-300 text-sm italic">
                    "{interimTranscript || "Listening... speak now..."}"
                  </div>
                </div>
              )}

              {/* Recently Parsed Voice Items Badges */}
              {voiceParsedItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <span>Recognized from Speech</span>
                    <button
                      type="button"
                      onClick={() => setVoiceParsedItems([])}
                      className="text-[10px] text-slate-400 hover:text-slate-600"
                    >
                      Clear history
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {voiceParsedItems.map((item, idx) => (
                      <Badge
                        key={idx}
                        className="bg-emerald-100 text-emerald-900 hover:bg-emerald-200 border border-emerald-300 text-xs px-2.5 py-1 font-semibold flex items-center gap-1.5"
                      >
                        <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                        <span>
                          {item.qty} {item.unit || "pc"} {item.name} (₹{item.priceRupees})
                        </span>
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick Spoken-Text Input / Paste */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (voiceInputText.trim()) {
                    processSpokenPhrase(voiceInputText.trim());
                    setVoiceInputText("");
                  }
                }}
                className="flex gap-2 pt-1"
              >
                <div className="relative flex-1">
                  <Volume2 className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    placeholder="Or type/paste items: e.g. parle g 20 wale, detol sabun, 2 ltr amul taja milk"
                    value={voiceInputText}
                    onChange={(e) => setVoiceInputText(e.target.value)}
                    disabled={isProcessingVoice}
                    className="pl-9 text-xs h-9 bg-slate-50/70 border-slate-200 rounded-xl"
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!voiceInputText.trim() || isProcessingVoice}
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold h-9 px-4 rounded-xl"
                >
                  <ListPlus className="w-3.5 h-3.5 mr-1" />
                  Add to Cart
                </Button>
              </form>

              {/* Example Prompts Pill Bar */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-slate-500 text-[11px]">
                <span className="font-bold text-slate-400 shrink-0">Try saying:</span>
                {[
                  "parle g biscut packet 20 wale",
                  "detol sabun",
                  "2 ltr amul taja milk",
                  "tata salt 1 kg",
                  "sugar 5 kg",
                ].map((sample, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => processSpokenPhrase(sample)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-emerald-100 hover:text-emerald-900 text-slate-700 whitespace-nowrap transition-colors font-medium border border-slate-200/80"
                  >
                    "{sample}"
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* 2. Barcode Scanner & Fast Manual Item Search Card */}
          <Card className="border-slate-200 dark:border-slate-800 shadow-sm bg-white dark:bg-slate-900">
            <CardHeader className="pb-3 border-b border-slate-100 dark:border-slate-800/80">
              <CardTitle className="text-base flex items-center justify-between">
                <span className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-100">
                  <Scan className="h-5 w-5 text-emerald-600" /> Barcode & Manual Search
                </span>
                <div className="flex items-center gap-2">
                  {failedSales.length > 0 && (
                    <Button size="sm" variant="outline" className="h-7 text-xs gap-1 border-rose-300 text-rose-700" onClick={() => setShowFailed(true)}>
                      <AlertTriangle className="h-3.5 w-3.5" /> {failedSales.length} bill{failedSales.length > 1 ? "s" : ""} need attention
                    </Button>
                  )}
                  <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={openRecent}>
                    <History className="h-3.5 w-3.5" /> Recent bills
                  </Button>
                </div>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              {/* Barcode Form */}
              <form onSubmit={handleBarcodeScan} className="flex gap-2">
                <div className="relative flex-1">
                  <Scan className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                  <Input
                    ref={barcodeInputRef}
                    placeholder="Scan product barcode (or type EAN/SKU) and press Enter"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    className="pl-9 font-mono text-sm h-10 border-slate-300 dark:border-slate-700 rounded-xl"
                    autoFocus
                  />
                </div>
                <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700 h-10 px-5 text-white font-bold rounded-xl">
                  Add Barcode
                </Button>
              </form>

              {/* Manual Search by Name */}
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Manual search: atta, toor dal, Parle-G, Amul..."
                  value={searchQuery}
                  onChange={(e) => handleSearch(e.target.value)}
                  className="pl-9 h-10 text-sm rounded-xl border-slate-300 dark:border-slate-700"
                />
                {(searchResults.length > 0 || (searching && searchQuery)) && (
                  <div className="absolute z-30 left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl max-h-72 overflow-y-auto">
                    {searching && searchResults.length === 0 && <div className="px-4 py-3 text-xs text-slate-400">Searching catalog…</div>}
                    {searchResults.map((item) => (
                      <div
                        key={item.product_id}
                        onClick={() => handleProductSelection(item)}
                        className="px-4 py-3 hover:bg-emerald-50/60 dark:hover:bg-slate-800/80 flex items-center justify-between cursor-pointer border-b border-slate-100 dark:border-slate-800/50 last:border-0"
                      >
                        <div>
                          <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-2">
                            {item.name}
                            {item.unit !== "piece" && (
                              <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 text-[10px] px-1.5 py-0 border-0">
                                <Scale className="h-2.5 w-2.5 mr-0.5 inline" /> Loose
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                            {(item.store_sku || item.sku) && (
                              <span className="font-mono text-[10px] font-bold text-teal-800 bg-teal-50 border border-teal-200 px-1 py-0.2 rounded">
                                {item.store_sku || item.sku}
                              </span>
                            )}
                            {item.brand && `${item.brand} • `}In stock: {stockLabel(item)}
                          </div>
                        </div>
                        <div className="font-bold text-emerald-600 text-sm">{priceLabel(item)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right: bill */}
        <div className="lg:col-span-5 space-y-4">
          <Card className="border-slate-200 dark:border-slate-800 shadow-sm bg-white dark:bg-slate-900 sticky top-20">
            <CardHeader className="pb-3 border-b border-slate-100 dark:border-slate-800 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-emerald-600" /> Current bill
                {quoteOffline && (
                  <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700">
                    Offline: will sync later
                  </Badge>
                )}
              </CardTitle>
              <div className="flex items-center gap-1.5">
                {heldBills.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs bg-amber-50 text-amber-900 border-amber-300 font-bold"
                    onClick={() => setShowHeldBills(true)}
                  >
                    Held ({heldBills.length})
                  </Button>
                )}
                {cart.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs text-slate-700"
                    onClick={handleHoldBill}
                  >
                    Hold
                  </Button>
                )}
                <Badge variant="secondary" className="font-mono text-xs">
                  {cart.length} line{cart.length !== 1 ? "s" : ""}
                </Badge>
                {cart.length > 0 && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs text-rose-500 px-2" onClick={resetBill}>
                    Clear
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              <div className="min-h-[200px] max-h-[320px] overflow-y-auto space-y-2 pr-1">
                {cart.length === 0 ? (
                  <div className="h-44 flex flex-col items-center justify-center text-slate-400 text-sm border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                    <Scan className="h-8 w-8 mb-2 opacity-40 text-emerald-600" />
                    <span className="font-medium text-slate-600 dark:text-slate-400">Bill is empty</span>
                    <span className="text-xs text-slate-400 mt-1">Scan a barcode or tap an item</span>
                  </div>
                ) : (
                  cart.map((line) => {
                    const isLoose = line.unit !== "piece";
                    const short = line.onHand < line.qty;
                    return (
                      <div
                        key={line.lineId}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 flex items-center justify-between text-sm"
                      >
                        <div className="flex-1 mr-2 min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">{line.name}</div>
                          <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5 flex-wrap">
                            <span>
                              {rupees(line.pricePaise)}
                              {isLoose ? `/${line.unit === "ml" ? "L" : "kg"}` : " each"}
                            </span>
                            {line.enteredAs === "amount" && line.requestedAmountPaise && (
                              <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-[10px] py-0 px-1 border-0">
                                {rupees(line.requestedAmountPaise)} ka
                              </Badge>
                            )}
                            {short && <span className="text-amber-600">stock shows {formatQty(Math.max(0, line.onHand), line.unit)}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button variant="outline" size="sm" className="h-7 w-7 p-0 rounded-md" onClick={() => updateCartLineQty(line.lineId, -1)}>
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="min-w-14 text-center font-bold text-sm">{formatQty(line.qty, line.unit)}</span>
                          <Button variant="outline" size="sm" className="h-7 w-7 p-0 rounded-md" onClick={() => updateCartLineQty(line.lineId, 1)}>
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                        <div className="w-20 text-right font-extrabold text-slate-900 dark:text-white ml-2">{rupees(line.lineTotalPaise)}</div>
                        <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-slate-400 hover:text-rose-600 ml-1" onClick={() => removeLine(line.lineId)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                {cart.length > 0 && (
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between text-slate-500">
                      <span>Items</span>
                      <span>{rupees(billItemsTotal)}</span>
                    </div>
                    <div className="flex justify-between items-center text-slate-500">
                      <span>Discount (₹)</span>
                      <Input
                        type="number"
                        min={0}
                        inputMode="decimal"
                        placeholder="0"
                        value={discountRupees}
                        onChange={(e) => setDiscountRupees(e.target.value)}
                        className="h-7 w-24 text-right text-xs"
                      />
                    </div>
                    {!isManager && discountPaise > storeConfig.max_staff_discount_paise && (
                      <div className="flex items-center justify-between text-[11px] text-amber-800 bg-amber-50 p-2 rounded-lg border border-amber-200">
                        <span>Staff limit is {rupees(storeConfig.max_staff_discount_paise)}.</span>
                        {discountApprovalId ? (
                          <span className="text-emerald-700 font-bold flex items-center gap-1">
                            <CheckCircle className="w-3.5 h-3.5" /> Approved
                          </span>
                        ) : waitingDiscountApproval ? (
                          <span className="font-semibold text-amber-800 animate-pulse">Waiting for owner…</span>
                        ) : (
                          <button
                            type="button"
                            onClick={handleAskDiscountApproval}
                            className="font-bold underline text-amber-900 hover:text-amber-950"
                          >
                            Ask owner
                          </button>
                        )}
                      </div>
                    )}
                    {billRoundOff !== 0 && (
                      <div className="flex justify-between text-slate-500">
                        <span>Round off</span>
                        <span>
                          {billRoundOff > 0 ? "+" : "-"}
                          {rupees(Math.abs(billRoundOff))}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">To pay</span>
                  <span className="text-3xl font-black text-emerald-600 dark:text-emerald-400">{rupees(billTotal)}</span>
                </div>
                {quoteError && (
                  <div className="text-xs text-rose-700 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 rounded-lg p-2">{quoteError}</div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  {([
                    ["cash", Banknote, "Cash"],
                    ["upi", QrCode, "UPI"],
                    ["card", CreditCard, "Card"],
                  ] as const).map(([mode, Icon, label]) => (
                    <Button
                      key={mode}
                      type="button"
                      variant={paymentMode === mode ? "default" : "outline"}
                      className={`h-10 text-xs font-semibold gap-1.5 ${paymentMode === mode ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}`}
                      onClick={() => setPaymentMode(mode)}
                    >
                      <Icon className="h-4 w-4" /> {label}
                    </Button>
                  ))}
                </div>

                {paymentMode === "cash" && cart.length > 0 && (
                  <div className="p-3 bg-amber-50/60 dark:bg-amber-950/20 rounded-xl border border-amber-200/80 dark:border-amber-900/40 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-amber-900 dark:text-amber-200">Cash received</span>
                      <Input
                        type="number"
                        placeholder="₹"
                        value={tenderedAmount}
                        onChange={(e) => setTenderedAmount(e.target.value)}
                        className="h-8 w-28 text-right font-bold text-xs bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div className="flex gap-1.5 flex-wrap">
                      <Button type="button" variant="outline" size="sm" className="h-6 text-[11px] px-2 bg-white dark:bg-slate-900" onClick={() => setTenderedAmount(String(billTotal / 100))}>
                        Exact
                      </Button>
                      {tenderPresets.map((amt) => (
                        <Button key={amt} type="button" variant="outline" size="sm" className="h-6 text-[11px] px-2 bg-white dark:bg-slate-900" onClick={() => setTenderedAmount(String(amt))}>
                          ₹{amt}
                        </Button>
                      ))}
                    </div>
                    {tenderedPaise > 0 && (
                      <div className="flex items-center justify-between pt-1 border-t border-amber-200/60 text-xs">
                        <span className="font-medium text-slate-600 dark:text-slate-400">
                          {tenderedPaise < billTotal ? "Still due" : "Give back"}
                        </span>
                        <span className="font-black text-amber-700 dark:text-amber-300 text-sm">
                          {rupees(tenderedPaise < billTotal ? billTotal - tenderedPaise : changeDuePaise)}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {paymentMode === "upi" && cart.length > 0 && (
                  <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-xl border border-emerald-200/80 dark:border-emerald-800/40 flex flex-col items-center text-center space-y-2">
                    {!storeConfig.upi_vpa ? (
                      <div className="text-xs text-slate-600 dark:text-slate-300 space-y-2">
                        <p>No UPI ID set up for this shop yet, so there's no QR to show.</p>
                        {isManager ? (
                          <Link href="/store-admin/settings" className="text-emerald-700 font-semibold underline">
                            Add your UPI ID in Settings
                          </Link>
                        ) : (
                          <p>Ask the owner to add it in Settings. Use your shop's printed QR and pick Cash/Card meanwhile.</p>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">Scan & pay {rupees(billTotal)}</div>
                        {qrCodeDataUrl ? (
                          <div className="p-2 bg-white rounded-lg shadow-sm border border-emerald-100">
                            <img src={qrCodeDataUrl} alt="UPI QR code" className="w-44 h-44" />
                          </div>
                        ) : (
                          <div className="w-44 h-44 bg-slate-100 animate-pulse rounded-lg" />
                        )}
                        <div className="text-[11px] text-slate-500 font-mono">{storeConfig.upi_vpa}</div>
                        <Input
                          placeholder="UPI ref / last 4 digits (optional)"
                          value={upiRef}
                          onChange={(e) => setUpiRef(e.target.value)}
                          className="h-8 text-xs bg-white dark:bg-slate-900"
                        />
                        <label className="flex items-center gap-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer">
                          <input type="checkbox" checked={upiConfirmed} onChange={(e) => setUpiConfirmed(e.target.checked)} className="h-4 w-4 accent-emerald-600" />
                          I saw {rupees(billTotal)} arrive in the shop's UPI app
                        </label>
                      </>
                    )}
                  </div>
                )}

                <Button
                  className="w-full h-12 text-base font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-md shadow-emerald-600/25"
                  disabled={completeDisabled}
                  onClick={handleCompleteSale}
                >
                  {submitting ? (
                    "Saving bill…"
                  ) : cart.length > 0 && !billReady && !quoteError ? (
                    "Checking prices…"
                  ) : (
                    <span className="flex items-center justify-center gap-2">
                      Complete sale ({rupees(billTotal)}) <ArrowRight className="h-4 w-4" />
                    </span>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
      </div>

      {/* Held Bills Dialog */}
      <Dialog open={showHeldBills} onOpenChange={setShowHeldBills}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Held Bills ({heldBills.length})</DialogTitle>
            <DialogDescription>
              Resume an earlier bill to quote current prices and complete payment.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5 py-2 text-xs">
            {heldBills.length === 0 ? (
              <p className="text-slate-400 py-6 text-center">No bills on hold.</p>
            ) : (
              heldBills.map((b) => (
                <div
                  key={b.id}
                  className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3"
                >
                  <div>
                    <span className="font-bold text-slate-900 block">
                      Held at {b.heldAt} · {b.cart.length} item{b.cart.length !== 1 ? "s" : ""}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Est. {rupees(b.estimatedTotalPaise)} · Mode: {b.paymentMode.toUpperCase()}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() => handleResumeHeldBill(b)}
                      className="h-8 bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs"
                    >
                      Resume
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDeleteHeldBill(b.id)}
                      className="h-8 text-rose-600 hover:text-rose-700 hover:bg-rose-50 text-xs"
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Loose goods: by weight or by rupees */}
      <Dialog open={!!weighingProduct} onOpenChange={(open) => !open && setWeighingProduct(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold flex items-center gap-2">
              <Scale className="h-5 w-5 text-emerald-600" /> {weighingProduct?.name}
            </DialogTitle>
            <p className="text-xs text-slate-500">
              Rate <span className="font-bold text-emerald-600">{rupees(weighPrice)}</span> per {weighPerLabel} • In stock{" "}
              {formatQty(weighingProduct?.on_hand || 0, weighUnit)}
            </p>
          </DialogHeader>

          <Tabs value={weighingTab} onValueChange={(v) => setWeighingTab(v as any)} className="w-full mt-2">
            <TabsList className="grid grid-cols-2 w-full">
              <TabsTrigger value="weight" className="gap-1.5 text-xs font-semibold">
                <Scale className="h-3.5 w-3.5" /> By weight
              </TabsTrigger>
              <TabsTrigger value="amount" className="gap-1.5 text-xs font-semibold">
                <IndianRupee className="h-3.5 w-3.5" /> By rupees ("₹50 ka")
              </TabsTrigger>
            </TabsList>

            <TabsContent value="weight" className="space-y-4 pt-3">
              <div className="grid grid-cols-4 gap-2">
                {weighPresets.slice(0, 8).map((w) => (
                  <Button
                    key={w}
                    type="button"
                    variant={customWeightGrams === String(w) ? "default" : "outline"}
                    className={`h-9 text-xs font-bold ${customWeightGrams === String(w) ? "bg-emerald-600 text-white" : ""}`}
                    onClick={() => setCustomWeightGrams(String(w))}
                  >
                    {formatQty(w, weighUnit)}
                  </Button>
                ))}
              </div>
              <div className="relative">
                <Input
                  type="number"
                  value={customWeightGrams}
                  onChange={(e) => setCustomWeightGrams(e.target.value)}
                  placeholder="e.g. 750"
                  className="font-bold text-base h-11 pr-14 font-mono"
                />
                <span className="absolute right-3 top-3 text-xs text-slate-400 font-bold">{weighUnit === "ml" ? "ml" : "grams"}</span>
              </div>
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-500">Amount</span>
                  <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">{rupees(lineTotal(weighGrams, weighPrice, weighUnitQty))}</div>
                </div>
                <Badge variant="outline" className="font-mono text-xs border-emerald-300">
                  {formatQty(weighGrams, weighUnit)}
                </Badge>
              </div>
            </TabsContent>

            <TabsContent value="amount" className="space-y-4 pt-3">
              <div className="grid grid-cols-4 gap-2">
                {[10, 20, 50, 100].map((amt) => (
                  <Button
                    key={amt}
                    type="button"
                    variant={targetAmountRupees === String(amt) ? "default" : "outline"}
                    className={`h-9 text-xs font-bold ${targetAmountRupees === String(amt) ? "bg-emerald-600 text-white" : ""}`}
                    onClick={() => setTargetAmountRupees(String(amt))}
                  >
                    ₹{amt}
                  </Button>
                ))}
              </div>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-base font-bold text-slate-400">₹</span>
                <Input
                  type="number"
                  value={targetAmountRupees}
                  onChange={(e) => setTargetAmountRupees(e.target.value)}
                  placeholder="e.g. 50"
                  className="pl-8 font-bold text-base h-11 font-mono"
                />
              </div>
              <div className="p-3 bg-amber-50 dark:bg-amber-950/30 rounded-xl border border-amber-200 dark:border-amber-800 flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-500">Weigh out</span>
                  <div className="text-2xl font-black text-amber-700 dark:text-amber-300">{formatQty(amountPreview.qty, weighUnit)}</div>
                </div>
                <Badge variant="outline" className="font-mono text-xs border-amber-300">
                  Charge {rupees(amountPreview.total)}
                </Badge>
              </div>
            </TabsContent>
          </Tabs>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setWeighingProduct(null)}>
              Cancel
            </Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold" onClick={handleAddLooseItem}>
              Add to bill
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bill done */}
      <Dialog open={!!lastCompletedSale} onOpenChange={(open) => !open && setLastCompletedSale(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="text-center">
            <div className="mx-auto w-12 h-12 bg-emerald-100 dark:bg-emerald-950 rounded-full flex items-center justify-center text-emerald-600 mb-2">
              <CheckCircle className="h-7 w-7" />
            </div>
            <DialogTitle className="text-xl font-black text-slate-900 dark:text-slate-100">
              {lastCompletedSale?.offline ? "Bill saved on this device" : "Sale recorded"}
            </DialogTitle>
            <p className="text-2xl font-extrabold text-emerald-600 mt-1">{rupees(lastCompletedSale?.totalPaise || 0)}</p>
            <p className="text-xs text-slate-500 font-mono">
              #{lastCompletedSale?.txnId.slice(0, 8).toUpperCase()} • {lastCompletedSale?.paymentMode.toUpperCase()}
            </p>
            {lastCompletedSale?.offline && (
              <p className="text-xs text-amber-700 mt-1">No internet right now. It'll be sent automatically when you're back online.</p>
            )}
            {lastCompletedSale?.needsReview && (
              <p className="text-xs text-amber-700 mt-1">Flagged for the owner to check (price override or old offline price).</p>
            )}
          </DialogHeader>

          {lastCompletedSale && (
            <div className="text-xs border rounded-lg p-3 space-y-1 max-h-48 overflow-y-auto">
              {lastCompletedSale.lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-2">
                  <span className="line-clamp-1">
                    {l.name} ({formatQty(l.qty, l.unit)})
                  </span>
                  <span>{rupees(l.line_total_paise)}</span>
                </div>
              ))}
              {lastCompletedSale.discountPaise > 0 && (
                <div className="flex justify-between text-slate-500 pt-1 border-t">
                  <span>Discount</span>
                  <span>-{rupees(lastCompletedSale.discountPaise)}</span>
                </div>
              )}
              {lastCompletedSale.roundOffPaise !== 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Round off</span>
                  <span>
                    {lastCompletedSale.roundOffPaise > 0 ? "+" : "-"}
                    {rupees(Math.abs(lastCompletedSale.roundOffPaise))}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="space-y-3 pt-1">
            <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800 space-y-2">
              <label className="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                <Share2 className="h-3.5 w-3.5" /> Send bill on WhatsApp
              </label>
              <div className="flex gap-2">
                <Input
                  placeholder="Customer mobile"
                  inputMode="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  className="bg-white dark:bg-slate-900 h-9 text-sm font-mono"
                />
                <Button type="button" onClick={sendWhatsAppBill} className="bg-emerald-600 hover:bg-emerald-700 text-white h-9 px-4 text-xs font-bold">
                  Send
                </Button>
              </div>
            </div>
            <Button type="button" variant="outline" onClick={printThermalBill} className="w-full h-10 gap-2 text-xs font-semibold">
              <Printer className="h-4 w-4" /> Print slip
            </Button>
          </div>

          <DialogFooter className="mt-2">
            <Button
              className="w-full bg-slate-900 dark:bg-slate-100 dark:text-slate-900 text-white font-bold h-11"
              onClick={() => {
                setLastCompletedSale(null);
                setCustomerPhone("");
                barcodeInputRef.current?.focus();
              }}
            >
              Next customer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Recent bills */}
      <Dialog open={showRecent} onOpenChange={setShowRecent}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="h-5 w-5" /> Recent bills
            </DialogTitle>
            {!isManager && <p className="text-xs text-slate-500">Returns and voids need the owner or a manager.</p>}
          </DialogHeader>
          <div className="space-y-2">
            {recentSales.length === 0 && <p className="text-sm text-slate-400 py-6 text-center">No bills yet.</p>}
            {recentSales.map((s) => (
              <div key={s.id} className="border rounded-lg p-3 text-sm flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold flex items-center gap-2 flex-wrap">
                    {rupees(s.total_paise)}
                    <span className="text-xs font-normal text-slate-500">
                      {new Date(s.sold_at || s.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} •{" "}
                      {String(s.payment_mode).toUpperCase()}
                    </span>
                    {s.status && s.status !== "completed" && (
                      <Badge variant="outline" className="text-[10px]">
                        {s.status.replace("_", " ")}
                      </Badge>
                    )}
                    {s.needs_review && (
                      <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700">
                        check: {s.review_reason || "review"}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 line-clamp-2 mt-0.5">
                    {(s.items || []).map((it: any) => `${it.product_name} ${formatQty(it.qty, it.unit)}`).join(", ")}
                  </div>
                </div>
                <div className="flex gap-1 shrink-0">
                  {isManager && s.needs_review && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={async () => {
                        try {
                          await platformApi.posMarkReviewed(storeId, s.id);
                          openRecent();
                        } catch (err: any) {
                          toast.error(err.message || "Couldn't update");
                        }
                      }}
                    >
                      OK
                    </Button>
                  )}
                  {isManager && s.status !== "returned" && s.status !== "voided" && (
                    <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => startReturn(s)}>
                      <Undo2 className="h-3 w-3" /> Return
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Return / void */}
      <Dialog open={!!returnSale} onOpenChange={(open) => !open && setReturnSale(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Return or cancel bill {rupees(returnSale?.total_paise || 0)}</DialogTitle>
            <p className="text-xs text-slate-500">
              Return: customer brings items back (within 30 days). Cancel: the bill was a mistake (same day, nothing returned yet).
            </p>
          </DialogHeader>
          <div className="space-y-2">
            {(returnSale?.items || []).map((it: any) => {
              const left = it.qty - (it.returned_qty || 0);
              return (
                <div key={it.id} className="flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <div className="line-clamp-1">{it.product_name}</div>
                    <div className="text-xs text-slate-500">
                      Sold {formatQty(it.qty, it.unit)}
                      {it.returned_qty ? `, ${formatQty(it.returned_qty, it.unit)} already back` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      min={0}
                      max={left}
                      disabled={left <= 0}
                      placeholder="0"
                      value={returnQty[it.id] || ""}
                      onChange={(e) => setReturnQty((p) => ({ ...p, [it.id]: e.target.value }))}
                      className="h-8 w-20 text-right text-xs"
                    />
                    <span className="text-xs text-slate-500 w-6">{it.unit === "piece" ? "pcs" : it.unit}</span>
                  </div>
                </div>
              );
            })}
            <Input placeholder="Reason (e.g. damaged pack, billed twice)" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} className="h-9 text-sm" />
            <div className="flex items-center gap-3 text-xs flex-wrap">
              <span>Refund by</span>
              {(["cash", "upi", "card", "none"] as const).map((m) => (
                <label key={m} className="flex items-center gap-1 cursor-pointer">
                  <input type="radio" checked={returnRefundMode === m} onChange={() => setReturnRefundMode(m)} />
                  {m === "none" ? "No refund" : m.toUpperCase()}
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={returnRestock} onChange={(e) => setReturnRestock(e.target.checked)} />
              Items are fine, put them back on the shelf (untick if damaged/expired)
            </label>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={returnBusy} onClick={() => submitReturn("void")}>
              Cancel whole bill
            </Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" disabled={returnBusy} onClick={() => submitReturn("return")}>
              Record return
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Offline bills the server refused */}
      <Dialog open={showFailed} onOpenChange={setShowFailed}>
        <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-rose-600" /> Offline bills that didn't save
            </DialogTitle>
            <p className="text-xs text-slate-500">
              These were made without internet and the server refused them. The money was already taken, so fix the cause and retry.
            </p>
          </DialogHeader>
          <div className="space-y-2">
            {failedSales.length === 0 && <p className="text-sm text-slate-400 py-6 text-center">Nothing pending.</p>}
            {failedSales.map((s) => (
              <div key={s.client_txn_id} className="border rounded-lg p-3 text-sm space-y-1">
                <div className="flex justify-between font-semibold">
                  <span>{rupees(s.expected_total_paise || 0)}</span>
                  <span className="text-xs font-normal text-slate-500">
                    {new Date(s.sold_at || s.queued_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>
                <div className="text-xs text-rose-700">{s.last_error?.message || "Refused by server"}</div>
                <div className="flex gap-2 pt-1">
                  <Button size="sm" className="h-7 text-xs" onClick={() => retryFailed(s)}>
                    Retry
                  </Button>
                  {isManager && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-600" onClick={() => discardFailed(s)}>
                      <X className="h-3 w-3 mr-1" /> Discard
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Thermal Receipt Print Container (Spec 13 §10.5) */}
      {lastCompletedSale && (
        <div id="thermal-receipt" className="hidden print:block">
          <div style={{ textAlign: "center", paddingBottom: "6px", borderBottom: "1px dashed #000" }}>
            <div style={{ fontWeight: 800, fontSize: "13px" }}>
              {storeConfig.store_name || storeConfig.name || "CARTPILOT STORE"}
            </div>
            {storeConfig.address && <div>{storeConfig.address}</div>}
            {storeConfig.phone && <div>Tel: {storeConfig.phone}</div>}
            {storeConfig.gstin && <div>GSTIN: {storeConfig.gstin}</div>}
          </div>
          <div style={{ padding: "4px 0", borderBottom: "1px dashed #000", display: "flex", justifyContent: "space-between", fontSize: "10px" }}>
            <span>#{lastCompletedSale.txnId.slice(0, 8).toUpperCase()}</span>
            <span>
              {new Date(lastCompletedSale.soldAt || Date.now()).toLocaleDateString("en-IN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>
          <table style={{ width: "100%", margin: "6px 0", borderCollapse: "collapse", fontSize: "10px" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #000" }}>
                <th style={{ textAlign: "left", padding: "2px 0" }}>Item</th>
                <th style={{ textAlign: "right", padding: "2px 0" }}>Qty</th>
                <th style={{ textAlign: "right", padding: "2px 0" }}>Amt</th>
              </tr>
            </thead>
            <tbody>
              {lastCompletedSale.lines.map((l: any, i: number) => (
                <tr key={i} style={{ borderBottom: "1px dashed #ccc" }}>
                  <td style={{ padding: "2px 0", maxWidth: "120px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <div>{l.name}</div>
                    {(storeConfig.print_sku_on_receipt || storeConfig.settings?.print_sku_on_receipt) && (l.sku || l.store_sku) && (
                      <div style={{ fontSize: "8px", color: "#555", fontFamily: "monospace" }}>{l.sku || l.store_sku}</div>
                    )}
                  </td>
                  <td style={{ textAlign: "right", padding: "2px 0" }}>{formatQty(l.qty, l.unit)}</td>
                  <td style={{ textAlign: "right", padding: "2px 0" }}>{rupees(l.line_total_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ paddingTop: "4px", borderTop: "1px dashed #000", fontSize: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Subtotal:</span>
              <span>{rupees(lastCompletedSale.lines.reduce((s: number, l: any) => s + l.line_total_paise, 0))}</span>
            </div>
            {lastCompletedSale.discountPaise > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Discount:</span>
                <span>-{rupees(lastCompletedSale.discountPaise)}</span>
              </div>
            )}
            {lastCompletedSale.roundOffPaise !== 0 && (
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Round off:</span>
                <span>{lastCompletedSale.roundOffPaise > 0 ? "+" : ""}{rupees(lastCompletedSale.roundOffPaise)}</span>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: "12px", paddingTop: "4px", borderTop: "1px solid #000" }}>
              <span>TOTAL:</span>
              <span>{rupees(lastCompletedSale.totalPaise)}</span>
            </div>
            <div style={{ textAlign: "center", fontSize: "9px", paddingTop: "4px" }}>
              Paid by {lastCompletedSale.paymentMode.toUpperCase()}
            </div>
            <div style={{ textAlign: "center", fontSize: "9px", paddingTop: "4px", borderTop: "1px dashed #000", marginTop: "4px" }}>
              Thank you! Visit again.
            </div>
          </div>
        </div>
      )}
    </StoreAdminLayout>
  );
}
