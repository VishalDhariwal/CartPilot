import { useState, useEffect, useRef, useCallback } from "react";

export interface ScaleReading {
  weightGrams: number;
  weightKg: number;
  isStable: boolean;
  raw: string;
  unit: "g" | "kg";
  timestamp: number;
}

export type ScaleConnectionMode = "usb" | "bluetooth" | "ble" | "simulation" | null;

export interface UseWeighingScaleReturn {
  isSupported: boolean;
  isBluetoothSupported: boolean;
  isConnected: boolean;
  isConnecting: boolean;
  isSimulated: boolean;
  connectionMode: ScaleConnectionMode;
  reading: ScaleReading;
  portInfo: string | null;
  error: string | null;
  connect: (baudRate?: number) => Promise<boolean>;
  connectBluetooth: (baudRate?: number) => Promise<boolean>;
  connectBle: () => Promise<boolean>;
  disconnect: () => Promise<void>;
  toggleSimulation: (enable?: boolean) => void;
  setSimulatedWeight: (grams: number, isStable?: boolean) => void;
  tare: () => void;
  clearError: () => void;
}

/**
 * Universal Parser for Indian and International Retail Digital Weighing Scales
 * Supports: Essae, Phoenix, CAS, Eagle, Equal, Sansui, Avery Berkel, Mettler-Toledo.
 * 
 * Common output formats:
 * - Essae / Mettler: "ST,GS,+002.450kg\r\n" or "US,GS,+001.200kg\r\n"
 * - Phoenix / Equal: "=02.450\r\n" or "+02.450\r\n"
 * - CAS / Eagle:     "WN002.450kg\r\n"
 * - Simple ASCII:    "2.450 kg\r\n" or "2450 g\r\n"
 */
export function parseScaleOutput(rawText: string, lastReading?: ScaleReading): ScaleReading | null {
  if (!rawText || typeof rawText !== "string") return null;
  const clean = rawText.trim();
  if (!clean) return null;

  let isStable = false;
  if (/^ST\b/i.test(clean) || /\bST\b/i.test(clean) || clean.includes("ST,") || clean.includes("OK")) {
    isStable = true;
  } else if (/^US\b/i.test(clean) || clean.includes("US,")) {
    isStable = false;
  }

  // Check for unit (kg vs g)
  const isGrams = /\bg(m|s)?\b/i.test(clean) && !/kg/i.test(clean);

  // Extract number with optional sign and decimal: e.g. +002.450, -0.050, 2.450, 500
  const match = clean.match(/([+-]?\d+(?:\.\d+)?)/);
  if (!match) return null;

  const numVal = parseFloat(match[1]);
  if (isNaN(numVal)) return null;

  let weightGrams: number;
  let weightKg: number;

  if (isGrams) {
    weightGrams = Math.round(numVal);
    weightKg = Number((weightGrams / 1000).toFixed(3));
  } else {
    // If no explicit unit or 'kg' is found:
    // If it has decimal points (e.g. 2.450 or 0.500) -> kg
    // If integer >= 100 without decimal -> likely grams (e.g. 250, 500)
    if (!match[1].includes(".") && Math.abs(numVal) >= 100) {
      weightGrams = Math.round(numVal);
      weightKg = Number((weightGrams / 1000).toFixed(3));
    } else {
      weightKg = Number(numVal.toFixed(3));
      weightGrams = Math.round(weightKg * 1000);
    }
  }

  // If stability wasn't explicitly encoded in the protocol, infer from variance
  if (!clean.includes("ST") && !clean.includes("US") && lastReading) {
    const diff = Math.abs(weightGrams - lastReading.weightGrams);
    isStable = diff <= 2; // within 2 grams difference is considered stable
  }

  return {
    weightGrams: Math.max(0, weightGrams),
    weightKg: Math.max(0, weightKg),
    isStable,
    raw: clean,
    unit: isGrams ? "g" : "kg",
    timestamp: Date.now(),
  };
}

