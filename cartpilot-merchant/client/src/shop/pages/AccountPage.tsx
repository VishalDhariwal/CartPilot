import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import {
  User,
  Phone,
  Mail,
  MapPin,
  Package,
  LogOut,
  ArrowLeft,
  Shield,
  Plus,
  Trash2,
  CheckCircle2,
  Clock,
  Sparkles,
  ShoppingBag,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useCart } from "@/contexts/CartContext";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { getProductDetails } from "../api/market";
import { availablePacksFor, isLoose, packLabel, packPricePaise } from "../lib/loose";
import { platformApi } from "@/lib/api/platform";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";

interface SavedAddress {
  id: string;
  label: string;
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
  is_default: boolean;
}

interface RegularItem {
  product_id: string;
  name: string;
  brand?: string;
  images?: string[];
  unit?: string;
  price_unit_qty?: number;
  pack_label?: string;
  unit_price_paise: number;
  order_count: number;
  total_qty_ordered: number;
  last_store_id?: string;
}

export function AccountPage() {
  const [, setLocation] = useLocation();
  const { user, logout } = useAuth();
  const { addToCart } = useCart();

  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [regulars, setRegulars] = useState<RegularItem[]>([]);
  const [loadingRegulars, setLoadingRegulars] = useState(true);

  // Address dialog state
  const [addAddressOpen, setAddAddressOpen] = useState(false);
  const [savingAddress, setSavingAddress] = useState(false);
  const [addrForm, setAddrForm] = useState({
    label: "Home",
    line1: "",
    landmark: "",
    city: "Bengaluru",
    pincode: "",
    is_default: false,
  });

  // Account deletion dialog state
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const fetchAddresses = async () => {
    try {
      setLoadingAddresses(true);
      const res = await platformApi.getSavedAddresses();
      setAddresses(res.addresses || []);
    } catch (e) {
      console.error("Failed to load addresses", e);
    } finally {
      setLoadingAddresses(false);
    }
  };

  const fetchRegulars = async () => {
    try {
      setLoadingRegulars(true);
      const res = await platformApi.getCustomerRegulars();
      setRegulars(res.items || []);
    } catch (e) {
      console.error("Failed to load regulars", e);
    } finally {
      setLoadingRegulars(false);
    }
  };

  useEffect(() => {
    fetchAddresses();
    fetchRegulars();
  }, []);

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addrForm.line1.trim() || !addrForm.pincode.trim()) {
      toast.error("Please enter street address and pincode.");
      return;
    }
    try {
      setSavingAddress(true);
      await platformApi.addSavedAddress(addrForm);
      toast.success("Delivery address has been saved.");
      setAddAddressOpen(false);
      setAddrForm({ label: "Home", line1: "", landmark: "", city: "Bengaluru", pincode: "", is_default: false });
      await fetchAddresses();
    } catch (err: any) {
      toast.error(err.message || "Failed to save address");
    } finally {
      setSavingAddress(false);
    }
  };

  const handleDeleteAddress = async (id: string) => {
    try {
      await platformApi.deleteSavedAddress(id);
      toast.success("Address deleted");
      setAddresses((prev) => prev.filter((a) => a.id !== id));
    } catch (err: any) {
      toast.error(err.message || "Failed to delete address");
    }
  };

  const handleAddRegularToCart = async (item: RegularItem) => {
    try {
      const details = await getProductDetails(item.product_id);
      const offer =
        details.offers?.find((o) => !item.last_store_id || o.store_id === item.last_store_id) ||
        details.offers?.[0];
      if (!offer || offer.availability === "out_of_stock") {
        toast.error(`${item.name} is currently out of stock online.`);
        return;
      }
      const unit = offer.unit || details.product.unit || item.unit;
      const loose = isLoose(unit);
      const validPacks = loose ? availablePacksFor(offer.pack_options, offer.available_qty) : [];
      const chosenPack = loose ? validPacks[0] : undefined;
      if (loose && !chosenPack) {
        toast.error(`${item.name} is currently available only at the store counter.`);
        return;
      }

      const storeInfo = {
        slug: offer.store_slug,
        name: offer.store_name,
        id: offer.store_id,
      };
      const cartProduct = {
        productId: item.product_id,
        name: details.product.name || item.name,
        brand: item.brand,
        pricePaise: chosenPack
          ? packPricePaise(chosenPack, offer.price_paise, offer.price_unit_qty || 1000)
          : offer.price_paise,
        availability: offer.availability,
        imageUrl: item.images && item.images.length > 0 ? item.images[0] : undefined,
        ...(chosenPack ? { packQty: chosenPack, packLabel: packLabel(chosenPack, unit), unit, ratePaise: offer.price_paise } : { unit }),
      };
      const res = addToCart(storeInfo, cartProduct, 1);
      if (res.conflict) {
        toast.error("Cart contains items from another store. Please checkout or clear your current order.");
      } else {
        toast.success(`${item.name} added to cart`);
      }
    } catch {
      toast.error(`${item.name} is currently unavailable.`);
    }
  };

  const handleDeleteAccountConfirm = async () => {
    try {
      setDeletingAccount(true);
      await platformApi.deleteCustomerAccount();
      toast.success("Your profile and saved addresses have been removed.");
      logout();
      setLocation("/");
    } catch (err: any) {
      toast.error(err.message || "You may have active orders in progress.");
    } finally {
      setDeletingAccount(false);
      setDeleteAccountOpen(false);
    }
  };

  const handleLogout = () => {
    logout();
    setLocation("/");
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-8">
      {/* Back button */}
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Home</span>
        </Link>
      </div>

      <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Customer Account
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Manage your personal details, delivery addresses, and past regular purchases
          </p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="self-start sm:self-auto px-3.5 py-1.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 font-bold text-xs flex items-center gap-1.5 transition-colors shadow-2xs"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>

      <div className="space-y-8">
        {/* Profile Card */}
        <div className="bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-teal-700 text-white flex items-center justify-center font-bold text-xl shadow-sm">
              {user?.name ? user.name[0].toUpperCase() : "U"}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">{user?.name || "Shopper"}</h3>
              <p className="text-xs text-slate-500">{user?.email || "No email linked"}</p>
              <span className="inline-block mt-1 text-[10px] font-bold uppercase tracking-wider text-teal-800 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200">
                Verified Shopper
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-slate-100 text-xs text-slate-600">
            <div className="p-3 bg-slate-50 rounded-xl space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Phone Number
              </span>
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Phone className="w-3.5 h-3.5 text-teal-700" />
                <span>{user?.phone || "N/A"}</span>
              </div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Default Address
              </span>
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <MapPin className="w-3.5 h-3.5 text-teal-700" />
                <span className="truncate">
                  {addresses.find((a) => a.is_default)?.line1 || user?.address || "No saved default address"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Saved Addresses Section (Spec 13 §10.2) */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-teal-700" />
              <h2 className="text-base font-bold text-slate-900">Saved Delivery Addresses</h2>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAddAddressOpen(true)}
              className="text-xs font-semibold rounded-xl border-teal-600/30 text-teal-700 hover:bg-teal-50 gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Address
            </Button>
          </div>

          {loadingAddresses ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
            </div>
          ) : addresses.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-6 text-center space-y-2">
              <p className="text-xs font-semibold text-slate-700">No saved addresses yet</p>
              <p className="text-xs text-slate-500">
                Add your home or office address for faster 1-tap checkout.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {addresses.map((addr) => (
                <div
                  key={addr.id}
                  className="p-4 bg-white rounded-2xl border border-slate-200/90 shadow-2xs space-y-2 relative group"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-900">{addr.label}</span>
                      {addr.is_default && (
                        <span className="px-1.5 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1">
                          <CheckCircle2 className="w-2.5 h-2.5" /> Default
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(addr.id)}
                      className="text-slate-400 hover:text-rose-600 p-1 rounded-lg hover:bg-rose-50 transition-colors"
                      title="Delete address"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {addr.line1}
                    {addr.landmark ? `, Near ${addr.landmark}` : ""}
                  </p>
                  <p className="text-xs text-slate-400">
                    {addr.city} - {addr.pincode}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Your Regulars Section (Spec 13 §10.1) */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <h2 className="text-base font-bold text-slate-900">Your Regulars</h2>
            </div>
            <span className="text-[11px] text-slate-500">Most ordered over the last 90 days</span>
          </div>

          {loadingRegulars ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
            </div>
          ) : regulars.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-6 text-center space-y-2">
              <p className="text-xs font-semibold text-slate-700">No past order history yet</p>
              <p className="text-xs text-slate-500">
                Items you order regularly will appear here for fast 1-tap reordering.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {regulars.map((item) => {
                const img = item.images && item.images.length > 0 ? item.images[0] : null;
                return (
                  <div
                    key={item.product_id}
                    className="p-3.5 bg-white rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col justify-between gap-3 hover:border-slate-300 transition-all"
                  >
                    <div className="flex items-start gap-3">
                      {img ? (
                        <img
                          src={img}
                          alt={item.name}
                          className="w-12 h-12 rounded-xl object-cover bg-slate-50 border border-slate-100 shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center shrink-0">
                          <ShoppingBag className="w-5 h-5" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        {item.brand && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block truncate">
                            {item.brand}
                          </span>
                        )}
                        <h4 className="text-xs font-bold text-slate-900 truncate" title={item.name}>
                          {item.name}
                        </h4>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-xs font-black text-slate-900">
                            ₹{(item.unit_price_paise / 100).toFixed(0)}
                          </span>
                          {item.pack_label && (
                            <span className="text-[10px] text-slate-500">/ {item.pack_label}</span>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 mt-1 text-[10px] font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md">
                          <Clock className="w-2.5 h-2.5" /> Ordered {item.order_count}× ({item.total_qty_ordered} total)
                        </span>
                      </div>
                    </div>

                    <Button
                      size="sm"
                      onClick={() => handleAddRegularToCart(item)}
                      className="w-full h-8 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add to cart
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Quick Nav Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Link
            href="/orders"
            className="p-5 bg-white rounded-2xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-xs transition-all flex items-center gap-4 group"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center text-teal-700 group-hover:scale-105 transition-transform">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                Past Orders & Invoices
              </h4>
              <p className="text-xs text-slate-500">Track active orders and download bills</p>
            </div>
          </Link>

          <Link
            href="/cart"
            className="p-5 bg-white rounded-2xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-xs transition-all flex items-center gap-4 group"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center text-teal-700 group-hover:scale-105 transition-transform">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                Active Shopping Cart
              </h4>
              <p className="text-xs text-slate-500">Review items currently in your basket</p>
            </div>
          </Link>
        </div>

        {/* Danger Zone: Account Deletion (Spec 13 §10.4) */}
        <div className="p-5 rounded-2xl border border-rose-200/80 bg-rose-50/40 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-rose-900">
              Account Privacy & Data
            </h3>
          </div>
          <p className="text-xs text-rose-800/80 leading-relaxed">
            Permanently anonymise your profile and delete all saved delivery addresses. This action cannot be
            performed if you have orders currently in progress.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDeleteAccountOpen(true)}
            className="text-xs font-bold text-rose-700 border-rose-300 hover:bg-rose-100 rounded-xl"
          >
            Delete Customer Account
          </Button>
        </div>
      </div>

      {/* Add Address Dialog */}
      <Dialog open={addAddressOpen} onOpenChange={setAddAddressOpen}>
        <DialogContent className="max-w-md bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">Add Delivery Address</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Enter your street details for swift neighborhood delivery.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveAddress} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">Address Label</Label>
              <div className="flex gap-2">
                {["Home", "Work", "Other"].map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    onClick={() => setAddrForm((p) => ({ ...p, label: lbl }))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      addrForm.label === lbl
                        ? "bg-teal-700 text-white border-teal-700"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="line1" className="text-xs font-semibold text-slate-700">
                Flat / House / Street Address *
              </Label>
              <Input
                id="line1"
                required
                value={addrForm.line1}
                onChange={(e) => setAddrForm((p) => ({ ...p, line1: e.target.value }))}
                placeholder="e.g. Flat 402, Sunshine Apts, 4th Main"
                className="h-9 text-xs rounded-lg"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="landmark" className="text-xs font-semibold text-slate-700">
                Landmark (Optional)
              </Label>
              <Input
                id="landmark"
                value={addrForm.landmark}
                onChange={(e) => setAddrForm((p) => ({ ...p, landmark: e.target.value }))}
                placeholder="e.g. Near Apollo Pharmacy"
                className="h-9 text-xs rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="city" className="text-xs font-semibold text-slate-700">
                  City *
                </Label>
                <Input
                  id="city"
                  required
                  value={addrForm.city}
                  onChange={(e) => setAddrForm((p) => ({ ...p, city: e.target.value }))}
                  className="h-9 text-xs rounded-lg"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="pincode" className="text-xs font-semibold text-slate-700">
                  Pincode *
                </Label>
                <Input
                  id="pincode"
                  required
                  maxLength={6}
                  value={addrForm.pincode}
                  onChange={(e) => setAddrForm((p) => ({ ...p, pincode: e.target.value }))}
                  placeholder="560001"
                  className="h-9 text-xs rounded-lg"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="is_default"
                checked={addrForm.is_default}
                onCheckedChange={(checked) => setAddrForm((p) => ({ ...p, is_default: Boolean(checked) }))}
              />
              <Label htmlFor="is_default" className="text-xs font-medium text-slate-700 cursor-pointer">
                Set as default delivery address
              </Label>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddAddressOpen(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={savingAddress}
                className="rounded-xl text-xs bg-teal-700 hover:bg-teal-800 text-white"
              >
                {savingAddress ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Save Address"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Account Confirmation Dialog */}
      <AlertDialog open={deleteAccountOpen} onOpenChange={setDeleteAccountOpen}>
        <AlertDialogContent className="bg-white rounded-2xl max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base font-bold text-slate-900">
              Permanently delete customer account?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-slate-500 leading-relaxed">
              This action will permanently anonymise your customer profile, delete all saved delivery addresses,
              and sign you out. You cannot delete your account if an order is currently active.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="text-xs rounded-xl">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteAccountConfirm}
              disabled={deletingAccount}
              className="text-xs rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              {deletingAccount ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Yes, Delete Account"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
