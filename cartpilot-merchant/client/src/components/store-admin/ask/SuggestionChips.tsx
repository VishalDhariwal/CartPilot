import React from "react";
import { Sparkles, TrendingUp, Package, Box, Users, Truck, DollarSign } from "lucide-react";

interface SuggestionChipsProps {
  onSelect: (question: string) => void;
  canSeeMoney?: boolean;
}

interface ChipGroup {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresMoney?: boolean;
  chips: string[];
}

const CHIP_GROUPS: ChipGroup[] = [
  {
    label: "Sales",
    icon: TrendingUp,
    chips: [
      "Aaj kitna becha?",
      "Sales by hour today",
      "Sales by payment mode today",
      "Compare sales with yesterday",
    ],
  },
  {
    label: "Items",
    icon: Package,
    chips: [
      "Top 10 items this week",
      "Which items haven't sold in 30 days?",
      "How much atta was sold today?",
      "Non-moving items in stock",
    ],
  },
  {
    label: "Stock",
    icon: Box,
    chips: [
      "Items running low on stock",
      "Batches expiring in next 30 days",
      "Stock count adjustments this month",
    ],
  },
  {
    label: "Staff",
    icon: Users,
    chips: [
      "Who cancelled bills today?",
      "Bills by each staff member today",
      "Discounts given by cashier",
    ],
  },
  {
    label: "Suppliers",
    icon: Truck,
    chips: [
      "How much do I owe suppliers?",
      "Recent goods received this week",
      "Suppliers with highest balance due",
    ],
  },
  {
    label: "Money & Profit",
    icon: DollarSign,
    requiresMoney: true,
    chips: [
      "Profit this month",
      "Expenses this month by category",
      "Day cash closing differences this week",
    ],
  },
];

export function SuggestionChips({ onSelect, canSeeMoney = true }: SuggestionChipsProps) {
  const filteredGroups = CHIP_GROUPS.filter((g) => !g.requiresMoney || canSeeMoney);

  return (
    <div className="space-y-4">
      {filteredGroups.map((group) => {
        const Icon = group.icon;
        return (
          <div key={group.label} className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">
              <Icon className="w-3.5 h-3.5 text-teal-600" />
              <span>{group.label}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {group.chips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => onSelect(chip)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-teal-50/70 hover:border-teal-300 hover:text-teal-900 transition-all text-xs font-medium text-slate-700 shadow-2xs cursor-pointer active:scale-95"
                >
                  <Sparkles className="w-3 h-3 text-teal-600 shrink-0" />
                  <span>{chip}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