export function useWeighingScale(): UseWeighingScaleReturn {
  const [isSupported, setIsSupported] = useState<boolean>(false);
  const [isBluetoothSupported, setIsBluetoothSupported] = useState<boolean>(false);
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [isSimulated, setIsSimulated] = useState<boolean>(false);
  const [connectionMode, setConnectionMode] = useState<ScaleConnectionMode>(null);
  const [portInfo, setPortInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [reading, setReading] = useState<ScaleReading>({
    weightGrams: 0,
    weightKg: 0,
    isStable: true,
    raw: "",
    unit: "kg",
    timestamp: Date.now(),
  });

  const portRef = useRef<any>(null);
  const readerRef = useRef<any>(null);
  const bleDeviceRef = useRef<any>(null);
  const bleServerRef = useRef<any>(null);
  const keepReadingRef = useRef<boolean>(false);
  const readingRef = useRef<ScaleReading>(reading);
  readingRef.current = reading;

  // Check Web Serial and Web Bluetooth API support on mount
  useEffect(() => {
    const serialSupported = typeof navigator !== "undefined" && "serial" in navigator;
    const btSupported = typeof navigator !== "undefined" && "bluetooth" in navigator;
    setIsSupported(serialSupported);
    setIsBluetoothSupported(btSupported);

    if (serialSupported) {
      const handleDisconnect = () => {
        disconnect();
      };
      (navigator as any).serial?.addEventListener?.("disconnect", handleDisconnect);
      return () => {
        (navigator as any).serial?.removeEventListener?.("disconnect", handleDisconnect);
      };
    }
  }, []);

  const disconnect = useCallback(async () => {
    keepReadingRef.current = false;
    try {
      if (readerRef.current) {
        await readerRef.current.cancel().catch(() => {});
        readerRef.current.releaseLock();
        readerRef.current = null;
      }
      if (portRef.current) {
        await portRef.current.close().catch(() => {});
        portRef.current = null;
      }
      if (bleServerRef.current && bleServerRef.current.connected) {
        bleServerRef.current.disconnect();
        bleServerRef.current = null;
      }
      if (bleDeviceRef.current) {
        bleDeviceRef.current = null;
      }
    } catch {
      // ignore close errors
    } finally {
      setIsConnected(false);
      setIsConnecting(false);
      setConnectionMode(null);
      setPortInfo(null);
    }
  }, []);

  // 1. Direct Cable USB / Serial Connection
  const connect = useCallback(
    async (baudRate = 9600): Promise<boolean> => {
      if (typeof navigator === "undefined" || !("serial" in navigator)) {
        setError("Web Serial API is not supported in this browser. Please use Chrome, Edge, or Opera.");
        return false;
      }

      setError(null);
      setIsConnecting(true);

      try {
        const port = await (navigator as any).serial.requestPort();
        await port.open({
          baudRate,
          dataBits: 8,
          stopBits: 1,
          parity: "none",
          flowControl: "none",
        });

        portRef.current = port;
        const info = port.getInfo ? port.getInfo() : {};
        const devName = info.usbVendorId
          ? `USB Scale (Vendor: 0x${info.usbVendorId.toString(16)})`
          : "Serial Scale Device";
        setPortInfo(devName);
        setConnectionMode("usb");
        setIsConnected(true);
        setIsSimulated(false);
        setIsConnecting(false);

        keepReadingRef.current = true;
        readSerialStream(port);
        return true;
      } catch (err: any) {
        setIsConnecting(false);
        if (err.name === "NotFoundError") {
          return false;
        }
        setError(err.message || "Failed to open serial port to weighing scale");
        return false;
      }
    },
    [disconnect]
  );

  // 2. Wireless Bluetooth Serial (HC-05 / HC-06 module via Virtual COM Port)
  const connectBluetooth = useCallback(
    async (baudRate = 9600): Promise<boolean> => {
      if (typeof navigator === "undefined" || !("serial" in navigator)) {
        setError("Web Serial API is not supported in this browser. Please use Chrome, Edge, or Opera.");
        return false;
      }

      setError(null);
      setIsConnecting(true);

      try {
        // Prompts port picker where the paired Bluetooth device (HC-05 / HC-06) appears
        const port = await (navigator as any).serial.requestPort();
        await port.open({
          baudRate,
          dataBits: 8,
          stopBits: 1,
          parity: "none",
          flowControl: "none",
        });

        portRef.current = port;
        setPortInfo("Wireless Bluetooth Scale (HC-05 / Virtual COM)");
        setConnectionMode("bluetooth");
        setIsConnected(true);
        setIsSimulated(false);
        setIsConnecting(false);

        keepReadingRef.current = true;
        readSerialStream(port);
        return true;
      } catch (err: any) {
        setIsConnecting(false);
        if (err.name === "NotFoundError") {
          return false;
        }
        setError(err.message || "Could not connect to Bluetooth scale COM port. Make sure HC-05 is paired in laptop Bluetooth settings.");
        return false;
      }
    },
    [disconnect]
  );

  // 3. Wireless Web Bluetooth Low Energy (BLE) GATT Connection
  const connectBle = useCallback(async (): Promise<boolean> => {
    if (typeof navigator === "undefined" || !("bluetooth" in navigator)) {
      setError("Web Bluetooth is not supported in this browser. Please use Chrome, Edge, or Opera.");
      return false;
    }

    setError(null);
    setIsConnecting(true);

    try {
      const UART_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
      const UART_RX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
      const HM10_SERVICE = "0000ffe0-0000-1000-8000-00805f9b34fb";
      const HM10_CHAR = "0000ffe1-0000-1000-8000-00805f9b34fb";
      const WEIGHT_SERVICE = 0x181d; // standard bluetooth weight scale service
      const WEIGHT_CHAR = 0x2a9d;

      let device: any;
      try {
        device = await (navigator as any).bluetooth.requestDevice({
          filters: [
            { services: [WEIGHT_SERVICE] },
            { services: [UART_SERVICE] },
            { services: [HM10_SERVICE] },
            { namePrefix: "HC-" },
            { namePrefix: "Scale" },
            { namePrefix: "BT" },
          ],
          optionalServices: [WEIGHT_SERVICE, UART_SERVICE, HM10_SERVICE],
        });
      } catch (e) {
        // Fallback: prompt all nearby bluetooth devices with optional scale services
        device = await (navigator as any).bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: [WEIGHT_SERVICE, UART_SERVICE, HM10_SERVICE],
        });
      }

      if (!device || !device.gatt) {
        setIsConnecting(false);
        return false;
      }

      bleDeviceRef.current = device;
      device.addEventListener("gattserverdisconnected", () => disconnect());

      const server = await device.gatt.connect();
      bleServerRef.current = server;

      let streamDecoder = new TextDecoder();
      let streamBuffer = "";

      // Try discovering standard Weight Scale or BLE UART characteristic
      try {
        const services = await server.getPrimaryServices();
        for (const s of services) {
          const chars = await s.getCharacteristics();
          for (const c of chars) {
            if (c.properties.notify || c.properties.indicate) {
              await c.startNotifications();
              c.addEventListener("characteristicvaluechanged", (ev: any) => {
                const val = ev.target.value as DataView;
                if (!val) return;

                // If standard BLE weight scale service (0x2A9D)
                if (c.uuid.includes("2a9d")) {
                  const isLbs = (val.getUint8(0) & 0x01) !== 0;
                  const rawNum = val.getUint16(1, true);
                  const kg = isLbs ? Number((rawNum * 0.005 * 0.453592).toFixed(3)) : Number((rawNum * 0.005).toFixed(3));
                  const grams = Math.round(kg * 1000);
                  setReading({
                    weightGrams: grams,
                    weightKg: kg,
                    isStable: true,
                    raw: `BLE:${kg}kg`,
                    unit: "kg",
                    timestamp: Date.now(),
                  });
                } else {
                  // Serial stream over BLE (Nordic UART, HM-10, etc.)
                  const chunk = streamDecoder.decode(val.buffer);
                  streamBuffer += chunk;
                  const lines = streamBuffer.split(/[\r\n]+/);
                  streamBuffer = lines.pop() || "";
                  for (const l of lines) {
                    const parsed = parseScaleOutput(l, readingRef.current);
                    if (parsed) setReading(parsed);
                  }
                }
              });
              break;
            }
          }
        }
      } catch {
        // GATT notification setup fallback
      }

      setPortInfo(`Bluetooth Wireless Scale (${device.name || "BLE Scale"})`);
      setConnectionMode("ble");
      setIsConnected(true);
      setIsSimulated(false);
      setIsConnecting(false);
      return true;
    } catch (err: any) {
      setIsConnecting(false);
      if (err.name === "NotFoundError") return false;
      setError(err.message || "Failed to pair with Bluetooth BLE scale");
      return false;
    }
  }, [disconnect]);

  const readSerialStream = async (port: any) => {
    let lineBuffer = "";
    const decoder = new TextDecoder();

    try {
      while (port.readable && keepReadingRef.current) {
        const reader = port.readable.getReader();
        readerRef.current = reader;

        try {
          while (keepReadingRef.current) {
            const { value, done } = await reader.read();
            if (done) break;

            if (value) {
              const textChunk = decoder.decode(value, { stream: true });
              lineBuffer += textChunk;

              // Split lines on CR or LF
              const lines = lineBuffer.split(/[\r\n]+/);
              // Keep the trailing partial line in buffer
              lineBuffer = lines.pop() || "";

              for (const line of lines) {
                const parsed = parseScaleOutput(line, readingRef.current);
                if (parsed) {
                  setReading(parsed);
                }
              }
            }
          }
        } finally {
          reader.releaseLock();
          readerRef.current = null;
        }
      }
    } catch (err: any) {
      if (keepReadingRef.current) {
        setError(`Scale communication error: ${err.message}`);
        disconnect();
      }
    }
  };

  // Simulation controls for testing/demo without physical hardware
  const toggleSimulation = useCallback((enable?: boolean) => {
    setIsSimulated((prev) => {
      const next = enable !== undefined ? enable : !prev;
      if (next) {
        setIsConnected(true);
        setConnectionMode("simulation");
        setPortInfo("Simulated Digital Scale (Demo)");
        setError(null);
        setReading({
          weightGrams: 1000,
          weightKg: 1.0,
          isStable: true,
          raw: "ST,GS,+001.000kg",
          unit: "kg",
          timestamp: Date.now(),
        });
      } else if (!portRef.current && !bleServerRef.current) {
        setIsConnected(false);
        setConnectionMode(null);
        setPortInfo(null);
      }
      return next;
    });
  }, []);

  const setSimulatedWeight = useCallback((grams: number, isStable = true) => {
    const g = Math.max(0, Math.round(grams));
    const kg = Number((g / 1000).toFixed(3));
    setReading({
      weightGrams: g,
      weightKg: kg,
      isStable,
      raw: `${isStable ? "ST" : "US"},GS,+${kg.toFixed(3).padStart(7, "0")}kg`,
      unit: "kg",
      timestamp: Date.now(),
    });
  }, []);

  const tare = useCallback(() => {
    if (isSimulated) {
      setReading({
        weightGrams: 0,
        weightKg: 0,
        isStable: true,
        raw: "ST,GS,+000.000kg (TARED)",
        unit: "kg",
        timestamp: Date.now(),
      });
      return;
    }
    // Attempt sending standard tare command to physical scale ('T\r\n' or 'Z\r\n')
    if (portRef.current && portRef.current.writable) {
      try {
        const writer = portRef.current.writable.getWriter();
        const encoder = new TextEncoder();
        writer.write(encoder.encode("T\r\n")).catch(() => {});
        writer.releaseLock();
      } catch {
        // ignore
      }
    }
    // Also reset local reading to zero
    setReading((prev) => ({
      ...prev,
      weightGrams: 0,
      weightKg: 0,
      isStable: true,
      timestamp: Date.now(),
    }));
  }, [isSimulated]);

  const clearError = useCallback(() => setError(null), []);

  return {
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
  };
}
