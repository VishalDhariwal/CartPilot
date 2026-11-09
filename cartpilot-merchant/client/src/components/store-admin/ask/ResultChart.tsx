import React from "react";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

interface ResultChartProps {
  chart: {
    type: "bar" | "line" | string;
    x: string;
    y: string;
  };
  rows: Record<string, any>[];
}

export function ResultChart({ chart, rows }: ResultChartProps) {
  if (!chart || !chart.x || !chart.y || !rows || rows.length === 0) {
    return null;
  }

  // Cap at 60 points for legibility
  const data = rows.slice(0, 60);

  const chartConfig = {
    [chart.y]: {
      label: chart.y.replace("_rupees", " (₹)").replace(/_/g, " "),
      color: "#0f766e", // teal-700
    },
  } satisfies ChartConfig;

  const isLine = chart.type === "line";

  return (
    <div className="mt-3 p-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs">
      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">
        {chart.y.replace("_rupees", " (₹)").replace("_", " ")} by {chart.x.replace("_", " ")}
      </div>

      <ChartContainer config={chartConfig} className="min-h-[220px] max-h-[300px] w-full">
        {isLine ? (
          <LineChart data={data} margin={{ top: 10, right: 10, left: 10, bottom: 20 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis
              dataKey={chart.x}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fontSize: 10, fill: "#64748b" }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fontSize: 10, fill: "#64748b" }}
              width={45}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Line
              type="monotone"
              dataKey={chart.y}
              stroke="#0f766e"
              strokeWidth={2.5}
              dot={{ r: 3, fill: "#0f766e" }}
              activeDot={{ r: 5 }}
            />
          </LineChart>
        ) : (
          <BarChart data={data} margin={{ top: 10, right: 10, left: 10, bottom: 20 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis
              dataKey={chart.x}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fontSize: 10, fill: "#64748b" }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fontSize: 10, fill: "#64748b" }}
              width={45}
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey={chart.y} fill="#0f766e" radius={[4, 4, 0, 0]} maxBarSize={48} />
          </BarChart>
        )}
      </ChartContainer>
    </div>
  );
}
