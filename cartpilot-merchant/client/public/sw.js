// Service Worker for CartPilot Web Push Notifications (Spec 13 §7.1)

self.addEventListener("push", (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    const title = data.title || "CartPilot Notification";
    const options = {
      body: data.body || "You have a new update in your store.",
      icon: data.icon || "/brand/favicon-32.png",
      badge: "/brand/favicon-32.png",
      tag: data.tag || "cartpilot-notification",
      data: data.data || { url: "/store-admin/orders" },
      vibrate: [200, 100, 200],
      requireInteraction: true,
    };

    event.waitUntil(self.registration.showNotification(title, options));
  } catch (err) {
    console.error("Failed to parse push notification payload", err);
    event.waitUntil(
      self.registration.showNotification("CartPilot Store Update", {
        body: event.data.text() || "New order update received",
        icon: "/brand/favicon-32.png",
      })
    );
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl = (event.notification.data && event.notification.data.url) || "/store-admin/orders";

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes("/store-admin") && "focus" in client) {
          if ("navigate" in client && targetUrl) {
            client.navigate(targetUrl);
          }
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
