export interface HeroBanner {
  id: string;
  badge: string;
  title: string;
  subtitle: string;
  ctaText: string;
  ctaLink: string;
  iconName: "Sparkles" | "ShoppingBag" | "Zap";
  bgGradient: string;
  accentColor: string;
}

export const HERO_BANNERS: HeroBanner[] = [
  {
    id: "ai-assistant",
    badge: "AI Powered Shopping",
    title: "Build your entire basket in 30 seconds",
    subtitle: "Tell our assistant what recipe you're cooking or your monthly budget, and get instant recommendations.",
    ctaText: "Ask CartPilot Assistant",
    ctaLink: "/assistant",
    iconName: "Sparkles",
    bgGradient: "from-teal-900 via-teal-800 to-emerald-900",
    accentColor: "text-amber-400",
  },
  {
    id: "local-stores",
    badge: "Hyperlocal Delivery",
    title: "Fresh groceries from your neighborhood stores",
    subtitle: "Direct stock from verified local grocers delivered in minutes, with true in-store prices.",
    ctaText: "Explore Stores Near You",
    ctaLink: "/search",
    iconName: "ShoppingBag",
    bgGradient: "from-slate-900 via-indigo-950 to-slate-900",
    accentColor: "text-teal-400",
  },
  {
    id: "staples-deals",
    badge: "Daily Essentials",
    title: "Best prices on staples & dairy everyday",
    subtitle: "Compare prices across sellers and enjoy zero-cancellation local fulfillment.",
    ctaText: "Shop Staples",
    ctaLink: "/search?in_stock_only=true",
    iconName: "Zap",
    bgGradient: "from-amber-900 via-orange-900 to-stone-900",
    accentColor: "text-amber-300",
  },
];
