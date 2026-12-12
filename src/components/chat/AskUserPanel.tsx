import { useEffect, useMemo, useState } from "react";
import { ArrowUp, Check, Question, X } from "@phosphor-icons/react";
import type { AgentQuestionItem } from "@/lib/agent";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  PanelBody,
  PanelCard,
  PanelHeader,
} from "@/components/chat/PanelCard";

type Answer = { option?: string; custom: string };

type AskUserPanelProps = {
  questions: AgentQuestionItem[];
  open: boolean;
  onToggle: () => void;
  onAnswer: (answer: string) => void;
  onSkip: () => void;
};

/**
 * Inline prompt for the runtime's `AskUserQuestion` tool. It mirrors the
 * transcript's question card: one question at a time, a vertical step rail,
 * vertical choices, and a free-text answer. The last step sends every answer
 * back in one message.
 */
export function AskUserPanel({
  questions,
  open,
  onToggle,
  onAnswer,
  onSkip,
}: AskUserPanelProps) {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});

  useEffect(() => {
    setStep(0);
    setAnswers({});
  }, [questions]);

  const total = questions.length;
  const current = questions[Math.min(step, Math.max(total - 1, 0))];
  const entry = answers[step] ?? { custom: "" };
  const stepAnswered = Boolean(entry.option || entry.custom.trim());

  const answeredCount = useMemo(
    () =>
      questions.filter((_, index) => {
        const value = answers[index];
        return Boolean(value?.option || value?.custom.trim());
      }).length,
    [answers, questions],
  );

  if (!current) return null;

  const choose = (option: string) => {
    setAnswers((previous) => ({
      ...previous,
      [step]: { option, custom: "" },
    }));
  };

  const writeCustom = (custom: string) => {
    setAnswers((previous) => ({
      ...previous,
      [step]: { option: previous[step]?.option, custom },
    }));
  };

  const collect = () => {
    const lines = questions.flatMap((item, index) => {
      const value = answers[index];
      const answer = value?.custom.trim() || value?.option;
      if (!answer) return [];
      if (total === 1) return [answer];
      return [`${index + 1}. ${item.question}`, answer];
    });
    return lines.join(total === 1 ? "" : "\n");
  };

  const next = () => {
    if (!stepAnswered) return;
    if (step < total - 1) {
      setStep(step + 1);
      return;
    }
    onAnswer(collect());
  };

  const last = step === total - 1;

  return (
    <PanelCard accent>
      <PanelHeader
        icon={<Question weight="bold" className="size-3.5" />}
        title={t("question.title")}
        meta={t("question.step", { current: step + 1, total })}
        trailing={
          <button
            type="button"
            onClick={onSkip}
            title={t("question.skip")}
            aria-label={t("question.skip")}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        }
        open={open}
        onToggle={onToggle}
        label={open ? t("question.hide") : t("question.show")}
      />

      <PanelBody open={open} className="px-3.5 pt-3 pb-3.5">
        <div className="flex gap-3">
          {total > 1 ? (
            <div
              role="tablist"
              aria-orientation="vertical"
              className="relative flex shrink-0 flex-col items-center gap-2 pt-0.5"
            >
              <span
                aria-hidden="true"
                className="absolute inset-y-2 start-1/2 w-px -translate-x-1/2 bg-border rtl:translate-x-1/2"
              />
              {questions.map((item, index) => {
                const value = answers[index];
                const answered = Boolean(value?.option || value?.custom.trim());
                const active = index === step;
                return (
                  <button
                    key={`${index}-${item.question}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={t("question.step", {
                      current: index + 1,
                      total,
                    })}
                    onClick={() => setStep(index)}
                    className={cn(
                      "relative z-10 grid size-5 place-items-center rounded-full border font-mono text-[calc(9px*var(--font-scale))] font-semibold transition-colors",
                      active
                        ? "border-foreground bg-foreground text-background"
                        : answered
                          ? "border-foreground/35 bg-muted text-foreground hover:bg-muted/70"
                          : "border-border bg-card text-muted-foreground/70 hover:border-foreground/30 hover:text-foreground",
                    )}
                  >
                    {answered && !active ? (
                      <Check weight="bold" className="size-2.5" />
                    ) : (
                      index + 1
                    )}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="min-w-0 flex-1">
            {current.header ? (
              <span className="mb-1.5 inline-flex rounded-[5px] bg-foreground/[0.04] px-1.5 py-[3px] font-mono text-[calc(9px*var(--font-scale))] leading-none text-muted-foreground/70 dark:bg-foreground/[0.06]">
                {current.header}
              </span>
            ) : null}
            <p
              dir="auto"
              className="font-heading text-[calc(12.5px*var(--font-scale))] leading-5 font-semibold text-foreground"
            >
              {current.question}
            </p>

            {current.options.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {current.options.map((option) => {
                  const selected = entry.option === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => choose(option)}
                      aria-pressed={selected}
                      className={cn(
                        "flex min-h-8 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        selected
                          ? "border-foreground/30 bg-foreground/[0.06]"
                          : "border-border/45 bg-background/30 hover:border-border/80 hover:bg-foreground/[0.03]",
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-3.5 shrink-0 place-items-center rounded-full border transition-colors",
                          selected
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-background text-transparent",
                        )}
                      >
                        <Check weight="bold" className="size-2" />
                      </span>
                      <span
                        dir="auto"
                        className="text-[calc(11px*var(--font-scale))] font-medium text-foreground/90"
                      >
                        {option}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <input
              value={entry.custom}
              onChange={(event) => writeCustom(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  next();
                }
              }}
              placeholder={t("question.answerPlaceholder")}
              dir="auto"
              autoFocus
              className="mt-2.5 h-9 w-full rounded-lg border border-border/60 bg-background/50 px-3 text-[calc(11.5px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-ring/70 focus:ring-1 focus:ring-ring/25"
            />
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-2.5">
          <button
            type="button"
            onClick={onSkip}
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[calc(10.5px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-2.5" />
            {t("question.skip")}
          </button>

          <div className="flex items-center gap-1.5">
            {answeredCount > 0 && !last ? (
              <button
                type="button"
                onClick={() => onAnswer(collect())}
                className="h-8 rounded-lg bg-foreground/[0.045] px-2.5 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
              >
                {t("question.finish")}
              </button>
            ) : null}
            {step > 0 ? (
              <button
                type="button"
                onClick={() => setStep(step - 1)}
                className="h-8 rounded-lg px-2.5 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                {t("question.back")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={next}
              disabled={!stepAnswered || (last && answeredCount === 0)}
              className="flex h-8 items-center gap-1 rounded-lg bg-foreground px-3.5 text-[calc(11px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-30"
            >
              {last ? (
                <>
                  <ArrowUp weight="bold" className="size-3" />
                  {t("question.send")}
                </>
              ) : (
                t("question.next")
              )}
            </button>
          </div>
        </div>
      </PanelBody>
    </PanelCard>
  );
}
