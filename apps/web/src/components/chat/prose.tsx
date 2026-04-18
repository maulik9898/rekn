import { MessageResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";

const PROSE_CLASSES = cn(
  "text-[14.5px] text-foreground/95 leading-[1.6] tracking-tight",

  // Paragraphs
  "[&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-2",

  // Headings
  "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:font-semibold [&_h1]:text-[16px] [&_h1]:text-foreground [&_h1]:tracking-tight",
  "[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:font-semibold [&_h2]:text-[14.5px] [&_h2]:text-foreground [&_h2]:tracking-tight",
  "[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:font-semibold [&_h3]:text-[13.5px] [&_h3]:text-foreground [&_h3]:tracking-tight",
  "[&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold [&_h4]:text-[13px] [&_h4]:text-foreground [&_h4]:tracking-tight",

  // Inline text
  "[&_strong]:font-semibold [&_strong]:text-foreground",
  "[&_em]:italic",
  "[&_a]:text-[var(--signal)] [&_a]:underline [&_a]:decoration-[var(--signal)]/40 [&_a]:underline-offset-2 hover:[&_a]:decoration-[var(--signal)]",

  // Inline code — sits on a subtle chip
  "[&_:not(pre)>code]:rounded-[4px] [&_:not(pre)>code]:border [&_:not(pre)>code]:border-border/40 [&_:not(pre)>code]:bg-muted/40 [&_:not(pre)>code]:px-[5px] [&_:not(pre)>code]:py-[1px] [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12px] [&_:not(pre)>code]:text-foreground",

  // Lists
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:space-y-0.5 [&_ul]:pl-5 [&_ul]:marker:text-muted-foreground/40",
  "[&_ol]:my-2 [&_ol]:list-decimal [&_ol]:space-y-0.5 [&_ol]:pl-5 [&_ol]:marker:text-muted-foreground/50",
  "[&_li>p]:my-0 [&_li]:my-0",
  "[&_ol_ol]:my-1 [&_ol_ul]:my-1 [&_ul_ol]:my-1 [&_ul_ul]:my-1",

  // Code blocks
  "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-border/40 [&_pre]:bg-[oklch(0.13_0.005_60)] [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-[12px] [&_pre]:leading-[1.55]",

  // Blockquote
  "[&_blockquote]:my-3 [&_blockquote]:border-border/50 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",

  // Horizontal rule
  "[&_hr]:my-4 [&_hr]:border-border/40",

  // Tables
  "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-[12.5px]",
  "[&_th]:border-border/40 [&_th]:border-b [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_th]:text-foreground",
  "[&_td]:border-border/20 [&_td]:border-b [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top"
);

export function ChatProse({
  children,
  className,
  isAnimating,
  parseIncompleteMarkdown,
}: {
  children: string;
  className?: string;
  isAnimating?: boolean;
  parseIncompleteMarkdown?: boolean;
}) {
  return (
    <MessageResponse
      className={cn(PROSE_CLASSES, className)}
      isAnimating={isAnimating}
      parseIncompleteMarkdown={parseIncompleteMarkdown}
    >
      {children}
    </MessageResponse>
  );
}
