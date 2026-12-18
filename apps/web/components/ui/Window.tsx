import type { ReactNode } from "react";

/**
 * A desktop window: titlebar with the three lights, a mono uppercase title, and optional
 * controls on the right. The body fills the rest and scrolls on its own.
 */
export function Window({
  title,
  meta,
  actions,
  onClose,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  /** muted text after the title, e.g. a count */
  meta?: ReactNode;
  actions?: ReactNode;
  /** the red light hides the window when given */
  onClose?: () => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={`window${className ? ` ${className}` : ""}`}>
      <header className="titlebar">
        <span className="lights" aria-hidden={!onClose}>
          {onClose ? (
            <button type="button" className="light close" onClick={onClose} aria-label="Hide window" title="Hide" />
          ) : (
            <span className="light close" />
          )}
          <span className="light min" />
          <span className="light max" />
        </span>
        <h2 className="title">
          {title}
          {meta !== undefined && meta !== null && <span className="title-meta">{meta}</span>}
        </h2>
        <div className="titlebar-actions">{actions}</div>
      </header>
      <div className={`window-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
    </section>
  );
}
