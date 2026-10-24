import React, { useState, useEffect, useRef } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { platformApi } from "@/lib/api/platform";
import { toast } from "sonner";
import { Search, Barcode, ArrowRight, ArrowLeft, Check, Plus, AlertCircle } from "lucide-react";

interface AddItemSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  onItemAdded: (productId: string) => void;
  onOpenExistingItem: (productId: string) => void;
}

export function AddItemSheet({
  open,
  onOpenChange,
  storeId,
  onItemAdded,
  onOpenExistingItem,
}: AddItemSheetProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const barcodeInputRef = useRef<HTMLInputElement>(null);

  // Step 1: Find
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<any[]>([]);

  // Step 2 & 3 Form Fields
  const [selectedMasterId, setSelectedMasterId] = useState<string | null>(null);
  const [ean, setEan] = useState("");
  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [unitType, setUnitType] = useState<"piece" | "kg" | "litre">("piece");
  const [packSize, setPackSize] = useState("");
  const [priceRupees, setPriceRupees] = useState("");
  const [mrpRupees, setMrpRupees] = useState("");
  const [costRupees, setCostRupees] = useState("");
  const [openingStock, setOpeningStock] = useState("");
  const [taxRatePercent, setTaxRatePercent] = useState("0");
  const [listOnline, setListOnline] = useState(false);
  const [selectedPackOptions, setSelectedPackOptions] = useState<number[]>([0.5, 1, 2]);
  const [customPackKg, setCustomPackKg] = useState("");
  const [categories, setCategories] = useState<any[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(1);
      resetForm();
      loadCategories();
      setTimeout(() => barcodeInputRef.current?.focus(), 150);
    }
  }, [open, storeId]);

  const loadCategories = async () => {
    try {
      const res = await platformApi.getCategories(storeId);
      setCategories(res.categories || []);
      if (res.categories?.length > 0 && !categoryId) {
        setCategoryId(res.categories[0].id);
      }
    } catch {
      // fallback
    }
  };

  const resetForm = () => {
    setSearchQuery("");
    setSearchResults([]);
    setSelectedMasterId(null);
    setEan("");
    setName("");
    setBrand("");
    setUnitType("piece");
    setPackSize("");
    setPriceRupees("");
    setMrpRupees("");
    setCostRupees("");
    setOpeningStock("");
    setTaxRatePercent("0");
    setListOnline(false);
    setSelectedPackOptions([0.5, 1, 2]);
    setCustomPackKg("");
  };

  const handleSearch = async (val: string) => {
    setSearchQuery(val);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      return;
    }

    setSearching(true);
    try {
      const isDigits = /^\d{8,14}$/.test(trimmed);
      const res = await platformApi.lookupProducts(storeId, isDigits ? { ean: trimmed } : { q: trimmed });
      setSearchResults(res.products || []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleSelectProduct = (p: any) => {
    if (p.in_this_store) {
      onOpenExistingItem(p.id);
      onOpenChange(false);
      return;
    }

    setSelectedMasterId(p.id);
    setEan(p.ean || "");
    setName(p.name || "");
    setBrand(p.brand || "");
    if (p.category_id) setCategoryId(p.category_id);
    if (p.unit === "kg" || p.unit === "g") setUnitType("kg");
    else if (p.unit === "litre" || p.unit === "ml") setUnitType("litre");
    else setUnitType("piece");

    setPackSize(p.pack_size || "");
    if (p.mrp_paise) setMrpRupees((p.mrp_paise / 100).toFixed(2));
    setStep(2);
  };

  const handleSkipToDetails = () => {
    const isDigits = /^\d{8,14}$/.test(searchQuery.trim());
    if (isDigits) {
      setEan(searchQuery.trim());
    } else if (searchQuery.trim()) {
      setName(searchQuery.trim());
    }
    setStep(2);
  };

  const togglePackOption = (kgVal: number) => {
    setSelectedPackOptions((prev) =>
      prev.includes(kgVal) ? prev.filter((v) => v !== kgVal) : [...prev, kgVal].sort((a, b) => a - b)
    );
  };

  const addCustomPackOption = () => {
    const parsed = parseFloat(customPackKg);
    if (!isNaN(parsed) && parsed > 0 && !selectedPackOptions.includes(parsed)) {
      setSelectedPackOptions((prev) => [...prev, parsed].sort((a, b) => a - b));
      setCustomPackKg("");
    }
  };

  const handleSave = async (andAddAnother: boolean = false) => {
    if (!name.trim()) {
      toast.error("Item name is required");
      return;
    }
    if (!priceRupees || isNaN(parseFloat(priceRupees)) || parseFloat(priceRupees) <= 0) {
      toast.error("Valid price is required");
      return;
    }
    if (!categoryId) {
      toast.error("Please select a category");
      return;
    }

    const priceNum = parseFloat(priceRupees);
    const mrpNum = mrpRupees ? parseFloat(mrpRupees) : null;
    if (mrpNum !== null && priceNum > mrpNum) {
      toast.error("Counter price cannot be higher than MRP");
      return;
    }

    setSubmitting(true);
    try {
      const payload: any = {
        product_id: selectedMasterId || undefined,
        ean: ean.trim() || undefined,
        name: name.trim(),
        brand: brand.trim() || null,
        category_id: categoryId,
        unit: unitType,
        pack_size: unitType === "piece" ? (packSize.trim() || null) : null,
        price_rupees: priceRupees,
        mrp_rupees: mrpRupees || undefined,
        cost_rupees: costRupees || undefined,
        opening_stock: openingStock || "0",
        tax_rate_percent: taxRatePercent || "0",
        list_online: listOnline,
        pack_options_kg: unitType !== "piece" ? selectedPackOptions : undefined,
        client_request_id: crypto.randomUUID(),
      };

      const res = await platformApi.addProduct(storeId, payload);
      toast.success(`Added "${res.product?.name || name}"`);

      if (andAddAnother) {
        resetForm();
        setStep(1);
        setTimeout(() => barcodeInputRef.current?.focus(), 150);
      } else {
        onOpenChange(false);
        onItemAdded(res.product_id);
      }
    } catch (err: any) {
      if (err?.code === "ALREADY_IN_STORE") {
        toast.info("Item is already in your shop. Opening details...");
        onOpenChange(false);
        onOpenExistingItem(err.details?.product_id);
      } else {
        toast.error(err?.message || "Failed to add item");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto p-6 space-y-6">
        <SheetHeader className="border-b pb-4">
          <div className="flex items-center justify-between">
            <SheetTitle className="text-xl font-bold">Add New Item</SheetTitle>
            <Badge variant="outline" className="font-mono text-xs">
              Step {step} of 3
            </Badge>
          </div>
          <SheetDescription>
            {step === 1 && "Find by barcode or search existing master catalog."}
            {step === 2 && "Enter pricing, packaging and opening stock."}
            {step === 3 && "Configure online marketplace listing."}
          </SheetDescription>
        </SheetHeader>

        {/* STEP 1: FIND */}
        {step === 1 && (
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="barcode-search" className="text-sm font-semibold flex items-center gap-1.5">
                <Barcode className="h-4 w-4 text-emerald-600" /> Scan Barcode or Search
              </Label>
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                <Input
                  id="barcode-search"
                  ref={barcodeInputRef}
                  placeholder="Scan barcode or type name (e.g. Toor dal)..."
                  value={searchQuery}
                  onChange={(e) => handleSearch(e.target.value)}
                  className="pl-9 h-11 text-base"
                />
              </div>
              <p className="text-xs text-slate-500">
                Works directly with USB barcode scanners. Press Enter or scan anytime.
              </p>
            </div>

            {/* Results list */}
            {searching && (
              <div className="text-center py-6 text-sm text-slate-500 animate-pulse">
                Looking up catalog...
              </div>
            )}

            {!searching && searchResults.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Catalog Matches
                </div>
                <div className="divide-y border rounded-xl overflow-hidden bg-slate-50/50 dark:bg-slate-900/50 max-h-80 overflow-y-auto">
                  {searchResults.map((p) => (
                    <div
                      key={p.id}
                      onClick={() => handleSelectProduct(p)}
                      className="p-3 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer flex items-center justify-between transition-colors"
                    >
                      <div>
                        <div className="font-semibold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                          {p.name}
                          {p.in_this_store && (
                            <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-300">
                              Already in your shop
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">
                          {p.brand ? `${p.brand} · ` : ""}
                          {p.unit}
                          {p.ean ? ` · EAN: ${p.ean}` : ""}
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" className="text-xs font-semibold text-emerald-600">
                        {p.in_this_store ? "Open →" : "Use this →"}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!searching && searchQuery.trim().length >= 2 && searchResults.length === 0 && (
              <div className="p-4 border border-dashed rounded-xl text-center space-y-2">
                <AlertCircle className="h-6 w-6 text-slate-400 mx-auto" />
                <div className="text-sm font-medium">No master catalog match found</div>
                <p className="text-xs text-slate-500">
                  You can create a brand new custom item with details.
                </p>
              </div>
            )}

            <div className="pt-4 flex justify-end">
              <Button onClick={handleSkipToDetails} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                Continue to Details <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {/* STEP 2: DETAILS */}
        {step === 2 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <Label className="text-xs font-semibold">Product Name *</Label>
              <Input
                placeholder="e.g. Toor Dal (loose)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs font-semibold">Brand (optional)</Label>
                <Input
                  placeholder="e.g. Tata Sampann"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-semibold">Barcode / EAN</Label>
                <Input
                  placeholder="e.g. 8901234..."
                  value={ean}
                  onChange={(e) => setEan(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs font-semibold">Category *</Label>
              <select
                className="w-full h-10 px-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Sold as Unit */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Sold as</Label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: "piece", label: "Packet / Piece" },
                  { id: "kg", label: "Loose (kg)" },
                  { id: "litre", label: "Loose (Litre)" },
                ].map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setUnitType(u.id as any)}
                    className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-all ${
                      unitType === u.id
                        ? "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 text-emerald-700 dark:text-emerald-400"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {u.label}
                  </button>
                ))}
              </div>
            </div>

            {unitType === "piece" && (
              <div className="space-y-1">
                <Label className="text-xs font-semibold">Pack Size (optional)</Label>
                <Input
                  placeholder="e.g. 500g, 1L pouch, 200ml"
                  value={packSize}
                  onChange={(e) => setPackSize(e.target.value)}
                />
              </div>
            )}

            {/* Pricing grid */}
            <div className="grid grid-cols-3 gap-3 pt-2">
              <div className="space-y-1">
                <Label className="text-xs font-semibold">
                  Counter Price * {unitType !== "piece" ? "(₹/kg)" : "(₹)"}
                </Label>
                <Input
                  placeholder="160.00"
                  value={priceRupees}
                  onChange={(e) => setPriceRupees(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-semibold">MRP (₹)</Label>
                <Input
                  placeholder="175.00"
                  value={mrpRupees}
                  onChange={(e) => setMrpRupees(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-semibold">Cost (₹)</Label>
                <Input
                  placeholder="138.00"
                  value={costRupees}
                  onChange={(e) => setCostRupees(e.target.value)}
                />
              </div>
            </div>

            {/* Stock & Tax */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs font-semibold">
                  Opening Stock {unitType !== "piece" ? "(kg/L)" : "(pcs)"}
                </Label>
                <Input
                  placeholder="e.g. 42.5"
                  value={openingStock}
                  onChange={(e) => setOpeningStock(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-semibold">GST Rate (%)</Label>
                <select
                  className="w-full h-10 px-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm"
                  value={taxRatePercent}
                  onChange={(e) => setTaxRatePercent(e.target.value)}
                >
                  <option value="0">0% (Nil)</option>
                  <option value="5">5%</option>
                  <option value="12">12%</option>
                  <option value="18">18%</option>
                  <option value="28">28%</option>
                </select>
              </div>
            </div>

            <div className="pt-4 flex justify-between">
              <Button variant="outline" onClick={() => setStep(1)}>
                <ArrowLeft className="h-4 w-4 mr-1" /> Back
              </Button>
              <Button onClick={() => setStep(3)} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                Next: Online Shop <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {/* STEP 3: ONLINE SHOP */}
        {step === 3 && (
          <div className="space-y-5">
            <div className="flex items-center justify-between p-4 border rounded-xl bg-slate-50 dark:bg-slate-900">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold">Show in Online Shop</div>
                <div className="text-xs text-slate-500">
                  Customers on the marketplace can discover and buy this item.
                </div>
              </div>
              <Switch checked={listOnline} onCheckedChange={setListOnline} />
            </div>

            {/* Loose item pack sizes */}
            {unitType !== "piece" && (
              <div className="space-y-3 p-4 border rounded-xl">
                <div>
                  <Label className="text-sm font-semibold">Available Pack Sizes Online</Label>
                  <p className="text-xs text-slate-500">
                    Customers choose from these quantities when ordering online.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[0.25, 0.5, 1, 2, 5].map((kgVal) => {
                    const label = kgVal < 1 ? `${kgVal * 1000} g` : `${kgVal} kg`;
                    const selected = selectedPackOptions.includes(kgVal);
                    return (
                      <button
                        key={kgVal}
                        type="button"
                        onClick={() => togglePackOption(kgVal)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-full border transition-all ${
                          selected
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "border-slate-200 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        {label} {selected && "✓"}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <Input
                    placeholder="Custom kg (e.g. 10)"
                    value={customPackKg}
                    onChange={(e) => setCustomPackKg(e.target.value)}
                    className="h-8 text-xs max-w-[140px]"
                  />
                  <Button type="button" size="sm" variant="outline" onClick={addCustomPackOption} className="h-8 text-xs">
                    <Plus className="h-3 w-3 mr-1" /> Add
                  </Button>
                </div>
              </div>
            )}

            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs space-y-1">
              <div className="font-semibold text-emerald-900 dark:text-emerald-200">Summary</div>
              <div>{name} ({unitType === "piece" ? "piece" : `loose by ${unitType}`})</div>
              <div>₹{priceRupees} {unitType !== "piece" ? "per kg/L" : ""} · Stock: {openingStock || 0}</div>
            </div>

            <div className="pt-4 flex items-center justify-between">
              <Button variant="outline" onClick={() => setStep(2)}>
                <ArrowLeft className="h-4 w-4 mr-1" /> Back
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  disabled={submitting}
                  onClick={() => handleSave(true)}
                >
                  Save & Add Another
                </Button>
                <Button
                  disabled={submitting}
                  onClick={() => handleSave(false)}
                  className="bg-emerald-600 hover:bg-emerald-700 font-semibold"
                >
                  {submitting ? "Saving..." : "Save Item"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
