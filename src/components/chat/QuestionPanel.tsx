import { useEffect, useMemo, useState } from "react";
import { Check, Question, X } from "@phosphor-icons/react";
import { findAgent, type AgentQuestion } from "@/lib/chat-data";
import { useI18n, type TKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  PanelBody,
  PanelCard,
  PanelHeader,
} from "@/components/chat/PanelCard";

export type QuestionAnswer = {
  promptKey: TKey;
  answer: string;
};

type Answers = Record<string, { optionId?: string; custom: string }>;

type QuestionPanelProps = {
  question: AgentQuestion;
  open: boolean;
  onToggle: () => void;
  onComplete: (answers: QuestionAnswer[]) => void;
  onSkip: () => void;
};

export function QuestionPanel({
  question,
  open,
  onToggle,
  onComplete,
  onSkip,
}: QuestionPanelProps) {
  const { t } = useI18n();
  const agent = findAgent(question.agentId);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Answers>({});

  useEffect(() => {
    setStep(0);
    setAnswers({});
  }, [question.id]);

  const total = question.items.length;
  const current = question.items[Math.min(step, total - 1)];
  const entry = answers[current.id] ?? { custom: "" };
  const stepAnswered = Boolean(entry.optionId || entry.custom.trim());

  const answeredCount = useMemo(
    () =>
      question.items.filter((item) => {
        const value = answers[item.id];
        return Boolean(value?.optionId || value?.custom.trim());
      }).length,
    [answers, question.items],
  );

  const allAnswered = answeredCount === total;
  const choose = (optionId: string) => {
    setAnswers((previous) => ({
      ...previous,
      [current.id]: { optionId, custom: "" },
    }));
  };

  const writeCustom = (custom: string) => {
    setAnswers((previous) => ({
      ...previous,
      [current.id]: { custom },
    }));
  };

  const collect = (): QuestionAnswer[] =>
    question.items.flatMap((item) => {
      const value = answers[item.id];
      if (!value) return [];
      const option = item.options.find(
        (candidate) => candidate.id === value.optionId,
      );
      const answer = value.custom.trim() || (option ? t(option.labelKey) : "");
      return answer ? [{ promptKey: item.promptKey, answer }] : [];
    });

  const next = () => {
    if (!stepAnswered) return;
    if (step < total - 1) {
      setStep(step + 1);
      return;
    }
    if (allAnswered) onComplete(collect());
  };

  return (
    <PanelCard accent>
      <PanelHeader
        icon={<Question weight="bold" className="size-3.5" />}
        title={t("question.title")}
        meta={t("question.step", { current: step + 1, total })}
        trailing={
          <span className="hidden items-center gap-1.5 text-[calc(9.5px*var(--font-scale))] text-muted-foreground/70 sm:inline-flex">
            <span className="size-1 rounded-full bg-foreground/40" />
            {t("question.by", { agent: t(agent.nameKey) })}
          </span>
        }
        open={open}
        onToggle={onToggle}
        label={open ? t("question.hide") : t("question.show")}
      />

      <PanelBody open={open}>
        <div className="px-4 pt-3 pb-3.5">
          <div className="flex gap-3">
            <div
              role="tablist"
              aria-orientation="vertical"
              className="relative flex shrink-0 flex-col items-center gap-2 pt-0.5"
            >
              <span
                aria-hidden="true"
                className="absolute inset-y-2 start-1/2 w-px -translate-x-1/2 bg-border rtl:translate-x-1/2"
              />
              {question.items.map((item, index) => {
                const value = answers[item.id];
                const answered = Boolean(value?.optionId || value?.custom.trim());
                const active = index === step;
                return (
                  <button
                    key={item.id}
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

            <div className="min-w-0 flex-1">
              <p
                dir="auto"
                className="text-[calc(12px*var(--font-scale))] leading-5 font-semibold text-foreground"
              >
                {t(current.promptKey)}
              </p>

              <div className="mt-2 flex flex-col gap-1">
                {current.options.map((option) => {
                  const selected = entry.optionId === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => choose(option.id)}
                      aria-pressed={selected}
                      className={cn(
                        "group flex min-h-8 w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        selected
                          ? "border-foreground/30 bg-foreground/[0.055]"
                          : "border-border/50 bg-background/40 hover:border-border hover:bg-foreground/[0.03]",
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
                      <span className="shrink-0 text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                        {t(option.labelKey)}
                      </span>
                      <span className="hidden min-w-0 flex-1 truncate text-end text-[calc(10px*var(--font-scale))] text-muted-foreground sm:block">
                        {t(option.descKey)}
                      </span>
                    </button>
                  );
                })}
              </div>

              <input
                value={entry.custom}
                onChange={(event) => writeCustom(event.target.value)}
                placeholder={t("question.answerPlaceholder")}
                dir="auto"
                className="mt-2.5 h-9 w-full rounded-lg border border-border/70 bg-background/60 px-3 text-[calc(11.5px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring/30"
              />
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-2.5">
            <button
              type="button"
              onClick={onSkip}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[calc(10.5px*var(--font-scale))] text-muted-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
            >
              <X className="size-2.5" />
              {t("question.skip")}
            </button>

            <div className="flex items-center gap-1.5">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep(step - 1)}
                  className="h-8 rounded-lg px-2.5 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
                >
                  {t("question.back")}
                </button>
              )}
              <button
                type="button"
                onClick={next}
                disabled={!stepAnswered || (step === total - 1 && !allAnswered)}
                className="h-8 rounded-lg bg-foreground px-3.5 text-[calc(11px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-30"
              >
                {step === total - 1 ? t("question.send") : t("question.next")}
              </button>
            </div>
          </div>
        </div>
      </PanelBody>
    </PanelCard>
  );
}
