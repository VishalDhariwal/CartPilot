import React, { useRef, useState } from "react";
import { Camera, CheckCircle2, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";

const ANGLE_TAGS = ["front", "back", "top", "left_side", "right_side", "angled"];

function fileToCompressedJpegB64(file: File): Promise<{ preview: string; b64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Read error"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image"));
      img.onload = () => {
        const maxDim = 800;
        const scale = Math.min(1, maxDim / Math.max(1, img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Canvas unavailable"));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const preview = canvas.toDataURL("image/jpeg", 0.85);
        resolve({ preview, b64: preview.split(",")[1] || "" });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function VisionEnrollPanel({
  storeId,
  productId,
  productName,
  existingCount = 0,
  onEnrolled,
}: {
  storeId: string;
  productId: string;
  productName: string;
  existingCount?: number;
  onEnrolled?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [shots, setShots] = useState<Array<{ preview: string; b64: string; tag: string }>>([]);
  const [saving, setSaving] = useState(false);

  const handleSelectFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 6 - shots.length);
    if (!files.length) return;
    try {
      const converted = await Promise.all(files.map(fileToCompressedJpegB64));
      setShots((prev) => {
        const next = [...prev];
        converted.forEach((c) => {
          if (next.length < 6) {
            next.push({ ...c, tag: ANGLE_TAGS[next.length] || `angle_${next.length + 1}` });
          }
        });
        return next;
      });
    } catch {
      toast.error("Could not load selected photos");
    } finally {
      e.target.value = "";
    }
  };

  const handleSave = async () => {
    if (!shots.length || saving) return;
    setSaving(true);
    try {
      const res = await platformApi.posVisionEnroll(storeId, productId, {
        images_b64: shots.map((s) => s.b64),
        angle_tags: shots.map((s) => s.tag),
      });
      toast.success(`${res.enrolled_count} photos enrolled for ${productName}`);
      setShots([]);
      onEnrolled?.();
    } catch (err: any) {
      toast.error(err?.message || "Photo enrollment failed — ensure local vision service is running.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs space-y-1">
        <div className="font-bold text-emerald-900 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Camera className="w-4 h-4 text-emerald-700" />
            Counter Vision Training Photos
          </span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold">
            {existingCount} saved
          </span>
        </div>
        <p className="text-emerald-800/80">
          Upload 5–6 clear photos (front, back, top, angled). Saved photos work immediately in Counter Vision Billing.
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleSelectFiles}
      />

      {shots.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {shots.map((s, idx) => (
            <div key={idx} className="relative rounded-xl overflow-hidden border border-slate-200 aspect-square bg-slate-100">
              <img src={s.preview} alt={s.tag} className="w-full h-full object-cover" />
              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 bg-slate-900/75 text-white text-[10px] font-bold rounded">
                {s.tag}
              </span>
              <button
                type="button"
                onClick={() => setShots((prev) => prev.filter((_, i) => i !== idx))}
                className="absolute top-1 right-1 p-1 rounded-full bg-rose-600 text-white"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={shots.length >= 6 || saving}
          onClick={() => inputRef.current?.click()}
          className="flex-1 text-xs font-bold gap-1.5 rounded-xl"
        >
          <Upload className="w-3.5 h-3.5" />
          Choose Photos ({shots.length}/6)
        </Button>

        <Button
          type="button"
          disabled={shots.length === 0 || saving}
          onClick={handleSave}
          className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5 rounded-xl"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          Save & Index Photos
        </Button>
      </div>
    </div>
  );
}
