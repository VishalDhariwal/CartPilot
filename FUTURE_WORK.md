# CartPilot - Future Hardware & Retail Integration Roadmap

This document outlines the planned future hardware and POS integration capabilities for CartPilot, specifically detailing alternative weighing scale architectures and retail hardware connectivity.

---

## 1. Option B: In-Store Barcode Printing Weighing Scale (Supermarket / D-Mart Style)

### Overview
In high-volume stores or supermarkets with a dedicated vegetable/loose grain weighing counter, staff weigh items in advance and affix a thermal barcode sticker to the bag. When the customer brings the bag to the cashier checkout counter, the cashier simply scans the barcode sticker.

### Architecture & Standard
Retail barcode scales (e.g., Essae PR-85, Ishida Astra, CAS CL-5000, Mettler Toledo bPlus) generate **EAN-13 In-Store Variable Weight Barcodes** compliant with GS1 Prefix 20-29.

```
       EAN-13 Variable Weight Barcode Format (Prefix 20):
       ┌──────┬───────────────┬──────────────────────────┬───────────┐
       │  20  │     1045      │          02500           │     8     │
       └──────┴───────────────┴──────────────────────────┴───────────┘
        Prefix   Product Code       Weight in Grams        Checksum
       (Loose)     (Atta)        (02500 g = 2.500 kg)
```

### Planned Technical Implementation
1. **Catalog Mapping**:
   - Each loose product gets an in-store PLU / short product code (e.g., `1045` for Chakki Atta).
2. **POS Barcode Scanner Hook**:
   - When a scanned barcode starts with prefix `20` or `02`:
     - Parse characters 3-6 as `product_code`.
     - Parse characters 7-11 as `weight_in_grams` (e.g., `02500` -> `2500g`).
     - Look up product by PLU in catalog.
     - Add line to cart with `qty = weight_in_grams`, `unit = "g"`, and `entered_as = "scale"`.
3. **Hardware Compatibility**:
   - Any standard 1D/2D USB or wireless barcode scanner (Honeywell, Zebra, TVS).

---

## 2. Option C: Bluetooth (BLE) Scales & Local Hardware Bridge Daemon

### Overview
Ideal for kirana stores operating POS on Android tablets, iPads, or smartphones where physical USB cables are inconvenient, or where multiple counters share a single weighing machine.

### Architecture A: Web Bluetooth API (Direct Tablet-to-Scale)
* **Technology**: Modern browsers supporting the Web Bluetooth API (`navigator.bluetooth`).
* **Workflow**:
  1. Tablet pairs with Bluetooth weighing machine (BLE GATT service).
  2. Scale streams weight notifications to the Web Bluetooth characteristic.
  3. CartPilot POS updates live weight reading wirelessly.

### Architecture B: Local Hardware Daemon / Bridge (Raspberry Pi or Mini PC Hub)
* **Technology**: Lightweight Python / Node.js background service running locally on counter hardware.
* **Workflow**:
  ```
  [ RS232 Scale ] ──Serial──► [ Raspberry Pi / Local Agent ]
                                      │
                               (WebSocket: ws://localhost:9100)
                                      ▼
                         [ CartPilot Web POS (Any Browser) ]
  ```
* **Advantages**:
  - Works across non-Chromium browsers (Safari on iPad, Firefox).
  - Can bridge multiple peripherals simultaneously:
    - Weighing machine (RS-232)
    - Thermal receipt printer (ESC/POS over USB/LAN)
    - Electronic cash drawer (RJ11 kick pulse)
    - Customer-facing dual display pole

---

## 3. Option D: AI Computer Vision Scale (Auto-Item Detection)

### Overview
Camera mounted above the weighing pan uses edge computer vision (TensorFlow Lite / ONNX) to recognize the loose item (e.g., recognizing "Toor Dal" vs "Moong Dal" vs "Onions") as soon as it is placed on the scale, eliminating manual item searching.

---

## Status & Tracking

| Feature | Category | Target Release | Status |
| :--- | :--- | :--- | :--- |
| **Option A: Web Serial Scale** | POS Hardware | Phase 1 (Current) | ✅ Implemented |
| **Option B: Variable Weight Barcode** | POS Barcode | Phase 2 | 📋 Planned |
| **Option C: Bluetooth & Local Bridge** | Wireless POS | Phase 2 | 📋 Planned |
| **Option D: Computer Vision Scale** | AI Innovation | Phase 3 | 💡 Backlog |
