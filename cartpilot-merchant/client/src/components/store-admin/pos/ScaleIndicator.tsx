import React, { useState } from "react";
import { Scale, Zap, CheckCircle2, AlertCircle, RefreshCw, X, Radio, Bluetooth, Cable } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { UseWeighingScaleReturn } from "@/hooks/useWeighingScale";

interface ScaleIndicatorProps {
  scale: UseWeighingScaleReturn;
}

export const ScaleIndicator: React.FC<ScaleIndicatorProps> = ({ scale }) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [connectTab, setConnectTab] = useState<"bluetooth" | "cable">("bluetooth");

  const {
    isSupported,
    isBluetoothSupported,
    isConnected,
    isConnecting,
    isSimulated,
    connectionMode,
    reading,
    portInfo,
    error,
    connect,
    connectBluetooth,
    connectBle,
    disconnect,
    toggleSimulation,
    setSimulatedWeight,
    tare,
    clearError,
  } = scale;

  const isBt = connectionMode === "bluetooth" || connectionMode === "ble";

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={`h-8 px-3 rounded-xl gap-2 font-bold text-xs transition-all border ${
            isConnected
              ? isSimulated
                ? "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:border-amber-800"
                : isBt
                ? "bg-blue-50 text-blue-900 border-blue-300 dark:bg-blue-950/40 dark:border-blue-800"
                : "bg-emerald-50 text-emerald-900 border-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-800"
              : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
          }`}
        >
          {isBt ? (
            <Bluetooth className="h-4 w-4 text-blue-600 animate-pulse" />
          ) : (
            <Scale
              className={`h-4 w-4 ${
                isConnected
                  ? isSimulated
                    ? "text-amber-600"
                    : "text-emerald-600"
                  : "text-slate-400"
              }`}
            />
          )}

          {isConnected ? (
            <div className="flex items-center gap-1.5 font-mono">
              <span>{reading.weightKg.toFixed(3)} kg</span>
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  reading.isStable
                    ? isSimulated
                      ? "bg-amber-500 animate-pulse"
                      : isBt
                      ? "bg-blue-500"
                      : "bg-emerald-500"
                    : "bg-amber-400 animate-ping"
                }`}
              />
            </div>
          ) : isConnecting ? (
            <span className="flex items-center gap-1 text-slate-500">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Connecting...
            </span>
          ) : (
            <span>Connect Scale</span>
          )}
        </Button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        className="w-88 p-4 space-y-3.5 rounded-2xl shadow-xl border-slate-200 dark:border-slate-800"
      >
        <div className="flex items-center justify-between border-b pb-2.5">
          <div className="flex items-center gap-2">
            <div
              className={`p-1.5 rounded-lg ${
                isBt
                  ? "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300"
                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
              }`}
            >
              {isBt ? <Bluetooth className="h-4 w-4" /> : <Scale className="h-4 w-4" />}
            </div>
            <div>
              <h4 className="text-xs font-black text-slate-900 dark:text-slate-100">
                Digital Weighing Scale
              </h4>
              <p className="text-[10px] text-slate-500">
                {isConnected
                  ? isBt
                    ? "Wireless Bluetooth Connected"
                    : isSimulated
                    ? "Demo Simulator Active"
                    : "USB Cable Serial Connected"
                  : "Wireless Bluetooth & USB RS-232"}
              </p>
            </div>
          </div>

          {isConnected && (
            <Badge
              variant="outline"
              className={`text-[10px] font-bold ${
                isSimulated
                  ? "border-amber-300 text-amber-700 bg-amber-50"
                  : isBt
                  ? "border-blue-300 text-blue-700 bg-blue-50"
                  : "border-emerald-300 text-emerald-700 bg-emerald-50"
              }`}
            >
              {isSimulated ? "Demo Scale" : isBt ? "Bluetooth Wireless" : "USB Serial"}
            </Badge>
          )}
        </div>

        {error && (
          <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2 text-rose-800 text-xs">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <div className="flex-1 text-[11px] leading-tight">{error}</div>
            <button
              type="button"
              onClick={clearError}
              className="text-rose-500 hover:text-rose-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {isConnected ? (
          <div className="space-y-3">
            {/* Live Scale LCD Display */}
            <div
              className={`p-4 rounded-xl border shadow-inner flex flex-col items-center justify-center font-mono ${
                isBt
                  ? "bg-slate-950 text-cyan-400 border-blue-900/50"
                  : "bg-slate-950 text-emerald-400 border-slate-800"
              }`}
            >
              <div className="w-full flex justify-between items-center text-[10px] text-slate-400 uppercase tracking-widest mb-1">
                <span className="flex items-center gap-1">
                  {isBt && <Bluetooth className="h-3 w-3 text-cyan-400" />}
                  {portInfo || "Digital Pan"}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                    reading.isStable
                      ? isBt
                        ? "bg-cyan-950 text-cyan-300"
                        : "bg-emerald-950 text-emerald-300"
                      : "bg-amber-950 text-amber-300 animate-pulse"
                  }`}
                >
                  {reading.isStable ? "STABLE" : "WEIGHING..."}
                </span>
              </div>
              <div
                className={`text-3xl font-black tracking-tight py-1 ${
                  isBt
                    ? "text-cyan-400 drop-shadow-[0_0_8px_rgba(6,182,212,0.3)]"
                    : "text-emerald-400 drop-shadow-[0_0_8px_rgba(52,211,153,0.3)]"
                }`}
              >
                {reading.weightKg.toFixed(3)}{" "}
                <span className="text-sm font-bold opacity-80">kg</span>
              </div>
              <div className="text-[11px] text-slate-400 font-sans">
                ({reading.weightGrams} grams)
              </div>
            </div>

            {/* Quick Actions (Tare / Disconnect) */}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={tare}
                className="flex-1 h-8 text-xs font-bold gap-1 rounded-xl"
              >
                <Radio className="h-3.5 w-3.5 text-slate-500" /> Zero / Tare
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={disconnect}
                className="h-8 text-xs font-bold text-rose-600 hover:bg-rose-50 border-rose-200 rounded-xl"
              >
                Disconnect
              </Button>
            </div>

            {/* Demo simulation quick weight buttons if in simulation mode */}
            {isSimulated && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                  Simulate Weight on Scale:
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[250, 500, 1000, 2500].map((g) => (
                    <Button
                      key={g}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] font-mono font-bold"
                      onClick={() => setSimulatedWeight(g, true)}
                    >
                      {g >= 1000 ? `${g / 1000}kg` : `${g}g`}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {/* Mode Selector Tabs */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800/60 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setConnectTab("bluetooth")}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition-all ${
                  connectTab === "bluetooth"
                    ? "bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                <Bluetooth className="h-3.5 w-3.5 text-blue-600" />
                Wireless Bluetooth
              </button>
              <button
                type="button"
                onClick={() => setConnectTab("cable")}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition-all ${
                  connectTab === "cable"
                    ? "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                <Cable className="h-3.5 w-3.5 text-emerald-600" />
                USB / Cable
              </button>
            </div>

            {connectTab === "bluetooth" ? (
              <div className="space-y-2.5">
                <div className="p-2.5 bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900/50 rounded-xl space-y-1.5 text-[11px] text-blue-950 dark:text-blue-200">
                  <div className="font-bold flex items-center gap-1 text-blue-900 dark:text-blue-100">
                    <Bluetooth className="h-3.5 w-3.5 text-blue-600" />
                    Wireless Counter Setup (HC-05 / HC-06):
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-slate-700 dark:text-slate-300">
                    <li>Plug HC-05 adapter into the scale's 9-pin RS232 port.</li>
                    <li>Pair it in laptop Bluetooth settings (PIN: <code className="font-mono bg-blue-100 dark:bg-blue-900 px-1 py-0.5 rounded text-blue-800 dark:text-blue-200">1234</code> or <code className="font-mono bg-blue-100 dark:bg-blue-900 px-1 py-0.5 rounded text-blue-800 dark:text-blue-200">0000</code>).</li>
                    <li>Click below and select the paired Bluetooth COM port.</li>
                  </ol>
                </div>

                <Button
                  type="button"
                  onClick={() => connectBluetooth()}
                  disabled={isConnecting}
                  className="w-full h-9 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5"
                >
                  <Bluetooth className="h-3.5 w-3.5" />
                  Connect Bluetooth Scale (HC-05 / COM)
                </Button>

                {isBluetoothSupported && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => connectBle()}
                    disabled={isConnecting}
                    className="w-full h-8 text-xs font-semibold text-blue-800 border-blue-200 hover:bg-blue-50 rounded-xl gap-1.5"
                  >
                    <Radio className="h-3 w-3 text-blue-600" />
                    Direct BLE Scale (GATT / Nordic UART)
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Connect your Essae, Phoenix, CAS, or Eagle weighing machine via direct USB or RS-232 serial cable.
                </p>

                {isSupported ? (
                  <Button
                    type="button"
                    onClick={() => connect()}
                    disabled={isConnecting}
                    className="w-full h-9 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    Select USB / COM Scale Port
                  </Button>
                ) : (
                  <div className="p-2.5 bg-amber-50 text-[11px] text-amber-900 rounded-xl border border-amber-200">
                    Use Chrome, Edge, or Opera for direct serial port access.
                  </div>
                )}
              </div>
            )}

            {/* Test Simulation Button */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="ghost"
                onClick={() => toggleSimulation(true)}
                className="w-full h-8 text-xs text-slate-600 dark:text-slate-400 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl"
              >
                Test with Simulated Scale (Demo Mode)
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
