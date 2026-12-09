import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];
const components: Components = {
  a: ({ href, children, title }) => href ? <a href={href} title={title}>{children}</a> : <>{children}</>,
  table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
};

export const ChatReply = memo(function ChatReply({ text }: { text: string }) {
  return (
    <div className="chat-reply min-w-0 leading-relaxed">
      <Markdown remarkPlugins={plugins} components={components} skipHtml>{text}</Markdown>
    </div>
  );
});
