import { Component, type ReactNode } from "react";
import { WarningOctagon } from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";

type BoundaryProps = {
  title: string;
  description: string;
  reload: string;
  children: ReactNode;
};

type BoundaryState = { error: Error | null };

/**
 * The shell is a single tree: one render error would otherwise blank the whole
 * window with no way back. The fallback keeps the message visible and offers a
 * reload instead of silently dying.
 */
class Boundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error("cersei:render-error", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-dvh w-full items-center justify-center bg-background px-6 text-foreground">
        <div className="w-full max-w-md rounded-xl border border-rose-500/30 bg-card p-5 shadow-xl">
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
            <WarningOctagon weight="fill" className="size-4" />
            <h1 className="text-[calc(13.5px*var(--font-scale))] font-semibold">{this.props.title}</h1>
          </div>
          <p className="mt-2 text-[calc(11.5px*var(--font-scale))] leading-6 text-muted-foreground">
            {this.props.description}
          </p>
          <pre
            dir="ltr"
            className="mt-2 max-h-40 overflow-auto rounded-md border border-border/70 bg-background/70 p-2 font-mono text-[calc(10px*var(--font-scale))] leading-5 text-muted-foreground"
          >
            {error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 h-8 rounded-md bg-foreground px-3 text-[calc(11.5px*var(--font-scale))] font-medium text-background transition-opacity hover:opacity-90"
          >
            {this.props.reload}
          </button>
        </div>
      </div>
    );
  }
}

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <Boundary
      title={t("app.crashTitle")}
      description={t("app.crashDesc")}
      reload={t("app.reload")}
    >
      {children}
    </Boundary>
  );
}
