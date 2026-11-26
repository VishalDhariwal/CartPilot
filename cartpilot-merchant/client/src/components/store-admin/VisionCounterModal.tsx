import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Check, CheckCircle2, Loader2, RefreshCw, Search, Trash2, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";
import { formatQty, rupees } from "@/lib/pricing";

export interface WebStagedVisionItem {
  product: any;
  qty: number;
  enteredAs: "qty" | "weight";
  needsReview: boolean;
  confidence: number;
  doubtReason?: string | null;
}

interface ReviewRow {
  boxId: string;
  boxNorm: [number, number, number, number];
  cropB64?: string | null;
  confidence: number;
  tier: "high" | "low_confidence" | "unmatched";
  doubtReason?: string | null;
  selectedProduct: any | null;
  originalProductId?: string | null;
  candidates: any[];
  qty: number;
  confirmed: boolean;
  rememberOnSave: boolean;
  action: "confirm" | "swap" | "assign" | "remove";
}

function compressFileOrCanvasToJpegB64(source: HTMLVideoElement | File): Promise<{ dataUrl: string; b64: string }> {
  return new Promise((resolve, reject) => {
    const finishFromCanvas = (canvas: HTMLCanvasElement) => {
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      const b64 = dataUrl.split(",")[1] || "";
      resolve({ dataUrl, b64 });
    };

    const drawScaled = (w: number, h: number, draw: (ctx: CanvasRenderingContext2D, nw: number, nh: number) => void) => {
      const maxDim = 1200;
      const scale = Math.min(1, maxDim / Math.max(1, w, h));
      const nw = Math.max(1, Math.round(w * scale));
      const nh = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = nw;
      canvas.height = nh;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("Canvas unavailable"));
      draw(ctx, nw, nh);
      finishFromCanvas(canvas);
    };

    if (source instanceof HTMLVideoElement) {
      return drawScaled(source.videoWidth || 1280, source.videoHeight || 720, (ctx, nw, nh) => {
        ctx.drawImage(source, 0, 0, nw, nh);
      });
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed reading image file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file"));
      img.onload = () => {
        drawScaled(img.width, img.height, (ctx, nw, nh) => {
          ctx.drawImage(img, 0, 0, nw, nh);
        });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(source);
  });
}

export function VisionCounterModal({
  open,
  onOpenChange,
  storeId,
  onApplyScanned,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  onApplyScanned: (items: WebStagedVisionItem[]) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanId, setScanId] = useState<string | undefined>(undefined);
  const [latencyMs, setLatencyMs] = useState(0);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [focusedBoxId, setFocusedBoxId] = useState<string | null>(null);

  const [pickerBoxId, setPickerBoxId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerResults, setPickerResults] = useState<any[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);

  const stopWebcam = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopWebcam();
      setPreviewUrl(null);
      setRows([]);
      setScanId(undefined);
      setCameraError(null);
      setPickerBoxId(null);
      setFocusedBoxId(null);
      return;
    }

    if (previewUrl) return;
    let cancelled = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError("Webcam unavailable — you can still upload or drop a counter photo below.");
        }
      });

    return () => {
      cancelled = true;
      stopWebcam();
    };
  }, [open, previewUrl]);

  useEffect(() => {
    if (!pickerBoxId || !pickerQuery.trim()) {
      setPickerResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setPickerBusy(true);
      try {
        const res = await platformApi.posLookup(storeId, { q: pickerQuery.trim() });
        setPickerResults(res?.results || res?.items || []);
      } catch {
        setPickerResults([]);
      } finally {
        setPickerBusy(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [pickerBoxId, pickerQuery, storeId]);

  const runScanPayload = async (dataUrl: string, b64: string) => {
    setScanning(true);
    setPreviewUrl(dataUrl);
    stopWebcam();
    try {
      const res = await platformApi.posVisionScan(storeId, { image_b64: b64 });
      setScanId(res.scan_id);
      setLatencyMs(res.latency_ms || 0);

      const mapped: ReviewRow[] = (res.detections || []).map((d: any, idx: number) => {
        const tier = d.confidence_tier || "unmatched";
        const primary = d.primary || null;
        const unit = String(primary?.unit || "piece").toLowerCase();
        const defLoose =
          Array.isArray(primary?.quick_weights) && primary.quick_weights.length
            ? Number(primary.quick_weights[0])
            : 500;
        return {
          boxId: d.box_id || `box_${idx + 1}`,
          boxNorm: (d.box_norm || [0.1, 0.1, 0.9, 0.9]) as [number, number, number, number],
          cropB64: d.crop_b64 || null,
          confidence: Number(d.confidence || 0),
          tier,
          doubtReason: d.doubt_reason || null,
          selectedProduct: primary,
          originalProductId: primary?.product_id || null,
          candidates: d.candidates || [],
          qty: unit === "piece" ? 1 : defLoose,
          confirmed: tier === "high",
          rememberOnSave: tier !== "high",
          action: tier === "high" ? "confirm" : primary ? "confirm" : "assign",
        };
      });

      // Highlight & pin doubtful / unmatched items first
      mapped.sort((a, b) => {
        const rank = { unmatched: 0, low_confidence: 1, high: 2 };
        return rank[a.tier] - rank[b.tier];
      });
      setRows(mapped);
    } catch (err: any) {
      toast.error(err?.message || "Vision scan failed. Check that local vision worker is running.");
      setPreviewUrl(null);
    } finally {
      setScanning(false);
    }
  };

  const handleSnapWebcam = async () => {
    if (!videoRef.current || scanning) return;
    try {
      const { dataUrl, b64 } = await compressFileOrCanvasToJpegB64(videoRef.current);
      await runScanPayload(dataUrl, b64);
    } catch {
      toast.error("Could not capture frame from webcam");
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { dataUrl, b64 } = await compressFileOrCanvasToJpegB64(file);
      await runScanPayload(dataUrl, b64);
    } catch {
      toast.error("Could not read image");
    } finally {
      e.target.value = "";
    }
  };

  const swapProduct = (boxId: string, prod: any, isAssign = false) => {
    const unit = String(prod.unit || "piece").toLowerCase();
    const defLoose =
      Array.isArray(prod.quick_weights) && prod.quick_weights.length ? Number(prod.quick_weights[0]) : 500;
    setRows((prev) =>
      prev.map((r) =>
        r.boxId === boxId
          ? {
              ...r,
              selectedProduct: prod,
              tier: unit === "piece" ? "high" : "low_confidence",
              qty: unit === "piece" ? 1 : defLoose,
              confirmed: unit === "piece",
              action: isAssign ? "assign" : "swap",
              rememberOnSave: true,
              doubtReason: unit === "piece" ? null : "Loose item — confirm weight",
            }
          : r
      )
    );
    setPickerBoxId(null);
    setPickerQuery("");
  };

  const handleApply = () => {
    const valid = rows.filter((r) => r.selectedProduct);
    if (valid.length === 0) {
      toast.error("No items assigned yet");
      return;
    }

    const corrections = valid
      .filter((r) => r.action === "swap" || r.action === "assign" || r.tier !== "high")
      .map((r) => ({
        box_id: r.boxId,
        detected_product_id: r.originalProductId || undefined,
        confirmed_product_id: r.selectedProduct?.product_id,
        action: r.action,
        crop_b64: r.rememberOnSave ? r.cropB64 || undefined : undefined,
        save_crop_as_ref: r.rememberOnSave,
      }));
    if (corrections.length > 0) {
      void platformApi.posVisionFeedback(storeId, { scan_id: scanId, corrections }).catch(() => {});
    }

    onApplyScanned(
      valid.map((r) => {
        const unit = String(r.selectedProduct.unit || "piece").toLowerCase();
        return {
          product: r.selectedProduct,
          qty: r.qty,
          enteredAs: unit === "piece" ? "qty" : "weight",
          needsReview: !r.confirmed,
          confidence: r.confidence,
          doubtReason: r.doubtReason,
        };
      })
    );
    onOpenChange(false);
  };

  const unconfirmedCount = rows.filter((r) => !r.confirmed || !r.selectedProduct).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] flex flex-col p-0 overflow-hidden rounded-2xl">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
          <DialogTitle className="flex items-center justify-between gap-2 text-lg font-black">
            <span className="flex items-center gap-2">
              <Camera className="w-5 h-5 text-emerald-600" />
              Counter Vision Scanner (Apache-2.0 RF-DETR + DINOv2)
            </span>
            {previewUrl && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setPreviewUrl(null);
                  setRows([]);
                }}
                className="h-8 gap-1.5 text-xs font-bold"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Rescan
              </Button>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Snap or upload a photo of items placed on the counter. Doubtful or low-confidence items are highlighted in amber for fast owner verification.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleUploadFile} />

          {!previewUrl ? (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-video flex items-center justify-center border border-slate-800">
                {cameraError ? (
                  <p className="text-xs text-slate-300 px-6 text-center">{cameraError}</p>
                ) : (
                  <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                )}
              </div>
              <div className="flex items-center justify-center gap-3">
                {!cameraError && (
                  <Button
                    type="button"
                    onClick={handleSnapWebcam}
                    disabled={scanning}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-2 rounded-xl"
                  >
                    <Camera className="w-4 h-4" /> Capture & Identify Items
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={scanning}
                  className="font-bold gap-2 rounded-xl"
                >
                  <Upload className="w-4 h-4" /> Upload Counter Photo
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4 items-start">
              {/* Left: Photo + Color-Coded Bounding Boxes */}
              <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-200">
                <img src={previewUrl} alt="Scanned counter" className="w-full h-auto block" />
                {rows.map((r) => {
                  const [x1, y1, x2, y2] = r.boxNorm;
                  const isUnknown = !r.selectedProduct || r.tier === "unmatched";
                  const isDoubt = !isUnknown && (!r.confirmed || r.tier === "low_confidence");
                  const borderColor = isUnknown ? "#ef4444" : isDoubt ? "#f59e0b" : "#10b981";
                  return (
                    <button
                      key={r.boxId}
                      type="button"
                      onClick={() => setFocusedBoxId(r.boxId)}
                      style={{
                        left: `${x1 * 100}%`,
                        top: `${y1 * 100}%`,
                        width: `${Math.max(4, (x2 - x1) * 100)}%`,
                        height: `${Math.max(4, (y2 - y1) * 100)}%`,
                        borderColor,
                        borderStyle: isUnknown ? "dashed" : "solid",
                        borderWidth: focusedBoxId === r.boxId ? 3 : 2,
                      }}
                      className="absolute rounded-md cursor-pointer transition-all"
                    >
                      <span
                        style={{ backgroundColor: borderColor }}
                        className="absolute -top-5 left-0 px-1.5 py-0.5 text-[10px] font-bold text-white rounded whitespace-nowrap max-w-[140px] truncate"
                      >
                        {isUnknown
                          ? "Unknown"
                          : !r.confirmed
                          ? `Check? ${Math.round(r.confidence * 100)}%`
                          : r.selectedProduct.name}
                      </span>
                    </button>
                  );
                })}
                {scanning && (
                  <div className="absolute inset-0 bg-slate-950/65 flex flex-col items-center justify-center text-white gap-2">
                    <Loader2 className="w-7 h-7 animate-spin" />
                    <span className="text-xs font-bold">Detecting & matching counter items…</span>
                  </div>
                )}
              </div>

              {/* Right: Pinned Doubt Cards & Review Controls */}
              <div className="space-y-2.5 max-h-[55vh] overflow-y-auto pr-1">
                {unconfirmedCount > 0 && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      {unconfirmedCount} highlighted item{unconfirmedCount === 1 ? "" : "s"} need confirmation
                    </span>
                  </div>
                )}

                {rows.map((r) => {
                  const isUnknown = !r.selectedProduct;
                  const isDoubt = !isUnknown && (!r.confirmed || r.tier !== "high");
                  const unit = String(r.selectedProduct?.unit || "piece").toLowerCase();
                  const isLoose = r.selectedProduct && unit !== "piece";
                  const weights: number[] =
                    Array.isArray(r.selectedProduct?.quick_weights) && r.selectedProduct.quick_weights.length
                      ? r.selectedProduct.quick_weights
                      : [100, 250, 500, 1000];

                  return (
                    <div
                      key={r.boxId}
                      className={`p-3 rounded-xl border-2 space-y-2 transition-all ${
                        isUnknown
                          ? "bg-rose-50 border-rose-400"
                          : isDoubt
                          ? "bg-amber-50 border-amber-400"
                          : "bg-emerald-50/40 border-emerald-200"
                      } ${focusedBoxId === r.boxId ? "ring-2 ring-slate-900" : ""}`}
                    >
                      <div className="flex items-start gap-2.5">
                        {r.cropB64 && (
                          <img
                            src={`data:image/jpeg;base64,${r.cropB64}`}
                            alt="crop"
                            className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge
                              className={`text-[10px] border-0 font-bold ${
                                isUnknown
                                  ? "bg-rose-600 text-white"
                                  : isDoubt
                                  ? "bg-amber-500 text-white"
                                  : "bg-emerald-600 text-white"
                              }`}
                            >
                              {isUnknown
                                ? "Unknown"
                                : isDoubt
                                ? `Needs Check · ${Math.round(r.confidence * 100)}%`
                                : `Confirmed · ${Math.round(r.confidence * 100)}%`}
                            </Badge>
                          </div>
                          <div className="font-bold text-sm text-slate-900 mt-1 truncate">
                            {r.selectedProduct ? r.selectedProduct.name : "Assign product below"}
                          </div>
                          {r.selectedProduct && (
                            <div className="text-xs font-bold text-emerald-700">
                              {rupees(r.selectedProduct.price_paise)}
                              {isLoose ? ` / ${formatQty(r.selectedProduct.price_unit_qty || 1000, unit)}` : ""}
                            </div>
                          )}
                          {r.doubtReason && !r.confirmed && (
                            <p className="text-[11px] font-semibold text-amber-800 mt-0.5">{r.doubtReason}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setRows((prev) => prev.filter((x) => x.boxId !== r.boxId))}
                          className="text-slate-400 hover:text-rose-600 p-1"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {isLoose && (
                        <div className="flex flex-wrap gap-1.5">
                          {weights.slice(0, 5).map((w) => (
                            <button
                              key={w}
                              type="button"
                              onClick={() =>
                                setRows((prev) =>
                                  prev.map((x) => (x.boxId === r.boxId ? { ...x, qty: w, confirmed: true } : x))
                                )
                              }
                              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                                r.qty === w
                                  ? "bg-emerald-600 text-white border-emerald-600"
                                  : "bg-white text-slate-700 border-slate-300"
                              }`}
                            >
                              {formatQty(w, unit)}
                            </button>
                          ))}
                        </div>
                      )}

                      {r.candidates.length > 0 && isDoubt && (
                        <div className="flex flex-wrap gap-1.5">
                          {r.candidates.map((cand) => (
                            <button
                              key={cand.product_id}
                              type="button"
                              onClick={() => swapProduct(r.boxId, cand, isUnknown)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                                cand.product_id === r.selectedProduct?.product_id
                                  ? "bg-slate-900 text-white border-slate-900"
                                  : "bg-white text-slate-700 border-slate-300 hover:border-slate-500"
                              }`}
                            >
                              {cand.name} · {rupees(cand.price_paise)}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2 flex-wrap">
                        {r.selectedProduct && !r.confirmed && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.boxId === r.boxId ? { ...x, confirmed: true, action: "confirm" } : x
                                )
                              )
                            }
                            className="h-7 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                          >
                            <Check className="w-3 h-3" /> Looks Right
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setPickerBoxId(pickerBoxId === r.boxId ? null : r.boxId);
                            setPickerQuery("");
                          }}
                          className="h-7 px-2.5 text-[11px] bg-white gap-1"
                        >
                          <Search className="w-3 h-3" /> {r.selectedProduct ? "Change" : "Pick Product"}
                        </Button>
                        {(r.action === "swap" || r.action === "assign") && (
                          <label className="ml-auto flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
                            <Checkbox
                              checked={r.rememberOnSave}
                              onCheckedChange={(v) =>
                                setRows((prev) =>
                                  prev.map((x) =>
                                    x.boxId === r.boxId ? { ...x, rememberOnSave: Boolean(v) } : x
                                  )
                                )
                              }
                            />
                            Remember photo
                          </label>
                        )}
                      </div>

                      {pickerBoxId === r.boxId && (
                        <div className="bg-white border border-slate-300 rounded-xl p-2 space-y-1.5">
                          <Input
                            placeholder="Search item name or SKU..."
                            value={pickerQuery}
                            onChange={(e) => setPickerQuery(e.target.value)}
                            className="h-8 text-xs"
                            autoFocus
                          />
                          {pickerBusy && <p className="text-[11px] text-slate-400 px-1">Searching…</p>}
                          {pickerResults.slice(0, 6).map((p) => (
                            <button
                              key={p.product_id}
                              type="button"
                              onClick={() => swapProduct(r.boxId, p, isUnknown)}
                              className="w-full text-left px-2 py-1.5 text-xs rounded-lg hover:bg-emerald-50 flex items-center justify-between"
                            >
                              <span className="font-bold text-slate-800 truncate pr-2">{p.name}</span>
                              <span className="font-bold text-emerald-700 shrink-0">{rupees(p.price_paise)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {previewUrl && (
          <DialogFooter className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between sm:justify-between">
            <span className="text-xs text-slate-500">
              {latencyMs > 0 ? `Detected in ${(latencyMs / 1000).toFixed(2)}s · ` : ""}
              {rows.filter((r) => r.selectedProduct).length} ready
            </span>
            <Button
              type="button"
              onClick={handleApply}
              disabled={rows.filter((r) => r.selectedProduct).length === 0 || scanning}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-1.5 rounded-xl"
            >
              <CheckCircle2 className="w-4 h-4" />
              Add {rows.filter((r) => r.selectedProduct).length} Items to Bill
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
