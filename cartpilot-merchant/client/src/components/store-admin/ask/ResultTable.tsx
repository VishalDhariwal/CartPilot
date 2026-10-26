import React, { useState, useMemo } from "react";
import { Download, ArrowUpDown, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface TableColumn {
  name: string;
  label: string;
  kind: "money" | "qty" | "text" | "date" | "number" | "percent" | "bool";
  unit?: string | null;
}

interface ResultTableProps {
  columns: TableColumn[];
  rows: Record<string, any>[];
  fileNamePrefix?: string;
}

export function ResultTable({ columns, rows, fileNamePrefix = "cartpilot-query" }: ResultTableProps) {
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const [showAll, setShowAll] = useState<boolean>(false);

  const handleSort = (colName: string) => {
    if (sortCol === colName) {
      setSortAsc(!sortAsc);
    } else {
      setSortCol(colName);
      setSortAsc(true);
    }
  };

  const sortedRows = useMemo(() => {
    if (!sortCol) return rows;
    return [...rows].sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      if (va == null && vb == null) return 0;
      if (va == null) return sortAsc ? 1 : -1;
      if (vb == null) return sortAsc ? -1 : 1;
      if (typeof va === "number" && typeof vb === "number") {
        return sortAsc ? va - vb : vb - va;
      }
      return sortAsc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
    });
  }, [rows, sortCol, sortAsc]);

  const displayedRows = showAll ? sortedRows : sortedRows.slice(0, 10);

  const downloadCSV = () => {
    if (!rows.length) return;
    const headerLine = columns.map((c) => `"${c.label.replace(/"/g, '""')}"`).join(",");
    const rowLines = sortedRows.map((r) =>
      columns
        .map((c) => {
          const val = r[c.name];
          if (val == null) return '""';
          return `"${String(val).replace(/"/g, '""')}"`;
        })
        .join(",")
    );
    const csvContent = "data:text/csv;charset=utf-8," + [headerLine, ...rowLines].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `${fileNamePrefix}-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const formatCellValue = (val: any, col: TableColumn, row: Record<string, any>) => {
    if (val == null) return <span className="text-slate-300">—</span>;

    if (col.kind === "money") {
      const num = typeof val === "number" ? val : parseFloat(val);
      if (isNaN(num)) return String(val);
      return (
        <span className="font-semibold text-slate-800">
          ₹{num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      );
    }

    if (col.kind === "qty") {
      const unit = row.unit_label || col.unit || "";
      const num = typeof val === "number" ? val : parseFloat(val);
      if (isNaN(num)) return `${val} ${unit}`;
      return `${num.toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${unit}`;
    }

    if (col.kind === "number") {
      const num = typeof val === "number" ? val : parseFloat(val);
      if (isNaN(num)) return String(val);
      return num.toLocaleString("en-IN");
    }

    if (col.kind === "percent") {
      const num = typeof val === "number" ? val : parseFloat(val);
      if (isNaN(num)) return String(val);
      return `${num.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
    }

    if (col.kind === "bool") return val ? "Yes" : "No";

    if (col.kind === "date") {
      const d = new Date(val);
      if (isNaN(d.getTime())) return String(val);
      const hasTime = typeof val === "string" && val.includes("T");
      return d.toLocaleString("en-IN", hasTime
        ? { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }
        : { day: "numeric", month: "short", year: "numeric" });
    }

    return String(val);
  };

  return (
    <div className="mt-3 space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Showing {displayedRows.length} of {rows.length} rows
        </span>
        <button
          type="button"
          onClick={downloadCSV}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold shadow-2xs transition-colors"
        >
          <Download className="w-3 h-3 text-slate-500" />
          <span>Download CSV</span>
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-2xs">
        <table className="w-full text-xs text-left border-collapse min-w-max">
          <thead className="bg-slate-50/90 text-slate-700 border-b border-slate-200 sticky top-0 font-bold uppercase tracking-wider text-[10px]">
            <tr>
              {columns.map((c) => {
                const isNumeric = c.kind === "money" || c.kind === "qty" || c.kind === "number" || c.kind === "percent";
                return (
                  <th
                    key={c.name}
                    onClick={() => handleSort(c.name)}
                    className={`px-3 py-2.5 cursor-pointer hover:bg-slate-100 transition-colors select-none ${
                      isNumeric ? "text-right" : "text-left"
                    }`}
                  >
                    <div className={`inline-flex items-center gap-1 ${isNumeric ? "justify-end" : "justify-start"}`}>
                      <span>{c.label}</span>
                      <ArrowUpDown className="w-2.5 h-2.5 text-slate-400" />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {displayedRows.map((row, idx) => (
              <tr key={idx} className="hover:bg-teal-50/30 transition-colors">
                {columns.map((c) => {
                  const isNumeric = c.kind === "money" || c.kind === "qty" || c.kind === "number" || c.kind === "percent";
                  return (
                    <td
                      key={c.name}
                      className={`px-3 py-2 text-slate-700 ${isNumeric ? "text-right font-mono" : "text-left"}`}
                    >
                      {formatCellValue(row[c.name], c, row)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {rows.length > 10 && (
        <div className="text-center pt-1">
          <button
            type="button"
            onClick={() => setShowAll(!showAll)}
            className="inline-flex items-center gap-1 text-xs font-bold text-teal-700 hover:text-teal-800 transition-colors"
          >
            {showAll ? (
              <>
                Show less <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                Show all {rows.length} rows <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
