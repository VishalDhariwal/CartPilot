import React, { useState } from "react";
import { Link } from "wouter";
import { HelpCircle, ChevronDown, ChevronUp, Package, MessageSquare, Phone, Search, ArrowRight, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

interface FaqItem {
  id: string;
  category: "Orders" | "Delivery & Pickup" | "Issues & Returns";
  question: string;
  answer: string;
}

const FAQS: FaqItem[] = [
  {
    id: "pickup-codes",
    category: "Delivery & Pickup",
    question: "How do pickup codes work?",
    answer:
      "When you choose 'Store Pickup' at checkout, a unique 4-digit pickup code is generated and displayed on your order tracking screen. Once your order status changes to 'Ready for Pickup', head to the store counter and share this code with the merchant. They will verify it on their terminal before handing over your packaged groceries.",
  },
  {
    id: "out-of-stock",
    category: "Orders",
    question: "What if an item is out of stock?",
    answer:
      "CartPilot synchronizes directly with the store's real-time inventory ledger. In rare instances where an item physically runs out before your order is packed, the store merchant will reach out via WhatsApp or phone call to propose an equivalent substitute, or promptly remove the item and adjust your total bill before dispatch.",
  },
  {
    id: "report-problem",
    category: "Issues & Returns",
    question: "How do I report a problem with an order?",
    answer:
      "Go to 'My Orders' from your account menu, open the delivered order, and click 'Report a problem' under the Need Help section. You can choose the issue category (Missing item, Wrong item, Damaged product, Spoiled/expired, or Billing issue), add a description, and the store team will review and resolve it directly.",
  },
  {
    id: "cancel-order",
    category: "Orders",
    question: "Can I cancel an order?",
    answer:
      "You can cancel your order anytime before the store starts packing it (while the status is 'Placed' or 'Confirmed'). Simply open your Order Tracking screen and click 'Cancel Order'. If the store has already started packing or dispatched the order, please contact the merchant directly via the WhatsApp/call button on the tracking page.",
  },
  {
    id: "delivery-charges",
    category: "Delivery & Pickup",
    question: "What are the delivery charges and delivery radius?",
    answer:
      "Local neighborhood stores typically deliver within a 3 to 7 km radius around their shop. Delivery charges are calculated transparently based on distance and order subtotal, and are itemized on the checkout screen before you place your order. Store pickup is always 100% free with no minimum order value.",
  },
  {
    id: "contact-shop",
    category: "Delivery & Pickup",
    question: "How do I contact a shop directly?",
    answer:
      "Every store profile has verified phone and address details. In addition, when you have an active or past order, your Order Tracking page contains one-tap 'Call Store' and 'Chat on WhatsApp' buttons that open a direct line to the store counter staff.",
  },
];

export function HelpPage() {
  const [query, setQuery] = useState("");
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({ "pickup-codes": true });

  const toggleFaq = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredFaqs = FAQS.filter(
    (faq) =>
      faq.question.toLowerCase().includes(query.toLowerCase()) ||
      faq.answer.toLowerCase().includes(query.toLowerCase()) ||
      faq.category.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Hero header */}
      <div className="text-center space-y-3">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-semibold">
          <HelpCircle className="w-3.5 h-3.5 text-teal-600" />
          Customer Support & Help Center
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
          How can we help you today?
        </h1>
        <p className="text-sm text-slate-500 max-w-lg mx-auto">
          Find answers to common questions about your orders, pickup codes, delivery, and issue resolution.
        </p>
      </div>

      {/* Search box */}
      <div className="relative max-w-xl mx-auto">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search questions (e.g., pickup code, cancellation, refund)..."
          className="pl-10 h-11 bg-white rounded-xl border-slate-200 text-sm shadow-2xs"
        />
      </div>

      {/* Quick Action Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Link
          href="/orders"
          className="p-4 rounded-2xl bg-white border border-slate-200 hover:border-teal-500/60 hover:shadow-xs transition-all flex items-start gap-3.5 group"
        >
          <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
            <Package className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-bold text-slate-900 group-hover:text-teal-700 flex items-center gap-1.5 transition-colors">
              Order Help & Issues
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              Track active deliveries, report missing items, download tax bills, or rate your recent orders.
            </p>
          </div>
        </Link>

        <a
          href="https://wa.me/?text=Hi%20CartPilot%20Support,%20I%20need%20help%20with%20an%20order"
          target="_blank"
          rel="noopener noreferrer"
          className="p-4 rounded-2xl bg-white border border-slate-200 hover:border-emerald-500/60 hover:shadow-xs transition-all flex items-start gap-3.5 group"
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
            <MessageSquare className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-bold text-slate-900 group-hover:text-emerald-700 flex items-center gap-1.5 transition-colors">
              Chat on WhatsApp
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              Need immediate assistance? Connect with our hyperlocal support desk on WhatsApp.
            </p>
          </div>
        </a>
      </div>

      {/* Frequently Asked Questions */}
      <div className="space-y-4">
        <h2 className="text-base font-bold text-slate-900">Frequently Asked Questions</h2>
        {filteredFaqs.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-700">No matching questions found</p>
            <p className="text-xs text-slate-500">
              Try searching with different keywords, or tap the WhatsApp support button above.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredFaqs.map((faq) => {
              const isOpen = Boolean(openIds[faq.id]);
              return (
                <div
                  key={faq.id}
                  className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden shadow-2xs transition-all"
                >
                  <button
                    type="button"
                    onClick={() => toggleFaq(faq.id)}
                    className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="space-y-0.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                        {faq.category}
                      </span>
                      <h4 className="text-sm font-semibold text-slate-900">{faq.question}</h4>
                    </div>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-5 pt-1 text-xs text-slate-600 leading-relaxed border-t border-slate-100">
                      {faq.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Trust banner */}
      <div className="p-4 rounded-2xl bg-teal-50/70 border border-teal-200/80 flex items-center gap-3">
        <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0" />
        <div className="text-xs text-teal-900 leading-relaxed">
          <strong>CartPilot Guarantee:</strong> All orders come directly from verified neighborhood merchants.
          Have an issue with your items? Report it within 48 hours for immediate store resolution.
        </div>
      </div>
    </div>
  );
}
