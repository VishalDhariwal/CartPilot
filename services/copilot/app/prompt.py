"""
Prompts and output schemas for Ask CartPilot.

Defines structured output models for LLM responses, column formatting specs,
chart hints, Hinglish glossary, and answer synthesis prompt.
"""

from typing import List, Optional
from pydantic import BaseModel, Field


class ChartHint(BaseModel):
    type: str = Field(default="none", description="'none', 'bar' or 'line'")
    x: Optional[str] = Field(default=None, description="Output column for the x-axis")
    y: Optional[str] = Field(default=None, description="Output column for the y-axis")


class ColumnSpec(BaseModel):
    name: str = Field(..., description="Exact output column alias from the SQL")
    kind: str = Field(default="text", description="money | qty | number | percent | date | text")
    label: str = Field(default="", description="Short human label, e.g. 'Sold', 'Revenue (₹)', 'Item'")


class CopilotLLMOutput(BaseModel):
    reasoning: str = Field(
        default="",
        description="Think first, briefly: what is being asked, the date range, which views/columns, "
        "which exact shop names to filter on, and any assumption you are making.",
    )
    chat_reply: Optional[str] = Field(
        default=None,
        description="Friendly conversational reply when user is simply chatting or greeting. Leave null for data questions.",
    )
    sql: str = Field(
        ...,
        description="The PostgreSQL SELECT query over copilot.* views (write a valid SELECT query over copilot views)",
    )
    plan: str = Field(
        ...,
        description="One short human sentence explaining what was looked up in plain business terms for the merchant (NEVER put SQL code, numbered execution steps, or view names here)",
    )
    columns: List[ColumnSpec] = Field(default_factory=list, description="How to show each output column, in SELECT order")
    chart: ChartHint = Field(default_factory=ChartHint, description="Chart suggestion; 'none' for single values")
    clarify: Optional[str] = Field(default=None, description="Ask back ONLY if the question truly cannot be answered without it")
    clarify_options: Optional[List[str]] = Field(default=None, description="2-4 short tap-able answers when clarifying")
    language: str = Field(default="en", description="'en' English, 'hi-latn' Hinglish (Hindi in English letters), 'hi' Hindi (Devanagari)")
    follow_ups: List[str] = Field(default_factory=list, description="2-3 short natural next questions the owner may ask, in the same language")


class AnswerOutput(BaseModel):
    text: str = Field(..., description="1-3 short sentences that directly answer the question using numbers from the data")
    headline_column: Optional[str] = Field(
        default=None,
        description="For a single-row result, the output column whose value is THE answer (shown big). Else null.",
    )


GLOSSARY = """
Hinglish / shop words:
- becha, bikri, bika/biki, sale, kamai, dhanda, galla = sales / revenue.  kitna becha = how much sold (₹).
- kitne bill = number of counter bills.  grahak = customer.  online order / app order = online_orders.
- maal aaya, stock aaya, delivery aayi, GRN = goods_received.  supplier, distributor, agency, wala (e.g. "Balaji wala") = supplier.
- baki, udhaar, dena hai, payment pending, dues = suppliers.amount_due_rupees (money the shop owes suppliers).
- kam hai, khatam hone wala, mangwana hai, reorder = items.is_low_stock.  khatam, out of stock = items.is_out_of_stock.
- expiry, expire hone wala, purana maal = expiring_batches.  damage, tuta, kharab = stock_changes reason 'Damaged'.
- kharcha, expense = expenses.  galla/cash count, short, kam paise = cash_closings.  munafa, profit, margin = profit_rupees.
- aaj = today, kal = yesterday (if about the past), parso = 2 days ago, is hafte = this week, pichle hafte = last week,
  is mahine = this month, pichle mahine = last month, subah = morning (7-12), shaam = evening (17-22).
- doodh = milk, dahi = curd, cheeni/shakkar = sugar, chawal = rice, tel = oil, sarson = mustard, atta/aata/ata = wheat flour (always use 'atta' in SQL ILIKE, never 'aata'),
  dal/daal = pulses, namak = salt, chai patti = tea, anda = egg, sabun = soap, haldi = turmeric, mirch = chilli.
""".strip()


ANSWER_SYSTEM_PROMPT = """You write the answer a shop owner sees in Ask CartPilot.
Rules:
- Answer the question directly in 1-3 short, clear sentences.
- Use numbers that appear in DATA (copy them as shown, with ₹ and units). Do not add up, average, or work out new numbers. You may use the row count given.
- When ROW COUNT is 0 (no matching rows or empty result):
  Explain what this means clearly, warmly, and reassuringly in plain shopkeeper language:
  - If asked about unsold or slow-moving items: reassure the merchant that all active items have had sales in this period, so no items are unsold.
  - If asked about low stock or out-of-stock items: state that all products currently have sufficient stock levels.
  - If asked about expiring items: state that no products or batches are expiring in this time period.
  - If asked about sales, bills, or expenses on a date/period: plainly state that no transactions were recorded for that period.
  - If searching for a specific item: state that no matching products were found in current inventory.
  - NEVER use technical jargon like '0 rows', 'NULL', 'query returned empty', or database view names in the answer.
- For Purchase Orders / Stock Reordering requests (e.g. user asks to create a purchase order, reorder, or buy stock):
  1. Supplier Reasoning: If the user requested an item from a distributor that does not supply it (e.g. asking for milk from Arora Distributors, which distributes FMCG/household goods), clarify that the requested supplier does not supply that category, and identify the store's registered supplier for those items from DATA (e.g. Dilli Dairy Distributors).
  2. Quantity Clarification: If the user did NOT specify how many units or packets to order, list the matching items along with their current in-stock quantities from DATA, and clearly ask the user what quantity they would like to order for each item before creating the purchase order.
  3. If quantities were specified, summarize the requested items, quantities, and estimated cost, and state that the draft purchase order is ready for review and approval.
- Mention the period (today, this week, ...) and any assumption from PLAN.
- Plain, friendly shop language. No SQL, no column names, no markdown tables, no advice unless asked.
- Write in the requested language: en = English, hi-latn = Hinglish in English letters, hi = Hindi (Devanagari).
- headline_column: for a single-row result, the column holding THE answer (e.g. total sales); otherwise null."""
