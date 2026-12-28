const RAZORPAY_SRC = "https://checkout.razorpay.com/v1/checkout.js";

let razorpayPromise: Promise<boolean> | null = null;

/**
 * Loads the Razorpay Checkout SDK once on demand instead of blocking every route
 * via a synchronous <script> tag in index.html.
 */
export function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if ((window as any).Razorpay) {
    return Promise.resolve(true);
  }
  if (razorpayPromise) {
    return razorpayPromise;
  }

  razorpayPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_SRC}"]`
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean((window as any).Razorpay)), { once: true });
      existing.addEventListener("error", () => {
        razorpayPromise = null;
        resolve(false);
      }, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = RAZORPAY_SRC;
    script.async = true;
    script.onload = () => resolve(Boolean((window as any).Razorpay));
    script.onerror = () => {
      razorpayPromise = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });

  return razorpayPromise;
}
