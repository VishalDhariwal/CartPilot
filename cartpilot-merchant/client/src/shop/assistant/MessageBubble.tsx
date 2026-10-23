import React from "react";
import { Sparkles, User } from "lucide-react";
import type { AssistantMessage } from "./useAssistantSession";
import { ProductCarouselMessage } from "./ProductCarouselMessage";
import { ProposedBasketCard } from "./ProposedBasketCard";
import { PromptChips } from "./PromptChips";
import { formatDate } from "../lib/format";

interface MessageBubbleProps {
  message: AssistantMessage;
  onSelectOption?: (option: string) => void;
}

export function MessageBubble({ message, onSelectOption }: MessageBubbleProps) {
  const isUser = message.role === "user";

  // Simple safe text parser for bullets, bold text, and paragraphs
  const renderFormattedText = (text: string) => {
    const lines = text.split("\n");
    return lines.map((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return <div key={idx} className="h-1.5" />;
      }

      // Check if bullet point
      const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ");
      const content = isBullet ? trimmed.slice(2) : line;

      // Parse bold **text** safely
      const parts = content.split(/(\*\*.*?\*\*)/g);
      const renderedParts = parts.map((part, pIdx) => {
        if (part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={pIdx} className="font-bold">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return part;
      });

      if (isBullet) {
        return (
          <div key={idx} className="flex items-start gap-2 pl-1 my-0.5">
            <span className="text-teal-600 font-bold">•</span>
            <span>{renderedParts}</span>
          </div>
        );
      }

      return (
        <p key={idx} className="my-0.5 leading-relaxed">
          {renderedParts}
        </p>
      );
    });
  };

  return (
    <div className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"} mb-4`}>
      {!isUser && (
        <div className="w-8 h-8 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
          <Sparkles className="w-4 h-4 text-amber-300" />
        </div>
      )}

      <div className={`max-w-[85%] sm:max-w-[75%] space-y-3`}>
        {/* Main message bubble */}
        <div
          className={`p-3.5 sm:p-4 rounded-2xl text-xs sm:text-sm shadow-xs ${
            isUser
              ? "bg-teal-700 text-white rounded-tr-xs"
              : "bg-white text-slate-800 border border-slate-200/90 rounded-tl-xs"
          }`}
        >
          <div className="space-y-1">{renderFormattedText(message.content)}</div>

          <div
            className={`text-[10px] mt-2 text-right ${
              isUser ? "text-teal-200" : "text-slate-400"
            }`}
          >
            {new Date(message.createdAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
        </div>

        {/* Structured Assistant Blocks */}
        {!isUser && message.blocks && message.blocks.length > 0 && (
          <div className="space-y-3 pt-1">
            {message.blocks.map((block, idx) => {
              if (block.type === "products") {
                return (
                  <ProductCarouselMessage
                    key={idx}
                    title={block.title}
                    items={block.items}
                  />
                );
              }

              if (block.type === "basket") {
                return (
                  <ProposedBasketCard
                    key={idx}
                    storeSlug={block.store_slug}
                    storeName={block.store_name}
                    lines={block.lines}
                    subtotalPaise={block.subtotal_paise}
                  />
                );
              }

              if (block.type === "choices") {
                return (
                  <PromptChips
                    key={idx}
                    question={block.question}
                    options={block.options}
                    onSelect={onSelectOption}
                  />
                );
              }

              return null;
            })}
          </div>
        )}
      </div>

      {isUser && (
        <div className="w-8 h-8 rounded-xl bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
          <User className="w-4 h-4" />
        </div>
      )}
    </div>
  );
}
