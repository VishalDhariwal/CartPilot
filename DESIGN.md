---
name: CartPilot Design System
description: Normative tokens, layout standards, and UI/UX conventions for CartPilot Store Admin, Copilot, POS, and Storefront.
colors:
  primary: "#4a6fa5"
  primary-hover: "#3d5e8f"
  primary-subtle: "#e8eef7"
  background: "#f7f8fa"
  foreground: "#1a1f2e"
  card: "#ffffff"
  border: "#e2e6ed"
  muted: "#8a92a0"
  input: "#edf0f5"
  emerald: "#3d7a5e"
  emerald-bg: "#e6f2ec"
  amber: "#a07040"
  amber-bg: "#f4ede0"
  danger: "#dc2626"
  danger-bg: "#fef2f2"
  shop-primary: "#0f766e"
  shop-accent: "#f97316"
typography:
  display:
    fontFamily: "Manrope, sans-serif"
    fontWeight: 800
    letterSpacing: "-0.04em"
  body:
    fontFamily: "DM Sans, ui-sans-serif, system-ui, sans-serif"
    fontWeight: 400
    lineHeight: 1.5
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    letterSpacing: "-0.01em"
rounded:
  sm: "8px"
  md: "11px"
  lg: "14px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.sm}"
    padding: "0 13px"
    height: "37px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
---

# CartPilot Design System

## Overview

CartPilot is a high-velocity retail operating system designed for Indian retail merchants and Kirana stores. The interface operates under Impeccable's **Operate** mode: scanability, density, operational clarity, and keyboard responsiveness outrank decorative flair. Every screen serves daily retail execution—from scanning 50 items a minute at checkout to auditing supplier purchase orders and querying real-time store metrics via natural language Copilot.

## Colors

The palette is tuned for high ambient light in busy retail stores:
- **Primary Denim Slate (`#4a6fa5`):** Used for focal interactive controls, active navigation items, and positive action confirmations.
- **Surface & Background (`#f7f8fa`):** Soft, clean, low-glare neutral background with white (`#ffffff`) structured panels.
- **Ink & Foregrounds (`#1a1f2e`):** High-contrast dark slate for headings, primary text, and numerical pricing figures.
- **Emerald Green (`#3d7a5e` / `#e6f2ec`):** Used for in-stock indicators, healthy margins, completed payments, and active sync dots.
- **Amber Bronze (`#a07040` / `#f4ede0`):** Used for pending reviews, low-stock alerts, draft purchase orders, and action proposals.
- **Borders & Dividers (`#e2e6ed`):** Crisp 1px structural framing separating data columns and panels.

## Typography

CartPilot utilizes a dual-font typographic hierarchy:
- **Display / Headings (`Manrope`):** Geometric sans-serif with tight letter-spacing (`-0.035em` to `-0.045em`) for page titles, modal headers, and key financial summaries.
- **Body & Controls (`DM Sans`):** Clean, highly legible neutral sans-serif for table rows, form inputs, assistant chat dialogs, and navigation links.
- **Data & Numerics (`tabular-nums` / Monospace):** All currencies (`₹`), inventory quantities, barcodes, SKU codes, and fiscal totals must use `tabular-nums` or system monospace to ensure alignment across dense data grids.

## Layout

- **Desktop Shell:** Fixed 250px collapsible sidebar navigation, sticky 72px topbar with store switcher and status chips, and maximum content width of 1440px.
- **Responsive Adaptations:**
  - Breakpoint ≤1000px: Sidebar transforms into an off-canvas drawer; topbar collapses search into an icon; multi-column grids collapse to 2 columns.
  - Breakpoint ≤650px: Full mobile view; data tables enable horizontal touch scrolling (`overflow-x-auto`); sticky bottom action bars on POS and Copilot.
- **Spatial Rhythm:** Tight groups for closely coupled controls (e.g. quantity steppers, filter pills), generous separation between major operational sections.

## Elevation & Depth

- **Restraint Over Haloes:** Avoid diffuse colored shadows or floating card layers. Shadows carry directional offsets (`0 1px 3px rgba(26,31,46,0.06), 0 4px 12px rgba(26,31,46,0.04)`).
- **Surface Elevation:** Modals and slide-over drawers use clean semi-transparent backdrops with subtle blur (`backdrop-filter: blur(12px)`).
- **Card Framing:** Use 1px borders (`#e2e6ed`) as the primary depth differentiator rather than heavy drop-shadows.

## Shapes

- **Base Radius:** 8px (`rounded-lg` / `rounded.sm`) for buttons, text inputs, and table pill badges.
- **Container Radius:** 11px to 14px for cards, dialog panels, and copilot message bubbles.
- **Pills & Chips:** Fully rounded (`rounded-full`) for status indicators, active filters, and keyboard shortcut keys (`<kbd>`).

## Components

- **POS Counter & Billing:** High-contrast item listing, instant barcode lookup, keyboard shortcuts (`F2`, `Enter`, `Esc`), and dedicated thermal receipt preview.
- **Copilot Interactive Cards:**
  - *Product Disambiguation Card:* Radio/checkbox item selector when multiple SKUs match an intent.
  - *Purchase Item Selection Card:* Multi-item selector with supplier attribution and quantity inputs.
  - *Action Proposal Card:* Clear preview of pending catalog/financial changes with human confirmation buttons (`Confirm & Execute` vs. `Cancel`).
- **Data Tables & Ledgers:** Fixed table headers, hover rows, right-aligned monetary values with `₹` symbols, and inline stock health badges.
- **Buttons & Actions:**
  - Primary button: Solid primary blue (`#4a6fa5`), active scale effect (`scale(0.97)`), clear loading spinners.
  - Secondary button: White background with 1px border (`#e2e6ed`), hover tint.
  - Destructive button: Ruby red (`#dc2626`) for irreversible cancellations.

## Do's and Don'ts

### Do:
- **Do** align monetary columns to the right with `tabular-nums` and the Indian Rupee symbol `₹`.
- **Do** provide clear empty states with actionable next steps (e.g., "No purchase orders yet — create one or ask Copilot").
- **Do** require human confirmation for AI actions that mutate prices, stock counts, or purchase orders.
- **Do** ensure responsive touch targets (minimum 44x44px) for tablet and mobile POS usage.
- **Do** use Lucide React icons with consistent 16px/18px stroke widths.

### Don't:
- **Don't** use decorative gradient text or gratuitous hero-metric cards with meaningless trend percentages.
- **Don't** use arbitrary colored left borders on cards or notifications.
- **Don't** use emojis or unicode characters in place of standard Lucide icons.
- **Don't** nest cards within cards.
- **Don't** add kickers or eyebrow labels above main page headings.

