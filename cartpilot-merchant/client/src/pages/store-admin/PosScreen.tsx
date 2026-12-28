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
  Camera,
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
import { useWeighingScale } from "@/hooks/useWeighingScale";
import { ScaleIndicator } from "@/components/store-admin/pos/ScaleIndicator";
import { VisionCounterModal, type WebStagedVisionItem } from "@/components/store-admin/VisionCounterModal";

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
  needsReview?: boolean;
  confidence?: number;
  doubtReason?: string | null;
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
  const shouldListenRef = useRef<boolean>(false);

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

  // Digital Weighing Scale (Web Serial API & Simulator)
  const scale = useWeighingScale();
  const [visionModalOpen, setVisionModalOpen] = useState(false);

  // Loose goods dialog
  const [weighingProduct, setWeighingProduct] = useState<any | null>(null);
  const [weighingTab, setWeighingTab] = useState<"scale" | "weight" | "amount">("weight");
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
      .replace(/\s+(?:aur|and|plus|phir|then|also|और|तथा|एवं)\s+/gi, ", ")
      .replace(/[\n\r]+/g, ", ");

    const rawSegments = cleanedText
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1);

    const addedItems: Array<{ name: string; qty: number; unit?: string; priceRupees: number; timestamp: string }> = [];

    for (const segment of rawSegments) {
      try {
        // 1. Detect target price / variant or budget amount (e.g. "20 wale", "10 wala", "50 rupaye ka", "50 ka", "₹100")
        let priceHint: number | null = null;
        const priceMatch =
          segment.match(/(\d+)\s*(?:wale|wala|wali|rupaye|rupayee|rupee|rupees|rs|rupya|ka\b|ki\b|ke\b|रुपये|रुपया)/i) ||
          segment.match(/(?:rupaye|rupee|rupees|rs|₹|रुपये|रुपया)\s*(\d+)/i) ||
          segment.match(/(\d+)\s*(?:ka\s+de\s*do|ka\s+chahiye|bhav|का|की)/i);
        if (priceMatch) {
          priceHint = parseInt(priceMatch[1], 10);
        }

        // 2. Detect quantity and unit (e.g., "2 ltr", "500 g", "3 packet", "do packet", "ek", "दो किलो")
        let qty = 1;
        let unitDetected: string | null = null;

        const wordNumberMap: Record<string, number> = {
          one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
          half: 0.5,
          ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, che: 6, chhah: 6,
          saat: 7, aath: 8, nau: 9, das: 10, aadha: 0.5, pao: 0.25, sawa: 1.25, dedh: 1.5, dhaai: 2.5,
          "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5, "छह": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10,
          "आधा": 0.5, "पाव": 0.25, "डेढ़": 1.5, "ढाई": 2.5,
          "१": 1, "२": 2, "३": 3, "४": 4, "५": 5, "६": 6, "७": 7, "८": 8, "९": 9, "१०": 10,
        };

        const qtyUnitRegex = /\b(\d+(?:\.\d+)?)\s*(kg|kilo|g|gram|gm|ltr|liter|litre|l|packet|pkt|pc|pcs|bottle|can|box|bar|pouch|किलो|किग्रा|ग्राम|लीटर|पैकेट|पैक)\b/i;
        const qtyUnitMatch = segment.match(qtyUnitRegex);

        let strippedSegment = segment;

        if (qtyUnitMatch) {
          qty = parseFloat(qtyUnitMatch[1]);
          const rawUnit = qtyUnitMatch[2].toLowerCase();
          if (["किलो", "किग्रा"].includes(rawUnit)) unitDetected = "kg";
          else if (["ग्राम"].includes(rawUnit)) unitDetected = "g";
          else if (["लीटर"].includes(rawUnit)) unitDetected = "ltr";
          else if (["पैकेट", "पैक"].includes(rawUnit)) unitDetected = "packet";
          else unitDetected = rawUnit;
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
              const r = new RegExp(`(^|\\s)${w}($|\\s)`, "i");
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
          .replace(/\b(?:packet|pkt|wale|wala|wali|ka|ki|ke|rupaye|rupee|rs|de\s*do|chahiye|bhaiya|dena|lo|please|item|का|की|के|देदो|चाहिए|भैया|देना|लो|सामान)\b/gi, " ")
          .replace(/\s+/g, " ")
          .trim();

        // Common Indian grocery spoken normalizations (Devanagari & Hinglish)
        queryTerm = queryTerm
          // Hindi Devanagari to standard keywords
          .replace(/\bसूजी\b/gi, "sooji")
          .replace(/\bरवा\b/gi, "sooji")
          .replace(/\bचीनी\b/gi, "sugar")
          .replace(/\bशक्कर\b/gi, "sugar")
          .replace(/\bआटा\b/gi, "atta")
          .replace(/\bदूध\b/gi, "milk")
          .replace(/\bघी\b/gi, "ghee")
          .replace(/\bतेल\b/gi, "oil")
          .replace(/\bचावल\b/gi, "rice")
          .replace(/\bनमक\b/gi, "salt")
          .replace(/\bहल्दी\b/gi, "haldi")
          .replace(/\bमिर्च\b/gi, "chilli")
          .replace(/\bचाय\b/gi, "tea")
          .replace(/\bहलवा\b/gi, "halwa")
          .replace(/\bबिस्कुट\b/gi, "biscuit")
          .replace(/\bसाबुन\b/gi, "soap")
          .replace(/\bआलू\b/gi, "potato")
          .replace(/\bप्याज़|प्याज\b/gi, "onion")
          .replace(/\bटमाटर\b/gi, "tomato")
          .replace(/\bगाजर\b/gi, "carrot")
          // Hinglish Phonetic Normalization
          .replace(/\bsuji|rawa\b/gi, "sooji")
          .replace(/\bcheeni|shakkar|chini\b/gi, "sugar")
          .replace(/\baata\b/gi, "atta")
          .replace(/\bdoodh|dudh\b/gi, "milk")
          .replace(/\btaja\b/gi, "taaza")
          .replace(/\bnamak\b/gi, "salt")
          .replace(/\bchawal\b/gi, "rice")
          .replace(/\bbiscut\b/gi, "biscuit")
          .replace(/\bsabun\b/gi, "soap")
          .replace(/\btel\b/gi, "oil");

        if (!queryTerm) continue;

        // 3. Query catalog using posLookup with fallback matching
        let res: any = await platformApi.posLookup(storeId, { q: queryTerm });
        let results = res.results || [];

        // Fallback matching for similar items if full phrase doesn't return results
        if (results.length === 0 && queryTerm.includes(" ")) {
          const words = queryTerm.split(/\s+/).filter((w) => w.length > 2);
          for (const word of words) {
            const fbRes: any = await platformApi.posLookup(storeId, { q: word });
            if (fbRes.results && fbRes.results.length > 0) {
              results = fbRes.results;
              if (fbRes.recipe) res.recipe = fbRes.recipe;
              break;
            }
          }
        }

        if (results.length > 0) {
          // Check if this was a recipe query (e.g. "halwa", "biryani", "poha")
          const isRecipe = Boolean(res.recipe && results.length > 1);
          const itemsToProcess = isRecipe ? results.slice(0, 4) : [results[0]];

          for (const item of itemsToProcess) {
            let best = item;
            if (!isRecipe && priceHint != null) {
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

            // 4. Add product to cart (handling loose weight/amount vs packaged items)
            if (best.unit && best.unit !== "piece") {
              // Loose goods
              let weightGrams = qty * 1000;
              let enteredMode: "weight" | "amount" = "weight";
              let reqAmountPaise: number | undefined = undefined;

              if (priceHint != null && !qtyUnitMatch) {
                const targetAmountPaise = priceHint * 100;
                const unitQty = best.price_unit_qty || 1000;
                weightGrams = Math.max(10, Math.round((targetAmountPaise * unitQty) / best.price_paise));
                enteredMode = "amount";
                reqAmountPaise = targetAmountPaise;
              } else if (unitDetected === "g" || unitDetected === "gm" || unitDetected === "gram") {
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
                  enteredAs: enteredMode,
                  requestedAmountPaise: reqAmountPaise,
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
              // Packaged item (matched closest variant to price from DB)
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
          }

          if (isRecipe && res.recipe) {
            toast.success(`🥘 Recipe matched: Added ${res.recipe.name} ingredients!`);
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
  const toggleListening = async () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("Your browser does not support the Web Speech API. You can type/paste spoken items in the search box.");
      return;
    }

    if (isListening || shouldListenRef.current) {
      shouldListenRef.current = false;
      setIsListening(false);
      toast.dismiss("voice-billing-status");
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }
      if (interimTranscript.trim()) {
        processSpokenPhrase(interimTranscript.trim());
        setInterimTranscript("");
      }
      toast.info("Voice billing stopped.", { id: "voice-billing-status" });
      return;
    }

    // Explicit microphone permission check so the browser asks user if ungranted
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
    } catch (permErr: any) {
      console.warn("Microphone permission check notice:", permErr);
      if (permErr?.name === "NotAllowedError" || permErr?.name === "PermissionDeniedError") {
        toast.error("Microphone access blocked. Click the lock icon in your URL bar and allow microphone.");
        return;
      }
    }

    try {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }

      const recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = speechLanguage;
      shouldListenRef.current = true;

      recognition.onstart = () => {
        setIsListening(true);
        setInterimTranscript("");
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
          shouldListenRef.current = false;
          setIsListening(false);
        } else if (event.error === "no-speech") {
          // Pause in speech - keep listening
        } else if (event.error === "aborted") {
          // Stopped intentionally
        }
      };

      recognition.onend = () => {
        // Continuous restart if user didn't explicitly toggle off
        if (shouldListenRef.current) {
          setTimeout(() => {
            if (shouldListenRef.current) {
              try {
                recognition.start();
              } catch {
                setIsListening(false);
              }
            }
          }, 200);
        } else {
          setIsListening(false);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
      toast.info(
        speechLanguage === "hi-IN"
          ? "🎤 माइक चालू है! सामान बोलें (जैसे: 2 किलो चीनी, सूजी, अमूल दूध)..."
          : "🎤 Voice Billing active! Start speaking items freely (e.g. 2 kg sugar, sooji, milk)...",
        { id: "voice-billing-status", duration: 5000 }
      );
    } catch (err: any) {
      console.error("Could not start speech recognition:", err);
      toast.error("Could not activate microphone: " + (err.message || String(err)));
      shouldListenRef.current = false;
      setIsListening(false);
    }
  };

  const toggleListeningRef = useRef(toggleListening);
  toggleListeningRef.current = toggleListening;

  // Global F2 keyboard shortcut for hands-free voice billing toggle
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        toggleListeningRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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
      // If physical scale or simulator is active, default to the live scale tab!
      setWeighingTab(scale.isConnected ? "scale" : "weight");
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

  const confirmLineReview = (lineId: string) => {
    setCart((prev) => prev.map((l) => (l.lineId === lineId ? { ...l, needsReview: false, doubtReason: null } : l)));
  };

  const applyVisionItems = (staged: WebStagedVisionItem[]) => {
    setCart((prev) => {
      const next = [...prev];
      for (const s of staged) {
        const p = s.product;
        const unit = String(p.unit || "piece");
        const pricePaise = Number(p.price_paise || 0);
        const unitQty = Number(p.price_unit_qty || (unit === "piece" ? 1 : 1000));
        if (unit === "piece" && !s.needsReview) {
          const exIdx = next.findIndex((l) => l.productId === p.product_id && l.unit === "piece" && !l.priceOverridden && !l.needsReview);
          if (exIdx >= 0) {
            const ex = next[exIdx];
            const nq = ex.qty + s.qty;
            next[exIdx] = { ...ex, qty: nq, lineTotalPaise: lineTotal(nq, ex.pricePaise, ex.priceUnitQty) };
            continue;
          }
        }
        next.push({
          lineId: newLineId(),
          productId: p.product_id,
          name: p.name,
          brand: p.brand,
          ean: p.ean,
          sku: p.store_sku || p.sku,
          unit,
          priceUnitQty: unitQty,
          pricePaise,
          qty: s.qty,
          lineTotalPaise: lineTotal(s.qty, pricePaise, unitQty),
          enteredAs: s.enteredAs,
          onHand: Number(p.on_hand ?? 0),
          needsReview: s.needsReview,
          confidence: s.confidence,
          doubtReason: s.doubtReason,
        });
      }
      return next;
    });
  };

  // Loose goods: every weighing is its own line ("1 kg atta… aur 500 g" = two lines, both counted).
  const handleAddLooseItem = () => {
    if (!weighingProduct) return;
    const price = weighingProduct.price_paise;
    const unitQty = weighingProduct.price_unit_qty || 1000;
    let qty: number;
    let total: number;
    let enteredAs: "scale" | "weight" | "amount" = "weight";
    let requested: number | undefined;

    if (weighingTab === "scale") {
      qty = scale.reading.weightGrams;
      if (qty <= 0) {
        return toast.error("Place the item on the weighing scale (current weight is 0)");
      }
      total = lineTotal(qty, price, unitQty);
      enteredAs = "scale";
    } else if (weighingTab === "amount") {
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
      enteredAs = "weight";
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

  const setExactCartLineQty = (lineId: string, rawVal: number | string) => {
    const val = typeof rawVal === "string" ? parseFloat(rawVal) : rawVal;
    if (isNaN(val) || val <= 0) return;
    setCart((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        if (l.unit !== "piece") {
          const grams = Math.round(val);
          return {
            ...l,
            qty: grams,
            lineTotalPaise: lineTotal(grams, l.pricePaise, l.priceUnitQty),
            enteredAs: "weight" as const,
            requestedAmountPaise: undefined,
          };
        }
        const pieces = Math.max(1, Math.round(val));
        return {
          ...l,
          qty: pieces,
          lineTotalPaise: lineTotal(pieces, l.pricePaise, 1),
          enteredAs: "qty" as const,
        };
      })
    );
  };

  const removeLine = (lineId: string) => setCart((prev) => prev.filter((l) => l.lineId !== lineId));

  // ---- Totals: the server's quote when online; the same formulas locally when offline
  const discountPaise = Math.max(0, Math.round((parseFloat(discountRupees) || 0) * 100));
  const localItemsTotal = cart.reduce((s, l) => s + (Number(l.lineTotalPaise) || 0), 0);
  const localNet = Math.max(0, localItemsTotal - Math.min(discountPaise, localItemsTotal));
  const sig = useMemo(() => cartSig(cart, discountPaise), [cart, discountPaise]);
  const quoteValid = !!quote && quote.sig === sig && typeof quote.total_paise === "number" && !isNaN(quote.total_paise);
  const billItemsTotal = quoteValid ? Number(quote!.items_total_paise) || 0 : localItemsTotal;
  const billDiscount = quoteValid ? Number(quote!.discount_paise) || 0 : Math.min(discountPaise, localItemsTotal);
  const billTotal = quoteValid ? Number(quote!.total_paise) || 0 : roundToRupee(localNet);
  const billRoundOff = quoteValid ? Number(quote!.round_off_paise) || 0 : roundToRupee(localNet) - localNet;
  const billReady = cart.length > 0 && !quoteError;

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

  // System language setting (from settings / localStorage; default: 'en')
  const systemLang = typeof window !== "undefined" ? localStorage.getItem("cartpilot_language") || "en" : "en";
  const isHindi = systemLang === "hi";
  const t = (en: string, hi?: string) => (isHindi && hi ? `${en} (${hi})` : en);

  const completeDisabled = cart.length === 0 || submitting || !!quoteError || !billReady;

  return (
    <StoreAdminLayout>
      <div className="space-y-4 pb-12">
        <NewOrderAlert compact={true} />

        {/* 1. Top Control Strip: Scale Status & Counter Actions */}
        <div className="flex items-center justify-between gap-4 bg-white dark:bg-slate-900 px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
          <div className="flex items-center gap-2">
            <ScaleIndicator scale={scale} />
            {quoteOffline && (
              <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700 font-bold">
                Offline Mode
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {/* Counter Vision Scan Button */}
            <Button
              type="button"
              onClick={() => setVisionModalOpen(true)}
              className="h-9 px-3.5 rounded-xl font-bold text-xs gap-2 bg-teal-700 hover:bg-teal-800 text-white shadow-xs"
            >
              <Camera className="w-4 h-4" />
              <span>{t("Scan Counter", "कैमरा स्कैन")}</span>
            </Button>

            {/* Voice Billing Button */}
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                onClick={toggleListening}
                className={`h-9 px-3.5 rounded-xl font-bold text-xs gap-2 transition-all shadow-xs ${
                  isListening
                    ? "bg-rose-600 hover:bg-rose-700 text-white animate-pulse ring-4 ring-rose-400/30"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                {isListening ? (
                  <>
                    <MicOff className="w-4 h-4" />
                    <span>{t("Listening...", "बोलें...")}</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-4 h-4" />
                    <span>{t("Use Voice", "बोलकर सामान जोड़ें")}</span>
                    <kbd className="hidden md:inline-block ml-1 px-1.5 py-0.5 text-[10px] bg-emerald-700/60 rounded">F2</kbd>
                  </>
                )}
              </Button>

              {/* Language toggle: EN (Hinglish) vs हिन्दी */}
              <div className="hidden sm:flex items-center bg-slate-100 dark:bg-slate-800 rounded-xl p-0.5 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setSpeechLanguage("en-IN")}
                  className={`px-2 py-1 rounded-lg transition-all ${
                    speechLanguage === "en-IN"
                      ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  title="English & Hinglish speech recognition"
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => setSpeechLanguage("hi-IN")}
                  className={`px-2 py-1 rounded-lg transition-all ${
                    speechLanguage === "hi-IN"
                      ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-2xs font-bold"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                  title="हिन्दी (Hindi) speech recognition"
                >
                  हिन्दी
                </button>
              </div>
            </div>

            {/* Held Bills */}
            {heldBills.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="h-9 px-3 text-xs bg-amber-50 text-amber-900 border-amber-300 font-bold rounded-xl"
                onClick={() => setShowHeldBills(true)}
              >
                Held ({heldBills.length})
              </Button>
            )}

            {/* Recent bills */}
            <Button
              size="sm"
              variant="outline"
              className="h-9 px-3 text-xs gap-1.5 rounded-xl border-slate-300 dark:border-slate-700"
              onClick={openRecent}
            >
              <History className="h-4 w-4 text-slate-500" />
              <span className="hidden sm:inline">Recent</span>
            </Button>

            {failedSales.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                className="h-9 px-3 text-xs gap-1 border-rose-300 text-rose-700 rounded-xl"
                onClick={() => setShowFailed(true)}
              >
                <AlertTriangle className="h-4 w-4" /> {failedSales.length} Sync
              </Button>
            )}
          </div>
        </div>

        {/* 2. Fast Scanner / Item Search Row */}
        <div className="relative">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (barcodeInput.trim()) {
                handleBarcodeScan(e);
              } else if (searchResults.length > 0) {
                handleProductSelection(searchResults[0]);
                setBarcodeInput("");
                setSearchQuery("");
                setSearchResults([]);
              }
            }}
            className="flex gap-2 items-center"
          >
            <div className="relative flex-1">
              <div className="absolute left-3.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-slate-400 pointer-events-none">
                <Scan className="w-5 h-5 text-emerald-600" />
              </div>
              <Input
                ref={barcodeInputRef}
                placeholder={isHindi ? "Scan barcode or search item (बारकोड स्कैन करें या नाम लिखें)..." : "Scan barcode or search item (atta, sugar, parle g)..."}
                value={barcodeInput || searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setBarcodeInput(val);
                  handleSearch(val);
                }}
                className="pl-11 pr-24 h-13 text-base font-medium rounded-2xl border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xs focus-visible:ring-emerald-500"
                autoFocus
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleListening}
                  title="Speak item name"
                  className={`p-2 rounded-xl transition-all ${
                    isListening
                      ? "bg-rose-500 text-white animate-pulse"
                      : "bg-slate-100 hover:bg-emerald-100 text-slate-600 hover:text-emerald-700"
                  }`}
                >
                  <Mic className="w-4 h-4" />
                </button>
              </div>
            </div>

            <Button
              type="submit"
              className="h-13 px-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-sm shrink-0"
            >
              <Plus className="w-4 h-4 mr-1.5" />
              {t("Add Item", "जोड़ें")}
            </Button>
          </form>

          {/* Auto-complete Dropdown */}
          {(searchResults.length > 0 || (searching && (barcodeInput || searchQuery))) && (
            <div className="absolute z-40 left-0 right-0 mt-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {searching && searchResults.length === 0 && (
                <div className="px-5 py-4 text-sm text-slate-500">Searching store catalog…</div>
              )}
              {searchResults.map((item) => (
                <div
                  key={item.product_id}
                  onClick={() => {
                    handleProductSelection(item);
                    setBarcodeInput("");
                    setSearchQuery("");
                    setSearchResults([]);
                  }}
                  className="px-5 py-3.5 hover:bg-emerald-50/80 dark:hover:bg-slate-800/80 flex items-center justify-between cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-950 flex items-center justify-center text-emerald-700 font-bold text-xs shrink-0">
                      {item.unit !== "piece" ? <Scale className="w-4 h-4" /> : <ShoppingBag className="w-4 h-4" />}
                    </div>
                    <div>
                      <div className="font-bold text-base text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        {item.name}
                        {item.unit !== "piece" && (
                          <Badge className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 text-xs px-2 py-0 border-0 font-semibold">
                            Loose
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-2">
                        {item.brand && <span>{item.brand}</span>}
                        {item.brand && <span>&bull;</span>}
                        <span className="font-medium">Stock: {stockLabel(item)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="font-black text-emerald-600 dark:text-emerald-400 text-base">
                      {priceLabel(item)}
                    </div>
                    <span className="text-[11px] font-bold text-slate-400">Click to add ↵</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 3. Live Voice Activity Strip (When listening or recently matched items) */}
        {(isListening || interimTranscript || isProcessingVoice || voiceParsedItems.length > 0) && (
          <div className="p-3.5 bg-gradient-to-r from-emerald-900 via-slate-900 to-slate-900 text-white rounded-2xl shadow-md border border-emerald-800/50 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-in fade-in">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative shrink-0">
                <span className="flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                </span>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider">
                  <span>{t("Voice Recognition", "माइक चालू है")}</span>
                  {isProcessingVoice && <span className="text-amber-300 animate-pulse font-normal">&bull; Matching from DB...</span>}
                </div>
                <div className="text-sm font-medium text-slate-200 truncate mt-0.5">
                  {interimTranscript ? `"${interimTranscript}"` : isListening ? "Speak items freely: e.g. '2 kg sugar, 10 wala parle g'..." : "Voice ready"}
                </div>
              </div>
            </div>

            {/* Recognized Items Pills */}
            {voiceParsedItems.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <span className="text-[11px] font-bold text-slate-400">Added:</span>
                {voiceParsedItems.slice(0, 3).map((item, idx) => (
                  <Badge
                    key={idx}
                    className="bg-emerald-800/80 text-emerald-200 border border-emerald-600/50 text-xs px-2 py-0.5 font-medium flex items-center gap-1"
                  >
                    <CheckCircle className="w-3 h-3 text-emerald-400" />
                    <span>{item.qty} {item.unit || "pc"} {item.name} (₹{item.priceRupees})</span>
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 4. Spacious Cart Table Card */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
          {/* Table Header Strip with line count and quick actions */}
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-800/50">
            <div className="flex items-center gap-2.5">
              <div className="font-extrabold text-base text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span>{t("Cart Items", "बिल में सामान")}</span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">
                  {cart.length} {cart.length === 1 ? "item" : "items"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {cart.length > 0 && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs font-bold text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-100"
                    onClick={handleHoldBill}
                  >
                    {t("Hold Bill", "बिल रोकें")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs font-bold text-rose-600 hover:bg-rose-50 hover:text-rose-700 rounded-lg"
                    onClick={resetBill}
                  >
                    {t("Clear All", "सब हटाएं")}
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Cart Table Content */}
          {cart.length === 0 ? (
            <div className="py-16 px-4 flex flex-col items-center justify-center text-center">
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 flex items-center justify-center text-emerald-600 mb-3">
                <ShoppingBag className="w-8 h-8 opacity-60" />
              </div>
              <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">
                {t("Bill is empty", "बिल खाली है")}
              </h3>
              <p className="text-xs text-slate-500 max-w-sm mt-1">
                Scan barcode, search item name above, or tap the microphone to speak items.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 text-xs font-bold uppercase tracking-wider">
                    <th className="py-3 px-4 w-12 text-center">#</th>
                    <th className="py-3 px-4">{t("Item Name", "सामान का नाम")}</th>
                    <th className="py-3 px-4 w-56 text-center">{t("Quantity / Weight", "मात्रा")}</th>
                    <th className="py-3 px-4 w-32 text-right">{t("Rate", "दर")}</th>
                    <th className="py-3 px-4 w-36 text-right">{t("Amount", "रुपये")}</th>
                    <th className="py-3 px-4 w-16 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cart.map((line, idx) => {
                    const isLoose = line.unit !== "piece";
                    const short = line.onHand < line.qty;

                    return (
                      <tr
                        key={line.lineId}
                        className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors text-slate-800 dark:text-slate-200 ${
                          line.needsReview ? "bg-amber-50/90 border-l-4 border-l-amber-500" : ""
                        }`}
                      >
                        {/* Row Number */}
                        <td className="py-4 px-4 text-center font-bold text-slate-400 text-sm">
                          {idx + 1}
                        </td>

                        {/* Item Name & Details */}
                        <td className="py-4 px-4">
                          <div className="font-bold text-base text-slate-900 dark:text-slate-100 flex items-center gap-2 flex-wrap">
                            <span>{line.name}</span>
                            {line.needsReview && (
                              <div className="inline-flex items-center gap-1.5">
                                <Badge className="bg-amber-500 text-white text-[11px] py-0.5 px-2 border-0 font-bold">
                                  ⚠ {line.doubtReason || "Needs Check"}
                                </Badge>
                                <button
                                  type="button"
                                  onClick={() => confirmLineReview(line.lineId)}
                                  className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                                >
                                  Looks Right
                                </button>
                              </div>
                            )}
                            {line.enteredAs === "scale" && (
                              <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-xs py-0.5 px-2 border-0 font-bold gap-1 inline-flex items-center">
                                <Scale className="h-3 w-3 text-emerald-600" /> Scale Weighed
                              </Badge>
                            )}
                            {line.enteredAs === "amount" && line.requestedAmountPaise && (
                              <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-xs py-0.5 px-2 border-0 font-bold">
                                {rupees(line.requestedAmountPaise)}
                              </Badge>
                            )}
                            {isLoose && line.enteredAs !== "scale" && (
                              <Badge className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 text-xs py-0.5 px-2 border-0 font-semibold">
                                Loose
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                            {line.brand && <span>{line.brand}</span>}
                            {line.sku && <span className="font-mono text-slate-400">SKU: {line.sku}</span>}
                            {short && (
                              <span className="text-amber-600 font-semibold">
                                Low Stock: {formatQty(Math.max(0, line.onHand), line.unit)} in shop
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Quantity / Weight Stepper */}
                        <td className="py-4 px-4">
                          <div className="flex items-center justify-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 w-9 p-0 rounded-xl font-bold border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                              onClick={() => updateCartLineQty(line.lineId, -1)}
                            >
                              <Minus className="h-4 w-4" />
                            </Button>

                            <div className="flex items-center justify-center bg-white dark:bg-slate-900 border-2 border-slate-200 dark:border-slate-700 hover:border-emerald-500 focus-within:border-emerald-500 rounded-xl px-2 py-0.5 shadow-xs transition-all">
                              <input
                                type="number"
                                min="1"
                                step={line.unit === "piece" ? "1" : "50"}
                                value={line.qty}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) => {
                                  const val = parseFloat(e.target.value);
                                  if (!isNaN(val) && val > 0) {
                                    setExactCartLineQty(line.lineId, val);
                                  }
                                }}
                                className="w-14 text-center font-black text-base text-slate-900 dark:text-white bg-transparent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                title="Click to edit quantity directly"
                              />
                              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 select-none pr-1">
                                {line.unit === "piece" ? (line.qty === 1 ? "pc" : "pcs") : line.unit === "ml" ? "ml" : "g"}
                              </span>
                            </div>

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 w-9 p-0 rounded-xl font-bold border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                              onClick={() => updateCartLineQty(line.lineId, 1)}
                            >
                              <Plus className="h-4 w-4" />
                            </Button>

                            {/* Re-weigh quick action for loose goods */}
                            {isLoose && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                title="Re-weigh on scale"
                                className="h-8 px-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg ml-1"
                                onClick={() => {
                                  setWeighingProduct({
                                    product_id: line.productId,
                                    name: line.name,
                                    brand: line.brand,
                                    ean: line.ean,
                                    sku: line.sku,
                                    unit: line.unit,
                                    price_unit_qty: line.priceUnitQty,
                                    price_paise: line.pricePaise,
                                    on_hand: line.onHand,
                                  });
                                  setCustomWeightGrams(String(line.qty));
                                  setWeighingTab("scale");
                                }}
                              >
                                <Scale className="h-3.5 w-3.5 mr-1" />
                                Weigh
                              </Button>
                            )}
                          </div>
                        </td>

                        {/* Rate */}
                        <td className="py-4 px-4 text-right">
                          <span className="font-semibold text-slate-600 dark:text-slate-300 text-sm">
                            {rupees(line.pricePaise)}
                            <span className="text-xs text-slate-400">
                              {isLoose ? `/${line.unit === "ml" ? "L" : "kg"}` : " each"}
                            </span>
                          </span>
                        </td>

                        {/* Line Total Amount */}
                        <td className="py-4 px-4 text-right">
                          <span className="font-black text-lg text-emerald-700 dark:text-emerald-400">
                            {rupees(line.lineTotalPaise)}
                          </span>
                        </td>

                        {/* Remove Line */}
                        <td className="py-4 px-4 text-center">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-9 w-9 p-0 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition-colors"
                            onClick={() => removeLine(line.lineId)}
                            title="Remove item"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 5. Bottom Total & Payment / Create Bill Action */}
        {cart.length > 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
            {cart.some((l) => l.needsReview) && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  {cart.filter((l) => l.needsReview).length} item(s) highlighted in yellow have low vision confidence — click &quot;Looks Right&quot; above to confirm before billing.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                {(["cash", "upi", "card"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMode(m)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 border transition-all ${
                      paymentMode === m
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {m === "cash" && <Banknote className="w-4 h-4" />}
                    {m === "upi" && <QrCode className="w-4 h-4" />}
                    {m === "card" && <CreditCard className="w-4 h-4" />}
                    <span>{m === "cash" ? "Cash (Mark Paid)" : m === "upi" ? "UPI QR Code" : "Card"}</span>
                  </button>
                ))}
              </div>

              {paymentMode === "cash" && (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500 font-semibold">Cash Received (₹):</span>
                  <Input
                    type="number"
                    min={0}
                    placeholder="0"
                    value={tenderedAmount}
                    onChange={(e) => setTenderedAmount(e.target.value)}
                    className="h-8 w-24 text-right font-mono text-xs"
                  />
                  {changeDuePaise > 0 && (
                    <span className="font-extrabold text-emerald-700">
                      Change: {rupees(changeDuePaise)}
                    </span>
                  )}
                </div>
              )}
            </div>

            {paymentMode === "upi" && (
              <div className="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-col sm:flex-row items-center gap-4">
                {qrCodeDataUrl ? (
                  <img
                    src={qrCodeDataUrl}
                    alt="UPI Payment QR"
                    className="w-28 h-28 rounded-xl border border-slate-200 bg-white p-1 shrink-0"
                  />
                ) : (
                  <div className="text-xs text-amber-800 font-semibold">
                    Add your UPI ID in Settings to show a scannable QR code.
                  </div>
                )}
                <div className="flex-1 space-y-2 w-full">
                  <div className="text-xs font-bold text-slate-800">
                    {storeConfig.upi_vpa ? `Scan QR to pay ${rupees(billTotal)} to ${storeConfig.upi_vpa}` : "UPI Payment"}
                  </div>
                  <label className="flex items-center gap-2 text-xs font-bold text-emerald-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={upiConfirmed}
                      onChange={(e) => setUpiConfirmed(e.target.checked)}
                      className="w-4 h-4 accent-emerald-600 rounded"
                    />
                    <span>Customer paid via UPI (confirm received)</span>
                  </label>
                  <Input
                    placeholder="Optional UPI / UTR reference"
                    value={upiRef}
                    onChange={(e) => setUpiRef(e.target.value)}
                    className="h-8 text-xs max-w-xs bg-white"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
              <div className="flex items-center gap-6">
                <div>
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    {t("Total Bill", "कुल बिल")}
                  </span>
                  <div className="text-3xl sm:text-4xl font-black text-emerald-600 dark:text-emerald-400 tracking-tight">
                    {rupees(billTotal)}
                  </div>
                </div>

                {/* Optional Quick Discount */}
                <div className="hidden md:flex items-center gap-2 pl-6 border-l border-slate-200 dark:border-slate-800">
                  <span className="text-xs font-semibold text-slate-500">Discount (₹):</span>
                  <Input
                    type="number"
                    min={0}
                    placeholder="0"
                    value={discountRupees}
                    onChange={(e) => setDiscountRupees(e.target.value)}
                    className="h-8 w-20 text-right text-xs rounded-lg"
                  />
                  {billRoundOff !== 0 && (
                    <span className="text-xs text-slate-400 ml-2">
                      Round off: {billRoundOff > 0 ? "+" : "-"}{rupees(Math.abs(billRoundOff))}
                    </span>
                  )}
                </div>
              </div>

              {quoteError && (
                <div className="text-xs text-rose-700 bg-rose-50 p-2.5 rounded-xl border border-rose-200 max-w-sm">
                  {quoteError}
                </div>
              )}

              <Button
                className="h-14 px-8 text-lg font-black bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl shadow-lg shadow-emerald-600/25 transition-all hover:scale-[1.01]"
                disabled={completeDisabled}
                onClick={handleCompleteSale}
              >
                {submitting ? (
                  "Creating Bill..."
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    {paymentMode === "cash"
                      ? t("Mark Paid (Cash)", "नकद भुगतान पूरा करें")
                      : paymentMode === "upi"
                      ? t("Complete UPI Bill", "UPI बिल पूरा करें")
                      : t("Create Bill", "बिल बनाएं")}
                    <ArrowRight className="h-5 w-5" />
                  </span>
                )}
              </Button>
            </div>
          </div>
        )}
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
        <DialogContent className="sm:max-w-lg max-h-[88vh] flex flex-col p-0 overflow-hidden rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800">
          <div className="p-5 pb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
            <DialogHeader className="text-left space-y-1">
              <DialogTitle className="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  <Scale className="h-4 w-4" />
                </div>
                <span className="truncate">{weighingProduct?.name}</span>
              </DialogTitle>
              <p className="text-xs text-slate-500">
                Rate <span className="font-bold text-emerald-600">{rupees(weighPrice)}</span> per {weighPerLabel} • In stock{" "}
                <span className="font-semibold text-slate-700 dark:text-slate-300">{formatQty(weighingProduct?.on_hand || 0, weighUnit)}</span>
              </p>
            </DialogHeader>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-5 py-3 space-y-3.5">
            <Tabs value={weighingTab} onValueChange={(v) => setWeighingTab(v as any)} className="w-full">
              <TabsList className="grid grid-cols-3 w-full bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl">
                <TabsTrigger value="scale" className="gap-1.5 text-xs font-bold relative rounded-lg">
                  <Scale className={`h-3.5 w-3.5 ${scale.isConnected ? "text-emerald-600" : ""}`} />
                  <span>Live Scale</span>
                  {scale.isConnected && (
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse ml-0.5" />
                  )}
                </TabsTrigger>
                <TabsTrigger value="weight" className="gap-1.5 text-xs font-bold rounded-lg">
                  <Scale className="h-3.5 w-3.5" /> Presets
                </TabsTrigger>
                <TabsTrigger value="amount" className="gap-1.5 text-xs font-bold rounded-lg">
                  <IndianRupee className="h-3.5 w-3.5" /> By rupees
                </TabsTrigger>
              </TabsList>

              {/* Live Scale Tab */}
              <TabsContent value="scale" className="space-y-3.5 pt-2">
                {scale.isConnected ? (
                  <div className="space-y-3">
                    {/* Digital Scale LCD Display */}
                    <div className="p-4 bg-slate-950 text-emerald-400 rounded-2xl border border-slate-800 shadow-inner flex flex-col items-center justify-center font-mono">
                      <div className="w-full flex justify-between items-center text-[10px] text-slate-400 uppercase tracking-widest mb-1">
                        <span className="truncate max-w-[200px]">{scale.portInfo || "Digital Pan"}</span>
                        <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${scale.reading.isStable ? "bg-emerald-950 text-emerald-300 border border-emerald-800" : "bg-amber-950 text-amber-300 border border-amber-800 animate-pulse"}`}>
                          {scale.reading.isStable ? "● STABLE" : "○ WEIGHING..."}
                        </span>
                      </div>
                      <div className="text-3xl sm:text-4xl font-black tracking-tight text-emerald-400 py-1 drop-shadow-[0_0_12px_rgba(52,211,153,0.35)]">
                        {scale.reading.weightKg.toFixed(3)} <span className="text-lg font-bold text-emerald-500/80">kg</span>
                      </div>
                      <div className="text-xs text-slate-400 font-sans mt-0.5">
                        ({scale.reading.weightGrams} grams)
                      </div>
                    </div>

                    {/* Calculated Amount preview for scale weight */}
                    <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                      <div>
                        <span className="text-xs text-slate-500 font-medium">Calculated bill amount</span>
                        <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                          {rupees(lineTotal(scale.reading.weightGrams, weighPrice, weighUnitQty))}
                        </div>
                      </div>
                      <div className="text-right">
                        <Badge variant="outline" className="font-mono text-xs font-bold border-emerald-300 bg-emerald-100/50 text-emerald-800">
                          {formatQty(scale.reading.weightGrams, weighUnit)}
                        </Badge>
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium mt-1">
                          Rate: {rupees(weighPrice)}/{weighPerLabel}
                        </div>
                      </div>
                    </div>

                    {/* Quick Scale controls (Tare + Simulation presets) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs font-bold gap-1.5 text-slate-700 rounded-xl hover:bg-slate-100"
                        onClick={scale.tare}
                      >
                        <Radio className="h-3.5 w-3.5 text-slate-500" /> Zero / Tare
                      </Button>

                      {scale.isSimulated && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Demo:</span>
                          {[250, 500, 1000, 2000].map((g) => (
                            <Button
                              key={g}
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px] font-mono font-bold rounded-lg"
                              onClick={() => scale.setSimulatedWeight(g, true)}
                            >
                              {g >= 1000 ? `${g/1000}kg` : `${g}g`}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="p-5 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-2xl text-center space-y-3">
                    <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center mx-auto">
                      <Scale className="h-5 w-5" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">No Weighing Scale Connected</h4>
                      <p className="text-xs text-slate-500 max-w-xs mx-auto mt-1">
                        Connect your counter scale via Wireless Bluetooth or USB cable, or test with the simulator.
                      </p>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2 justify-center pt-1">
                      {scale.isSupported && (
                        <Button
                          type="button"
                          size="sm"
                          className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs h-8 rounded-xl"
                          onClick={() => scale.connect()}
                        >
                          Connect USB Scale
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-xs h-8 font-semibold rounded-xl"
                        onClick={() => scale.toggleSimulation(true)}
                      >
                        Use Demo Scale Simulator
                      </Button>
                    </div>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="weight" className="space-y-3.5 pt-2">
                <div className="grid grid-cols-4 gap-2">
                  {weighPresets.slice(0, 8).map((w) => (
                    <Button
                      key={w}
                      type="button"
                      variant={customWeightGrams === String(w) ? "default" : "outline"}
                      className={`h-9 text-xs font-bold rounded-xl transition-all ${customWeightGrams === String(w) ? "bg-emerald-600 text-white shadow-xs" : ""}`}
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
                    className="font-bold text-base h-11 pr-14 font-mono rounded-xl"
                  />
                  <span className="absolute right-3 top-3 text-xs text-slate-400 font-bold">{weighUnit === "ml" ? "ml" : "grams"}</span>
                </div>
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                  <div>
                    <span className="text-xs text-slate-500 font-medium">Amount</span>
                    <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">{rupees(lineTotal(weighGrams, weighPrice, weighUnitQty))}</div>
                  </div>
                  <Badge variant="outline" className="font-mono text-xs font-bold border-emerald-300 bg-emerald-100/50 text-emerald-800">
                    {formatQty(weighGrams, weighUnit)}
                  </Badge>
                </div>
              </TabsContent>

              <TabsContent value="amount" className="space-y-3.5 pt-2">
                <div className="grid grid-cols-4 gap-2">
                  {[10, 20, 50, 100].map((amt) => (
                    <Button
                      key={amt}
                      type="button"
                      variant={targetAmountRupees === String(amt) ? "default" : "outline"}
                      className={`h-9 text-xs font-bold rounded-xl transition-all ${targetAmountRupees === String(amt) ? "bg-emerald-600 text-white shadow-xs" : ""}`}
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
                    className="pl-8 font-bold text-base h-11 font-mono rounded-xl"
                  />
                </div>
                <div className="p-3 bg-amber-50 dark:bg-amber-950/30 rounded-xl border border-amber-200 dark:border-amber-800 flex items-center justify-between">
                  <div>
                    <span className="text-xs text-slate-500 font-medium">Weigh out</span>
                    <div className="text-2xl font-black text-amber-700 dark:text-amber-300">{formatQty(amountPreview.qty, weighUnit)}</div>
                  </div>
                  <Badge variant="outline" className="font-mono text-xs font-bold border-amber-300 bg-amber-100/50 text-amber-800">
                    Charge {rupees(amountPreview.total)}
                  </Badge>
                </div>
              </TabsContent>
            </Tabs>
          </div>

          <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 shrink-0 flex items-center justify-end gap-2.5">
            <Button variant="outline" className="h-10 px-4 rounded-xl font-bold text-xs" onClick={() => setWeighingProduct(null)}>
              Cancel
            </Button>
            <Button className="h-10 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs gap-1.5" onClick={handleAddLooseItem}>
              {weighingTab === "scale" && <Scale className="h-4 w-4" />}
              {weighingTab === "scale" && scale.isConnected && scale.reading.weightGrams > 0
                ? `Add Weighed (${formatQty(scale.reading.weightGrams, weighUnit)})`
                : "Add to bill"}
            </Button>
          </div>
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
        <div
          id="thermal-receipt"
          className="hidden print:block"
          style={{
            fontFamily: "'Courier New', ui-monospace, SFMono-Regular, monospace",
            fontVariantNumeric: "tabular-nums",
            padding: "8px 6px",
            borderTop: "2px dashed #000",
            borderBottom: "2px dashed #000",
          }}
        >
          <div style={{ textAlign: "center", paddingBottom: "6px", borderBottom: "1px dashed #000" }}>
            <div style={{ fontWeight: 800, fontSize: "13px", letterSpacing: "0.06em" }}>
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
      {storeId && (
        <VisionCounterModal
          open={visionModalOpen}
          onOpenChange={setVisionModalOpen}
          storeId={storeId}
          onApplyScanned={applyVisionItems}
        />
      )}
    </StoreAdminLayout>
  );
}
