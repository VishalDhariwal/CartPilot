export interface AssistantPrompt {
  id: string;
  label: string;
  query: string;
  icon?: string;
}

export const SUGGESTED_PROMPTS: AssistantPrompt[] = [
  {
    id: "breakfast-4",
    label: "Breakfast for 4 under ₹500",
    query: "Breakfast for 4 people under ₹500",
  },
  {
    id: "monthly-groceries",
    label: "Monthly essentials for 2",
    query: "Monthly grocery essentials for 2 people",
  },
  {
    id: "snack-pack",
    label: "Party snacks & beverages",
    query: "Quick snacks and soft drinks for a party",
  },
  {
    id: "healthy-diet",
    label: "High protein staples",
    query: "High protein vegetarian groceries and paneer",
  },
  {
    id: "offers-near-me",
    label: "What's in stock near me?",
    query: "What popular groceries are in stock right now?",
  },
];
