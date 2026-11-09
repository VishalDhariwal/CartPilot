import React, { useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { platformApi } from "@/lib/api/platform";
import { toast } from "sonner";
import { Upload, Download, CheckCircle, AlertCircle } from "lucide-react";

interface CsvImportSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  onImportCompleted: () => void;
}

export function CsvImportSheet({
  open,
  onOpenChange,
  storeId,
  onImportCompleted,
}: CsvImportSheetProps) {
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [importJob, setImportJob] = useState<any | null>(null);
  const [importRows, setImportRows] = useState<any[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !storeId) return;

    setUploading(true);
    try {
      const res: any = await platformApi.uploadCsv(storeId, file);
      const job = res?.job || res?.summary || { id: res?.job_id, status: res?.status };
      setImportJob(job);
      toast.success("CSV analyzed!");

      if (job?.status === "review_required" || (job?.summary?.suggested || 0) > 0) {
        const jobId = job?.id || res?.job_id;
        const rowsRes = await platformApi.getImportRows(storeId, jobId, "suggested");
        setImportRows(rowsRes?.rows || []);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to upload CSV");
    } finally {
      setUploading(false);
    }
  };

  const handleResolveAndCommit = async () => {
    if (!storeId || !importJob) return;

    setCommitting(true);
    try {
      if (importRows.length > 0) {
        const resolutionList = importRows.map((r) => ({
          row_id: r.id,
          action: resolutions[r.id] || "create_new",
          product_id: r.matched_product_id,
        }));
        await platformApi.resolveImportRows(storeId, importJob.id, resolutionList);
      }

      await platformApi.commitImport(storeId, importJob.id);
      toast.success("Catalog import committed successfully!");
      setImportJob(null);
      setImportRows([]);
      onOpenChange(false);
      onImportCompleted();
    } catch (err: any) {
      toast.error(err.message || "Import commit failed");
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto p-6 space-y-6">
        <SheetHeader className="border-b pb-4">
          <SheetTitle className="text-xl font-bold flex items-center gap-2">
            <Upload className="h-5 w-5 text-emerald-600" /> Import from Excel / CSV
          </SheetTitle>
          <SheetDescription>
            Bulk import products with prices, opening stock, and categories into this store.
          </SheetDescription>
        </SheetHeader>

        <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-900 border rounded-xl">
          <div>
            <div className="font-semibold text-sm">Download Catalog Template</div>
            <div className="text-xs text-slate-500">
              Pre-formatted CSV with headers: ean, name, price, stock, category...
            </div>
          </div>
          <a href={`/api/stores/${storeId}/import/template`} download>
            <Button variant="outline" size="sm" className="gap-1.5">
              <Download className="h-4 w-4" /> Template
            </Button>
          </a>
        </div>

        <div className="border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center space-y-3">
          <Upload className="h-10 w-10 text-emerald-500 mx-auto" />
          <div className="text-sm font-medium">Select your inventory CSV file to upload</div>
          <Input
            type="file"
            accept=".csv"
            onChange={handleFileUpload}
            className="max-w-xs mx-auto"
            disabled={uploading || committing}
          />
          {uploading && <div className="text-xs text-emerald-600 animate-pulse">Analyzing catalog data...</div>}
        </div>

        {importJob && (
          <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl space-y-4">
            <div className="font-semibold text-sm text-emerald-900 dark:text-emerald-200 flex items-center justify-between">
              <span>Import Analysis Summary</span>
              <Badge variant="outline">{importJob.status}</Badge>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center text-xs">
              <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                <div className="font-bold text-base">{importJob.summary?.total || 0}</div>
                <div className="text-slate-500">Total</div>
              </div>
              <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                <div className="font-bold text-base text-emerald-600">{importJob.summary?.ean || 0}</div>
                <div className="text-slate-500">EAN Match</div>
              </div>
              <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                <div className="font-bold text-base text-amber-600">{importJob.summary?.suggested || 0}</div>
                <div className="text-slate-500">Suggested</div>
              </div>
              <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                <div className="font-bold text-base text-blue-600">{importJob.summary?.new || 0}</div>
                <div className="text-slate-500">New Items</div>
              </div>
            </div>

            {importRows.length > 0 && (
              <div className="space-y-2 pt-2">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Resolve Suggested Matches ({importRows.length})
                </div>
                <div className="max-h-48 overflow-y-auto divide-y border rounded bg-white dark:bg-slate-900 text-xs">
                  {importRows.map((r) => (
                    <div key={r.id} className="p-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900 dark:text-white">{r.raw_name}</div>
                        <div className="text-slate-500">
                          Match: {r.matched_product_name} ({Math.round((r.similarity || 0) * 100)}%)
                        </div>
                      </div>
                      <select
                        className="h-8 px-2 rounded border bg-slate-50 dark:bg-slate-800 text-xs"
                        value={resolutions[r.id] || "use_matched"}
                        onChange={(e) =>
                          setResolutions((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                      >
                        <option value="use_matched">Use Matched</option>
                        <option value="create_new">Create As New</option>
                        <option value="skip">Skip Row</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Button
              onClick={handleResolveAndCommit}
              disabled={committing}
              className="w-full bg-emerald-600 hover:bg-emerald-700 font-semibold"
            >
              {committing ? "Committing Import..." : "Commit & Add Items to Shop"}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
