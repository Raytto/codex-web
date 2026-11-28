import type { ComponentType, ReactNode } from "react";
import { replyStatusLink } from "../server/reply-status";

type LinkProps = { href?: string; children?: ReactNode; title?: string };
export function ReplyStatusLink({ href, children, title, fallback: Fallback }: LinkProps & { fallback?: ComponentType<LinkProps> }) {
  const status = replyStatusLink(href, children);
  if (status) return <strong className={`reply-status reply-status-${status}`}>{children}</strong>;
  return Fallback ? <Fallback href={href} title={title}>{children}</Fallback> : <a href={href} title={title}>{children}</a>;
}
