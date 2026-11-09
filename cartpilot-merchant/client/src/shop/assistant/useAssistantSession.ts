import { useState, useEffect, useCallback } from "react";
import {
  AssistantStoredSession,
  getStoredAssistantSessions,
  saveStoredAssistantSessions,
} from "../lib/storage";
import { chatWithAssistant } from "../api/assistant";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useStoreSelection } from "../hooks/useStoreSelection";
import { useCart } from "@/contexts/CartContext";

export interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  blocks?: any[];
  createdAt: number;
}

export function useAssistantSession(initialQuery?: string) {
  const { location } = useCustomerLocation();
  const { selectedStore } = useStoreSelection();
  const { cart } = useCart();

  const [sessions, setSessions] = useState<AssistantStoredSession[]>(getStoredAssistantSessions);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    const list = getStoredAssistantSessions();
    if (list.length > 0) return list[0].id;
    const newId = `session_${Date.now()}`;
    const initialSession: AssistantStoredSession = {
      id: newId,
      title: "New Shopping Chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [
        {
          id: "welcome",
          role: "assistant",
          content:
            "Hi there! I'm your CartPilot shopping assistant. I can build entire grocery baskets, find ingredients for recipes, or discover deals from local stores near you. What can I get for you today?",
          blocks: [],
          createdAt: Date.now(),
        },
      ],
    };
    saveStoredAssistantSessions([initialSession]);
    return newId;
  });

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Active session
  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];

  // Helper to persist updated sessions
  const updateSessionMessages = useCallback(
    (sessionId: string, newMessages: AssistantMessage[], titleUpdate?: string) => {
      setSessions((prev) => {
        const next = prev.map((s) => {
          if (s.id === sessionId) {
            return {
              ...s,
              title: titleUpdate || s.title,
              updatedAt: Date.now(),
              messages: newMessages,
            };
          }
          return s;
        });
        saveStoredAssistantSessions(next);
        return next;
      });
    },
    []
  );

  const createNewSession = useCallback(() => {
    const newId = `session_${Date.now()}`;
    const newSession: AssistantStoredSession = {
      id: newId,
      title: "New Shopping Chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [
        {
          id: `welcome_${Date.now()}`,
          role: "assistant",
          content:
            "Hi! What would you like to shop for today? You can ask for a recipe basket, party snacks, or daily staples under your budget.",
          blocks: [],
          createdAt: Date.now(),
        },
      ],
    };
    setSessions((prev) => {
      const updated = [newSession, ...prev];
      saveStoredAssistantSessions(updated);
      return updated;
    });
    setActiveSessionId(newId);
    setError(null);
  }, []);

  const deleteSession = useCallback(
    (sessionId: string) => {
      setSessions((prev) => {
        const updated = prev.filter((s) => s.id !== sessionId);
        saveStoredAssistantSessions(updated);
        if (activeSessionId === sessionId) {
          if (updated.length > 0) {
            setActiveSessionId(updated[0].id);
          } else {
            // Re-create default if all deleted
            const newId = `session_${Date.now()}`;
            const emptySession: AssistantStoredSession = {
              id: newId,
              title: "New Shopping Chat",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              messages: [],
            };
            saveStoredAssistantSessions([emptySession]);
            setActiveSessionId(newId);
            return [emptySession];
          }
        }
        return updated;
      });
    },
    [activeSessionId]
  );

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isLoading) return;

      const userMsg: AssistantMessage = {
        id: `user_${Date.now()}`,
        role: "user",
        content: trimmed,
        createdAt: Date.now(),
      };

      const currentMessages = activeSession ? [...activeSession.messages] : [];
      const updatedMessages = [...currentMessages, userMsg];

      // Update session title if first user message
      const isFirstUserMsg = !currentMessages.some((m) => m.role === "user");
      const title = isFirstUserMsg ? trimmed.slice(0, 40) : undefined;

      updateSessionMessages(activeSessionId, updatedMessages, title);
      setIsLoading(true);
      setError(null);

      // Prepare context history (last 10 turns max)
      const historyTurns = updatedMessages.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // Shared cart context for awareness only
      const cartContext = cart
        ? {
            store_slug: cart.storeSlug,
            items: cart.items.map((it) => ({
              product_id: it.productId,
              qty: it.qty,
              pack_qty: it.packQty,
            })),
          }
        : undefined;

      try {
        const response = await chatWithAssistant({
          message: trimmed,
          history: historyTurns,
          store_slug: selectedStore?.slug || null,
          lat: location.lat,
          lng: location.lng,
          cart: cartContext,
        });

        const assistantMsg: AssistantMessage = {
          id: `asst_${Date.now()}`,
          role: "assistant",
          content: response.reply,
          blocks: response.blocks || [],
          createdAt: Date.now(),
        };

        updateSessionMessages(activeSessionId, [...updatedMessages, assistantMsg]);
      } catch (err: any) {
        setError(
          err.message ||
            "Unable to connect to the assistant. Please check your connection and retry."
        );
      } finally {
        setIsLoading(false);
      }
    },
    [
      activeSession,
      activeSessionId,
      isLoading,
      updateSessionMessages,
      selectedStore,
      location,
      cart,
    ]
  );

  // Auto-send initialQuery if present (e.g. from empty state CTA ?q=...)
  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      sendMessage(initialQuery.trim());
    }
  }, []);

  return {
    sessions,
    activeSessionId,
    activeSession,
    setActiveSessionId,
    createNewSession,
    deleteSession,
    sendMessage,
    isLoading,
    error,
  };
}
